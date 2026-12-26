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

-- ============================================================================
-- M01/M02: Agents, agent jobs, print printers/jobs, colour permission,
-- approval/daily limits, agent RPC/RLS isolation and revocation.
-- ============================================================================
DO $$
DECLARE
  v_bbsr_id uuid;
  v_dasp_id uuid;
  v_role_admin uuid;
  v_role_teacher uuid;
  v_role_caretaker uuid;
  v_role_principal uuid;
  v_perm_colour uuid;

  v_uid_admin uuid := '55555555-5555-4555-8555-555555555555';
  v_uid_teacher uuid := '66666666-6666-4666-8666-666666666666';
  v_uid_caretaker uuid := '77777777-7777-4777-8777-777777777777';
  v_uid_principal uuid := '88888888-8888-4888-8888-888888888888';

  v_staff_admin uuid;
  v_staff_teacher uuid;
  v_staff_caretaker uuid;
  v_staff_principal uuid;

  v_file_teacher uuid := gen_random_uuid();
  v_file_caretaker uuid := gen_random_uuid();
  v_file_branch_b uuid := gen_random_uuid();

  v_pair jsonb;
  v_agent_a uuid;
  v_agent_b uuid;
  v_printer_a uuid;
  v_printer_b uuid;
  v_sync jsonb;
  v_print jsonb;
  v_print_b jsonb;
  v_teacher_job_id uuid;
  v_print_b_id uuid;
  v_job jsonb;
  v_agent_job_id uuid;
  v_claimed_file uuid;
  v_other_file uuid;
  v_auth jsonb;
  v_count integer;
  v_blocked boolean;
BEGIN
  SELECT id INTO v_bbsr_id FROM core.branches WHERE code = 'BBSR' AND deleted_at IS NULL;
  SELECT id INTO v_dasp_id FROM core.branches WHERE code = 'DASP' AND deleted_at IS NULL;
  ASSERT v_bbsr_id IS NOT NULL AND v_dasp_id IS NOT NULL, 'Seeded branches must exist';

  SELECT id INTO v_role_admin FROM core.roles WHERE key = 'super_admin' AND deleted_at IS NULL;
  SELECT id INTO v_role_teacher FROM core.roles WHERE key = 'teacher' AND deleted_at IS NULL;
  SELECT id INTO v_role_caretaker FROM core.roles WHERE key = 'caretaker' AND deleted_at IS NULL;
  SELECT id INTO v_role_principal FROM core.roles WHERE key = 'principal' AND deleted_at IS NULL;
  SELECT id INTO v_perm_colour FROM core.permissions WHERE key = 'print.colour.use' AND deleted_at IS NULL;
  ASSERT v_role_principal IS NOT NULL AND v_perm_colour IS NOT NULL, 'Principal role and print.colour.use permission must be seeded';

  -- Branch-scoped print limits for this transaction only (rolled back).
  UPDATE core.settings SET value = '10'::jsonb
  WHERE key = 'print_approval_page_threshold' AND branch_id IS NULL AND deleted_at IS NULL;
  UPDATE core.settings SET value = '15'::jsonb
  WHERE key = 'print_daily_page_limit' AND branch_id IS NULL AND deleted_at IS NULL;

  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_uid_admin, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rls-m01-admin@test.nkps.in', 'x', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now()),
    (v_uid_teacher, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rls-m01-teacher@test.nkps.in', 'x', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now()),
    (v_uid_caretaker, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rls-m01-caretaker@test.nkps.in', 'x', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now()),
    (v_uid_principal, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rls-m01-principal@test.nkps.in', 'x', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now());

  INSERT INTO core.staff (user_id, full_name, email, must_change_password)
  VALUES (v_uid_admin, 'M01 IT Admin', 'rls-m01-admin@test.nkps.in', false)
  RETURNING id INTO v_staff_admin;
  INSERT INTO core.staff (user_id, full_name, email, must_change_password)
  VALUES (v_uid_teacher, 'M01 Teacher', 'rls-m01-teacher@test.nkps.in', false)
  RETURNING id INTO v_staff_teacher;
  INSERT INTO core.staff (user_id, full_name, email, must_change_password)
  VALUES (v_uid_caretaker, 'M01 Caretaker', 'rls-m01-caretaker@test.nkps.in', false)
  RETURNING id INTO v_staff_caretaker;
  INSERT INTO core.staff (user_id, full_name, email, must_change_password)
  VALUES (v_uid_principal, 'M01 Principal', 'rls-m01-principal@test.nkps.in', false)
  RETURNING id INTO v_staff_principal;

  INSERT INTO core.staff_branch_assignments (staff_id, branch_id, role_id, is_primary)
  VALUES
    (v_staff_admin, v_bbsr_id, v_role_admin, true),
    (v_staff_teacher, v_bbsr_id, v_role_teacher, true),
    (v_staff_caretaker, v_bbsr_id, v_role_caretaker, true),
    (v_staff_principal, v_bbsr_id, v_role_principal, true);

  INSERT INTO core.files (id, r2_key, bucket, size_bytes, original_size_bytes, sha256, mime, original_filename, owner_id, branch_id, upload_confirmed)
  VALUES
    (v_file_teacher, 'test/rls-m01-teacher.pdf', 'nkps-private', 1024, 1024, repeat('1', 64), 'application/pdf', 'teacher-test.pdf', v_staff_teacher, v_bbsr_id, true),
    (v_file_caretaker, 'test/rls-m01-caretaker.pdf', 'nkps-private', 1024, 1024, repeat('2', 64), 'application/pdf', 'caretaker-test.pdf', v_staff_caretaker, v_bbsr_id, true),
    (v_file_branch_b, 'test/rls-m01-branch-b.pdf', 'nkps-private', 1024, 1024, repeat('3', 64), 'application/pdf', 'branch-b-test.pdf', v_staff_admin, v_dasp_id, true);

  -- --------------------------------------------------------------------------
  -- Create agents via the portal RPC as IT Admin; pairing code is one-time data
  -- --------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  v_pair := core.create_agent(v_bbsr_id, 'Office PC A', 'print');
  v_agent_a := (v_pair -> 'agent' ->> 'id')::uuid;
  ASSERT v_agent_a IS NOT NULL, 'create_agent must return the new agent';
  ASSERT (v_pair ->> 'pairing_code') ~ '^[0-9A-F]{10}$', 'create_agent must return a 10-character pairing code';

  v_pair := core.create_agent(v_dasp_id, 'Office PC B', 'print');
  v_agent_b := (v_pair -> 'agent' ->> 'id')::uuid;
  ASSERT v_agent_b IS NOT NULL, 'create_agent must create a second branch agent';

  -- Agent credentials are never readable by authenticated clients.
  v_blocked := false;
  v_count := 0;
  BEGIN
    SELECT count(*) INTO v_count FROM core.agent_credentials;
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  ASSERT v_blocked OR v_count = 0, 'core.agent_credentials must never expose rows to authenticated clients';

  -- --------------------------------------------------------------------------
  -- Principal: branch A manage scope only
  -- --------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_principal, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  ASSERT core.has_permission('print.manage', v_bbsr_id), 'Principal must manage printers/agents in Branch A';
  ASSERT NOT core.has_permission('print.manage', v_dasp_id), 'Principal must not manage Branch B';
  SELECT count(*) INTO v_count FROM core.agent_status WHERE id = v_agent_a;
  ASSERT v_count = 1, 'Principal must see its Branch A agent';
  SELECT count(*) INTO v_count FROM core.agent_status WHERE id = v_agent_b;
  ASSERT v_count = 0, 'Principal must not see Branch B agents';

  v_blocked := false;
  BEGIN
    PERFORM core.create_agent(v_dasp_id, 'Unauthorized Branch B PC', 'print');
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%Not authorized%' THEN
      v_blocked := true;
    ELSE
      RAISE;
    END IF;
  END;
  ASSERT v_blocked, 'Principal must not create agents in another branch';

  -- --------------------------------------------------------------------------
  -- Teacher: can see Branch A job queue but not Branch B; has colour permission
  -- --------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_teacher, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  ASSERT core.has_permission('print.colour.use', v_bbsr_id), 'Teacher must have print.colour.use';
  SELECT count(*) INTO v_count FROM core.agent_status;
  ASSERT v_count = 0, 'Teacher without print.manage must not list agents';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_caretaker, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  ASSERT NOT core.has_permission('print.colour.use', v_bbsr_id), 'Caretaker must not have print.colour.use';

  -- --------------------------------------------------------------------------
  -- Agent printer discovery for both agents
  -- --------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_a, 'role', 'agent', 'agent_id', v_agent_a, 'branch_id', v_bbsr_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);

  v_sync := print.sync_printers(jsonb_build_array(
    jsonb_build_object('name', 'NKPS Lab Printer A', 'driverName', 'HP Universal', 'portName', 'USB001', 'printerStatus', 'Normal', 'isDefault', true)
  ));
  ASSERT (v_sync ->> 'count')::integer = 1, 'Agent A printer sync must report one printer';
  v_printer_a := (v_sync -> 'printers' -> 0 ->> 'id')::uuid;
  ASSERT v_printer_a IS NOT NULL, 'sync_printers must return the stored printer row';
  v_job := core.agent_heartbeat(jsonb_build_object(
    'hostname', 'RLS-PC-A',
    'version', '0.1.0',
    'tools', jsonb_build_object('sumatraPdf', true, 'libreoffice', true)
  ));
  ASSERT (v_job ->> 'ok')::boolean = true, 'Agent A heartbeat must succeed';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_b, 'role', 'agent', 'agent_id', v_agent_b, 'branch_id', v_dasp_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);

  v_sync := print.sync_printers(jsonb_build_array(
    jsonb_build_object('name', 'DASP Office Printer', 'driverName', 'Brother', 'portName', '192.168.1.50', 'printerStatus', 'Normal', 'isDefault', true)
  ));
  v_printer_b := (v_sync -> 'printers' -> 0 ->> 'id')::uuid;
  ASSERT v_printer_b IS NOT NULL, 'Agent B printer sync must store its printer';
  v_job := core.agent_heartbeat(jsonb_build_object(
    'hostname', 'RLS-PC-B',
    'version', '0.1.0',
    'tools', jsonb_build_object('sumatraPdf', true, 'libreoffice', false)
  ));
  ASSERT (v_job ->> 'ok')::boolean = true, 'Agent B heartbeat must succeed';

  -- --------------------------------------------------------------------------
  -- Printer RLS: principals manage Branch A; teachers read-only within branch
  -- --------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_principal, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  SELECT count(*) INTO v_count FROM print.printers WHERE id = v_printer_b;
  ASSERT v_count = 0, 'Principal must not see Branch B printers';
  SELECT count(*) INTO v_count FROM print.printers
  WHERE id = v_printer_a AND is_present = true AND is_active = false AND is_default = true;
  ASSERT v_count = 1, 'Newly discovered printers must start inactive and present';
  UPDATE print.printers
  SET label = 'Lab Printer A',
      is_active = true,
      capabilities = '{"colour":true,"duplex":true,"paperSizes":["A4","A3"]}'::jsonb
  WHERE id = v_printer_a;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  ASSERT v_count = 1, 'Principal must be able to edit Branch A printer capabilities';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_teacher, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  SELECT count(*) INTO v_count FROM print.printers WHERE id = v_printer_a;
  ASSERT v_count = 1, 'Teacher must see Branch A printers';
  SELECT count(*) INTO v_count FROM print.printers WHERE id = v_printer_b;
  ASSERT v_count = 0, 'Teacher must not see Branch B printers';

  UPDATE print.printers SET label = 'Hacked by teacher' WHERE id = v_printer_a;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  ASSERT v_count = 0, 'Teacher update on print.printers must affect zero rows';
  SELECT count(*) INTO v_count FROM print.printers WHERE id = v_printer_a AND label = 'Lab Printer A';
  ASSERT v_count = 1, 'Teacher must not change the printer label';

  v_blocked := false;
  BEGIN
    INSERT INTO print.printers (branch_id, agent_id, windows_name, label)
    VALUES (v_bbsr_id, NULL, 'Rogue Printer', 'Rogue Printer');
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  ASSERT v_blocked, 'Teacher must not insert printers';

  -- --------------------------------------------------------------------------
  -- Print job creation: approval threshold, colour permission, daily limit
  -- --------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_teacher, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  v_print := print.create_print_job(
    v_file_teacher,
    v_printer_a,
    jsonb_build_object(
      'copies', 1,
      'colourMode', 'colour',
      'duplexMode', 'duplexlong',
      'paperSize', 'A4',
      'orientation', 'auto',
      'fit', 'fit',
      'pageRange', '',
      'pageCount', 11
    ),
    'print',
    'rls-m01-teacher'
  );
  v_teacher_job_id := (v_print ->> 'id')::uuid;
  ASSERT v_print ->> 'status' = 'pending_approval', 'Job over the approval threshold must await approval';
  ASSERT (v_print ->> 'needs_approval')::boolean = true, 'needs_approval must be true above threshold';
  ASSERT v_print ->> 'agent_job_id' IS NULL, 'Pending-approval jobs must not enqueue an agent job yet';
  ASSERT v_print ->> 'colour_mode' = 'colour', 'Teacher colour option must be accepted';

  v_blocked := false;
  BEGIN
    PERFORM print.approve_print_job(v_teacher_job_id);
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%Not authorized%' THEN
      v_blocked := true;
    ELSE
      RAISE;
    END IF;
  END;
  ASSERT v_blocked, 'Teacher must not approve print jobs';

  -- Daily limit: 11 pages already used + 5 more > 15 for this teacher.
  v_blocked := false;
  BEGIN
    PERFORM print.create_print_job(
      v_file_teacher,
      v_printer_a,
      jsonb_build_object(
        'copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex',
        'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 5
      ),
      'print',
      'rls-m01-daily-limit'
    );
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%Daily print page limit reached%' THEN
      v_blocked := true;
    ELSE
      RAISE;
    END IF;
  END;
  ASSERT v_blocked, 'Daily page limit must block a job that would exceed the configured pages';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_caretaker, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  v_blocked := false;
  BEGIN
    PERFORM print.create_print_job(
      v_file_caretaker,
      v_printer_a,
      jsonb_build_object(
        'copies', 1, 'colourMode', 'colour', 'duplexMode', 'simplex',
        'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1
      ),
      'print',
      'rls-m01-caretaker-colour'
    );
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%permission to print in colour%' THEN
      v_blocked := true;
    ELSE
      RAISE;
    END IF;
  END;
  ASSERT v_blocked, 'Caretaker without print.colour.use must be denied colour printing';

  v_print := print.create_print_job(
    v_file_caretaker,
    v_printer_a,
    jsonb_build_object(
      'copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex',
      'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1
    ),
    'print',
    'rls-m01-caretaker'
  );
  ASSERT v_print ->> 'status' = 'queued', 'Caretaker monochrome job must be queued immediately';
  ASSERT v_print ->> 'agent_job_id' IS NOT NULL, 'Queued print job must create an agent job';

  -- IT Admin approves the pending teacher job; Branch B job for isolation tests.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  v_print := print.approve_print_job(v_teacher_job_id);
  ASSERT v_print ->> 'status' = 'queued', 'Approved job must move to queued';
  ASSERT v_print ->> 'agent_job_id' IS NOT NULL, 'Approved job must enqueue an agent job';
  SELECT count(*) INTO v_count FROM core.agent_jobs
  WHERE id = (v_print ->> 'agent_job_id')::uuid AND max_attempts = 1;
  ASSERT v_count = 1, 'Print agent jobs must use max_attempts = 1';
  SELECT count(*) INTO v_count FROM core.agent_status
  WHERE id = v_agent_a AND is_online = true
    AND tools ->> 'sumatraPdf' = 'true' AND tools ->> 'libreoffice' = 'true';
  ASSERT v_count = 1, 'Agent heartbeat must store tool readiness and mark the agent online';

  SELECT count(*) INTO v_count FROM print.printers
  WHERE id = v_printer_b AND is_present = true AND is_active = false;
  ASSERT v_count = 1, 'Branch B printer must start inactive after sync';
  UPDATE print.printers SET is_active = true WHERE id = v_printer_b;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  ASSERT v_count = 1, 'IT Admin must be able to enable Branch B printer';

  v_print_b := print.create_print_job(
    v_file_branch_b,
    v_printer_b,
    jsonb_build_object(
      'copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex',
      'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1
    ),
    'print',
    'rls-m01-branch-b'
  );
  v_print_b_id := (v_print_b ->> 'id')::uuid;
  ASSERT v_print_b ->> 'status' = 'queued', 'Branch B job must be queued';

  -- --------------------------------------------------------------------------
  -- Print job / agent job RLS isolation between branches
  -- --------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_teacher, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  SELECT count(*) INTO v_count FROM print.print_jobs WHERE id = v_print_b_id;
  ASSERT v_count = 0, 'Teacher must not see Branch B print jobs';
  SELECT count(*) INTO v_count FROM print.print_jobs WHERE id = v_teacher_job_id;
  ASSERT v_count = 1, 'Teacher must see approved Branch A print job';
  SELECT count(*) INTO v_count FROM core.agent_jobs WHERE branch_id = v_dasp_id;
  ASSERT v_count = 0, 'Teacher must not see Branch B agent jobs';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_principal, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  SELECT count(*) INTO v_count FROM print.print_jobs WHERE id = v_print_b_id;
  ASSERT v_count = 0, 'Principal must not see Branch B print jobs';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  SELECT count(*) INTO v_count FROM print.print_jobs WHERE id IN (v_teacher_job_id, v_print_b_id);
  ASSERT v_count = 2, 'IT Admin must see print jobs across branches';

  -- --------------------------------------------------------------------------
  -- Agent A claims, starts, authorizes its file, and completes a job
  -- --------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_a, 'role', 'agent', 'agent_id', v_agent_a, 'branch_id', v_bbsr_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);

  v_job := core.claim_agent_job(ARRAY['print']);
  ASSERT v_job IS NOT NULL, 'Agent A must claim a queued Branch A job';
  ASSERT v_job ->> 'status' = 'claimed', 'Claimed job must have status claimed';
  ASSERT v_job ->> 'branch_id' = v_bbsr_id::text, 'Agent A must only claim Branch A jobs';
  ASSERT v_job ->> 'type' = 'print', 'Claimed job must be the print type';
  v_agent_job_id := (v_job ->> 'id')::uuid;
  v_claimed_file := (v_job -> 'payload' ->> 'fileId')::uuid;
  IF v_claimed_file = v_file_teacher THEN
    v_other_file := v_file_caretaker;
  ELSE
    v_other_file := v_file_teacher;
  END IF;

  v_auth := core.authorize_file(v_claimed_file, 'download');
  ASSERT (v_auth ->> 'allowed')::boolean = true, 'Agent must be allowed to download the file of its claimed job';
  v_auth := core.authorize_file(v_other_file, 'download');
  ASSERT (v_auth ->> 'allowed')::boolean = false, 'Agent must not download files of other jobs';

  v_job := core.start_agent_job(v_agent_job_id);
  ASSERT v_job ->> 'status' = 'running', 'Started agent job must have status running';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  SELECT count(*) INTO v_count FROM print.print_jobs
  WHERE agent_job_id = v_agent_job_id AND status = 'printing';
  ASSERT v_count = 1, 'Running agent job must mark its print job printing';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_a, 'role', 'agent', 'agent_id', v_agent_a, 'branch_id', v_bbsr_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);

  v_job := core.complete_agent_job(
    v_agent_job_id,
    jsonb_build_object('printed', true, 'pageCount', 1),
    NULL,
    false
  );
  ASSERT (v_job ->> 'ok')::boolean = true, 'Completing a claimed print job must succeed';
  v_auth := core.authorize_file(v_claimed_file, 'download');
  ASSERT (v_auth ->> 'allowed')::boolean = false, 'Completed job must no longer authorize agent file downloads';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  SELECT count(*) INTO v_count FROM print.print_jobs
  WHERE agent_job_id = v_agent_job_id AND status = 'completed' AND finished_at IS NOT NULL;
  ASSERT v_count = 1, 'Completed agent job must mark its print job completed';

  -- Agent B can claim its own branch job (isolation check).
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_b, 'role', 'agent', 'agent_id', v_agent_b, 'branch_id', v_dasp_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);

  v_job := core.claim_agent_job(ARRAY['print']);
  ASSERT v_job IS NOT NULL AND v_job ->> 'branch_id' = v_dasp_id::text, 'Agent B must claim the Branch B job';

  -- --------------------------------------------------------------------------
  -- Revoking Agent A invalidates its JWT, cancels remaining jobs and hides printers
  -- --------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  v_job := core.revoke_agent(v_agent_a);
  ASSERT (v_job ->> 'ok')::boolean = true, 'revoke_agent must succeed';

  SELECT count(*) INTO v_count FROM print.printers
  WHERE agent_id = v_agent_a AND is_present = true;
  ASSERT v_count = 0, 'Revoked agent printers must be marked not present';
  SELECT count(*) INTO v_count FROM core.agent_jobs
  WHERE agent_id = v_agent_a AND status IN ('queued', 'claimed', 'running');
  ASSERT v_count = 0, 'Revoking an agent must cancel its remaining active jobs';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_a, 'role', 'agent', 'agent_id', v_agent_a, 'branch_id', v_bbsr_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);

  v_blocked := false;
  BEGIN
    PERFORM core.claim_agent_job(ARRAY['print']);
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%not active%' OR SQLERRM LIKE '%revoked%' THEN
      v_blocked := true;
    ELSE
      RAISE;
    END IF;
  END;
  ASSERT v_blocked, 'Revoked agent JWT must not be able to claim jobs';
  v_auth := core.authorize_file(v_claimed_file, 'download');
  ASSERT (v_auth ->> 'allowed')::boolean = false, 'Revoked agent must not be authorized to download files';
  v_blocked := false;
  BEGIN
    PERFORM print.authorize_print_execution(v_agent_job_id, 1);
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%not active%' OR SQLERRM LIKE '%revoked%' THEN
      v_blocked := true;
    ELSE
      RAISE;
    END IF;
  END;
  ASSERT v_blocked, 'Revoked agent must not be able to authorize print execution';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('role', 'postgres', true);
END $$;

-- ============================================================================
-- M01/M02 hardening: tool readiness, sync edge cases, direct-write denial,
-- sensitive print gating, option validation, pre-print authorization,
-- reject/cancel/retry flows and completion/failure events.
-- ============================================================================
DO $$
DECLARE
  v_bbsr_id uuid;
  v_dasp_id uuid;

  v_uid_admin uuid := '55555555-5555-4555-8555-555555555555';
  v_uid_teacher uuid := '66666666-6666-4666-8666-666666666666';
  v_uid_caretaker uuid := '77777777-7777-4777-8777-777777777777';

  v_staff_admin uuid;
  v_staff_teacher uuid;

  v_file_sensitive uuid := gen_random_uuid();
  v_file_discard uuid := gen_random_uuid();
  v_file_a uuid := gen_random_uuid();
  v_file_b uuid := gen_random_uuid();

  v_pair jsonb;
  v_agent_a uuid;
  v_agent_b uuid;
  v_printer_a uuid;
  v_printer_b uuid;
  v_printer_b_extra uuid;
  v_sync jsonb;
  v_job jsonb;
  v_print jsonb;
  v_auth jsonb;
  v_options jsonb;

  v_job_teacher_id uuid;
  v_agent_job_teacher_id uuid;
  v_pending_job_id uuid;
  v_sensitive_job_id uuid;
  v_job_b1_id uuid;
  v_job_b1_agent_id uuid;
  v_job_b2_id uuid;
  v_job_b2_agent_id uuid;
  v_job_b3_id uuid;
  v_job_b3_agent_id uuid;
  v_job_b4_id uuid;
  v_job_b4_agent_id uuid;

  v_count integer;
  v_audit_count integer;
  v_blocked boolean;
BEGIN
  SELECT id INTO v_bbsr_id FROM core.branches WHERE code = 'BBSR' AND deleted_at IS NULL;
  SELECT id INTO v_dasp_id FROM core.branches WHERE code = 'DASP' AND deleted_at IS NULL;
  ASSERT v_bbsr_id IS NOT NULL AND v_dasp_id IS NOT NULL, 'Seeded branches must exist';

  SELECT id INTO v_staff_admin FROM core.staff WHERE user_id = v_uid_admin AND deleted_at IS NULL;
  SELECT id INTO v_staff_teacher FROM core.staff WHERE user_id = v_uid_teacher AND deleted_at IS NULL;
  ASSERT v_staff_admin IS NOT NULL AND v_staff_teacher IS NOT NULL,
    'First test block must have created staff profiles';

  UPDATE core.settings SET value = '100'::jsonb
  WHERE key = 'print_daily_page_limit' AND branch_id IS NULL AND deleted_at IS NULL;
  UPDATE core.settings SET value = '10'::jsonb
  WHERE key = 'print_approval_page_threshold' AND branch_id IS NULL AND deleted_at IS NULL;
  UPDATE core.settings SET value = '20'::jsonb
  WHERE key = 'print_max_copies' AND branch_id IS NULL AND deleted_at IS NULL;

  INSERT INTO core.files (id, r2_key, bucket, size_bytes, original_size_bytes, sha256, mime, original_filename, module_key, owner_id, branch_id, upload_confirmed)
  VALUES
    (v_file_sensitive, 'test/rls-hard-sensitive.pdf', 'nkps-sensitive', 1024, 1024, repeat('4', 64), 'application/pdf', 'sensitive.pdf', 'print', v_staff_teacher, v_bbsr_id, true),
    (v_file_discard, 'test/rls-hard-discard.pdf', 'nkps-private', 1024, 1024, repeat('5', 64), 'application/pdf', 'discard.pdf', 'print', v_staff_teacher, v_bbsr_id, true),
    (v_file_a, 'test/rls-hard-a.pdf', 'nkps-private', 1024, 1024, repeat('6', 64), 'application/pdf', 'hard-a.pdf', 'print', v_staff_teacher, v_bbsr_id, true),
    (v_file_b, 'test/rls-hard-b.pdf', 'nkps-private', 1024, 1024, repeat('7', 64), 'application/pdf', 'hard-b.pdf', 'print', v_staff_admin, v_dasp_id, true);

  -- Create fresh agents in both branches as IT Admin.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  v_pair := core.create_agent(v_bbsr_id, 'Hardening PC A', 'print');
  v_agent_a := (v_pair -> 'agent' ->> 'id')::uuid;
  v_pair := core.create_agent(v_dasp_id, 'Hardening PC B', 'print');
  v_agent_b := (v_pair -> 'agent' ->> 'id')::uuid;
  ASSERT v_agent_a IS NOT NULL AND v_agent_b IS NOT NULL, 'Hardening test agents must be created';

  -- Agent A: sync one printer and heartbeat with tools ready.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_a, 'role', 'agent', 'agent_id', v_agent_a, 'branch_id', v_bbsr_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);

  v_sync := print.sync_printers(jsonb_build_array(
    jsonb_build_object('name', 'Hardening Printer A', 'driverName', 'HP Universal', 'portName', 'USB001', 'printerStatus', 'Ready', 'isDefault', true)
  ));
  v_printer_a := (v_sync -> 'printers' -> 0 ->> 'id')::uuid;
  ASSERT v_printer_a IS NOT NULL, 'Hardening printer A must be stored';
  v_job := core.agent_heartbeat(jsonb_build_object(
    'hostname', 'RLS-PC-HA',
    'version', '0.2.0',
    'tools', jsonb_build_object('sumatraPdf', true, 'libreoffice', true)
  ));
  ASSERT (v_job ->> 'ok')::boolean = true, 'Hardening Agent A heartbeat must succeed';

  -- Agent B: sync edge cases (new inactive, existing updated, absent loses default)
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_b, 'role', 'agent', 'agent_id', v_agent_b, 'branch_id', v_dasp_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);

  v_sync := print.sync_printers(jsonb_build_array(
    jsonb_build_object('name', 'Hardening Printer B', 'driverName', 'Brother', 'portName', 'IP_192.168.1.60', 'printerStatus', 'Ready', 'isDefault', true)
  ));
  v_printer_b := (v_sync -> 'printers' -> 0 ->> 'id')::uuid;
  ASSERT v_printer_b IS NOT NULL, 'Hardening printer B must be stored';

  v_sync := print.sync_printers(jsonb_build_array(
    jsonb_build_object('name', 'Hardening Printer B', 'driverName', 'Brother', 'portName', 'IP_192.168.1.60', 'printerStatus', 'Paused', 'isDefault', false),
    jsonb_build_object('name', 'Hardening Printer B Extra', 'driverName', 'Generic', 'portName', 'USB002', 'printerStatus', 'Ready', 'isDefault', true)
  ));
  SELECT (p ->> 'id')::uuid INTO v_printer_b_extra
  FROM jsonb_array_elements(v_sync -> 'printers') AS p
  WHERE p ->> 'windows_name' = 'Hardening Printer B Extra';
  ASSERT v_printer_b_extra IS NOT NULL, 'Extra printer must be returned by sync';
  ASSERT (v_sync ->> 'count')::integer = 2, 'Sync must report two seen printers';

  -- Invalid payloads are rejected.
  v_blocked := false;
  BEGIN
    PERFORM print.sync_printers('{}'::jsonb);
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%Printers payload must be a JSON array%' THEN
      v_blocked := true;
    ELSE
      RAISE;
    END IF;
  END;
  ASSERT v_blocked, 'sync_printers must reject non-array payloads';

  v_blocked := false;
  BEGIN
    PERFORM print.sync_printers(jsonb_build_array(jsonb_build_object('name', '   ')));
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%Printer name is required%' THEN
      v_blocked := true;
    ELSE
      RAISE;
    END IF;
  END;
  ASSERT v_blocked, 'sync_printers must reject blank printer names';

  -- Third sync omits the extra printer: it must lose presence and default.
  v_sync := print.sync_printers(jsonb_build_array(
    jsonb_build_object('name', 'hardening printer b', 'driverName', 'Brother', 'portName', 'IP_192.168.1.60', 'printerStatus', 'Ready', 'isDefault', true)
  ));
  ASSERT (v_sync ->> 'count')::integer = 1, 'Third sync must report one seen printer';
  v_job := core.agent_heartbeat(jsonb_build_object(
    'hostname', 'RLS-PC-HB',
    'version', '0.2.0',
    'tools', jsonb_build_object('sumatraPdf', true, 'libreoffice', false)
  ));
  ASSERT (v_job ->> 'ok')::boolean = true, 'Hardening Agent B heartbeat must succeed';

  -- IT Admin checks tool state and printer sync behavior.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  SELECT count(*) INTO v_count FROM core.agent_status
  WHERE id = v_agent_a AND is_online = true
    AND tools ->> 'sumatraPdf' = 'true' AND tools ->> 'libreoffice' = 'true';
  ASSERT v_count = 1, 'Agent A tool readiness must be stored';
  SELECT count(*) INTO v_count FROM core.agent_status
  WHERE id = v_agent_b AND is_online = true
    AND tools ->> 'sumatraPdf' = 'true' AND tools ->> 'libreoffice' = 'false';
  ASSERT v_count = 1, 'Agent B tool readiness must be stored';

  SELECT count(*) INTO v_count FROM print.printers
  WHERE id = v_printer_a AND is_present = true AND is_active = false AND is_default = true;
  ASSERT v_count = 1, 'Newly discovered printer A must start inactive/present/default';
  SELECT count(*) INTO v_count FROM print.printers
  WHERE id = v_printer_b AND is_present = true AND is_active = false AND is_default = true AND windows_status = 'Ready';
  ASSERT v_count = 1, 'Seen printer B must keep its link, become default and stay inactive';
  SELECT count(*) INTO v_count FROM print.printers
  WHERE id = v_printer_b_extra AND is_present = false AND is_active = false AND is_default = false;
  ASSERT v_count = 1, 'Absent printer must lose presence and default without being deleted';

  UPDATE print.printers
  SET label = 'Hardening Printer A', is_active = true,
      capabilities = '{"colour":true,"duplex":true,"paperSizes":["A4","A3"]}'::jsonb
  WHERE id = v_printer_a;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  ASSERT v_count = 1, 'IT Admin must enable printer A';
  UPDATE print.printers SET is_active = true WHERE id = v_printer_b;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  ASSERT v_count = 1, 'IT Admin must enable printer B';

  -- A sync that changes only heartbeat fields must not add an audit row.
  SELECT count(*) INTO v_audit_count FROM core.audit_log
  WHERE schema_name = 'print' AND table_name = 'printers' AND record_id = v_printer_a;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_a, 'role', 'agent', 'agent_id', v_agent_a, 'branch_id', v_bbsr_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);
  PERFORM print.sync_printers(jsonb_build_array(
    jsonb_build_object('name', 'Hardening Printer A', 'driverName', 'HP Universal', 'portName', 'USB001', 'printerStatus', 'Ready', 'isDefault', true)
  ));

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  SELECT count(*) INTO v_count FROM core.audit_log
  WHERE schema_name = 'print' AND table_name = 'printers' AND record_id = v_printer_a;
  ASSERT v_count = v_audit_count, 'Printer sync heartbeats must not spam audit logs';

  -- Inactive and not-detected printers cannot accept jobs.
  v_blocked := false;
  BEGIN
    PERFORM print.create_print_job(
      v_file_b, v_printer_b_extra,
      jsonb_build_object('copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex', 'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1),
      'print', 'rls-hard-inactive'
    );
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%printer is inactive%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Inactive printer must reject jobs';

  UPDATE print.printers SET is_active = true WHERE id = v_printer_b_extra;
  v_blocked := false;
  BEGIN
    PERFORM print.create_print_job(
      v_file_b, v_printer_b_extra,
      jsonb_build_object('copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex', 'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1),
      'print', 'rls-hard-missing'
    );
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%not currently detected%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Absent printer must reject jobs';
  UPDATE print.printers SET is_active = false WHERE id = v_printer_b_extra;

  -- Printer B is mono-only: colour, duplex and unsupported paper fail.
  v_blocked := false;
  BEGIN
    PERFORM print.create_print_job(
      v_file_b, v_printer_b,
      jsonb_build_object('copies', 1, 'colourMode', 'colour', 'duplexMode', 'simplex', 'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1),
      'print', 'rls-hard-colour'
    );
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%does not support colour%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Colour on a mono printer must be rejected';

  v_blocked := false;
  BEGIN
    PERFORM print.create_print_job(
      v_file_b, v_printer_b,
      jsonb_build_object('copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'duplexlong', 'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1),
      'print', 'rls-hard-duplex'
    );
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%does not support double-sided%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Duplex on a simplex printer must be rejected';

  v_blocked := false;
  BEGIN
    PERFORM print.create_print_job(
      v_file_b, v_printer_b,
      jsonb_build_object('copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex', 'paperSize', 'Letter', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1),
      'print', 'rls-hard-paper'
    );
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%does not support LETTER paper%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Unsupported paper size must be rejected';

  -- Teacher: limits/list RPCs, sensitive denial, invalid inputs, discard RPC.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_teacher, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  v_job := print.get_print_limits(v_bbsr_id);
  ASSERT (v_job ->> 'daily_limit')::integer = 100, 'Teacher get_print_limits must reflect branch daily limit';
  ASSERT (v_job ->> 'approval_threshold')::integer = 10, 'Teacher get_print_limits must reflect approval threshold';
  ASSERT (v_job ->> 'max_copies')::integer = 20, 'Teacher get_print_limits must reflect max copies';
  ASSERT (v_job ->> 'used_today')::integer >= 0, 'Teacher get_print_limits must report used pages';

  v_job := print.list_available_printers(v_bbsr_id);
  SELECT count(*) INTO v_count FROM jsonb_array_elements(v_job) e WHERE e ->> 'id' = v_printer_a::text;
  ASSERT v_count = 1, 'Teacher must see the active present printer A';
  SELECT count(*) INTO v_count FROM jsonb_array_elements(v_job) e WHERE e ->> 'id' = v_printer_b::text;
  ASSERT v_count = 0, 'Branch A available printer list must not include Branch B printers';
  SELECT count(*) INTO v_count FROM jsonb_array_elements(v_job) e WHERE e ->> 'branch_id' <> v_bbsr_id::text;
  ASSERT v_count = 0, 'Available printer list must be branch-scoped';
  SELECT count(*) INTO v_count FROM jsonb_array_elements(v_job) e
  WHERE e ->> 'id' = v_printer_a::text
    AND (e ->> 'agent_online')::boolean = true
    AND (e -> 'agent_tools' ->> 'sumatraPdf')::boolean = true;
  ASSERT v_count = 1, 'Available printer must report agent online and tools';
  v_job := print.list_available_printers();
  SELECT count(*) INTO v_count FROM jsonb_array_elements(v_job) e WHERE e ->> 'id' = v_printer_a::text;
  ASSERT v_count = 1, 'Unscoped available printer list must include Branch A printer';
  SELECT count(*) INTO v_count FROM jsonb_array_elements(v_job) e WHERE e ->> 'branch_id' <> v_bbsr_id::text;
  ASSERT v_count = 0, 'Unscoped available printer list must still be branch-scoped';

  v_blocked := false;
  BEGIN
    PERFORM print.get_print_limits(v_dasp_id);
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%Not authorized to view print limits%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Teacher must not read Branch B print limits';

  v_blocked := false;
  BEGIN
    PERFORM print.list_available_printers(v_dasp_id);
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%Not authorized to view printers%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Teacher must not list Branch B printers';

  -- Teacher cannot print a sensitive-bucket file.
  v_blocked := false;
  BEGIN
    PERFORM print.create_print_job(
      v_file_sensitive, v_printer_a,
      jsonb_build_object('copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex', 'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1),
      'print', 'rls-hard-sensitive'
    );
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%need permission to view sensitive student data%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Teacher without sensitive permission must not print sensitive files';

  -- Invalid inputs rejected by create_print_job.
  v_blocked := false;
  BEGIN
    PERFORM print.create_print_job(
      v_file_a, v_printer_a,
      jsonb_build_object('copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex', 'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '1-2-3', 'pageCount', 5),
      'print', 'rls-hard-range-bad'
    );
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%Page range is not valid%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Malformed page range must be rejected';

  v_blocked := false;
  BEGIN
    PERFORM print.create_print_job(
      v_file_a, v_printer_a,
      jsonb_build_object('copies', 0, 'colourMode', 'monochrome', 'duplexMode', 'simplex', 'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1),
      'print', 'rls-hard-copies-zero'
    );
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%Copies must be between%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Zero copies must be rejected';

  v_blocked := false;
  BEGIN
    PERFORM print.create_print_job(
      v_file_a, v_printer_a,
      jsonb_build_object('copies', 21, 'colourMode', 'monochrome', 'duplexMode', 'simplex', 'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1),
      'print', 'rls-hard-copies-high'
    );
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%Copies must be between%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Copies above max must be rejected';

  v_blocked := false;
  BEGIN
    PERFORM print.create_print_job(
      v_file_a, v_printer_a,
      jsonb_build_object('copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex', 'paperSize', 'Letter', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1),
      'print', 'rls-hard-paper-a'
    );
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%does not support LETTER paper%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Unsupported paper on printer A must be rejected';

  -- Direct writes to print jobs are denied for authenticated users.
  v_blocked := false;
  BEGIN
    INSERT INTO print.print_jobs (branch_id, file_id, printer_id, requested_by, requested_by_name, file_name, file_mime)
    VALUES (v_bbsr_id, v_file_a, v_printer_a, v_staff_teacher, 'M01 Teacher', 'hard-a.pdf', 'application/pdf');
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  ASSERT v_blocked, 'Authenticated clients must not insert print.print_jobs directly';

  v_blocked := false;
  BEGIN
    UPDATE print.print_jobs SET status = 'cancelled' WHERE branch_id = v_bbsr_id;
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  ASSERT v_blocked, 'Authenticated clients must not update print.print_jobs directly';

  v_blocked := false;
  BEGIN
    DELETE FROM print.print_jobs WHERE branch_id = v_bbsr_id;
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  ASSERT v_blocked, 'Authenticated clients must not delete print.print_jobs directly';

  -- Printer hard delete is revoked.
  v_blocked := false;
  BEGIN
    DELETE FROM print.printers WHERE id = v_printer_a;
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  ASSERT v_blocked, 'Authenticated clients must not hard-delete printers';

  v_job := print.discard_uploaded_file(v_file_discard);
  ASSERT (v_job ->> 'ok')::boolean = true, 'Owner must be able to discard an unused print upload';
  SELECT count(*) INTO v_count FROM core.files WHERE id = v_file_discard;
  ASSERT v_count = 0, 'Discarded file must be soft-deleted and hidden from the owner';

  -- Teacher creates a normal job (queue for Agent A) and a pending-approval job.
  v_options := jsonb_build_object(
    'copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex',
    'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1
  );
  v_print := print.create_print_job(v_file_a, v_printer_a, v_options, 'print', 'rls-hard-teacher-job');
  v_job_teacher_id := (v_print ->> 'id')::uuid;
  v_agent_job_teacher_id := (v_print ->> 'agent_job_id')::uuid;
  ASSERT v_print ->> 'status' = 'queued', 'Normal teacher job must queue';
  SELECT count(*) INTO v_count FROM core.agent_jobs WHERE id = v_agent_job_teacher_id AND max_attempts = 1;
  ASSERT v_count = 1, 'Queued print agent job must have max_attempts = 1';

  v_blocked := false;
  BEGIN
    PERFORM print.discard_uploaded_file(v_file_a);
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%already used by a print job%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Files referenced by a print job must not be discarded';

  v_print := print.create_print_job(
    v_file_a, v_printer_a,
    jsonb_build_object(
      'copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex',
      'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 11
    ),
    'print', 'rls-hard-teacher-pending'
  );
  v_pending_job_id := (v_print ->> 'id')::uuid;
  ASSERT v_print ->> 'status' = 'pending_approval', 'Job above threshold must need approval';
  ASSERT v_print ->> 'agent_job_id' IS NULL, 'Pending-approval job must not enqueue an agent job';

  v_blocked := false;
  BEGIN
    PERFORM print.reject_print_job(v_pending_job_id, 'Teacher cannot reject');
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%Not authorized%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Teacher must not reject print jobs';

  -- Caretaker cannot cancel another user's job or discard their upload.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_caretaker, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  v_blocked := false;
  BEGIN
    PERFORM print.cancel_print_job(v_pending_job_id, 'Caretaker cannot cancel');
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%Not authorized to cancel%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Caretaker must not cancel other users print jobs';

  v_blocked := false;
  BEGIN
    PERFORM print.discard_uploaded_file(v_file_sensitive);
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%only discard files you uploaded%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Caretaker must not discard another users upload';

  -- Agent A claims, authorizes, starts and completes the teacher job.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_a, 'role', 'agent', 'agent_id', v_agent_a, 'branch_id', v_bbsr_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);

  v_job := core.claim_agent_job(ARRAY['print']);
  ASSERT v_job IS NOT NULL, 'Agent A hardening must claim the queued teacher job';
  ASSERT (v_job ->> 'id')::uuid = v_agent_job_teacher_id, 'Agent A must claim the expected agent job';
  ASSERT (v_job -> 'payload' ->> 'fileId')::uuid = v_file_a, 'Claimed job payload must reference the teacher file';
  v_auth := print.authorize_print_execution(v_agent_job_teacher_id, 1);
  ASSERT (v_auth ->> 'allowed')::boolean = true, 'Pre-print authorization must allow a job within limits';
  ASSERT (v_auth ->> 'effective_pages')::integer = 1, 'Pre-print authorization must compute effective pages';

  v_job := core.start_agent_job(v_agent_job_teacher_id);
  ASSERT v_job ->> 'status' = 'running', 'Agent job must start';
  v_job := core.complete_agent_job(v_agent_job_teacher_id, jsonb_build_object('printed', true, 'pageCount', 1), NULL, false);
  ASSERT (v_job ->> 'ok')::boolean = true, 'Agent job completion must succeed';

  -- IT Admin: verify event, reject pending job, sensitive print + cancel.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  SELECT count(*) INTO v_count FROM print.print_jobs
  WHERE id = v_job_teacher_id AND status = 'completed' AND finished_at IS NOT NULL;
  ASSERT v_count = 1, 'Teacher print job must be completed';
  SELECT count(*) INTO v_count FROM core.events
  WHERE event_type = 'print.job.completed'
    AND payload ->> 'agent_job_id' = v_agent_job_teacher_id::text
    AND payload ->> 'print_job_id' = v_job_teacher_id::text;
  ASSERT v_count = 1, 'Completed agent job must emit print.job.completed';

  v_print := print.reject_print_job(v_pending_job_id, 'Too many pages for this class');
  ASSERT v_print ->> 'status' = 'rejected', 'Pending job must be rejected';
  ASSERT v_print ->> 'error' = 'Too many pages for this class', 'Reject reason must be stored';
  ASSERT v_print ->> 'finished_at' IS NOT NULL, 'Rejected job must be finished';

  v_print := print.create_print_job(
    v_file_sensitive, v_printer_a,
    jsonb_build_object(
      'copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex',
      'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1
    ),
    'print', 'rls-hard-admin-sensitive'
  );
  v_sensitive_job_id := (v_print ->> 'id')::uuid;
  ASSERT v_print ->> 'status' = 'queued', 'IT Admin must be able to print sensitive files';
  v_print := print.cancel_print_job(v_sensitive_job_id, 'No longer needed');
  ASSERT v_print ->> 'status' = 'cancelled', 'Queued job must be cancellable';
  ASSERT v_print ->> 'cancelled_at' IS NOT NULL, 'Cancelled job must store cancelled_at';
  SELECT count(*) INTO v_count FROM core.agent_jobs
  WHERE id = (v_print ->> 'agent_job_id')::uuid AND status = 'cancelled';
  ASSERT v_count = 1, 'Cancelling a queued print job must cancel its agent job';

  -- Branch B happy path: B1 queued, Agent B completes it.
  v_print := print.create_print_job(
    v_file_b, v_printer_b,
    jsonb_build_object(
      'copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex',
      'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1
    ),
    'print', 'rls-hard-b1'
  );
  v_job_b1_id := (v_print ->> 'id')::uuid;
  v_job_b1_agent_id := (v_print ->> 'agent_job_id')::uuid;
  ASSERT v_print ->> 'status' = 'queued', 'Branch B normal job must queue';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_b, 'role', 'agent', 'agent_id', v_agent_b, 'branch_id', v_dasp_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);

  v_job := core.claim_agent_job(ARRAY['print']);
  ASSERT v_job IS NOT NULL AND (v_job ->> 'id')::uuid = v_job_b1_agent_id,
    'Agent B must claim Branch B job B1';
  v_auth := print.authorize_print_execution(v_job_b1_agent_id, 1);
  ASSERT (v_auth ->> 'allowed')::boolean = true, 'Branch B job B1 pre-print authorization must pass';
  PERFORM core.start_agent_job(v_job_b1_agent_id);
  v_job := core.complete_agent_job(v_job_b1_agent_id, jsonb_build_object('printed', true, 'pageCount', 1), NULL, false);
  ASSERT (v_job ->> 'ok')::boolean = true, 'Branch B job B1 must complete';

  -- Branch B escalation: submitted 1 page, converted to 12 pages -> approval required.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  v_print := print.create_print_job(
    v_file_b, v_printer_b,
    jsonb_build_object(
      'copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex',
      'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1
    ),
    'print', 'rls-hard-b2'
  );
  v_job_b2_id := (v_print ->> 'id')::uuid;
  v_job_b2_agent_id := (v_print ->> 'agent_job_id')::uuid;
  ASSERT v_print ->> 'status' = 'queued', 'Slip job must queue initially';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_b, 'role', 'agent', 'agent_id', v_agent_b, 'branch_id', v_dasp_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);

  v_job := core.claim_agent_job(ARRAY['print']);
  ASSERT v_job IS NOT NULL AND (v_job ->> 'id')::uuid = v_job_b2_agent_id,
    'Agent B must claim escalation job B2';
  v_auth := print.authorize_print_execution(v_job_b2_agent_id, 12);
  ASSERT (v_auth ->> 'allowed')::boolean = false, 'Converted page count above threshold must be denied';
  ASSERT v_auth ->> 'reason' = 'approval_required', 'Threshold denial must report approval_required';

  -- The agent cannot overwrite pending_approval when failing its job.
  v_job := core.complete_agent_job(v_job_b2_agent_id, jsonb_build_object('error', 'approval_required'), 'This job needs approval', false);
  ASSERT (v_job ->> 'ok')::boolean = true, 'Agent job failure completion must succeed';
  v_job := core.complete_agent_job(v_job_b2_agent_id, jsonb_build_object('error', 'approval_required'), 'This job needs approval', true);
  ASSERT (v_job ->> 'ok')::boolean = false, 'Failed print jobs must not auto-retry';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  SELECT count(*) INTO v_count FROM print.print_jobs
  WHERE id = v_job_b2_id AND status = 'pending_approval' AND needs_approval = true;
  ASSERT v_count = 1, 'Failed approval job must stay pending_approval';
  SELECT count(*) INTO v_count FROM core.agent_jobs
  WHERE id = v_job_b2_agent_id AND status = 'failed' AND attempts = 1 AND max_attempts = 1;
  ASSERT v_count = 1, 'Escalation agent job must be failed with a single attempt';

  v_print := print.reject_print_job(v_job_b2_id, 'Converted document is too long');
  ASSERT v_print ->> 'status' = 'rejected', 'Escalated job must be rejectable';

  -- Branch B daily limit enforced at pre-print authorization, failure event and retry.
  UPDATE core.settings SET value = '3'::jsonb
  WHERE key = 'print_daily_page_limit' AND branch_id IS NULL AND deleted_at IS NULL;

  v_print := print.create_print_job(
    v_file_b, v_printer_b,
    jsonb_build_object(
      'copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex',
      'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1
    ),
    'print', 'rls-hard-b3'
  );
  v_job_b3_id := (v_print ->> 'id')::uuid;
  v_job_b3_agent_id := (v_print ->> 'agent_job_id')::uuid;
  ASSERT v_print ->> 'status' = 'queued', 'B3 must queue under the tighter daily limit';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_b, 'role', 'agent', 'agent_id', v_agent_b, 'branch_id', v_dasp_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);

  v_job := core.claim_agent_job(ARRAY['print']);
  ASSERT v_job IS NOT NULL AND (v_job ->> 'id')::uuid = v_job_b3_agent_id,
    'Agent B must claim B3';
  v_auth := print.authorize_print_execution(v_job_b3_agent_id, 3);
  ASSERT (v_auth ->> 'allowed')::boolean = false, 'Pre-print daily limit check must deny B3';
  ASSERT v_auth ->> 'reason' = 'daily_limit', 'Daily limit denial must report daily_limit';
  v_job := core.complete_agent_job(v_job_b3_agent_id, jsonb_build_object('error', 'daily_limit'), 'Daily print page limit reached.', false);
  ASSERT (v_job ->> 'ok')::boolean = true, 'Agent must be able to fail B3';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  SELECT count(*) INTO v_count FROM print.print_jobs
  WHERE id = v_job_b3_id AND status = 'failed' AND error LIKE '%Daily print page limit%';
  ASSERT v_count = 1, 'B3 must become failed with the daily-limit error';
  SELECT count(*) INTO v_count FROM core.events
  WHERE event_type = 'print.job.failed' AND payload ->> 'print_job_id' = v_job_b3_id::text;
  ASSERT v_count = 1, 'Failed agent job must emit print.job.failed';

  -- Restore the daily limit before retry; teacher still cannot retry Branch B jobs.
  UPDATE core.settings SET value = '100'::jsonb
  WHERE key = 'print_daily_page_limit' AND branch_id IS NULL AND deleted_at IS NULL;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_teacher, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  v_blocked := false;
  BEGIN
    PERFORM print.retry_print_job(v_job_b3_id);
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%Not authorized to retry%' THEN v_blocked := true; ELSE RAISE; END IF;
  END;
  ASSERT v_blocked, 'Teacher must not retry another branch job';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  v_print := print.retry_print_job(v_job_b3_id);
  ASSERT v_print ->> 'status' = 'queued', 'Explicit retry must requeue the failed job';
  ASSERT (v_print ->> 'agent_job_id') IS DISTINCT FROM v_job_b3_agent_id::text,
    'Explicit retry must create a fresh agent job';
  SELECT count(*) INTO v_count FROM core.agent_jobs
  WHERE id = (v_print ->> 'agent_job_id')::uuid AND status = 'queued' AND max_attempts = 1 AND attempts = 0;
  ASSERT v_count = 1, 'Retried agent job must be fresh with max_attempts = 1';
  SELECT count(*) INTO v_count FROM core.agent_jobs
  WHERE id = v_job_b3_agent_id AND status = 'failed';
  ASSERT v_count = 1, 'Original failed agent job must stay failed after retry';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_b, 'role', 'agent', 'agent_id', v_agent_b, 'branch_id', v_dasp_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);

  v_job := core.claim_agent_job(ARRAY['print']);
  ASSERT v_job IS NOT NULL AND (v_job ->> 'id')::uuid = (v_print ->> 'agent_job_id')::uuid,
    'Agent B must claim the retried job';
  v_auth := print.authorize_print_execution((v_job ->> 'id')::uuid, 3);
  ASSERT (v_auth ->> 'allowed')::boolean = true, 'Retried job pre-print authorization must pass with restored limit';
  PERFORM core.start_agent_job((v_job ->> 'id')::uuid);
  v_job := core.complete_agent_job((v_job ->> 'id')::uuid, jsonb_build_object('printed', true, 'pageCount', 3), NULL, false);
  ASSERT (v_job ->> 'ok')::boolean = true, 'Retried job must complete';

  -- Cancel an actively claimed job; late agent completion must report cancelled.
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  v_print := print.create_print_job(
    v_file_b, v_printer_b,
    jsonb_build_object(
      'copies', 1, 'colourMode', 'monochrome', 'duplexMode', 'simplex',
      'paperSize', 'A4', 'orientation', 'auto', 'fit', 'fit', 'pageRange', '', 'pageCount', 1
    ),
    'print', 'rls-hard-b4'
  );
  v_job_b4_id := (v_print ->> 'id')::uuid;
  v_job_b4_agent_id := (v_print ->> 'agent_job_id')::uuid;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_b, 'role', 'agent', 'agent_id', v_agent_b, 'branch_id', v_dasp_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);

  v_job := core.claim_agent_job(ARRAY['print']);
  ASSERT v_job IS NOT NULL AND (v_job ->> 'id')::uuid = v_job_b4_agent_id,
    'Agent B must claim B4';
  v_auth := print.authorize_print_execution(v_job_b1_agent_id, 1);
  ASSERT (v_auth ->> 'allowed')::boolean = false AND v_auth ->> 'reason' = 'not_assigned',
    'Agent must not authorize a job it does not own';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  v_print := print.cancel_print_job(v_job_b4_id, 'Cancelled while claimed');
  ASSERT v_print ->> 'status' = 'cancelled', 'Claimed job must be cancellable';
  SELECT count(*) INTO v_count FROM core.agent_jobs
  WHERE id = v_job_b4_agent_id AND status = 'cancelled';
  ASSERT v_count = 1, 'Cancelling a claimed job must cancel its agent job';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_agent_b, 'role', 'agent', 'agent_id', v_agent_b, 'branch_id', v_dasp_id, 'auth_epoch', 1)::text, true);
  PERFORM set_config('role', 'agent', true);

  v_job := core.complete_agent_job(v_job_b4_agent_id, jsonb_build_object('printed', true, 'pageCount', 1), NULL, false);
  ASSERT (v_job ->> 'ok')::boolean = false AND v_job ->> 'status' = 'cancelled',
    'Completing a cancelled agent job must report cancelled';

  EXECUTE 'RESET ROLE';
  PERFORM set_config('role', 'postgres', true);
END $$;

RESET ROLE;

ROLLBACK;
