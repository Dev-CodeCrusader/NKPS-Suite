import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentAuth, AgentAuthError } from './auth.js';
import { credentialPath, loadCredential } from './credentials.js';
import type { CredentialProtector } from './dpapi.js';
import type { Logger } from './logger.js';
import type { AgentConfig } from './types.js';

const dirs: string[] = [];

function fakeLogger(): Logger {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn(),
  } as unknown as Logger;
}

const fakeProtector: CredentialProtector = {
  protect: async (plain) => Buffer.from(plain, 'utf8').toString('base64'),
  unprotect: async (encrypted) => Buffer.from(encrypted, 'base64').toString('utf8'),
};

function setup(pairingCode = 'abc123def0') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nkps-agent-auth-'));
  dirs.push(dir);
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      supabaseUrl: 'https://example.supabase.co',
      supabaseAnonKey: 'anon',
      workerUrl: 'https://files.example.workers.dev',
      pairingCode,
    }),
  );
  const config: AgentConfig = {
    supabaseUrl: 'https://example.supabase.co',
    supabaseAnonKey: 'anon',
    workerUrl: 'https://files.example.workers.dev',
    dataDir: dir,
    pairingCode,
  };
  return { dir, configPath, config };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('agent auth', () => {
  it('registers with the pairing code, stores the DPAPI credential, and caches tokens', async () => {
    const { dir, configPath, config } = setup();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/functions/v1/agent-register')) {
        return jsonResponse({
          agentId: 'agent-1',
          branchId: 'branch-1',
          agentName: 'Office PC',
          credential: 'c'.repeat(64),
          issuedAt: new Date().toISOString(),
        });
      }
      if (url.endsWith('/functions/v1/agent-auth')) {
        return jsonResponse({
          token: 'jwt-token',
          expiresIn: 900,
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
          agentId: 'agent-1',
          branchId: 'branch-1',
          agentName: 'Office PC',
          authEpoch: 3,
        });
      }
      throw new Error(`Unexpected URL ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const auth = new AgentAuth(config, configPath, fakeLogger(), fakeProtector);
    const first = await auth.getToken();
    expect(first).toBe('jwt-token');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Token is cached until near expiry.
    expect(await auth.getToken()).toBe('jwt-token');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Force refresh requests a new token without re-registering.
    expect(await auth.getToken(true)).toBe('jwt-token');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const saved = await loadCredential(dir, fakeProtector);
    expect(saved?.credential).toBe('c'.repeat(64));
    expect(saved?.agentId).toBe('agent-1');
    expect(saved?.branchId).toBe('branch-1');
    const storedConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
    expect(storedConfig.pairingCode).toBeUndefined();
    expect((await auth.getSnapshot()).authEpoch).toBe(3);
  });

  it('does not register when there is no pairing code or stored credential', async () => {
    const { configPath, config } = setup('');
    config.pairingCode = undefined;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const auth = new AgentAuth(config, configPath, fakeLogger(), fakeProtector);
    await expect(auth.getToken()).rejects.toMatchObject({
      name: 'AgentAuthError',
      revoked: true,
      status: 401,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports a clear error when the pairing code has expired', async () => {
    const { configPath, config } = setup('EXPIRED123');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'Pairing code is invalid or expired.' }, 401)),
    );

    const auth = new AgentAuth(config, configPath, fakeLogger(), fakeProtector);
    await expect(auth.getToken()).rejects.toThrow(/invalid or expired/i);
  });

  it('clears the stored credential when the portal rejects it', async () => {
    const { dir, configPath, config } = setup('');
    config.pairingCode = undefined;

    // Seed an existing stored credential.
    fs.writeFileSync(
      credentialPath(dir),
      await fakeProtector.protect(
        JSON.stringify({
          credential: 'd'.repeat(64),
          agentId: 'agent-1',
          branchId: 'branch-1',
          agentName: 'Office PC',
        }),
      ),
      'utf8',
    );
    expect(fs.existsSync(credentialPath(dir))).toBe(true);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ error: 'Agent credential is invalid or revoked.' }, 401),
      ),
    );

    const auth = new AgentAuth(config, configPath, fakeLogger(), fakeProtector);
    await expect(auth.getToken()).rejects.toSatisfy(
      (err: unknown) => err instanceof AgentAuthError && err.revoked && err.status === 401,
    );
    expect(fs.existsSync(credentialPath(dir))).toBe(false);
  });

  it('does not clear the credential on transient server errors', async () => {
    const { dir, configPath, config } = setup('');
    config.pairingCode = undefined;
    fs.writeFileSync(
      credentialPath(dir),
      await fakeProtector.protect(
        JSON.stringify({
          credential: 'e'.repeat(64),
          agentId: 'agent-1',
          branchId: 'branch-1',
          agentName: 'Office PC',
        }),
      ),
      'utf8',
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'Server configuration is incomplete.' }, 500)),
    );

    const auth = new AgentAuth(config, configPath, fakeLogger(), fakeProtector);
    await expect(auth.getToken()).rejects.toMatchObject({ status: 500, revoked: false });
    expect(fs.existsSync(credentialPath(dir))).toBe(true);
  });
});
