import { AwsClient } from 'aws4fetch';
import { clampSignedUrlTtl } from '@nkps/shared';

export interface Env {
  ALLOWED_ORIGINS: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  R2_ACCOUNT_ID: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
}

interface AuthorizeResponse {
  allowed: boolean;
  bucket?: string;
  r2_key?: string;
  mime?: string;
  storage_tier?: 'hot' | 'archive';
  ttl_seconds?: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function buildCorsHeaders(request: Request, env: Env): Record<string, string> {
  const allowed = (env.ALLOWED_ORIGINS ?? 'https://suite.nkps.in,http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const origin = request.headers.get('Origin');
  const allowOrigin = origin && allowed.includes(origin) ? origin : (allowed[0] ?? '*');
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function json(body: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      'Content-Type': 'application/json',
    },
  });
}

function objectUrl(env: Env, bucket: string, r2Key: string): string {
  const cleanKey = r2Key.replace(/^\/+/, '');
  return `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${bucket}/${cleanKey}`;
}

function createR2Client(env: Env): AwsClient {
  return new AwsClient({
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    service: 's3',
    region: 'auto',
  });
}

async function presignR2Url(
  env: Env,
  method: 'GET' | 'PUT',
  auth: Required<Pick<AuthorizeResponse, 'bucket' | 'r2_key'>> & AuthorizeResponse,
  headers: Record<string, string> = {},
  queryParams: Record<string, string> = {},
): Promise<{ url: string; expiresIn: number }> {
  const ttl = clampSignedUrlTtl(auth.ttl_seconds);
  const target = new URL(objectUrl(env, auth.bucket, auth.r2_key));
  target.searchParams.set('X-Amz-Expires', String(ttl));
  for (const [k, v] of Object.entries(queryParams)) {
    target.searchParams.set(k, v);
  }

  const client = createR2Client(env);
  const signed = await client.sign(
    new Request(target.toString(), { method, headers }),
    { aws: { signQuery: true } },
  );
  return { url: signed.url, expiresIn: ttl };
}

async function callCoreRpc(
  env: Env,
  fetchImpl: typeof fetch,
  token: string,
  fnName: string,
  args: Record<string, unknown>,
): Promise<Response> {
  const baseUrl = env.SUPABASE_URL.replace(/\/+$/, '');
  return fetchImpl(`${baseUrl}/rest/v1/rpc/${fnName}`, {
    method: 'POST',
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
      'Accept-Profile': 'core',
      'Content-Profile': 'core',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  });
}

export async function handleRequest(
  request: Request,
  env: Env,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const cors = buildCorsHeaders(request, env);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }

  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/health') {
    return json({ ok: true }, 200, cors);
  }

  const authHeader = request.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return json({ error: 'Please sign in first.' }, 401, cors);
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return json({ error: 'Please sign in first.' }, 401, cors);
  }

  let route: 'upload' | 'confirm' | 'download' | null = null;
  let fileId = '';

  if (request.method === 'POST' && url.pathname === '/upload-url') {
    route = 'upload';
  } else if (request.method === 'POST' && url.pathname === '/confirm-upload') {
    route = 'confirm';
  } else if (request.method === 'GET' && url.pathname.startsWith('/download-url/')) {
    route = 'download';
    fileId = decodeURIComponent(url.pathname.slice('/download-url/'.length));
  } else {
    return json({ error: 'Not found.' }, 404, cors);
  }

  if (route === 'upload' || route === 'confirm') {
    try {
      const body = (await request.json()) as { fileId?: unknown };
      fileId = typeof body.fileId === 'string' ? body.fileId : '';
    } catch {
      return json({ error: 'Send the file id as JSON.' }, 400, cors);
    }
  }

  if (!UUID_RE.test(fileId)) {
    return json({ error: 'That file id is not valid.' }, 400, cors);
  }

  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.R2_ACCOUNT_ID) {
    return json({ error: 'File service is not configured.' }, 500, cors);
  }

  const action = route === 'download' ? 'download' : 'upload';
  let authRes: Response;
  try {
    authRes = await callCoreRpc(env, fetchImpl, token, 'authorize_file', {
      p_file_id: fileId,
      p_action: action,
    });
  } catch {
    return json({ error: 'Could not verify file access. Try again.' }, 502, cors);
  }

  if (authRes.status === 401) {
    return json({ error: 'Please sign in again.' }, 401, cors);
  }

  if (!authRes.ok) {
    return json({ error: 'Could not verify file access.' }, 502, cors);
  }

  const auth = (await authRes.json()) as AuthorizeResponse;
  if (!auth.allowed || !auth.bucket || !auth.r2_key) {
    return json({ error: 'You are not allowed to access this file.' }, 403, cors);
  }

  const authorized = {
    ...auth,
    bucket: auth.bucket,
    r2_key: auth.r2_key,
  };

  if (route === 'download') {
    if (auth.storage_tier === 'archive') {
      return json(
        { error: 'This file is in the archive. Retrieval from archive is queued.' },
        409,
        cors,
      );
    }
    const { url: signedUrl, expiresIn } = await presignR2Url(
      env,
      'GET',
      authorized,
      {},
      auth.mime ? { 'response-content-type': auth.mime } : {},
    );
    return json({ url: signedUrl, expiresIn }, 200, cors);
  }

  if (route === 'upload') {
    const headers = { 'Content-Type': auth.mime ?? 'application/octet-stream' };
    const { url: signedUrl, expiresIn } = await presignR2Url(env, 'PUT', authorized, headers);
    return json({ url: signedUrl, method: 'PUT', headers, expiresIn }, 200, cors);
  }

  // confirm-upload: verify object in R2 via HEAD, then mark confirmed in Supabase
  const headReq = await createR2Client(env).sign(
    new Request(objectUrl(env, authorized.bucket, authorized.r2_key), { method: 'HEAD' }),
  );
  const headRes = await fetchImpl(headReq);
  if (headRes.status === 404) {
    return json({ error: 'The upload did not arrive in storage. Please try again.' }, 409, cors);
  }
  if (!headRes.ok) {
    return json({ error: 'Could not verify uploaded file in storage.' }, 502, cors);
  }

  const actualSize = Number(headRes.headers.get('Content-Length'));
  if (!Number.isFinite(actualSize) || actualSize <= 0) {
    return json({ error: 'Uploaded file size is invalid.' }, 422, cors);
  }

  const confirmRes = await callCoreRpc(env, fetchImpl, token, 'confirm_file_upload', {
    p_file_id: fileId,
    p_actual_size: actualSize,
  });

  if (confirmRes.status === 401) {
    return json({ error: 'Please sign in again.' }, 401, cors);
  }
  if (!confirmRes.ok) {
    return json({ error: 'Could not confirm file upload.' }, 422, cors);
  }

  return json({ ok: true, fileId, sizeBytes: actualSize }, 200, cors);
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
};
