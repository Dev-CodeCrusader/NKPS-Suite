import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from './types.js';

export function defaultConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.NKPS_AGENT_CONFIG?.trim()) return env.NKPS_AGENT_CONFIG.trim();
  if (process.platform === 'win32') {
    const programData = env.ProgramData || env.PROGRAMDATA || 'C:\\ProgramData';
    return path.join(programData, 'NKPS', 'Agent', 'config.json');
  }
  return path.join(os.homedir(), '.config', 'nkps-agent', 'config.json');
}

export function defaultDataDir(configPath: string): string {
  return path.dirname(path.resolve(configPath));
}

export function loadConfig(configPath = defaultConfigPath()): AgentConfig {
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch {
    throw new Error(
      `Agent config not found at ${configPath}. Install the agent with install-agent.ps1 or set NKPS_AGENT_CONFIG.`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Agent config at ${configPath} is not valid JSON.`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Agent config at ${configPath} is invalid.`);
  }
  const cfg = parsed as Partial<AgentConfig>;
  const supabaseUrl = String(cfg.supabaseUrl ?? '').trim().replace(/\/+$/, '');
  const supabaseAnonKey = String(cfg.supabaseAnonKey ?? '').trim();
  const workerUrl = String(cfg.workerUrl ?? '').trim().replace(/\/+$/, '');
  if (!supabaseUrl || !supabaseAnonKey || !workerUrl) {
    throw new Error(
      'Agent config requires supabaseUrl, supabaseAnonKey, and workerUrl.',
    );
  }
  const env = process.env;
  const envSumatra = env.NKPS_SUMATRA_PATH?.trim();
  const envLibreoffice = env.NKPS_LIBREOFFICE_PATH?.trim();
  return {
    ...cfg,
    supabaseUrl,
    supabaseAnonKey,
    workerUrl,
    dataDir: cfg.dataDir?.trim() || defaultDataDir(configPath),
    releasePublicKey: cfg.releasePublicKey?.trim() || env.NKPS_AGENT_RELEASE_PUBLIC_KEY?.trim(),
    pairingCode: cfg.pairingCode?.trim() || undefined,
    heartbeatSeconds: clampInt(cfg.heartbeatSeconds, 10, 3600, 60),
    pollSeconds: clampInt(cfg.pollSeconds, 5, 300, 30),
    updateCheckSeconds: clampInt(cfg.updateCheckSeconds, 300, 7 * 24 * 3600, 24 * 3600),
    realtimeEnabled: cfg.realtimeEnabled !== false,
    tools: {
      sumatraPdfPath: envSumatra || cfg.tools?.sumatraPdfPath?.trim() || undefined,
      libreofficePath: envLibreoffice || cfg.tools?.libreofficePath?.trim() || undefined,
    },
  };
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Rewrites config without the one-time pairing code after successful registration. */
export function clearPairingCode(configPath: string): void {
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!('pairingCode' in parsed)) return;
    delete parsed.pairingCode;
    const tmp = `${configPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(parsed, null, 2), 'utf8');
    fs.renameSync(tmp, configPath);
  } catch {
    // Non-fatal: the code is one-time and already consumed server-side.
  }
}
