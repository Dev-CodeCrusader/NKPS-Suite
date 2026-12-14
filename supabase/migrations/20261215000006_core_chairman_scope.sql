-- ============================================================================
-- M00 Foundation: Chairman Read Scope
--
-- The milestone requires "Chairman can read across all branches". The read
-- RLS policies already bypass branch scope for chairmen, but
-- core.has_permission() must agree so UI gating and RPCs behave the same.
-- Chairman role permissions (read-only in the seed) apply to every branch.
-- ============================================================================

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

  -- Check role permissions through active branch assignments.
  -- Chairmen apply their (read-focused) role permissions across all branches.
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
      AND (
        p_branch_id IS NULL
        OR sba.branch_id = p_branch_id
        OR core.is_chairman()
      )
  );
END;
$$;
