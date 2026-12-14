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
});
