import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from '@supabase/supabase-js';

interface AssignmentInput {
  branchId: string;
  roleId: string;
  designation?: string | null;
  isPrimary?: boolean;
  activeFrom?: string;
  activeTo?: string | null;
}

interface CreateUserRequest {
  fullName: string;
  email: string;
  password: string;
  phone?: string | null;
  employeeCode?: string | null;
  assignments: AssignmentInput[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
    },
  });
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
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  if (!supabaseUrl || !serviceRoleKey || !anonKey) {
    return jsonResponse({ error: 'Server configuration is incomplete.' }, 500, origin);
  }

  const authHeader = req.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return jsonResponse({ error: 'Please sign in first.' }, 401, origin);
  }

  // Verify caller identity using their JWT
  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const {
    data: { user: caller },
    error: callerErr,
  } = await callerClient.auth.getUser();

  if (callerErr || !caller) {
    return jsonResponse({ error: 'Your session is invalid or expired.' }, 401, origin);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Verify caller is an active IT Admin (super_admin)
  const { data: callerStaff, error: staffLookupErr } = await adminClient
    .schema('core')
    .from('staff')
    .select('id, is_active')
    .eq('user_id', caller.id)
    .is('deleted_at', null)
    .maybeSingle();

  if (staffLookupErr || !callerStaff?.is_active) {
    return jsonResponse({ error: 'Only an active IT Admin can create users.' }, 403, origin);
  }

  const today = new Date().toISOString().slice(0, 10);
  const { data: callerAssignments, error: assignLookupErr } = await adminClient
    .schema('core')
    .from('staff_branch_assignments')
    .select('id, active_from, active_to, roles!inner(key)')
    .eq('staff_id', callerStaff.id)
    .is('deleted_at', null);

  if (assignLookupErr) {
    return jsonResponse({ error: 'Could not verify administrator permissions.' }, 500, origin);
  }

  const isItAdmin = (callerAssignments ?? []).some((row) => {
    const roleObj = Array.isArray(row.roles) ? row.roles[0] : row.roles;
    if (!roleObj || roleObj.key !== 'super_admin') return false;
    const fromOk = !row.active_from || row.active_from <= today;
    const toOk = !row.active_to || row.active_to >= today;
    return fromOk && toOk;
  });

  if (!isItAdmin) {
    return jsonResponse({ error: 'Only IT Admin can create staff accounts.' }, 403, origin);
  }

  let payload: CreateUserRequest;
  try {
    payload = (await req.json()) as CreateUserRequest;
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400, origin);
  }

  const fullName = payload.fullName?.trim();
  const email = payload.email?.trim().toLowerCase();
  const password = payload.password ?? '';
  const assignments = Array.isArray(payload.assignments) ? payload.assignments : [];

  if (!fullName || !email || !email.includes('@')) {
    return jsonResponse({ error: 'Full name and a valid email address are required.' }, 400, origin);
  }
  if (password.length < 8) {
    return jsonResponse({ error: 'Temporary password must be at least 8 characters.' }, 400, origin);
  }
  if (assignments.length === 0) {
    return jsonResponse({ error: 'Assign at least one branch and role.' }, 400, origin);
  }

  for (const a of assignments) {
    if (!UUID_RE.test(a.branchId) || !UUID_RE.test(a.roleId)) {
      return jsonResponse({ error: 'Invalid branch or role identifier.' }, 400, origin);
    }
  }

  // Create Supabase Auth user
  const { data: createdAuth, error: authCreateErr } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  });

  if (authCreateErr || !createdAuth.user) {
    return jsonResponse(
      { error: authCreateErr?.message ?? 'Could not create auth account.' },
      400,
      origin,
    );
  }

  const newUserId = createdAuth.user.id;

  try {
    const { data: staffRow, error: staffInsertErr } = await adminClient
      .schema('core')
      .from('staff')
      .insert({
        user_id: newUserId,
        full_name: fullName,
        email,
        phone: payload.phone?.trim() || null,
        employee_code: payload.employeeCode?.trim() || null,
        must_change_password: true,
        is_active: true,
        created_by: caller.id,
      })
      .select()
      .single();

    if (staffInsertErr || !staffRow) {
      throw new Error(staffInsertErr?.message ?? 'Failed to insert staff record.');
    }

    const assignmentRows = assignments.map((a, idx) => ({
      staff_id: staffRow.id,
      branch_id: a.branchId,
      role_id: a.roleId,
      designation: a.designation?.trim() || null,
      is_primary: a.isPrimary ?? idx === 0,
      active_from: a.activeFrom || today,
      active_to: a.activeTo || null,
      created_by: caller.id,
    }));

    const { data: insertedAssignments, error: assignInsertErr } = await adminClient
      .schema('core')
      .from('staff_branch_assignments')
      .insert(assignmentRows)
      .select();

    if (assignInsertErr) {
      throw new Error(assignInsertErr.message);
    }

    await adminClient
      .schema('core')
      .from('audit_log')
      .insert({
        actor_user_id: caller.id,
        actor_staff_id: callerStaff.id,
        branch_id: assignments[0]?.branchId ?? null,
        action: 'AUTH',
        schema_name: 'core',
        table_name: 'staff',
        record_id: staffRow.id,
        new_values: {
          email,
          full_name: fullName,
          assignment_count: assignmentRows.length,
        },
        reason: 'Created via admin-create-user',
        created_by: caller.id,
      });

    return jsonResponse(
      {
        staff: staffRow,
        assignments: insertedAssignments ?? [],
      },
      201,
      origin,
    );
  } catch (err) {
    // Roll back the staff row and auth user so no orphan account remains.
    // This is a cleanup of a failed creation, not a business-data delete.
    await adminClient.schema('core').from('staff').delete().eq('user_id', newUserId);
    await adminClient.auth.admin.deleteUser(newUserId);
    const message = err instanceof Error ? err.message : 'Failed to create staff member.';
    return jsonResponse({ error: message }, 400, origin);
  }
});
