#!/usr/bin/env node
/**
 * Seeds the first IT Admin (super_admin) user from environment variables.
 * Idempotent: if the user already exists in Auth or core.staff, ensures
 * they are linked and assigned the `super_admin` role in BBSR (and DASP).
 *
 * Required env vars:
 *   SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY
 *   SEED_ADMIN_EMAIL
 *   SEED_ADMIN_PASSWORD
 * Optional env vars:
 *   SEED_ADMIN_NAME (default: "IT Admin")
 *   SEED_ADMIN_PHONE
 */
import process from 'node:process';

function requireEnv(name) {
  const val = process.env[name]?.trim();
  if (!val) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return val;
}

async function supabaseFetch(url, serviceKey, path, options = {}) {
  const res = await fetch(`${url}${path}`, {
    ...options,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      ...(options.headers ?? {}),
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`Supabase ${path} failed (${res.status}): ${JSON.stringify(json)}`);
  }
  return json;
}

async function main() {
  const url = requireEnv('SUPABASE_URL').replace(/\/+$/, '');
  const serviceKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY');
  const email = requireEnv('SEED_ADMIN_EMAIL').toLowerCase();
  const password = requireEnv('SEED_ADMIN_PASSWORD');
  const fullName = process.env.SEED_ADMIN_NAME?.trim() || 'IT Admin';
  const phone = process.env.SEED_ADMIN_PHONE?.trim() || null;

  // 1. Find or create auth user
  const listRes = await supabaseFetch(
    url,
    serviceKey,
    `/auth/v1/admin/users?page=1&per_page=100`,
  );
  let authUser = (listRes.users ?? []).find((u) => u.email?.toLowerCase() === email);

  if (!authUser) {
    authUser = await supabaseFetch(url, serviceKey, `/auth/v1/admin/users`, {
      method: 'POST',
      body: JSON.stringify({
        email,
        password,
        email_confirm: true,
        app_metadata: { seeded: true },
        user_metadata: { full_name: fullName },
      }),
    });
    console.log(`Created Auth user: ${email} (${authUser.id})`);
  } else {
    console.log(`Auth user already exists: ${email} (${authUser.id})`);
  }

  // 2. Lookup branches and super_admin role
  const branches = await supabaseFetch(
    url,
    serviceKey,
    `/rest/v1/branches?select=id,code&deleted_at=is.null`,
    { headers: { 'Accept-Profile': 'core' } },
  );
  const roles = await supabaseFetch(
    url,
    serviceKey,
    `/rest/v1/roles?select=id,key&key=eq.super_admin&deleted_at=is.null`,
    { headers: { 'Accept-Profile': 'core' } },
  );
  const superAdminRole = roles[0];
  if (!superAdminRole) throw new Error('super_admin role not found. Run migrations first.');
  if (!branches.length) throw new Error('No branches found. Run seed migration first.');

  // 3. Upsert core.staff
  const existingStaff = await supabaseFetch(
    url,
    serviceKey,
    `/rest/v1/staff?select=id,user_id&email=ilike.${encodeURIComponent(email)}&deleted_at=is.null`,
    { headers: { 'Accept-Profile': 'core' } },
  );

  let staffId = existingStaff[0]?.id;
  if (!staffId) {
    const inserted = await supabaseFetch(url, serviceKey, `/rest/v1/staff`, {
      method: 'POST',
      headers: {
        'Accept-Profile': 'core',
        'Content-Profile': 'core',
        Prefer: 'return=representation',
      },
      body: JSON.stringify({
        user_id: authUser.id,
        full_name: fullName,
        email,
        phone,
        employee_code: 'NKPS-IT-001',
        must_change_password: true,
        is_active: true,
      }),
    });
    staffId = inserted[0].id;
    console.log(`Created core.staff row (${staffId})`);
  } else if (existingStaff[0].user_id !== authUser.id) {
    await supabaseFetch(
      url,
      serviceKey,
      `/rest/v1/staff?id=eq.${staffId}`,
      {
        method: 'PATCH',
        headers: { 'Accept-Profile': 'core', 'Content-Profile': 'core' },
        body: JSON.stringify({ user_id: authUser.id }),
      },
    );
    console.log(`Linked existing core.staff row (${staffId}) to Auth user`);
  }

  // 4. Ensure super_admin assignment exists
  const existingAssignments = await supabaseFetch(
    url,
    serviceKey,
    `/rest/v1/staff_branch_assignments?select=id,branch_id,role_id&staff_id=eq.${staffId}&deleted_at=is.null`,
    { headers: { 'Accept-Profile': 'core' } },
  );

  const primaryBranch = branches.find((b) => b.code === 'BBSR') ?? branches[0];
  const hasSuperAdminAssignment = existingAssignments.some(
    (a) => a.role_id === superAdminRole.id,
  );

  if (!hasSuperAdminAssignment) {
    const primaryAssignment = existingAssignments.find(
      (a) => a.branch_id === primaryBranch.id,
    );

    if (primaryAssignment) {
      await supabaseFetch(
        url,
        serviceKey,
        `/rest/v1/staff_branch_assignments?id=eq.${primaryAssignment.id}`,
        {
          method: 'PATCH',
          headers: { 'Accept-Profile': 'core', 'Content-Profile': 'core' },
          body: JSON.stringify({
            role_id: superAdminRole.id,
            designation: 'IT Admin',
            is_primary: true,
          }),
        },
      );
      console.log(`Promoted existing assignment to super_admin (IT Admin) on branch ${primaryBranch.code}`);
    } else {
      await supabaseFetch(url, serviceKey, `/rest/v1/staff_branch_assignments`, {
        method: 'POST',
        headers: {
          'Accept-Profile': 'core',
          'Content-Profile': 'core',
          Prefer: 'return=representation',
        },
        body: JSON.stringify({
          staff_id: staffId,
          branch_id: primaryBranch.id,
          role_id: superAdminRole.id,
          designation: 'IT Admin',
          is_primary: true,
        }),
      });
      console.log(`Assigned super_admin (IT Admin) on branch ${primaryBranch.code}`);
    }
  } else {
    console.log(`Staff already has ${existingAssignments.length} branch assignment(s), including super_admin.`);
  }

  console.log('Seed complete.');
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
