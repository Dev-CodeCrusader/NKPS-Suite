import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from '@supabase/supabase-js';

interface RegisterRequest {
  pairingCode?: string;
  hostname?: string;
  version?: string;
  platform?: string;
  capabilities?: unknown;
  freeDiskBytes?: number;
}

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

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function randomCredential(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function cleanCapabilities(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().slice(0, 64))
    .filter(Boolean)
    .slice(0, 50);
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
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: 'Server configuration is incomplete.' }, 500, origin);
  }

  let payload: RegisterRequest;
  try {
    payload = (await req.json()) as RegisterRequest;
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400, origin);
  }

  const normalizedCode = String(payload.pairingCode ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (normalizedCode.length < 8 || normalizedCode.length > 32) {
    return jsonResponse({ error: 'Pairing code is invalid or expired.' }, 401, origin);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const codeHash = await sha256Hex(normalizedCode);
  const { data: credRow, error: credErr } = await adminClient
    .schema('core')
    .from('agent_credentials')
    .select(
      'agent_id, pairing_expires_at, credential_hash, deleted_at, agents!inner(id, branch_id, name, kind, is_active, revoked_at, deleted_at)',
    )
    .eq('pairing_code_hash', codeHash)
    .maybeSingle();

  if (credErr) {
    return jsonResponse({ error: 'Could not verify pairing code.' }, 500, origin);
  }
  if (!credRow || credRow.deleted_at || !credRow.pairing_expires_at) {
    return jsonResponse({ error: 'Pairing code is invalid or expired.' }, 401, origin);
  }
  if (new Date(credRow.pairing_expires_at).getTime() <= Date.now()) {
    return jsonResponse({ error: 'Pairing code is invalid or expired.' }, 401, origin);
  }

  const agentRaw = Array.isArray(credRow.agents) ? credRow.agents[0] : credRow.agents;
  const agent = agentRaw as
    | {
        id: string;
        branch_id: string;
        name: string;
        kind: string;
        is_active: boolean;
        revoked_at: string | null;
        deleted_at: string | null;
      }
    | null;
  if (!agent || !agent.is_active || agent.revoked_at || agent.deleted_at || agent.id !== credRow.agent_id) {
    return jsonResponse({ error: 'Pairing code is invalid or expired.' }, 401, origin);
  }

  const credential = randomCredential();
  const credentialHash = await sha256Hex(credential);
  const nowIso = new Date().toISOString();
  const hostname = String(payload.hostname ?? '').trim().slice(0, 120) || null;
  const version = String(payload.version ?? '').trim().slice(0, 40) || null;
  const platform = String(payload.platform ?? '').trim().slice(0, 40) || null;
  const capabilities = cleanCapabilities(payload.capabilities);
  const freeDiskBytes =
    typeof payload.freeDiskBytes === 'number' &&
    Number.isFinite(payload.freeDiskBytes) &&
    payload.freeDiskBytes >= 0
      ? Math.floor(payload.freeDiskBytes)
      : null;

  // One-time consume: only succeeds if the pairing hash is still present.
  const { data: updatedCred, error: consumeErr } = await adminClient
    .schema('core')
    .from('agent_credentials')
    .update({
      pairing_code_hash: null,
      pairing_expires_at: null,
      credential_hash: credentialHash,
      credential_rotated_at: nowIso,
      last_auth_at: nowIso,
    })
    .eq('agent_id', agent.id)
    .eq('pairing_code_hash', codeHash)
    .is('deleted_at', null)
    .select('agent_id');

  if (consumeErr) {
    return jsonResponse({ error: 'Could not register agent.' }, 500, origin);
  }
  if (!updatedCred || updatedCred.length === 0) {
    return jsonResponse({ error: 'Pairing code is invalid or expired.' }, 401, origin);
  }

  const { error: agentErr } = await adminClient
    .schema('core')
    .from('agents')
    .update({
      hostname,
      version,
      platform,
      capabilities,
      free_disk_bytes: freeDiskBytes,
      registered_at: nowIso,
      last_heartbeat_at: nowIso,
    })
    .eq('id', agent.id)
    .is('deleted_at', null);

  if (agentErr) {
    return jsonResponse({ error: 'Could not register agent.' }, 500, origin);
  }

  await adminClient
    .schema('core')
    .from('audit_log')
    .insert({
      actor_user_id: null,
      actor_staff_id: null,
      branch_id: agent.branch_id,
      action: 'AUTH',
      schema_name: 'core',
      table_name: 'agents',
      record_id: agent.id,
      new_values: { hostname, version, platform, capabilities },
      reason: 'Agent registered with one-time pairing code',
    });

  return jsonResponse(
    {
      agentId: agent.id,
      branchId: agent.branch_id,
      agentName: agent.name,
      credential,
      issuedAt: nowIso,
    },
    200,
    origin,
  );
});
