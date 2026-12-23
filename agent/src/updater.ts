import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { Logger } from './logger.js';
import type { AgentConfig, ReleaseManifest } from './types.js';

const MAX_PACKAGE_BYTES = 50 * 1024 * 1024;
const HTTP_TIMEOUT_MS = 60_000;

export function parseVersion(version: string): {
  core: [number, number, number];
  prerelease: string[];
} {
  const [withoutBuild] = version.trim().replace(/^v/i, '').split('+');
  const [corePart = '', prePart = ''] = (withoutBuild ?? '').split('-');
  const parts = corePart.split('.').map((n) => Number.parseInt(n, 10));
  return {
    core: [
      Number.isFinite(parts[0]) ? parts[0]! : 0,
      Number.isFinite(parts[1]) ? parts[1]! : 0,
      Number.isFinite(parts[2]) ? parts[2]! : 0,
    ],
    prerelease: prePart ? prePart.split('.') : [],
  };
}

export function compareVersions(a: string, b: string): number {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  for (let i = 0; i < 3; i += 1) {
    const diff = (va.core[i] ?? 0) - (vb.core[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  const ap = va.prerelease;
  const bp = vb.prerelease;
  if (ap.length === 0 && bp.length === 0) return 0;
  if (ap.length === 0) return 1;
  if (bp.length === 0) return -1;
  const len = Math.max(ap.length, bp.length);
  for (let i = 0; i < len; i += 1) {
    const x = ap[i];
    const y = bp[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) > Number(y) ? 1 : -1;
    if (xn) return -1;
    if (yn) return 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

export function verifyManifestSignature(
  manifestText: string,
  signatureBase64: string,
  publicKeyPem: string,
): boolean {
  try {
    const key = crypto.createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') return false;
    const signature = Buffer.from(signatureBase64.trim(), 'base64');
    if (signature.length !== 64) return false;
    return crypto.verify(
      null,
      Buffer.from(manifestText, 'utf8'),
      key,
      signature,
    );
  } catch {
    return false;
  }
}

export function validateManifest(value: unknown): ReleaseManifest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const m = value as Record<string, unknown>;
  const version = typeof m.version === 'string' ? m.version.trim() : '';
  const file = typeof m.file === 'string' ? m.file.trim() : '';
  const sha256 = typeof m.sha256 === 'string' ? m.sha256.trim().toLowerCase() : '';
  const sizeBytes = typeof m.sizeBytes === 'number' ? m.sizeBytes : Number.NaN;
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,160}$/.test(file) || file.includes('..')) return null;
  if (!/^[a-f0-9]{64}$/.test(sha256)) return null;
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_PACKAGE_BYTES) return null;
  return {
    version,
    file,
    sha256,
    sizeBytes,
    notes: typeof m.notes === 'string' ? m.notes : undefined,
    publishedAt: typeof m.publishedAt === 'string' ? m.publishedAt : undefined,
  };
}

export function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export interface SignedReleaseResponse {
  manifest: string;
  signature: string;
}

/**
 * Daily signed release check + in-place update with rollback copy.
 * The release manifest is verified with an Ed25519 public key before it is
 * parsed, and the downloaded package is verified by SHA-256 before swapping.
 */
export class AgentUpdater {
  constructor(
    private readonly config: AgentConfig,
    private readonly logger: Logger,
    private readonly currentVersion: string,
  ) {}

  async fetchLatest(): Promise<ReleaseManifest | null> {
    const res = await fetch(`${this.config.workerUrl}/agent/releases/latest`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`Release service returned HTTP ${res.status}.`);
    }
    const body = (await res.json().catch(() => null)) as Partial<SignedReleaseResponse> | null;
    if (typeof body?.manifest !== 'string' || typeof body?.signature !== 'string') {
      throw new Error('Release service returned an invalid response.');
    }
    return this.verifyAndParse(body.manifest, body.signature);
  }

  verifyAndParse(manifestText: string, signature: string): ReleaseManifest | null {
    const publicKey = this.config.releasePublicKey;
    if (!publicKey) {
      this.logger.warn('Auto-update skipped: no release public key is configured for this agent.');
      return null;
    }
    if (!verifyManifestSignature(manifestText, signature, publicKey)) {
      this.logger.error('Rejected agent update: manifest signature is invalid.');
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(manifestText);
    } catch {
      this.logger.error('Rejected agent update: manifest is not valid JSON.');
      return null;
    }
    const manifest = validateManifest(parsed);
    if (!manifest) {
      this.logger.error('Rejected agent update: manifest fields are invalid.');
      return null;
    }
    return manifest;
  }

  async downloadVerified(manifest: ReleaseManifest): Promise<Buffer> {
    const res = await fetch(
      `${this.config.workerUrl}/agent/releases/package/${encodeURIComponent(manifest.file)}`,
      { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) },
    );
    if (!res.ok) {
      throw new Error(`Release package download failed (HTTP ${res.status}).`);
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length !== manifest.sizeBytes) {
      throw new Error(
        `Release package size mismatch (expected ${manifest.sizeBytes}, got ${bytes.length}).`,
      );
    }
    if (sha256Hex(bytes) !== manifest.sha256) {
      throw new Error('Release package checksum mismatch; the download was rejected.');
    }
    return bytes;
  }

  updateTargetPath(): string {
    const override = process.env.NKPS_AGENT_UPDATE_TARGET?.trim();
    if (override) return path.resolve(override);
    return path.resolve(process.argv[1] ?? path.join(process.cwd(), 'index.cjs'));
  }

  /** Swaps the verified bundle in place, keeping the previous bundle as `.prev`. */
  applyPackage(bytes: Buffer): void {
    const target = this.updateTargetPath();
    const backup = `${target}.prev`;
    const staged = `${target}.new`;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(staged, bytes, { mode: 0o755 });
    if (fs.existsSync(target)) {
      fs.copyFileSync(target, backup);
    }
    fs.renameSync(staged, target);
  }

  /** Restores the previous bundle (manual rollback or failed restart). */
  rollback(): boolean {
    const target = this.updateTargetPath();
    const backup = `${target}.prev`;
    if (!fs.existsSync(backup)) return false;
    const failed = `${target}.failed`;
    if (fs.existsSync(target)) fs.copyFileSync(target, failed);
    fs.copyFileSync(backup, target);
    return true;
  }

  async checkAndApply(): Promise<{ updated: boolean; version?: string }> {
    const manifest = await this.fetchLatest();
    if (!manifest) return { updated: false };
    if (compareVersions(manifest.version, this.currentVersion) <= 0) {
      this.logger.debug('Agent is already on the latest version.', {
        current: this.currentVersion,
        latest: manifest.version,
      });
      return { updated: false };
    }

    this.logger.info('Downloading signed agent update.', {
      current: this.currentVersion,
      latest: manifest.version,
    });
    const bytes = await this.downloadVerified(manifest);
    this.applyPackage(bytes);
    this.logger.info('Agent update staged; restarting into the new version.', {
      version: manifest.version,
    });
    return { updated: true, version: manifest.version };
  }
}

export function restartAfterUpdate(
  targetPath: string,
  argv: string[] = process.argv,
  logger?: Logger,
): void {
  if (process.env.NKPS_AGENT_SERVICE_MODE === '1') {
    // NSSM is configured to restart the process after a clean exit.
    logger?.info('Exiting for the Windows service manager to restart the updated agent.');
    process.exit(0);
  }
  logger?.info('Spawning updated agent process.');
  const child = spawn(process.execPath, [targetPath, ...argv.slice(2)], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, NKPS_AGENT_UPDATED_RESTART: '1' },
  });
  child.unref();
  process.exit(0);
}
