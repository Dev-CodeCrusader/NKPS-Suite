import os from 'node:os';
import type { ApiClient } from './api.js';
import type { Logger } from './logger.js';
import { createPrintHandler } from './print.js';
import { discoverTools, getFreeDiskBytes, listWindowsPrinters } from './tools.js';
import type { AgentConfig, AgentJob, ToolPaths } from './types.js';

export type JobHandler = (job: AgentJob, ctx: HandlerContext) => Promise<Record<string, unknown>>;

export interface HandlerContext {
  config: AgentConfig;
  api: ApiClient;
  logger: Logger;
  version: string;
  tools?: ToolPaths;
}

export class HandlerRegistry {
  private readonly handlers = new Map<string, JobHandler>();

  register(type: string, handler: JobHandler): void {
    if (!/^[a-z][a-z0-9_.]*$/.test(type)) {
      throw new Error(`Invalid agent job type "${type}".`);
    }
    this.handlers.set(type, handler);
  }

  get(type: string): JobHandler | undefined {
    return this.handlers.get(type);
  }

  types(): string[] {
    return [...this.handlers.keys()].sort();
  }
}

export function createDefaultRegistry(): HandlerRegistry {
  const registry = new HandlerRegistry();

  registry.register('ping', async (_job, ctx) => {
    const tools = ctx.tools ?? discoverTools(ctx.config);
    const diskDir = ctx.config.dataDir ?? process.cwd();
    return {
      pong: true,
      hostname: os.hostname(),
      version: ctx.version,
      platform: `${process.platform}-${process.arch}`,
      uptimeSeconds: Math.round(process.uptime()),
      freeDiskBytes: getFreeDiskBytes(diskDir),
      tools: {
        sumatraPdf: Boolean(tools.sumatraPdf),
        libreoffice: Boolean(tools.libreoffice),
      },
      repliedAt: new Date().toISOString(),
    };
  });

  registry.register('printers.sync', async (_job, ctx) => {
    const printers = await listWindowsPrinters();
    ctx.logger.info('Reporting installed Windows printers.', { count: printers.length });
    return (
      (await ctx.api.callRpc<Record<string, unknown>>('print', 'sync_printers', {
        p_printers: printers,
      })) ?? { ok: true, count: printers.length }
    );
  });

  // The print handler reads config/api/logger from the runner's HandlerContext.
  registry.register('print', createPrintHandler());

  return registry;
}
