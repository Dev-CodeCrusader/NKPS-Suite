-- ============================================================================
-- M00 Foundation: RLS & Security Verification Tests
-- Runs inside a transaction and rolls back cleanly.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_missing text;
  v_bbsr_id uuid;
  v_dasp_id uuid;
  v_role_admin uuid;
  v_role_chair uuid;
  v_role_teacher uuid;
  v_perm_sensitive uuid;

  v_uid_admin uuid := '11111111-1111-1111-1111-111111111111';
  v_uid_chair uuid := '22222222-2222-2222-2222-222222222222';
  v_uid_teacher_a uuid := '33333333-3333-3333-3333-333333333333';
  v_uid_teacher_ab uuid := '44444444-4444-4444-4444-444444444444';

  v_staff_admin uuid;
  v_staff_chair uuid;
  v_staff_teacher_a uuid;
  v_staff_teacher_ab uuid;

  v_file_b_private uuid := gen_random_uuid();
  v_file_a_sensitive uuid := gen_random_uuid();

  v_count integer;
  v_auth_res jsonb;
  v_blocked boolean;
BEGIN
  -- 1. Check every table in every app schema has RLS enabled
  SELECT string_agg(n.nspname || '.' || c.relname, ', ' ORDER BY n.nspname, c.relname)
  INTO v_missing
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname IN ('core', 'attendance', 'academics', 'exams', 'print', 'messaging', 'mail', 'letters')
    AND c.relkind IN ('r', 'p')
    AND NOT c.relrowsecurity;

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL: Tables without RLS: %', v_missing;
  END IF;

  -- Lookup seeded branches & roles
  SELECT id INTO v_bbsr_id FROM core.branches WHERE code = 'BBSR' AND deleted_at IS NULL;
  SELECT id INTO v_dasp_id FROM core.branches WHERE code = 'DASP' AND deleted_at IS NULL;
  ASSERT v_bbsr_id IS NOT NULL AND v_dasp_id IS NOT NULL, 'Seeded branches must exist';

  SELECT id INTO v_role_admin FROM core.roles WHERE key = 'super_admin';
  SELECT id INTO v_role_chair FROM core.roles WHERE key = 'chairman';
  SELECT id INTO v_role_teacher FROM core.roles WHERE key = 'teacher';
  SELECT id INTO v_perm_sensitive FROM core.permissions WHERE key = 'students.sensitive.view';

  -- Create temporary auth.users rows for RLS testing
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_uid_admin, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rls-admin@test.nkps.in', 'x', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now()),
    (v_uid_chair, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rls-chair@test.nkps.in', 'x', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now()),
    (v_uid_teacher_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rls-teacher-a@test.nkps.in', 'x', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now()),
    (v_uid_teacher_ab, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rls-teacher-ab@test.nkps.in', 'x', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now());

  INSERT INTO core.staff (user_id, full_name, email, must_change_password)
  VALUES (v_uid_admin, 'Test IT Admin', 'rls-admin@test.nkps.in', false)
  RETURNING id INTO v_staff_admin;

  INSERT INTO core.staff (user_id, full_name, email, must_change_password)
  VALUES (v_uid_chair, 'Test Chairman', 'rls-chair@test.nkps.in', false)
  RETURNING id INTO v_staff_chair;

  INSERT INTO core.staff (user_id, full_name, email, must_change_password)
  VALUES (v_uid_teacher_a, 'Test Teacher A', 'rls-teacher-a@test.nkps.in', false)
  RETURNING id INTO v_staff_teacher_a;

  INSERT INTO core.staff (user_id, full_name, email, must_change_password)
  VALUES (v_uid_teacher_ab, 'Test Teacher AB', 'rls-teacher-ab@test.nkps.in', false)
  RETURNING id INTO v_staff_teacher_ab;

  -- Assignments:
  -- Admin -> BBSR (super_admin sees all)
  INSERT INTO core.staff_branch_assignments (staff_id, branch_id, role_id, is_primary)
  VALUES
    (v_staff_admin, v_bbsr_id, v_role_admin, true),
    (v_staff_chair, v_bbsr_id, v_role_chair, true),
    (v_staff_teacher_a, v_bbsr_id, v_role_teacher, true),
    (v_staff_teacher_ab, v_bbsr_id, v_role_teacher, true),
    (v_staff_teacher_ab, v_dasp_id, v_role_teacher, false);

  -- Create test file rows in Branch B (private) and Branch A (sensitive)
  INSERT INTO core.files (id, r2_key, bucket, size_bytes, original_size_bytes, sha256, mime, owner_id, branch_id, upload_confirmed)
  VALUES
    (v_file_b_private, 'test/rls-branch-b.webp', 'nkps-private', 1024, 2048, repeat('a', 64), 'image/webp', v_staff_admin, v_dasp_id, true),
    (v_file_a_sensitive, 'test/rls-branch-a-sensitive.jpg', 'nkps-sensitive', 1024, 2048, repeat('b', 64), 'image/jpeg', v_staff_admin, v_bbsr_id, true);

  -- --------------------------------------------------------------------------
  -- Test as Teacher A (assigned ONLY to Branch A / BBSR)
  -- --------------------------------------------------------------------------
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_teacher_a, 'role', 'authenticated')::text, true);

  SELECT count(*) INTO v_count FROM core.branches;
  ASSERT v_count = 1, format('Teacher A must see exactly 1 branch, saw %s', v_count);

  SELECT count(*) INTO v_count FROM core.branches WHERE id = v_dasp_id;
  ASSERT v_count = 0, 'Teacher A must NOT read Branch B';

  SELECT count(*) INTO v_count FROM core.files WHERE id = v_file_b_private;
  ASSERT v_count = 0, 'Teacher A must NOT read Branch B files';

  -- Teacher A cannot write a file into Branch B
  v_blocked := false;
  BEGIN
    INSERT INTO core.files (r2_key, bucket, size_bytes, original_size_bytes, sha256, mime, owner_id, branch_id)
    VALUES ('test/unauthorized-b.webp', 'nkps-private', 100, 100, repeat('c', 64), 'image/webp', v_staff_teacher_a, v_dasp_id);
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  ASSERT v_blocked, 'Teacher A must NOT write to Branch B';

  -- Teacher A cannot upload into the sensitive bucket without students.sensitive.view
  v_blocked := false;
  BEGIN
    INSERT INTO core.files (r2_key, bucket, size_bytes, original_size_bytes, sha256, mime, owner_id, branch_id)
    VALUES ('test/unauthorized-sensitive.jpg', 'nkps-sensitive', 100, 100, repeat('d', 64), 'image/jpeg', v_staff_teacher_a, v_bbsr_id);
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  ASSERT v_blocked, 'Teacher A must NOT upload to the sensitive bucket without students.sensitive.view';

  -- Teacher A cannot authorize download of sensitive file without students.sensitive.view
  SELECT core.authorize_file(v_file_a_sensitive, 'download') INTO v_auth_res;
  ASSERT (v_auth_res ->> 'allowed')::boolean = false, 'Teacher A without students.sensitive.view must be denied sensitive download';

  -- --------------------------------------------------------------------------
  -- Test as Teacher AB (assigned to BOTH Branch A and Branch B)
  -- --------------------------------------------------------------------------
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_teacher_ab, 'role', 'authenticated')::text, true);

  SELECT count(*) INTO v_count FROM core.branches;
  ASSERT v_count = 2, format('Teacher AB must see 2 branches, saw %s', v_count);

  SELECT count(*) INTO v_count FROM core.files WHERE id = v_file_b_private;
  ASSERT v_count = 1, 'Teacher AB must read Branch B private file';

  -- --------------------------------------------------------------------------
  -- Test as Chairman (reads across all branches, cannot write branches)
  -- --------------------------------------------------------------------------
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_chair, 'role', 'authenticated')::text, true);

  SELECT count(*) INTO v_count FROM core.branches;
  ASSERT v_count = 2, format('Chairman must see 2 branches, saw %s', v_count);

  -- Chairman role permissions (read-focused) apply across all branches
  ASSERT core.has_permission('attendance.branch.read', v_dasp_id), 'Chairman read permission must apply to Branch B';
  ASSERT NOT core.has_permission('core.staff.write', v_dasp_id), 'Chairman must not gain write permissions';

  v_blocked := false;
  BEGIN
    INSERT INTO core.branches (name, code) VALUES ('Unauthorized Branch', 'UNAUTH');
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  ASSERT v_blocked, 'Chairman must NOT be able to create branches';

  -- --------------------------------------------------------------------------
  -- Test as IT Admin (super_admin sees all, writes all, accesses sensitive)
  -- --------------------------------------------------------------------------
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);

  SELECT count(*) INTO v_count FROM core.branches;
  ASSERT v_count = 2, format('IT Admin must see all branches, saw %s', v_count);

  SELECT core.authorize_file(v_file_a_sensitive, 'download') INTO v_auth_res;
  ASSERT (v_auth_res ->> 'allowed')::boolean = true, 'IT Admin must be allowed sensitive download';

  -- Test sensitive grant & expiry on Teacher A
  INSERT INTO core.user_permissions (staff_id, permission_id, branch_id, granted, granted_by, expires_at, reason)
  VALUES (v_staff_teacher_a, v_perm_sensitive, v_bbsr_id, true, v_staff_admin, now() + interval '1 day', 'RLS test grant');

  -- Test audit view RPC
  PERFORM core.log_view('core.files', v_file_a_sensitive, 'RLS audit test', v_bbsr_id);
  SELECT count(*) INTO v_count FROM core.audit_log WHERE action = 'VIEW' AND record_id = v_file_a_sensitive;
  ASSERT v_count >= 1, 'core.log_view must insert VIEW audit record';

  -- Verify Teacher A now sees sensitive file with active grant
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_teacher_a, 'role', 'authenticated')::text, true);
  SELECT core.authorize_file(v_file_a_sensitive, 'download') INTO v_auth_res;
  ASSERT (v_auth_res ->> 'allowed')::boolean = true, 'Teacher A with active grant must be allowed sensitive download';

  -- With the grant, Teacher A may now upload into the sensitive bucket in their branch
  INSERT INTO core.files (r2_key, bucket, size_bytes, original_size_bytes, sha256, mime, owner_id, branch_id)
  VALUES ('test/authorized-sensitive.jpg', 'nkps-sensitive', 100, 100, repeat('e', 64), 'image/jpeg', v_staff_teacher_a, v_bbsr_id);

  SELECT count(*) INTO v_count FROM core.files WHERE r2_key = 'test/authorized-sensitive.jpg';
  ASSERT v_count = 1, 'Teacher A with students.sensitive.view must be able to upload to the sensitive bucket';

  RESET ROLE;
  RAISE NOTICE 'ALL RLS TESTS PASSED';
END $$;

ROLLBACK;
