import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiError } from './api.js';
import type { AgentAuth } from './auth.js';
import type { AgentConfig } from './types.js';

const config: AgentConfig = {
  supabaseUrl: 'https://example.supabase.co',
  supabaseAnonKey: 'anon',
  workerUrl: 'https://files.example.workers.dev',
};

function fakeAuth(): AgentAuth & {
  getToken: ReturnType<typeof vi.fn>;
  invalidateToken: ReturnType<typeof vi.fn>;
} {
  return {
    getToken: vi.fn(async () => 'token-1'),
    invalidateToken: vi.fn(),
  } as unknown as AgentAuth & {
    getToken: ReturnType<typeof vi.fn>;
    invalidateToken: ReturnType<typeof vi.fn>;
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('agent API client', () => {
  it('calls PostgREST RPCs with the agent bearer token and schema headers', async () => {
    const auth = fakeAuth();
    const fetchMock = vi.fn(async () =>
      jsonResponse({ ok: true, echoed: [1, 2] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(config, auth);

    const result = await api.callRpc<{ ok: boolean }>('print', 'create_job', { p_x: 1 });
    expect(result).toEqual({ ok: true, echoed: [1, 2] });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://example.supabase.co/rest/v1/rpc/create_job');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token-1');
    expect((init.headers as Record<string, string>)['Content-Profile']).toBe('print');
    expect(init.body).toBe(JSON.stringify({ p_x: 1 }));
  });

  it('invalidates the token and retries once after a 401', async () => {
    const auth = fakeAuth();
    auth.getToken
      .mockResolvedValueOnce('stale-token')
      .mockResolvedValueOnce('fresh-token');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ message: 'JWT expired' }, 401))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(config, auth);

    await expect(api.callRpc('core', 'claim_agent_job', {})).resolves.toEqual({ ok: true });
    expect(auth.invalidateToken).toHaveBeenCalledTimes(1);
    expect(auth.getToken).toHaveBeenNthCalledWith(1, false);
    expect(auth.getToken).toHaveBeenNthCalledWith(2, true);
  });

  it('throws a structured ApiError on non-retryable failures', async () => {
    const auth = fakeAuth();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ message: 'Agent is not active', code: '28000' }, 403),
      ),
    );
    const api = new ApiClient(config, auth);

    await expect(api.callRpc('core', 'claim_agent_job', {})).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ApiError && err.status === 403 && err.code === '28000' && err.isRevoked,
    );
  });

  it('downloads signed file URLs through the worker with the agent token', async () => {
    const auth = fakeAuth();
    const fetchMock = vi.fn(async () =>
      jsonResponse({ url: 'https://r2.example/signed', expiresIn: 60 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(config, auth);

    await expect(api.getFileDownloadUrl('file-1')).resolves.toEqual({
      url: 'https://r2.example/signed',
      expiresIn: 60,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://files.example.workers.dev/download-url/file-1');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token-1');
  });
});
