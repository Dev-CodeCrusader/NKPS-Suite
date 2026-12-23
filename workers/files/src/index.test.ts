import { describe, expect, it, vi } from 'vitest';
import { handleRequest, type Env } from './index.js';

const TEST_ENV: Env = {
  ALLOWED_ORIGINS: 'https://suite.nkps.in,http://localhost:5173',
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  R2_ACCOUNT_ID: 'account123',
  R2_ACCESS_KEY_ID: 'access123',
  R2_SECRET_ACCESS_KEY: 'secret123',
};

const FILE_ID = '11111111-1111-4111-8111-111111111111';

describe('nkps-files worker', () => {
  it('rejects missing bearer token with 401', async () => {
    const res = await handleRequest(
      new Request(`https://worker.test/download-url/${FILE_ID}`),
      TEST_ENV,
    );
    expect(res.status).toBe(401);
  });

  it('rejects unauthorized user with 403 when authorize_file denies access', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ allowed: false }), { status: 200 }),
    );
    const res = await handleRequest(
      new Request(`https://worker.test/download-url/${FILE_ID}`, {
        headers: { Authorization: 'Bearer jwt-token', Origin: 'https://suite.nkps.in' },
      }),
      TEST_ENV,
      fetchMock as unknown as typeof fetch,
    );
    expect(res.status).toBe(403);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://suite.nkps.in');
  });

  it('returns presigned R2 download URL with clamped TTL (60-120s)', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          allowed: true,
          bucket: 'nkps-private',
          r2_key: 'core/branch/test.webp',
          mime: 'image/webp',
          storage_tier: 'hot',
          ttl_seconds: 90,
        }),
        { status: 200 },
      ),
    );
    const res = await handleRequest(
      new Request(`https://worker.test/download-url/${FILE_ID}`, {
        headers: { Authorization: 'Bearer jwt-token' },
      }),
      TEST_ENV,
      fetchMock as unknown as typeof fetch,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { url: string; expiresIn: number };
    expect(data.expiresIn).toBe(90);
    expect(data.url).toContain('https://account123.r2.cloudflarestorage.com/nkps-private/core/branch/test.webp');
    expect(data.url).toContain('X-Amz-Expires=90');
    expect(data.url).toContain('X-Amz-Signature=');
  });

  it('returns presigned R2 upload URL on POST /upload-url', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          allowed: true,
          bucket: 'nkps-private',
          r2_key: 'core/branch/photo.webp',
          mime: 'image/webp',
          ttl_seconds: 300, // should clamp to 120
        }),
        { status: 200 },
      ),
    );
    const res = await handleRequest(
      new Request('https://worker.test/upload-url', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer jwt-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fileId: FILE_ID }),
      }),
      TEST_ENV,
      fetchMock as unknown as typeof fetch,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { url: string; method: string; expiresIn: number };
    expect(data.method).toBe('PUT');
    expect(data.expiresIn).toBe(120);
    expect(data.url).toContain('X-Amz-Expires=120');
  });

  it('serves the signed agent release manifest and signature without auth', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/latest.json.sig')) {
        return new Response('c2lnbmF0dXJl', { status: 200 });
      }
      return new Response('{"version":"0.2.0"}', { status: 200 });
    });
    const res = await handleRequest(
      new Request('https://worker.test/agent/releases/latest'),
      TEST_ENV,
      fetchMock as unknown as typeof fetch,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const data = (await res.json()) as { manifest: string; signature: string };
    expect(data.manifest).toBe('{"version":"0.2.0"}');
    expect(data.signature).toBe('c2lnbmF0dXJl');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstUrl = String((fetchMock.mock.calls[0]?.[0] as Request).url);
    expect(firstUrl).toContain('/nkps-private/releases/agent/latest.json');
  });

  it('returns 404 when no agent release has been published', async () => {
    const fetchMock = vi.fn(async () => new Response('missing', { status: 404 }));
    const res = await handleRequest(
      new Request('https://worker.test/agent/releases/latest'),
      TEST_ENV,
      fetchMock as unknown as typeof fetch,
    );
    expect(res.status).toBe(404);
    const data = (await res.json()) as { error: string };
    expect(data.error).toMatch(/No agent release/i);
  });

  it('serves an agent release package with exact bytes', async () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5]);
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(payload, { status: 200 }));
    const res = await handleRequest(
      new Request('https://worker.test/agent/releases/package/nkps-agent-0.2.0.cjs'),
      TEST_ENV,
      fetchMock as unknown as typeof fetch,
    );
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(payload);
    const calledUrl = String((fetchMock.mock.calls[0]?.[0] as Request).url);
    expect(calledUrl).toContain('/nkps-private/releases/agent/nkps-agent-0.2.0.cjs');
  });

  it('rejects invalid release package names and missing packages', async () => {
    const fetchMock = vi.fn(async () => new Response('missing', { status: 404 }));
    const bad = await handleRequest(
      new Request('https://worker.test/agent/releases/package/%2e%2e%2fsecret.cjs'),
      TEST_ENV,
      fetchMock as unknown as typeof fetch,
    );
    expect(bad.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();

    const missing = await handleRequest(
      new Request('https://worker.test/agent/releases/package/nkps-agent-9.9.9.cjs'),
      TEST_ENV,
      fetchMock as unknown as typeof fetch,
    );
    expect(missing.status).toBe(404);

    const failing = vi.fn(async () => new Response('nope', { status: 500 }));
    const upstream = await handleRequest(
      new Request('https://worker.test/agent/releases/package/nkps-agent-0.2.0.cjs'),
      TEST_ENV,
      failing as unknown as typeof fetch,
    );
    expect(upstream.status).toBe(502);
  });
});
