import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from './api.js';
import { createDefaultRegistry, HandlerRegistry, type HandlerContext } from './handlers.js';
import type { Logger } from './logger.js';
import type { AgentJob } from './types.js';

function fakeLogger(): Logger {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn(),
  } as unknown as Logger;
}

const job: AgentJob = {
  id: 'job-1',
  branch_id: 'branch-1',
  agent_id: 'agent-1',
  type: 'ping',
  payload: {},
  status: 'running',
  attempts: 1,
  max_attempts: 3,
  timeout_seconds: 30,
  result: null,
  error: null,
  created_at: new Date().toISOString(),
  started_at: new Date().toISOString(),
  finished_at: null,
};

describe('handler registry', () => {
  it('registers, looks up, and sorts handler types', () => {
    const registry = new HandlerRegistry();
    const handler = async () => ({ ok: true });
    registry.register('printers.sync', handler);
    registry.register('print', handler);
    registry.register('ping', handler);
    expect(registry.types()).toEqual(['ping', 'print', 'printers.sync']);
    expect(registry.get('print')).toBe(handler);
    expect(registry.get('missing')).toBeUndefined();
  });

  it('rejects invalid handler type names', () => {
    const registry = new HandlerRegistry();
    expect(() => registry.register('Print', async () => ({}))).toThrow(/Invalid agent job type/);
    expect(() => registry.register('print-job', async () => ({}))).toThrow(/Invalid agent job type/);
    expect(() => registry.register('', async () => ({}))).toThrow(/Invalid agent job type/);
  });

  it('includes print, printers.sync, and ping in the default registry', () => {
    const registry = createDefaultRegistry();
    expect(registry.types()).toEqual(['ping', 'print', 'printers.sync']);
  });

  it('ping reports agent details and tool availability', async () => {
    const registry = createDefaultRegistry();
    const ctx: HandlerContext = {
      config: {
        supabaseUrl: 'https://example.supabase.co',
        supabaseAnonKey: 'anon',
        workerUrl: 'https://files.example.workers.dev',
        dataDir: process.cwd(),
      },
      api: {} as ApiClient,
      logger: fakeLogger(),
      version: '9.9.9',
      tools: { sumatraPdf: '/tools/SumatraPDF.exe', libreoffice: null },
    };

    const result = await registry.get('ping')!(job, ctx);
    expect(result.pong).toBe(true);
    expect(result.version).toBe('9.9.9');
    expect(result.tools).toEqual({ sumatraPdf: true, libreoffice: false });
    expect(typeof result.hostname).toBe('string');
    expect(typeof result.repliedAt).toBe('string');
  });
});
