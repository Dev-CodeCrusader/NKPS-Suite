-- ============================================================================
-- M00 Foundation: Policy Cleanup (split FOR ALL) & Foreign Key Indexes
-- ============================================================================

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

-- Replace FOR ALL policies so SELECT does not have duplicate permissive policies
DROP POLICY IF EXISTS roles_write ON core.roles;
CREATE POLICY roles_insert ON core.roles FOR INSERT TO authenticated WITH CHECK (core.is_super_admin());
CREATE POLICY roles_update ON core.roles FOR UPDATE TO authenticated USING (core.is_super_admin()) WITH CHECK (core.is_super_admin());
CREATE POLICY roles_delete ON core.roles FOR DELETE TO authenticated USING (core.is_super_admin());

DROP POLICY IF EXISTS permissions_write ON core.permissions;
CREATE POLICY permissions_insert ON core.permissions FOR INSERT TO authenticated WITH CHECK (core.is_super_admin());
CREATE POLICY permissions_update ON core.permissions FOR UPDATE TO authenticated USING (core.is_super_admin()) WITH CHECK (core.is_super_admin());
CREATE POLICY permissions_delete ON core.permissions FOR DELETE TO authenticated USING (core.is_super_admin());

DROP POLICY IF EXISTS modules_write ON core.modules;
CREATE POLICY modules_insert ON core.modules FOR INSERT TO authenticated WITH CHECK (core.is_super_admin());
CREATE POLICY modules_update ON core.modules FOR UPDATE TO authenticated USING (core.is_super_admin()) WITH CHECK (core.is_super_admin());
CREATE POLICY modules_delete ON core.modules FOR DELETE TO authenticated USING (core.is_super_admin());

DROP POLICY IF EXISTS notification_channels_write ON core.notification_channels;
CREATE POLICY notification_channels_insert ON core.notification_channels FOR INSERT TO authenticated WITH CHECK (core.is_super_admin());
CREATE POLICY notification_channels_update ON core.notification_channels FOR UPDATE TO authenticated USING (core.is_super_admin()) WITH CHECK (core.is_super_admin());
CREATE POLICY notification_channels_delete ON core.notification_channels FOR DELETE TO authenticated USING (core.is_super_admin());

-- Covering indexes for foreign keys
CREATE INDEX IF NOT EXISTS branch_modules_module_id_idx ON core.branch_modules (module_id);
CREATE INDEX IF NOT EXISTS events_actor_staff_id_idx ON core.events (actor_staff_id);
CREATE INDEX IF NOT EXISTS files_owner_id_idx ON core.files (owner_id);
CREATE INDEX IF NOT EXISTS notifications_branch_id_idx ON core.notifications (branch_id);
CREATE INDEX IF NOT EXISTS notifications_event_id_idx ON core.notifications (event_id);
CREATE INDEX IF NOT EXISTS role_permissions_permission_id_idx ON core.role_permissions (permission_id);
CREATE INDEX IF NOT EXISTS settings_branch_id_idx ON core.settings (branch_id);
CREATE INDEX IF NOT EXISTS sba_role_id_idx ON core.staff_branch_assignments (role_id);
CREATE INDEX IF NOT EXISTS user_permissions_branch_id_idx ON core.user_permissions (branch_id);
CREATE INDEX IF NOT EXISTS user_permissions_granted_by_idx ON core.user_permissions (granted_by);
CREATE INDEX IF NOT EXISTS user_permissions_permission_id_idx ON core.user_permissions (permission_id);
