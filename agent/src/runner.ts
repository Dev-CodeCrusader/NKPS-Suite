import os from 'node:os';
import type { ApiClient } from './api.js';
import { AgentAuth, AgentAuthError, registrationInfo } from './auth.js';
import type { HandlerContext, HandlerRegistry } from './handlers.js';
import { JobError } from './jobError.js';
import type { Logger } from './logger.js';
import { RealtimeNudge } from './realtime.js';
import { discoverTools, getFreeDiskBytes } from './tools.js';
import type { AgentConfig, AgentJob } from './types.js';
import { AgentUpdater, restartAfterUpdate } from './updater.js';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class AgentRuntime {
  private stopped = false;
  private updating = false;
  private activeJobs = 0;
  private nudgeWaiters = new Set<() => void>();
  private timers = new Set<NodeJS.Timeout>();
  private realtime: RealtimeNudge;
  private updater: AgentUpdater;
  private loopPromise: Promise<void> | null = null;
  private stoppedResolve: (() => void) | null = null;
  private readonly stopPromise: Promise<void>;

  constructor(
    private readonly config: AgentConfig,
    private readonly auth: AgentAuth,
    private readonly api: ApiClient,
    private readonly logger: Logger,
    private readonly registry: HandlerRegistry,
    private readonly version: string,
  ) {
    this.realtime = new RealtimeNudge(config, auth, logger, () => this.triggerNudge());
    this.updater = new AgentUpdater(config, logger, version);
    this.stopPromise = new Promise((resolve) => {
      this.stoppedResolve = resolve;
    });
  }

  start(): void {
    this.stopped = false;
    this.logger.info('NKPS Local Agent starting.', {
      version: this.version,
      hostname: os.hostname(),
      handlers: this.registry.types(),
      heartbeatSeconds: this.config.heartbeatSeconds,
      pollSeconds: this.config.pollSeconds,
    });

    void this.heartbeatOnce('startup');
    this.scheduleInterval(() => void this.heartbeatOnce('interval'), (this.config.heartbeatSeconds ?? 60) * 1000);

    this.realtime.start();
    this.loopPromise = this.jobLoop();

    const initialUpdateDelay = 60_000;
    this.scheduleTimeout(() => void this.runUpdateCheck(), initialUpdateDelay);
  }

  async stop(): Promise<void> {
    if (this.stopped) return this.stopPromise;
    this.stopped = true;
    this.logger.info('NKPS Local Agent stopping.');
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.realtime.stop();
    for (const wake of this.nudgeWaiters) wake();
    this.nudgeWaiters.clear();
    // Let an in-flight job finish gracefully (bounded by its own timeout).
    await Promise.allSettled([this.loopPromise]);
    this.stoppedResolve?.();
    return this.stopPromise;
  }

  private scheduleTimeout(fn: () => void, ms: number): NodeJS.Timeout {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.stopped) fn();
    }, ms);
    timer.unref?.();
    this.timers.add(timer);
    return timer;
  }

  private scheduleInterval(fn: () => void, ms: number): void {
    const timer = setInterval(() => {
      if (!this.stopped) fn();
    }, ms);
    timer.unref?.();
    this.timers.add(timer);
  }

  private triggerNudge(): void {
    for (const wake of this.nudgeWaiters) wake();
    this.nudgeWaiters.clear();
  }

  private waitForWork(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.stopped) {
        resolve();
        return;
      }
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.nudgeWaiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(1000, ms));
      this.nudgeWaiters.add(done);
    });
  }

  private async heartbeatOnce(reason: string): Promise<void> {
    try {
      const freeDiskBytes = getFreeDiskBytes(this.config.dataDir ?? process.cwd());
      const toolPaths = discoverTools(this.config);
      const payload = {
        ...registrationInfo(),
        version: this.version,
        freeDiskBytes,
        capabilities: ['print', 'printers.sync', 'ping'],
        tools: {
          sumatraPdf: Boolean(toolPaths.sumatraPdf),
          libreoffice: Boolean(toolPaths.libreoffice),
        },
      };
      await this.api.callRpc('core', 'agent_heartbeat', { p_payload: payload });
      this.logger.debug('Heartbeat sent.', { reason });
    } catch (err) {
      if (err instanceof AgentAuthError && err.revoked) {
        this.logger.error('Agent authentication failed; it may have been revoked.', {
          error: err.message,
        });
      } else {
        this.logger.warn('Heartbeat failed; the portal may be unreachable.', {
          error: errorMessage(err),
        });
      }
    }
  }

  private async jobLoop(): Promise<void> {
    let backoff = 1000;
    let healthy = true;
    while (!this.stopped) {
      if (this.updating) {
        await this.waitForWork(2000);
        continue;
      }
      try {
        const job = await this.api.callRpc<AgentJob | null>('core', 'claim_agent_job', {
          p_types: this.registry.types(),
        });
        healthy = true;
        backoff = 1000;
        if (!job) {
          await this.waitForWork((this.config.pollSeconds ?? 30) * 1000);
          continue;
        }
        await this.processJob(job);
      } catch (err) {
        if (err instanceof AgentAuthError && err.revoked) {
          this.logger.error(
            'Agent is revoked or not paired. Ask IT Admin to re-pair it; retrying slowly.',
            { error: err.message },
          );
          await this.waitForWork(5 * 60_000);
          continue;
        }
        if (healthy) {
          this.logger.warn('Job queue request failed; backing off.', {
            error: errorMessage(err),
            backoffMs: backoff,
          });
        }
        healthy = false;
        await this.waitForWork(backoff);
        backoff = Math.min(60_000, backoff * 2);
      }
    }
  }

  private async processJob(job: AgentJob): Promise<void> {
    const jobLog = this.logger.child({ jobId: job.id, type: job.type, attempt: job.attempts });
    this.activeJobs += 1;
    try {
      try {
        await this.api.callRpc('core', 'start_agent_job', { p_job_id: job.id });
      } catch (err) {
        const message = errorMessage(err);
        if (/not claimed|cannot be started|revoked/i.test(message)) {
          jobLog.warn('Job could not be started; it was cancelled or revoked.', { error: message });
          return;
        }
        throw err;
      }

      const handler = this.registry.get(job.type);
      if (!handler) {
        const message = `This agent does not support the job type "${job.type}". Update the agent or remove the job.`;
        jobLog.warn('Unsupported job type.');
        await this.complete(job, { error: message }, message, false);
        return;
      }

      jobLog.info('Job started.');
      const ctx: HandlerContext = {
        config: this.config,
        api: this.api,
        logger: jobLog,
        version: this.version,
        tools: discoverTools(this.config),
      };

      try {
        const timeoutMs = Math.max(5, job.timeout_seconds || 120) * 1000;
        const result = await Promise.race([
          handler(job, ctx),
          new Promise<never>((_, reject) => {
            const timer = setTimeout(() => {
              reject(new JobError('The job took too long and timed out.', true));
            }, timeoutMs);
            timer.unref?.();
          }),
        ]);
        await this.complete(job, result, null, false);
        jobLog.info('Job completed.', { keys: Object.keys(result) });
      } catch (err) {
        const message = errorMessage(err);
        const retryable = err instanceof JobError ? err.retryable : true;
        jobLog.warn('Job failed.', { error: message, retryable });
        try {
          await this.complete(job, { error: message }, message, retryable);
        } catch (completeErr) {
          jobLog.error('Could not report the job failure to the portal.', {
            error: errorMessage(completeErr),
          });
        }
      }
    } finally {
      this.activeJobs -= 1;
    }
  }

  private async complete(
    job: AgentJob,
    result: Record<string, unknown>,
    error: string | null,
    retry: boolean,
  ): Promise<void> {
    const response = await this.api.callRpc<{ ok?: boolean; status?: string }>(
      'core',
      'complete_agent_job',
      {
        p_job_id: job.id,
        p_result: result,
        p_error: error,
        p_retry: retry,
      },
    );
    if (response && response.ok === false) {
      this.logger.info('Job completion was ignored because the job was cancelled.', {
        jobId: job.id,
        status: response.status,
      });
    }
  }

  private async runUpdateCheck(): Promise<void> {
    if (this.stopped) return;
    const normalDelayMs = (this.config.updateCheckSeconds ?? 24 * 3600) * 1000;
    let nextDelayMs = normalDelayMs;
    try {
      if (this.activeJobs > 0) {
        // Try again soon instead of waiting a full update interval.
        this.logger.info('Skipping auto-update while a job is running.');
        nextDelayMs = 5 * 60_000;
      } else {
        this.updating = true;
        try {
          const outcome = await this.updater.checkAndApply();
          if (outcome.updated) {
            const target = this.updater.updateTargetPath();
            restartAfterUpdate(target, process.argv, this.logger);
            return;
          }
        } finally {
          this.updating = false;
        }
      }
    } catch (err) {
      this.logger.warn('Auto-update check failed; will try again later.', {
        error: errorMessage(err),
      });
    }
    if (!this.stopped) {
      this.scheduleTimeout(() => void this.runUpdateCheck(), nextDelayMs);
    }
  }
}
