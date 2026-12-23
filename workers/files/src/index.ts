import { AwsClient } from 'aws4fetch';
import { clampSignedUrlTtl } from '@nkps/shared';

export interface Env {
  ALLOWED_ORIGINS: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  R2_ACCOUNT_ID: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
  AGENT_RELEASE_BUCKET?: string;
  AGENT_RELEASE_PREFIX?: string;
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

function releaseConfig(env: Env): { bucket: string; prefix: string } {
  const bucket = env.AGENT_RELEASE_BUCKET?.trim() || 'nkps-private';
  const prefix = (env.AGENT_RELEASE_PREFIX?.trim() || 'releases/agent').replace(/^\/+|\/+$/g, '');
  return { bucket, prefix };
}

async function fetchR2Object(
  env: Env,
  fetchImpl: typeof fetch,
  bucket: string,
  key: string,
): Promise<{ res: Response; url: string }> {
  const url = objectUrl(env, bucket, key);
  const signed = await createR2Client(env).sign(new Request(url, { method: 'GET' }));
  const res = await fetchImpl(signed);
  return { res, url };
}

async function handleLatestRelease(
  env: Env,
  fetchImpl: typeof fetch,
  cors: Record<string, string>,
): Promise<Response> {
  const { bucket, prefix } = releaseConfig(env);
  const [manifestRes, signatureRes] = await Promise.all([
    fetchR2Object(env, fetchImpl, bucket, `${prefix}/latest.json`),
    fetchR2Object(env, fetchImpl, bucket, `${prefix}/latest.json.sig`),
  ]);
  if (manifestRes.res.status === 404 || signatureRes.res.status === 404) {
    return json({ error: 'No agent release has been published.' }, 404, cors);
  }
  if (!manifestRes.res.ok || !signatureRes.res.ok) {
    return json({ error: 'Could not read the agent release manifest.' }, 502, cors);
  }
  const manifest = await manifestRes.res.text();
  const signature = (await signatureRes.res.text()).trim();
  return new Response(JSON.stringify({ manifest, signature }), {
    status: 200,
    headers: {
      ...cors,
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}

async function handleReleasePackage(
  env: Env,
  fetchImpl: typeof fetch,
  filename: string,
  cors: Record<string, string>,
): Promise<Response> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,160}$/.test(filename) || filename.includes('..')) {
    return json({ error: 'Invalid release package name.' }, 400, cors);
  }
  const { bucket, prefix } = releaseConfig(env);
  const { res } = await fetchR2Object(env, fetchImpl, bucket, `${prefix}/${filename}`);
  if (res.status === 404) {
    return json({ error: 'Release package not found.' }, 404, cors);
  }
  if (!res.ok) {
    return json({ error: 'Could not read the release package.' }, 502, cors);
  }
  const headers: Record<string, string> = { ...cors };
  const contentType = res.headers.get('Content-Type');
  const contentLength = res.headers.get('Content-Length');
  if (contentType) headers['Content-Type'] = contentType;
  else headers['Content-Type'] = 'application/zip';
  if (contentLength) headers['Content-Length'] = contentLength;
  return new Response(res.body, { status: 200, headers });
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

  // Public signed agent release channel. Integrity is enforced by the
  // Ed25519 manifest signature and package SHA-256 verified by each agent.
  if (request.method === 'GET' && url.pathname === '/agent/releases/latest') {
    try {
      return await handleLatestRelease(env, fetchImpl, cors);
    } catch {
      return json({ error: 'Could not reach agent release storage.' }, 502, cors);
    }
  }
  if (request.method === 'GET' && url.pathname.startsWith('/agent/releases/package/')) {
    const filename = decodeURIComponent(url.pathname.slice('/agent/releases/package/'.length));
    try {
      return await handleReleasePackage(env, fetchImpl, filename, cors);
    } catch {
      return json({ error: 'Could not reach agent release storage.' }, 502, cors);
    }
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
