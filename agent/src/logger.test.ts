import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Logger } from './logger.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nkps-agent-log-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('agent logger', () => {
  it('writes structured JSON lines with child fields', () => {
    const dir = tempDir();
    const logger = new Logger({ dir, minLevel: 'debug' });
    logger.info('Agent started', { version: '1.0.0' });
    logger.child({ jobId: 'job-1' }).warn('Job failed', { error: 'printer offline' });

    const lines = fs
      .readFileSync(path.join(dir, 'agent.log'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ level: 'info', msg: 'Agent started', version: '1.0.0' });
    expect(typeof lines[0]!.ts).toBe('string');
    expect(lines[1]).toMatchObject({
      level: 'warn',
      msg: 'Job failed',
      jobId: 'job-1',
      error: 'printer offline',
    });
  });

  it('respects the minimum log level', () => {
    const dir = tempDir();
    const logger = new Logger({ dir, minLevel: 'warn' });
    logger.debug('hidden debug');
    logger.info('hidden info');
    logger.error('visible error');

    const content = fs.readFileSync(path.join(dir, 'agent.log'), 'utf8');
    expect(content).not.toContain('hidden');
    expect(content).toContain('visible error');
  });

  it('rotates log files when the size limit is exceeded', () => {
    const dir = tempDir();
    const logger = new Logger({ dir, maxBytes: 120, maxFiles: 2, minLevel: 'info' });
    logger.info('first message that fills the log file');
    logger.info('second message should trigger rotation');
    logger.info('third message should rotate again');

    const files = fs.readdirSync(dir).sort();
    expect(files).toContain('agent.log');
    expect(files).toContain('agent.log.1');
    expect(fs.readFileSync(path.join(dir, 'agent.log'), 'utf8')).toContain('third message');
  });
});
