-- ============================================================================
-- M00 Foundation: Sensitive Bucket Hardening
--
-- PLAN section 3.4 says the `nkps-sensitive` bucket has the same access rules
-- as sensitive student data. Uploading into it must therefore require
-- `students.sensitive.view`, not only `core.files.write`.
-- ============================================================================

-- 1. Bucket-aware file authorization for the Cloudflare Worker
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
        AND v_file.branch_id IS NOT NULL
        AND v_file.branch_id IN (SELECT core.user_branch_ids())
        AND (
          (
            v_file.bucket = 'nkps-private'
            AND core.has_permission('core.files.write', v_file.branch_id)
          )
          OR (
            v_file.bucket = 'nkps-sensitive'
            AND core.has_permission('students.sensitive.view', v_file.branch_id)
          )
        )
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

-- 2. Bucket-aware upload confirmation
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
    OR v_file.branch_id IS NULL
    OR NOT (v_file.branch_id IN (SELECT core.user_branch_ids()))
    OR NOT (
      (
        v_file.bucket = 'nkps-private'
        AND core.has_permission('core.files.write', v_file.branch_id)
      )
      OR (
        v_file.bucket = 'nkps-sensitive'
        AND core.has_permission('students.sensitive.view', v_file.branch_id)
      )
    )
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

-- 3. Bucket-aware RLS policies for writes
DROP POLICY IF EXISTS files_insert ON core.files;
CREATE POLICY files_insert ON core.files
  FOR INSERT TO authenticated
  WITH CHECK (
    core.is_super_admin()
    OR (
      owner_id = core.current_staff_id()
      AND branch_id IS NOT NULL
      AND branch_id IN (SELECT core.user_branch_ids())
      AND (
        (
          bucket = 'nkps-private'
          AND core.has_permission('core.files.write', branch_id)
        )
        OR (
          bucket = 'nkps-sensitive'
          AND core.has_permission('students.sensitive.view', branch_id)
        )
      )
    )
  );

DROP POLICY IF EXISTS files_update ON core.files;
CREATE POLICY files_update ON core.files
  FOR UPDATE TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR (
        owner_id = core.current_staff_id()
        AND branch_id IS NOT NULL
        AND branch_id IN (SELECT core.user_branch_ids())
        AND (
          (
            bucket = 'nkps-private'
            AND core.has_permission('core.files.write', branch_id)
          )
          OR (
            bucket = 'nkps-sensitive'
            AND core.has_permission('students.sensitive.view', branch_id)
          )
        )
      )
    )
  )
  WITH CHECK (
    core.is_super_admin()
    OR (
      owner_id = core.current_staff_id()
      AND branch_id IS NOT NULL
      AND branch_id IN (SELECT core.user_branch_ids())
      AND (
        (
          bucket = 'nkps-private'
          AND core.has_permission('core.files.write', branch_id)
        )
        OR (
          bucket = 'nkps-sensitive'
          AND core.has_permission('students.sensitive.view', branch_id)
        )
      )
    )
  );
