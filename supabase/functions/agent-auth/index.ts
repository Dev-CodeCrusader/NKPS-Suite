import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from '@supabase/supabase-js';

const TOKEN_TTL_SECONDS = 900;

function corsHeaders(origin: string | null): Record<string, string> {
  const allowed = (Deno.env.get('ALLOWED_ORIGINS') ?? 'https://suite.nkps.in,http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const allowOrigin = origin && allowed.includes(origin) ? origin : allowed[0] ?? 'https://suite.nkps.in';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

function jsonResponse(body: unknown, status: number, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(origin),
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function signJwt(payload: Record<string, unknown>, secret: string): Promise<string> {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(JSON.stringify(payload));
  const data = `${header}.${body}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return `${data}.${base64UrlEncode(new Uint8Array(signature))}`;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('Origin');

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405, origin);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const jwtSecret = Deno.env.get('AGENT_JWT_SECRET') ?? Deno.env.get('SUPABASE_JWT_SECRET');
  if (!supabaseUrl || !serviceRoleKey || !jwtSecret) {
    return jsonResponse({ error: 'Server configuration is incomplete.' }, 500, origin);
  }

  let bodyCredential = '';
  try {
    const body = (await req.json().catch(() => null)) as { credential?: unknown } | null;
    if (typeof body?.credential === 'string') bodyCredential = body.credential;
  } catch {
    // Authorization header may still carry the credential.
  }

  const authHeader = req.headers.get('Authorization');
  const headerCredential =
    authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
  const credential = headerCredential || bodyCredential;
  if (!credential || credential.length < 32 || credential.length > 256) {
    return jsonResponse({ error: 'Agent credential is invalid.' }, 401, origin);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const credentialHash = await sha256Hex(credential);
  const { data: credRow, error: credErr } = await adminClient
    .schema('core')
    .from('agent_credentials')
    .select(
      'agent_id, agents!inner(id, branch_id, name, is_active, revoked_at, auth_epoch, deleted_at)',
    )
    .eq('credential_hash', credentialHash)
    .is('deleted_at', null)
    .maybeSingle();

  if (credErr) {
    return jsonResponse({ error: 'Could not verify agent credential.' }, 500, origin);
  }
  if (!credRow) {
    return jsonResponse({ error: 'Agent credential is invalid.' }, 401, origin);
  }

  const agentRaw = Array.isArray(credRow.agents) ? credRow.agents[0] : credRow.agents;
  const agent = agentRaw as
    | {
        id: string;
        branch_id: string;
        name: string;
        is_active: boolean;
        revoked_at: string | null;
        auth_epoch: number;
        deleted_at: string | null;
      }
    | null;
  if (!agent || agent.id !== credRow.agent_id || !agent.is_active || agent.revoked_at || agent.deleted_at) {
    return jsonResponse({ error: 'Agent credential is invalid or revoked.' }, 401, origin);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expiresAtSec = nowSec + TOKEN_TTL_SECONDS;
  const token = await signJwt(
    {
      sub: agent.id,
      role: 'agent',
      aud: 'authenticated',
      branch_id: agent.branch_id,
      agent_id: agent.id,
      auth_epoch: agent.auth_epoch,
      iat: nowSec,
      exp: expiresAtSec,
    },
    jwtSecret,
  );

  const nowIso = new Date().toISOString();
  await adminClient
    .schema('core')
    .from('agent_credentials')
    .update({ last_auth_at: nowIso })
    .eq('agent_id', agent.id);

  return jsonResponse(
    {
      token,
      expiresIn: TOKEN_TTL_SECONDS,
      expiresAt: new Date(expiresAtSec * 1000).toISOString(),
      agentId: agent.id,
      branchId: agent.branch_id,
      agentName: agent.name,
      authEpoch: agent.auth_epoch,
    },
    200,
    origin,
  );
});
