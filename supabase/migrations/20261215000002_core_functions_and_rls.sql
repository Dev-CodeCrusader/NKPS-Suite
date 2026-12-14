-- ============================================================================
-- M00 Foundation: Security Helpers, Audit/Event/File RPCs, and RLS Policies
-- ============================================================================

-- 1. Core Security Helper Functions (SECURITY DEFINER, fixed search_path)

CREATE OR REPLACE FUNCTION core.current_staff_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
  SELECT s.id
  FROM core.staff s
  WHERE s.user_id = auth.uid()
    AND s.is_active = true
    AND s.deleted_at IS NULL
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION core.is_super_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM core.staff s
      JOIN core.staff_branch_assignments sba
        ON sba.staff_id = s.id
       AND sba.deleted_at IS NULL
       AND sba.active_from <= CURRENT_DATE
       AND (sba.active_to IS NULL OR sba.active_to >= CURRENT_DATE)
      JOIN core.roles r
        ON r.id = sba.role_id
       AND r.deleted_at IS NULL
      WHERE s.user_id = auth.uid()
        AND s.is_active = true
        AND s.deleted_at IS NULL
        AND r.key = 'super_admin'
    )
  END;
$$;

CREATE OR REPLACE FUNCTION core.is_chairman()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM core.staff s
      JOIN core.staff_branch_assignments sba
        ON sba.staff_id = s.id
       AND sba.deleted_at IS NULL
       AND sba.active_from <= CURRENT_DATE
       AND (sba.active_to IS NULL OR sba.active_to >= CURRENT_DATE)
      JOIN core.roles r
        ON r.id = sba.role_id
       AND r.deleted_at IS NULL
      WHERE s.user_id = auth.uid()
        AND s.is_active = true
        AND s.deleted_at IS NULL
        AND r.key = 'chairman'
    )
  END;
$$;

CREATE OR REPLACE FUNCTION core.user_branch_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
  SELECT b.id
  FROM core.branches b
  WHERE b.deleted_at IS NULL
    AND auth.uid() IS NOT NULL
    AND (
      core.is_super_admin()
      OR core.is_chairman()
      OR EXISTS (
        SELECT 1
        FROM core.staff s
        JOIN core.staff_branch_assignments sba
          ON sba.staff_id = s.id
         AND sba.branch_id = b.id
         AND sba.deleted_at IS NULL
         AND sba.active_from <= CURRENT_DATE
         AND (sba.active_to IS NULL OR sba.active_to >= CURRENT_DATE)
        WHERE s.user_id = auth.uid()
          AND s.is_active = true
          AND s.deleted_at IS NULL
      )
    );
$$;

CREATE OR REPLACE FUNCTION core.has_permission(p_key text, p_branch_id uuid DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_staff_id uuid;
  v_has_explicit_deny boolean;
  v_has_explicit_grant boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN false;
  END IF;

  v_staff_id := core.current_staff_id();
  IF v_staff_id IS NULL THEN
    RETURN false;
  END IF;

  IF core.is_super_admin() THEN
    RETURN true;
  END IF;

  -- Check per-user explicit grants/denials (respecting expiry and branch scope)
  SELECT
    bool_or(up.granted = false),
    bool_or(up.granted = true)
  INTO v_has_explicit_deny, v_has_explicit_grant
  FROM core.user_permissions up
  JOIN core.permissions p
    ON p.id = up.permission_id
   AND p.deleted_at IS NULL
  WHERE up.staff_id = v_staff_id
    AND up.deleted_at IS NULL
    AND p.key = p_key
    AND (up.expires_at IS NULL OR up.expires_at > now())
    AND (p_branch_id IS NULL OR up.branch_id IS NULL OR up.branch_id = p_branch_id);

  IF COALESCE(v_has_explicit_deny, false) THEN
    RETURN false;
  END IF;

  IF COALESCE(v_has_explicit_grant, false) THEN
    RETURN true;
  END IF;

  -- Check role permissions through active branch assignments
  RETURN EXISTS (
    SELECT 1
    FROM core.staff_branch_assignments sba
    JOIN core.role_permissions rp
      ON rp.role_id = sba.role_id
     AND rp.deleted_at IS NULL
    JOIN core.permissions p
      ON p.id = rp.permission_id
     AND p.deleted_at IS NULL
    WHERE sba.staff_id = v_staff_id
      AND sba.deleted_at IS NULL
      AND sba.active_from <= CURRENT_DATE
      AND (sba.active_to IS NULL OR sba.active_to >= CURRENT_DATE)
      AND p.key = p_key
      AND (p_branch_id IS NULL OR sba.branch_id = p_branch_id)
  );
END;
$$;

-- 2. Audit Trigger and RPCs

CREATE OR REPLACE FUNCTION core.audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_old jsonb;
  v_new jsonb;
  v_branch_text text;
  v_branch_id uuid;
  v_record_id uuid;
  v_staff_id uuid;
BEGIN
  v_staff_id := core.current_staff_id();

  IF TG_OP = 'INSERT' THEN
    v_new := to_jsonb(NEW);
    v_record_id := NEW.id;
    v_branch_text := v_new ->> 'branch_id';
  ELSIF TG_OP = 'UPDATE' THEN
    v_old := to_jsonb(OLD);
    v_new := to_jsonb(NEW);
    v_record_id := NEW.id;
    v_branch_text := COALESCE(v_new ->> 'branch_id', v_old ->> 'branch_id');
  ELSIF TG_OP = 'DELETE' THEN
    v_old := to_jsonb(OLD);
    v_record_id := OLD.id;
    v_branch_text := v_old ->> 'branch_id';
  END IF;

  IF v_branch_text IS NOT NULL AND v_branch_text <> '' THEN
    v_branch_id := v_branch_text::uuid;
  ELSIF TG_TABLE_SCHEMA = 'core' AND TG_TABLE_NAME = 'branches' THEN
    v_branch_id := v_record_id;
  END IF;

  INSERT INTO core.audit_log (
    actor_user_id,
    actor_staff_id,
    branch_id,
    action,
    schema_name,
    table_name,
    record_id,
    old_values,
    new_values,
    created_by
  ) VALUES (
    auth.uid(),
    v_staff_id,
    v_branch_id,
    TG_OP,
    TG_TABLE_SCHEMA,
    TG_TABLE_NAME,
    v_record_id,
    v_old,
    v_new,
    auth.uid()
  );

  RETURN COALESCE(NEW, OLD);
END;
$$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'branches',
    'roles',
    'permissions',
    'role_permissions',
    'staff',
    'staff_branch_assignments',
    'user_permissions',
    'modules',
    'branch_modules',
    'notification_channels',
    'files',
    'settings'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER trg_%I_audit AFTER INSERT OR UPDATE OR DELETE ON core.%I FOR EACH ROW EXECUTE FUNCTION core.audit();',
      t, t
    );
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION core.log_view(
  p_entity text,
  p_id uuid,
  p_reason text DEFAULT NULL,
  p_branch_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_log_id uuid;
  v_schema text := 'core';
  v_table text := p_entity;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF position('.' IN p_entity) > 0 THEN
    v_schema := split_part(p_entity, '.', 1);
    v_table := split_part(p_entity, '.', 2);
  END IF;

  INSERT INTO core.audit_log (
    actor_user_id,
    actor_staff_id,
    branch_id,
    action,
    schema_name,
    table_name,
    record_id,
    reason,
    created_by
  ) VALUES (
    auth.uid(),
    core.current_staff_id(),
    p_branch_id,
    'VIEW',
    v_schema,
    v_table,
    p_id,
    p_reason,
    auth.uid()
  )
  RETURNING id INTO v_log_id;

  RETURN v_log_id;
END;
$$;

CREATE OR REPLACE FUNCTION core.emit_event(
  p_type text,
  p_branch_id uuid DEFAULT NULL,
  p_payload jsonb DEFAULT '{}'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_event_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_branch_id IS NOT NULL
     AND NOT core.is_super_admin()
     AND NOT (p_branch_id IN (SELECT core.user_branch_ids())) THEN
    RAISE EXCEPTION 'Not authorized for branch %', p_branch_id;
  END IF;

  INSERT INTO core.events (
    event_type,
    branch_id,
    actor_staff_id,
    payload,
    created_by
  ) VALUES (
    p_type,
    p_branch_id,
    core.current_staff_id(),
    COALESCE(p_payload, '{}'::jsonb),
    auth.uid()
  )
  RETURNING id INTO v_event_id;

  RETURN v_event_id;
END;
$$;

-- 3. File Authorization & Deduplication RPCs

CREATE OR REPLACE FUNCTION core.authorize_file(
  p_file_id uuid,
  p_action text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_file core.files%ROWTYPE;
  v_staff_id uuid;
  v_allowed boolean := false;
  v_ttl integer := 90;
  v_setting_val jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;

  v_staff_id := core.current_staff_id();
  IF v_staff_id IS NULL THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;

  SELECT * INTO v_file
  FROM core.files f
  WHERE f.id = p_file_id
    AND f.deleted_at IS NULL;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;

  SELECT s.value INTO v_setting_val
  FROM core.settings s
  WHERE s.key = 'signed_url_ttl_seconds'
    AND s.deleted_at IS NULL
    AND (s.branch_id = v_file.branch_id OR s.branch_id IS NULL)
  ORDER BY s.branch_id NULLS LAST
  LIMIT 1;

  IF v_setting_val IS NOT NULL AND jsonb_typeof(v_setting_val) = 'number' THEN
    v_ttl := LEAST(120, GREATEST(60, (v_setting_val #>> '{}')::integer));
  END IF;

  IF p_action = 'upload' THEN
    v_allowed := (
      core.is_super_admin()
      OR (
        v_file.owner_id = v_staff_id
        AND (v_file.branch_id IS NULL OR v_file.branch_id IN (SELECT core.user_branch_ids()))
        AND core.has_permission('core.files.write', v_file.branch_id)
      )
    );
  ELSIF p_action = 'download' THEN
    IF NOT v_file.upload_confirmed THEN
      v_allowed := false;
    ELSIF v_file.bucket = 'nkps-sensitive' THEN
      v_allowed := (
        core.is_super_admin()
        OR (
          v_file.branch_id IS NOT NULL
          AND v_file.branch_id IN (SELECT core.user_branch_ids())
          AND core.has_permission('students.sensitive.view', v_file.branch_id)
        )
      );
    ELSE
      v_allowed := (
        core.is_super_admin()
        OR v_file.owner_id = v_staff_id
        OR (
          v_file.branch_id IN (SELECT core.user_branch_ids())
          AND (
            core.is_chairman()
            OR core.has_permission('core.files.read', v_file.branch_id)
          )
        )
      );
    END IF;
  END IF;

  IF NOT v_allowed THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'bucket', v_file.bucket,
    'r2_key', v_file.r2_key,
    'mime', v_file.mime,
    'storage_tier', v_file.storage_tier,
    'ttl_seconds', v_ttl
  );
END;
$$;

CREATE OR REPLACE FUNCTION core.confirm_file_upload(
  p_file_id uuid,
  p_actual_size bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_file core.files%ROWTYPE;
  v_staff_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  v_staff_id := core.current_staff_id();
  IF v_staff_id IS NULL THEN
    RAISE EXCEPTION 'Active staff record required';
  END IF;

  SELECT * INTO v_file
  FROM core.files f
  WHERE f.id = p_file_id
    AND f.deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'File record not found';
  END IF;

  IF NOT core.is_super_admin() AND (
    v_file.owner_id <> v_staff_id
    OR NOT core.has_permission('core.files.write', v_file.branch_id)
  ) THEN
    RAISE EXCEPTION 'Not authorized to confirm upload';
  END IF;

  UPDATE core.files
  SET upload_confirmed = true,
      size_bytes = GREATEST(0, p_actual_size)
  WHERE id = p_file_id;

  RETURN jsonb_build_object('ok', true, 'file_id', p_file_id, 'size_bytes', p_actual_size);
END;
$$;

CREATE OR REPLACE FUNCTION core.find_existing_file(
  p_sha256 text,
  p_bucket text,
  p_branch_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = core, public, auth
AS $$
  SELECT f.id
  FROM core.files f
  WHERE f.sha256 = p_sha256
    AND f.bucket = p_bucket
    AND (
      (p_branch_id IS NULL AND f.branch_id IS NULL)
      OR f.branch_id = p_branch_id
    )
    AND f.upload_confirmed = true
    AND f.deleted_at IS NULL
  ORDER BY f.created_at DESC
  LIMIT 1;
$$;

-- 4. Password Change Helper & Keepalive RPC

CREATE OR REPLACE FUNCTION core.clear_must_change_password()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  UPDATE core.staff
  SET must_change_password = false
  WHERE user_id = auth.uid()
    AND deleted_at IS NULL;
END;
$$;

CREATE OR REPLACE FUNCTION core.keepalive()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = core, public
AS $$
  SELECT jsonb_build_object('ok', true, 'ts', now());
$$;

-- 5. Storage Usage View (security_invoker = true so RLS on core.files applies)

CREATE OR REPLACE VIEW core.storage_usage
WITH (security_invoker = true)
AS
SELECT
  f.branch_id,
  f.module_key,
  f.file_kind,
  f.storage_tier,
  count(*)::bigint AS file_count,
  COALESCE(sum(f.size_bytes), 0)::bigint AS total_size_bytes,
  COALESCE(sum(f.original_size_bytes), 0)::bigint AS total_original_size_bytes
FROM core.files f
WHERE f.deleted_at IS NULL
  AND f.upload_confirmed = true
GROUP BY f.branch_id, f.module_key, f.file_kind, f.storage_tier;

GRANT SELECT ON core.storage_usage TO authenticated, service_role;

-- Function execution grants
REVOKE ALL ON FUNCTION core.current_staff_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION core.is_super_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION core.is_chairman() FROM PUBLIC;
REVOKE ALL ON FUNCTION core.user_branch_ids() FROM PUBLIC;
REVOKE ALL ON FUNCTION core.has_permission(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.log_view(text, uuid, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.emit_event(text, uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.authorize_file(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.confirm_file_upload(uuid, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.find_existing_file(text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.clear_must_change_password() FROM PUBLIC;
REVOKE ALL ON FUNCTION core.keepalive() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION core.current_staff_id() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.is_super_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.is_chairman() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.user_branch_ids() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.has_permission(text, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.log_view(text, uuid, text, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.emit_event(text, uuid, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.authorize_file(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.confirm_file_upload(uuid, bigint) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.find_existing_file(text, text, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.clear_must_change_password() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.keepalive() TO anon, authenticated, service_role;

-- 6. Enable RLS on EVERY core table & define policies

ALTER TABLE core.branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.staff_branch_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.user_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.branch_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.notification_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.files ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.settings ENABLE ROW LEVEL SECURITY;

-- branches
CREATE POLICY branches_select ON core.branches
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR id IN (SELECT core.user_branch_ids())
    )
  );

CREATE POLICY branches_insert ON core.branches
  FOR INSERT TO authenticated
  WITH CHECK (core.is_super_admin() OR core.has_permission('core.branches.write'));

CREATE POLICY branches_update ON core.branches
  FOR UPDATE TO authenticated
  USING (core.is_super_admin() OR core.has_permission('core.branches.write', id))
  WITH CHECK (core.is_super_admin() OR core.has_permission('core.branches.write', id));

CREATE POLICY branches_delete ON core.branches
  FOR DELETE TO authenticated
  USING (core.is_super_admin());

-- roles (catalog)
CREATE POLICY roles_select ON core.roles
  FOR SELECT TO authenticated
  USING (deleted_at IS NULL);

CREATE POLICY roles_write ON core.roles
  FOR ALL TO authenticated
  USING (core.is_super_admin())
  WITH CHECK (core.is_super_admin());

-- permissions (catalog)
CREATE POLICY permissions_select ON core.permissions
  FOR SELECT TO authenticated
  USING (deleted_at IS NULL);

CREATE POLICY permissions_write ON core.permissions
  FOR ALL TO authenticated
  USING (core.is_super_admin())
  WITH CHECK (core.is_super_admin());

-- role_permissions
CREATE POLICY role_permissions_select ON core.role_permissions
  FOR SELECT TO authenticated
  USING (deleted_at IS NULL);

CREATE POLICY role_permissions_insert ON core.role_permissions
  FOR INSERT TO authenticated
  WITH CHECK (core.is_super_admin() OR core.has_permission('core.roles.write'));

CREATE POLICY role_permissions_update ON core.role_permissions
  FOR UPDATE TO authenticated
  USING (core.is_super_admin() OR core.has_permission('core.roles.write'))
  WITH CHECK (core.is_super_admin() OR core.has_permission('core.roles.write'));

CREATE POLICY role_permissions_delete ON core.role_permissions
  FOR DELETE TO authenticated
  USING (core.is_super_admin() OR core.has_permission('core.roles.write'));

-- staff
CREATE POLICY staff_select ON core.staff
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      user_id = (SELECT auth.uid())
      OR core.is_super_admin()
      OR core.is_chairman()
      OR EXISTS (
        SELECT 1
        FROM core.staff_branch_assignments sba
        WHERE sba.staff_id = staff.id
          AND sba.deleted_at IS NULL
          AND sba.branch_id IN (SELECT core.user_branch_ids())
          AND core.has_permission('core.staff.read', sba.branch_id)
      )
    )
  );

CREATE POLICY staff_insert ON core.staff
  FOR INSERT TO authenticated
  WITH CHECK (core.is_super_admin() OR core.has_permission('core.staff.write'));

CREATE POLICY staff_update ON core.staff
  FOR UPDATE TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR EXISTS (
        SELECT 1
        FROM core.staff_branch_assignments sba
        WHERE sba.staff_id = staff.id
          AND sba.deleted_at IS NULL
          AND sba.branch_id IN (SELECT core.user_branch_ids())
          AND core.has_permission('core.staff.write', sba.branch_id)
      )
    )
  )
  WITH CHECK (
    core.is_super_admin()
    OR core.has_permission('core.staff.write')
  );

-- staff_branch_assignments
CREATE POLICY sba_select ON core.staff_branch_assignments
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      staff_id = core.current_staff_id()
      OR core.is_super_admin()
      OR core.is_chairman()
      OR (
        branch_id IN (SELECT core.user_branch_ids())
        AND core.has_permission('core.staff.read', branch_id)
      )
    )
  );

CREATE POLICY sba_insert ON core.staff_branch_assignments
  FOR INSERT TO authenticated
  WITH CHECK (
    core.is_super_admin()
    OR (
      branch_id IN (SELECT core.user_branch_ids())
      AND core.has_permission('core.staff.write', branch_id)
      AND role_id <> (SELECT id FROM core.roles WHERE key = 'super_admin' AND deleted_at IS NULL)
    )
  );

CREATE POLICY sba_update ON core.staff_branch_assignments
  FOR UPDATE TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR (
        branch_id IN (SELECT core.user_branch_ids())
        AND core.has_permission('core.staff.write', branch_id)
      )
    )
  )
  WITH CHECK (
    core.is_super_admin()
    OR (
      branch_id IN (SELECT core.user_branch_ids())
      AND core.has_permission('core.staff.write', branch_id)
      AND role_id <> (SELECT id FROM core.roles WHERE key = 'super_admin' AND deleted_at IS NULL)
    )
  );

-- user_permissions
CREATE POLICY user_permissions_select ON core.user_permissions
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      staff_id = core.current_staff_id()
      OR core.is_super_admin()
      OR core.is_chairman()
      OR (
        branch_id IN (SELECT core.user_branch_ids())
        AND core.has_permission('core.roles.read', branch_id)
      )
    )
  );

CREATE POLICY user_permissions_insert ON core.user_permissions
  FOR INSERT TO authenticated
  WITH CHECK (
    core.is_super_admin()
    OR (
      branch_id IS NOT NULL
      AND branch_id IN (SELECT core.user_branch_ids())
      AND core.has_permission('core.roles.write', branch_id)
    )
  );

CREATE POLICY user_permissions_update ON core.user_permissions
  FOR UPDATE TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR (
        branch_id IS NOT NULL
        AND branch_id IN (SELECT core.user_branch_ids())
        AND core.has_permission('core.roles.write', branch_id)
      )
    )
  )
  WITH CHECK (
    core.is_super_admin()
    OR (
      branch_id IS NOT NULL
      AND branch_id IN (SELECT core.user_branch_ids())
      AND core.has_permission('core.roles.write', branch_id)
    )
  );

-- modules
CREATE POLICY modules_select ON core.modules
  FOR SELECT TO authenticated
  USING (deleted_at IS NULL);

CREATE POLICY modules_write ON core.modules
  FOR ALL TO authenticated
  USING (core.is_super_admin())
  WITH CHECK (core.is_super_admin());

-- branch_modules
CREATE POLICY branch_modules_select ON core.branch_modules
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR branch_id IN (SELECT core.user_branch_ids())
    )
  );

CREATE POLICY branch_modules_insert ON core.branch_modules
  FOR INSERT TO authenticated
  WITH CHECK (
    core.is_super_admin()
    OR (
      branch_id IN (SELECT core.user_branch_ids())
      AND core.has_permission('core.modules.write', branch_id)
    )
  );

CREATE POLICY branch_modules_update ON core.branch_modules
  FOR UPDATE TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR (
        branch_id IN (SELECT core.user_branch_ids())
        AND core.has_permission('core.modules.write', branch_id)
      )
    )
  )
  WITH CHECK (
    core.is_super_admin()
    OR (
      branch_id IN (SELECT core.user_branch_ids())
      AND core.has_permission('core.modules.write', branch_id)
    )
  );

-- audit_log (read only for authorized roles; writes happen via SECURITY DEFINER triggers/RPCs)
CREATE POLICY audit_log_select ON core.audit_log
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR core.is_chairman()
      OR (
        branch_id IS NOT NULL
        AND branch_id IN (SELECT core.user_branch_ids())
        AND core.has_permission('core.audit.read', branch_id)
      )
    )
  );

-- events
CREATE POLICY events_select ON core.events
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR core.is_chairman()
      OR (
        branch_id IS NOT NULL
        AND branch_id IN (SELECT core.user_branch_ids())
        AND core.has_permission('core.audit.read', branch_id)
      )
    )
  );

CREATE POLICY events_insert ON core.events
  FOR INSERT TO authenticated
  WITH CHECK (
    core.is_super_admin()
    OR (branch_id IS NOT NULL AND branch_id IN (SELECT core.user_branch_ids()))
  );

-- notification_channels
CREATE POLICY notification_channels_select ON core.notification_channels
  FOR SELECT TO authenticated
  USING (deleted_at IS NULL);

CREATE POLICY notification_channels_write ON core.notification_channels
  FOR ALL TO authenticated
  USING (core.is_super_admin())
  WITH CHECK (core.is_super_admin());

-- notifications
CREATE POLICY notifications_select ON core.notifications
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      recipient_staff_id = core.current_staff_id()
      OR core.is_super_admin()
    )
  );

CREATE POLICY notifications_insert ON core.notifications
  FOR INSERT TO authenticated
  WITH CHECK (
    core.is_super_admin()
    OR recipient_staff_id = core.current_staff_id()
  );

CREATE POLICY notifications_update ON core.notifications
  FOR UPDATE TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      recipient_staff_id = core.current_staff_id()
      OR core.is_super_admin()
    )
  )
  WITH CHECK (
    recipient_staff_id = core.current_staff_id()
    OR core.is_super_admin()
  );

-- files
CREATE POLICY files_select ON core.files
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR (
        bucket = 'nkps-sensitive'
        AND branch_id IS NOT NULL
        AND branch_id IN (SELECT core.user_branch_ids())
        AND core.has_permission('students.sensitive.view', branch_id)
      )
      OR (
        bucket = 'nkps-private'
        AND (
          owner_id = core.current_staff_id()
          OR (
            branch_id IN (SELECT core.user_branch_ids())
            AND (
              core.is_chairman()
              OR core.has_permission('core.files.read', branch_id)
            )
          )
        )
      )
    )
  );

CREATE POLICY files_insert ON core.files
  FOR INSERT TO authenticated
  WITH CHECK (
    core.is_super_admin()
    OR (
      owner_id = core.current_staff_id()
      AND branch_id IS NOT NULL
      AND branch_id IN (SELECT core.user_branch_ids())
      AND core.has_permission('core.files.write', branch_id)
    )
  );

CREATE POLICY files_update ON core.files
  FOR UPDATE TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR (
        owner_id = core.current_staff_id()
        AND branch_id IN (SELECT core.user_branch_ids())
        AND core.has_permission('core.files.write', branch_id)
      )
    )
  )
  WITH CHECK (
    core.is_super_admin()
    OR (
      owner_id = core.current_staff_id()
      AND branch_id IN (SELECT core.user_branch_ids())
      AND core.has_permission('core.files.write', branch_id)
    )
  );

-- settings
CREATE POLICY settings_select ON core.settings
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      branch_id IS NULL
      OR core.is_super_admin()
      OR branch_id IN (SELECT core.user_branch_ids())
    )
  );

CREATE POLICY settings_insert ON core.settings
  FOR INSERT TO authenticated
  WITH CHECK (
    core.is_super_admin()
    OR (
      branch_id IS NOT NULL
      AND branch_id IN (SELECT core.user_branch_ids())
      AND core.has_permission('core.settings.write', branch_id)
    )
  );

CREATE POLICY settings_update ON core.settings
  FOR UPDATE TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR (
        branch_id IS NOT NULL
        AND branch_id IN (SELECT core.user_branch_ids())
        AND core.has_permission('core.settings.write', branch_id)
      )
    )
  )
  WITH CHECK (
    core.is_super_admin()
    OR (
      branch_id IS NOT NULL
      AND branch_id IN (SELECT core.user_branch_ids())
      AND core.has_permission('core.settings.write', branch_id)
    )
  );
