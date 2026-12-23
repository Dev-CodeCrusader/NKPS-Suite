import os from 'node:os';
import path from 'node:path';
import { clearPairingCode } from './config.js';
import { deleteCredential, loadCredential, saveCredential } from './credentials.js';
import type { CredentialProtector } from './dpapi.js';
import { createWindowsDpapiProtector } from './dpapi.js';
import type { Logger } from './logger.js';
import { AGENT_VERSION } from './version.js';
import type {
  AgentConfig,
  RegisterInfo,
  RegisterResponse,
  StoredCredential,
  TokenResponse,
} from './types.js';

const AGENT_CAPABILITIES = ['print', 'printers.sync', 'ping'];
const REFRESH_MARGIN_MS = 60_000;
const HTTP_TIMEOUT_MS = 20_000;

export class AgentAuthError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly revoked = false,
  ) {
    super(message);
    this.name = 'AgentAuthError';
  }
}

export interface AuthSnapshot {
  agentId: string;
  branchId: string;
  agentName: string;
  authEpoch: number;
  expiresAt: number;
}

function registrationInfo(): RegisterInfo {
  return {
    hostname: os.hostname().slice(0, 120),
    version: AGENT_VERSION,
    platform: `${process.platform}-${process.arch}`.slice(0, 40),
    capabilities: AGENT_CAPABILITIES,
  };
}

export class AgentAuth {
  private credential: StoredCredential | null = null;
  private token: string | null = null;
  private tokenExpiresAt = 0;
  private authEpoch = 0;

  constructor(
    private readonly config: AgentConfig,
    private readonly configPath: string,
    private readonly logger: Logger,
    private readonly protector: CredentialProtector = createWindowsDpapiProtector(),
  ) {}

  private dataDir(): string {
    return this.config.dataDir ?? path.dirname(path.resolve(this.configPath));
  }

  /** Loads the DPAPI-encrypted credential, or registers once with the pairing code. */
  async ensureCredential(): Promise<StoredCredential> {
    if (this.credential) return this.credential;

    const dataDir = this.dataDir();
    const existing = await loadCredential(dataDir, this.protector);
    if (existing) {
      this.credential = existing;
      return existing;
    }

    if (!this.config.pairingCode) {
      throw new AgentAuthError(
        'This agent is not paired. Create a pairing code in the portal and install/configure the agent again.',
        401,
        true,
      );
    }

    const code = this.config.pairingCode.trim().toUpperCase();
    this.logger.info('Registering agent with one-time pairing code.', { hostname: os.hostname() });

    const res = await fetch(`${this.config.supabaseUrl}/functions/v1/agent-register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: this.config.supabaseAnonKey,
      },
      body: JSON.stringify({ pairingCode: code, ...registrationInfo(), freeDiskBytes: null }),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });

    const body = (await res.json().catch(() => null)) as
      | (RegisterResponse & { error?: string })
      | null;
    if (!res.ok || !body?.credential || !body.agentId || !body.branchId) {
      const message =
        body?.error ??
        (res.status === 401
          ? 'The pairing code is invalid or has expired. Create a new code in the portal.'
          : 'Could not register the agent with the portal.');
      throw new AgentAuthError(message, res.status, res.status === 401);
    }

    const credential: StoredCredential = {
      credential: body.credential,
      agentId: body.agentId,
      branchId: body.branchId,
      agentName: body.agentName ?? 'Agent',
    };

    await saveCredential(dataDir, credential, this.protector);
    clearPairingCode(this.configPath);
    this.config.pairingCode = undefined;
    this.credential = credential;
    this.logger.info('Agent registered and credential stored with Windows DPAPI.', {
      agentId: credential.agentId,
      branchId: credential.branchId,
      agentName: credential.agentName,
    });
    return credential;
  }

  /** Returns a cached short-lived agent JWT, refreshing it before expiry. */
  async getToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh && this.token && Date.now() < this.tokenExpiresAt - REFRESH_MARGIN_MS) {
      return this.token;
    }

    const credential = await this.ensureCredential();
    let res: Response;
    try {
      res = await fetch(`${this.config.supabaseUrl}/functions/v1/agent-auth`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: this.config.supabaseAnonKey,
          Authorization: `Bearer ${credential.credential}`,
        },
        body: JSON.stringify({ credential: credential.credential }),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
    } catch (err) {
      throw new AgentAuthError(
        `Could not reach the portal to refresh the agent token: ${
          err instanceof Error ? err.message : 'network error'
        }`,
        0,
      );
    }

    const body = (await res.json().catch(() => null)) as
      | (TokenResponse & { error?: string })
      | null;
    if (!res.ok || !body?.token || !body.expiresAt) {
      const message = body?.error ?? 'Agent authentication failed.';
      if (res.status === 401 || res.status === 403) {
        // A revoked/rotated credential can never recover without re-pairing.
        deleteCredential(this.dataDir());
        this.credential = null;
        this.token = null;
        this.tokenExpiresAt = 0;
        this.logger.warn('Agent credential was rejected; clearing local credential.', {
          status: res.status,
        });
        throw new AgentAuthError(message, res.status, true);
      }
      throw new AgentAuthError(message, res.status);
    }

    this.token = body.token;
    this.tokenExpiresAt = Date.parse(body.expiresAt);
    if (!Number.isFinite(this.tokenExpiresAt)) {
      this.tokenExpiresAt = Date.now() + (body.expiresIn ?? 900) * 1000;
    }
    this.authEpoch = body.authEpoch ?? 0;
    this.credential = {
      ...credential,
      agentId: body.agentId ?? credential.agentId,
      branchId: body.branchId ?? credential.branchId,
      agentName: body.agentName ?? credential.agentName,
    };

    return this.token;
  }

  invalidateToken(): void {
    this.token = null;
    this.tokenExpiresAt = 0;
  }

  async getSnapshot(): Promise<AuthSnapshot> {
    await this.getToken();
    const credential = this.credential!;
    return {
      agentId: credential.agentId,
      branchId: credential.branchId,
      agentName: credential.agentName,
      authEpoch: this.authEpoch,
      expiresAt: this.tokenExpiresAt,
    };
  }
}

export { AGENT_CAPABILITIES, registrationInfo };
