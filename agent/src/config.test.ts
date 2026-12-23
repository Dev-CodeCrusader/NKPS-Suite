import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearPairingCode, defaultConfigPath, defaultDataDir, loadConfig } from './config.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nkps-agent-config-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('agent config', () => {
  const valid = {
    supabaseUrl: 'https://example.supabase.co/',
    supabaseAnonKey: 'anon-key',
    workerUrl: 'https://files.example.workers.dev/',
  };

  it('loads required fields, trims URLs, and applies safe defaults', () => {
    const dir = tempDir();
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        ...valid,
        heartbeatSeconds: 99999,
        pollSeconds: 1,
        updateCheckSeconds: 1,
      }),
    );

    const cfg = loadConfig(file);
    expect(cfg.supabaseUrl).toBe('https://example.supabase.co');
    expect(cfg.workerUrl).toBe('https://files.example.workers.dev');
    expect(cfg.heartbeatSeconds).toBe(3600);
    expect(cfg.pollSeconds).toBe(5);
    expect(cfg.updateCheckSeconds).toBe(300);
    expect(cfg.realtimeEnabled).toBe(true);
    expect(cfg.dataDir).toBe(defaultDataDir(file));
  });

  it('allows environment overrides for tools and release public key', () => {
    const dir = tempDir();
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        ...valid,
        tools: { sumatraPdfPath: 'C:\\Tools\\SumatraPDF.exe' },
        releasePublicKey: 'config-key',
      }),
    );
    vi.stubEnv('NKPS_SUMATRA_PATH', 'C:\\Env\\SumatraPDF.exe');
    vi.stubEnv('NKPS_LIBREOFFICE_PATH', 'C:\\Env\\soffice.exe');
    vi.stubEnv('NKPS_AGENT_RELEASE_PUBLIC_KEY', 'env-key');

    const cfg = loadConfig(file);
    expect(cfg.tools?.sumatraPdfPath).toBe('C:\\Env\\SumatraPDF.exe');
    expect(cfg.tools?.libreofficePath).toBe('C:\\Env\\soffice.exe');
    // Config value wins; the environment variable is the fallback.
    expect(cfg.releasePublicKey).toBe('config-key');

    fs.writeFileSync(file, JSON.stringify(valid));
    expect(loadConfig(file).releasePublicKey).toBe('env-key');
  });

  it('rejects missing config files, invalid JSON, and missing required fields', () => {
    const dir = tempDir();
    expect(() => loadConfig(path.join(dir, 'missing.json'))).toThrow(/config not found/i);

    const invalidJson = path.join(dir, 'invalid.json');
    fs.writeFileSync(invalidJson, '{');
    expect(() => loadConfig(invalidJson)).toThrow(/not valid JSON/i);

    const incomplete = path.join(dir, 'incomplete.json');
    fs.writeFileSync(incomplete, JSON.stringify({ supabaseUrl: valid.supabaseUrl }));
    expect(() => loadConfig(incomplete)).toThrow(/requires supabaseUrl/);
  });

  it('removes the one-time pairing code after registration', () => {
    const dir = tempDir();
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(
      file,
      JSON.stringify({ ...valid, pairingCode: 'ABC123DEF0', pollSeconds: 15 }),
    );

    clearPairingCode(file);
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    expect(parsed.pairingCode).toBeUndefined();
    expect(parsed.pollSeconds).toBe(15);
    expect(parsed.supabaseAnonKey).toBe('anon-key');

    // Calling again without a pairing code is a no-op.
    expect(() => clearPairingCode(file)).not.toThrow();
  });

  it('honours NKPS_AGENT_CONFIG for the default path', () => {
    vi.stubEnv('NKPS_AGENT_CONFIG', 'C:\\Custom\\nkps\\agent.json');
    expect(defaultConfigPath()).toBe('C:\\Custom\\nkps\\agent.json');
  });
});
