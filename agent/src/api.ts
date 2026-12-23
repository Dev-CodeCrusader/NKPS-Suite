import type { AgentAuth } from './auth.js';
import type { AgentConfig } from './types.js';

const HTTP_TIMEOUT_MS = 30_000;

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  get isRevoked(): boolean {
    return this.code === '28000' || /revoked|not active/i.test(this.message);
  }

  get isAuthError(): boolean {
    return this.status === 401 || this.isRevoked;
  }
}

interface PostgrestErrorBody {
  message?: string;
  code?: string;
  details?: string;
  hint?: string;
  error?: string;
}

export class ApiClient {
  constructor(
    private readonly config: AgentConfig,
    private readonly auth: AgentAuth,
  ) {}

  async callRpc<T>(
    schema: 'core' | 'print',
    fn: string,
    args: Record<string, unknown>,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await this.auth.getToken(attempt > 0);
      let res: Response;
      try {
        res = await fetch(`${this.config.supabaseUrl}/rest/v1/rpc/${fn}`, {
          method: 'POST',
          headers: {
            apikey: this.config.supabaseAnonKey,
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'Accept-Profile': schema,
            'Content-Profile': schema,
          },
          body: JSON.stringify(args),
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        });
      } catch (err) {
        lastError = new ApiError(
          `Could not reach the portal: ${err instanceof Error ? err.message : 'network error'}`,
          0,
        );
        continue;
      }

      if (res.ok) {
        const text = await res.text();
        if (!text.trim()) return null as T;
        return JSON.parse(text) as T;
      }

      const body = (await res.json().catch(() => null)) as PostgrestErrorBody | null;
      const message =
        body?.message ?? body?.error ?? `Portal request failed (HTTP ${res.status}).`;
      const error = new ApiError(message, res.status, body?.code ?? null);

      if (res.status === 401 && attempt === 0) {
        this.auth.invalidateToken();
        lastError = error;
        continue;
      }
      throw error;
    }
    throw lastError instanceof Error ? lastError : new ApiError('Portal request failed.', 0);
  }

  async getFileDownloadUrl(fileId: string): Promise<{ url: string; expiresIn: number }> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await this.auth.getToken(attempt > 0);
      let res: Response;
      try {
        res = await fetch(
          `${this.config.workerUrl}/download-url/${encodeURIComponent(fileId)}`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/json',
            },
            signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
          },
        );
      } catch (err) {
        throw new ApiError(
          `Could not reach the file service: ${err instanceof Error ? err.message : 'network error'}`,
          0,
        );
      }

      const body = (await res.json().catch(() => null)) as
        | { url?: string; expiresIn?: number; error?: string }
        | null;

      if (res.ok && body?.url) {
        return { url: body.url, expiresIn: body.expiresIn ?? 90 };
      }

      const error = new ApiError(
        body?.error ?? `File service request failed (HTTP ${res.status}).`,
        res.status,
      );
      if (res.status === 401 && attempt === 0) {
        this.auth.invalidateToken();
        lastError = error;
        continue;
      }
      throw error;
    }
    throw lastError instanceof Error ? lastError : new ApiError('File download failed.', 0);
  }
}
