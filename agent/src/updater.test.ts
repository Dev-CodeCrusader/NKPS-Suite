import { afterEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import type { Logger } from './logger.js';
import type { AgentConfig } from './types.js';
import {
  AgentUpdater,
  compareVersions,
  sha256Hex,
  validateManifest,
  verifyManifestSignature,
} from './updater.js';

function fakeLogger(): Logger {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn(),
  } as unknown as Logger;
}

describe('agent updater', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const config: AgentConfig = {
    supabaseUrl: 'https://example.supabase.co',
    supabaseAnonKey: 'anon',
    workerUrl: 'https://files.example.workers.dev',
    releasePublicKey: publicPem,
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('compares semantic versions', () => {
    expect(compareVersions('0.2.0', '0.1.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.0.0', '1.1.0')).toBe(-1);
    expect(compareVersions('1.0.0-beta.1', '1.0.0')).toBe(-1);
    expect(compareVersions('1.0.0', '1.0.0-beta.2')).toBe(1);
  });

  it('verifies signed manifests and rejects tampered content', () => {
    const manifest = JSON.stringify({
      version: '0.2.0',
      file: 'nkps-agent-0.2.0.cjs',
      sha256: 'a'.repeat(64),
      sizeBytes: 100,
    });
    const signature = crypto.sign(null, Buffer.from(manifest), privateKey).toString('base64');
    expect(verifyManifestSignature(manifest, signature, publicPem)).toBe(true);
    expect(verifyManifestSignature(`${manifest} `, signature, publicPem)).toBe(false);
    expect(
      verifyManifestSignature(manifest, Buffer.from('bad').toString('base64'), publicPem),
    ).toBe(false);

    const updater = new AgentUpdater(config, fakeLogger(), '0.1.0');
    const parsed = updater.verifyAndParse(manifest, signature);
    expect(parsed?.version).toBe('0.2.0');
    expect(updater.verifyAndParse(`${manifest} `, signature)).toBeNull();
  });

  it('validates manifest fields safely', () => {
    expect(
      validateManifest({
        version: '1.2.3',
        file: 'agent.cjs',
        sha256: 'b'.repeat(64),
        sizeBytes: 1234,
      })?.version,
    ).toBe('1.2.3');
    expect(
      validateManifest({
        version: '1.2.3',
        file: '../evil.cjs',
        sha256: 'b'.repeat(64),
        sizeBytes: 1234,
      }),
    ).toBeNull();
    expect(
      validateManifest({
        version: '1.2.3',
        file: 'agent.cjs',
        sha256: 'not-a-hash',
        sizeBytes: 1234,
      }),
    ).toBeNull();
    expect(
      validateManifest({
        version: '1.2.3',
        file: 'agent.cjs',
        sha256: 'b'.repeat(64),
        sizeBytes: 0,
      }),
    ).toBeNull();
  });

  it('rejects a downloaded package whose checksum was tampered', async () => {
    const updater = new AgentUpdater(config, fakeLogger(), '0.1.0');
    const bytes = Buffer.from('console.log("new agent");');
    const manifest = {
      version: '0.2.0',
      file: 'nkps-agent-0.2.0.cjs',
      sha256: sha256Hex(bytes),
      sizeBytes: bytes.length,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(Buffer.from('tampered'), { status: 200 })),
    );
    await expect(updater.downloadVerified(manifest)).rejects.toThrow(/size mismatch|checksum/i);

    vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes, { status: 200 })));
    await expect(updater.downloadVerified(manifest)).resolves.toEqual(bytes);
  });
});
