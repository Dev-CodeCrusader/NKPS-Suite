import { spawn } from 'node:child_process';

export interface RunProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: string;
  timeoutMs: number;
  maxOutputBytes?: number;
}

export interface RunProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError?: string;
}

/** Runs a process without a shell, captures output, and kills it on timeout. */
export function runProcess(
  command: string,
  args: string[],
  options: RunProcessOptions,
): Promise<RunProcessResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    const maxOutput = options.maxOutputBytes ?? 256 * 1024;

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({
        code: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        spawnError: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const finish = (result: RunProcessResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      // If a child ignores SIGTERM on Windows, do not hang the job forever.
      setTimeout(() => finish({ code: null, stdout, stderr, timedOut: true }), 2000).unref();
    }, Math.max(1000, options.timeoutMs));

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length < maxOutput) stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < maxOutput) stderr += chunk;
    });
    child.on('error', (err) => {
      finish({
        code: null,
        stdout,
        stderr,
        timedOut,
        spawnError: err.message,
      });
    });
    child.on('close', (code) => {
      finish({ code, stdout, stderr, timedOut });
    });

    if (options.input !== undefined) {
      child.stdin?.end(options.input, 'utf8');
    } else {
      child.stdin?.end();
    }
  });
}
