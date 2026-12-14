-- ============================================================================
-- M00 Foundation: Schemas, Core Tables, Indexes, and Realtime
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- Module schemas (isolated per module)
CREATE SCHEMA IF NOT EXISTS core;
CREATE SCHEMA IF NOT EXISTS attendance;
CREATE SCHEMA IF NOT EXISTS academics;
CREATE SCHEMA IF NOT EXISTS exams;
CREATE SCHEMA IF NOT EXISTS print;
CREATE SCHEMA IF NOT EXISTS messaging;
CREATE SCHEMA IF NOT EXISTS mail;
CREATE SCHEMA IF NOT EXISTS letters;

-- Schema access for Supabase PostgREST roles
GRANT USAGE ON SCHEMA core TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA attendance, academics, exams, print, messaging, mail, letters TO authenticated, service_role;

-- Generic updated_at trigger helper
CREATE OR REPLACE FUNCTION core.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = core, public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- 1. Branches
CREATE TABLE core.branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  code text NOT NULL,
  address text,
  latitude double precision,
  longitude double precision,
  geofence_radius_m integer CHECK (geofence_radius_m IS NULL OR geofence_radius_m > 0),
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  letterhead_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE UNIQUE INDEX branches_code_unique_idx
  ON core.branches (upper(code))
  WHERE deleted_at IS NULL;

-- 2. Roles
CREATE TABLE core.roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL,
  display_name text NOT NULL,
  description text,
  is_system boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE UNIQUE INDEX roles_key_unique_idx
  ON core.roles (key)
  WHERE deleted_at IS NULL;

-- 3. Permissions
CREATE TABLE core.permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL,
  module_key text NOT NULL,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz,
  CONSTRAINT permissions_key_format_chk CHECK (key ~ '^[a-z0-9_]+(\.[a-z0-9_]+){1,2}$')
);

CREATE UNIQUE INDEX permissions_key_unique_idx
  ON core.permissions (key)
  WHERE deleted_at IS NULL;

CREATE INDEX permissions_module_idx
  ON core.permissions (module_key)
  WHERE deleted_at IS NULL;

-- 4. Role Permissions
CREATE TABLE core.role_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role_id uuid NOT NULL REFERENCES core.roles(id) ON DELETE CASCADE,
  permission_id uuid NOT NULL REFERENCES core.permissions(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE UNIQUE INDEX role_permissions_unique_idx
  ON core.role_permissions (role_id, permission_id)
  WHERE deleted_at IS NULL;

-- 5. Staff
CREATE TABLE core.staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  full_name text NOT NULL,
  email text NOT NULL,
  phone text,
  employee_code text,
  must_change_password boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE UNIQUE INDEX staff_email_unique_idx
  ON core.staff (lower(email))
  WHERE deleted_at IS NULL;

CREATE INDEX staff_user_id_idx
  ON core.staff (user_id)
  WHERE deleted_at IS NULL;

-- 6. Staff Branch Assignments
CREATE TABLE core.staff_branch_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid NOT NULL REFERENCES core.staff(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES core.branches(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES core.roles(id) ON DELETE RESTRICT,
  designation text,
  active_from date NOT NULL DEFAULT CURRENT_DATE,
  active_to date,
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz,
  CONSTRAINT sba_active_dates_chk CHECK (active_to IS NULL OR active_to >= active_from)
);

CREATE INDEX sba_staff_branch_idx
  ON core.staff_branch_assignments (staff_id, branch_id)
  WHERE deleted_at IS NULL;

CREATE INDEX sba_branch_idx
  ON core.staff_branch_assignments (branch_id)
  WHERE deleted_at IS NULL;

-- 7. User Permissions (per-user grants with optional expiry & granter)
CREATE TABLE core.user_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid NOT NULL REFERENCES core.staff(id) ON DELETE CASCADE,
  permission_id uuid NOT NULL REFERENCES core.permissions(id) ON DELETE CASCADE,
  branch_id uuid REFERENCES core.branches(id) ON DELETE CASCADE,
  granted boolean NOT NULL DEFAULT true,
  granted_by uuid REFERENCES core.staff(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE INDEX user_permissions_staff_idx
  ON core.user_permissions (staff_id, permission_id)
  WHERE deleted_at IS NULL;

-- 8. Modules Registry
CREATE TABLE core.modules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL,
  name text NOT NULL,
  description text,
  icon text,
  sort_order integer NOT NULL DEFAULT 0,
  is_core boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE UNIQUE INDEX modules_key_unique_idx
  ON core.modules (key)
  WHERE deleted_at IS NULL;

-- 9. Branch Modules
CREATE TABLE core.branch_modules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES core.branches(id) ON DELETE CASCADE,
  module_id uuid NOT NULL REFERENCES core.modules(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE UNIQUE INDEX branch_modules_unique_idx
  ON core.branch_modules (branch_id, module_id)
  WHERE deleted_at IS NULL;

-- 10. Audit Log
CREATE TABLE core.audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid,
  actor_staff_id uuid,
  branch_id uuid,
  action text NOT NULL CHECK (action IN ('INSERT', 'UPDATE', 'DELETE', 'VIEW', 'AUTH', 'SYSTEM')),
  schema_name text NOT NULL,
  table_name text NOT NULL,
  record_id uuid,
  old_values jsonb,
  new_values jsonb,
  reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE INDEX audit_log_created_idx ON core.audit_log (created_at DESC);
CREATE INDEX audit_log_branch_idx ON core.audit_log (branch_id, created_at DESC);
CREATE INDEX audit_log_table_record_idx ON core.audit_log (table_name, record_id);

-- 11. Events Outbox
CREATE TABLE core.events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type text NOT NULL,
  branch_id uuid REFERENCES core.branches(id) ON DELETE SET NULL,
  actor_staff_id uuid REFERENCES core.staff(id) ON DELETE SET NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'processed', 'failed')),
  processed_at timestamptz,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE INDEX events_status_created_idx ON core.events (status, created_at) WHERE deleted_at IS NULL;
CREATE INDEX events_branch_idx ON core.events (branch_id, created_at DESC) WHERE deleted_at IS NULL;

-- 12. Notification Channels
CREATE TABLE core.notification_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('in_app', 'push', 'whatsapp', 'email')),
  enabled boolean NOT NULL DEFAULT false,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE UNIQUE INDEX notification_channels_unique_idx
  ON core.notification_channels (channel)
  WHERE deleted_at IS NULL;

-- 13. Notifications
CREATE TABLE core.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_staff_id uuid NOT NULL REFERENCES core.staff(id) ON DELETE CASCADE,
  branch_id uuid REFERENCES core.branches(id) ON DELETE SET NULL,
  title text NOT NULL,
  body text NOT NULL,
  link text,
  channel text NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app', 'push', 'whatsapp', 'email')),
  read_at timestamptz,
  event_id uuid REFERENCES core.events(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE INDEX notifications_recipient_idx
  ON core.notifications (recipient_staff_id, read_at, created_at DESC)
  WHERE deleted_at IS NULL;

-- 14. Files
CREATE TABLE core.files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  r2_key text NOT NULL,
  bucket text NOT NULL CHECK (bucket IN ('nkps-private', 'nkps-sensitive')),
  storage_tier text NOT NULL DEFAULT 'hot' CHECK (storage_tier IN ('hot', 'archive')),
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  original_size_bytes bigint NOT NULL CHECK (original_size_bytes >= 0),
  sha256 text NOT NULL,
  mime text NOT NULL,
  original_filename text,
  module_key text NOT NULL DEFAULT 'core',
  file_kind text NOT NULL DEFAULT 'general',
  owner_id uuid REFERENCES core.staff(id) ON DELETE SET NULL,
  branch_id uuid REFERENCES core.branches(id) ON DELETE SET NULL,
  retention_rule text NOT NULL DEFAULT 'standard',
  archived_at timestamptz,
  upload_confirmed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE UNIQUE INDEX files_r2_key_unique_idx ON core.files (r2_key) WHERE deleted_at IS NULL;
CREATE INDEX files_dedup_idx ON core.files (sha256, bucket, branch_id) WHERE deleted_at IS NULL AND upload_confirmed = true;
CREATE INDEX files_usage_idx ON core.files (branch_id, module_key, file_kind) WHERE deleted_at IS NULL AND upload_confirmed = true;

-- 15. Settings
CREATE TABLE core.settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid REFERENCES core.branches(id) ON DELETE CASCADE,
  key text NOT NULL,
  value jsonb NOT NULL,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE UNIQUE INDEX settings_branch_key_unique_idx
  ON core.settings (COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), key)
  WHERE deleted_at IS NULL;

-- Attach updated_at triggers to every core table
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
    'audit_log',
    'events',
    'notification_channels',
    'notifications',
    'files',
    'settings'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON core.%I FOR EACH ROW EXECUTE FUNCTION core.set_updated_at();',
      t, t
    );
  END LOOP;
END $$;

-- Table privileges (RLS filters rows for authenticated; anon gets no table access)
REVOKE ALL ON ALL TABLES IN SCHEMA core FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA core TO authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA core TO service_role;

-- Realtime for notifications
ALTER PUBLICATION supabase_realtime ADD TABLE core.notifications;
