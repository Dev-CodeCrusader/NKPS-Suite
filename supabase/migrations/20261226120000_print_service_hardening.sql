-- ============================================================================
-- M02 Print Service hardening (2026-12-26)
--
-- - Sensitive-bucket print jobs require students.sensitive.view
-- - Server-side page/range effective page counts, concurrency locks and a
--   pre-print authorization RPC so conversion page counts cannot bypass
--   daily limits or the approval threshold
-- - Print jobs never auto-retry (max_attempts = 1) so a job cannot print twice
-- - Printer sync does not spam audit logs, new printers start inactive, and
--   absent printers lose the default flag
-- - Agents report tool readiness in heartbeats; portal can surface it
-- - Printer hard-delete is revoked in favour of deactivation/soft-delete
-- - Effective limit/printer/readiness RPCs for the Upload & Print screen
-- ============================================================================

-- 1. Agent tool readiness reported in heartbeats
ALTER TABLE core.agents
  ADD COLUMN IF NOT EXISTS tools jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'agents_tools_object_check'
      AND conrelid = 'core.agents'::regclass
  ) THEN
    ALTER TABLE core.agents
      ADD CONSTRAINT agents_tools_object_check CHECK (jsonb_typeof(tools) = 'object');
  END IF;
END $$;

-- Recreate the roster view so it exposes the new `tools` column.
DROP VIEW IF EXISTS core.agent_status;
CREATE VIEW core.agent_status
WITH (security_invoker = true) AS
SELECT
  a.*,
  (
    a.last_heartbeat_at IS NOT NULL
    AND a.is_active
    AND a.revoked_at IS NULL
    AND a.last_heartbeat_at > now() - make_interval(
      secs => GREATEST(30, core.get_setting_int('agent_offline_after_seconds', a.branch_id, 150))
    )
  ) AS is_online,
  (
    SELECT count(*)::integer
    FROM core.agent_jobs j
    WHERE j.agent_id = a.id
      AND j.status IN ('queued', 'claimed', 'running')
      AND j.deleted_at IS NULL
  ) AS active_job_count
FROM core.agents a;

REVOKE ALL ON core.agent_status FROM PUBLIC;
GRANT SELECT ON core.agent_status TO authenticated, service_role;

CREATE OR REPLACE FUNCTION core.agent_heartbeat(p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_agent core.agents%ROWTYPE;
  v_payload jsonb := COALESCE(p_payload, '{}'::jsonb);
BEGIN
  IF NOT core.is_agent_active() THEN
    RAISE EXCEPTION 'Agent is not active or has been revoked.' USING ERRCODE = '28000';
  END IF;

  UPDATE core.agents
  SET hostname = COALESCE(NULLIF(btrim(v_payload ->> 'hostname'), ''), hostname),
      version = COALESCE(NULLIF(btrim(v_payload ->> 'version'), ''), version),
      platform = COALESCE(NULLIF(btrim(v_payload ->> 'platform'), ''), platform),
      capabilities = CASE
        WHEN jsonb_typeof(v_payload -> 'capabilities') = 'array' THEN v_payload -> 'capabilities'
        ELSE capabilities
      END,
      tools = CASE
        WHEN jsonb_typeof(v_payload -> 'tools') = 'object' THEN v_payload -> 'tools'
        ELSE tools
      END,
      free_disk_bytes = CASE
        WHEN (v_payload ->> 'freeDiskBytes') ~ '^\d{1,15}$' THEN (v_payload ->> 'freeDiskBytes')::bigint
        ELSE free_disk_bytes
      END,
      last_heartbeat_at = now()
  WHERE id = core.current_agent_id()
  RETURNING * INTO v_agent;

  RETURN jsonb_build_object(
    'ok', true,
    'agent_id', v_agent.id,
    'branch_id', v_agent.branch_id,
    'auth_epoch', v_agent.auth_epoch,
    'server_time', now()
  );
END;
$$;

-- 2. Staff-level permission helper (used by agent file authorization)
CREATE OR REPLACE FUNCTION core.staff_has_permission(
  p_staff_id uuid,
  p_key text,
  p_branch_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_has_explicit_deny boolean;
  v_has_explicit_grant boolean;
  v_is_chairman boolean;
BEGIN
  IF p_staff_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM core.staff s
    WHERE s.id = p_staff_id
      AND s.is_active = true
      AND s.deleted_at IS NULL
  ) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM core.staff_branch_assignments sba
    JOIN core.roles r ON r.id = sba.role_id AND r.deleted_at IS NULL
    WHERE sba.staff_id = p_staff_id
      AND sba.deleted_at IS NULL
      AND sba.active_from <= CURRENT_DATE
      AND (sba.active_to IS NULL OR sba.active_to >= CURRENT_DATE)
      AND r.key = 'super_admin'
  ) THEN
    RETURN true;
  END IF;

  SELECT
    bool_or(up.granted = false),
    bool_or(up.granted = true)
  INTO v_has_explicit_deny, v_has_explicit_grant
  FROM core.user_permissions up
  JOIN core.permissions p
    ON p.id = up.permission_id
   AND p.deleted_at IS NULL
  WHERE up.staff_id = p_staff_id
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

  SELECT EXISTS (
    SELECT 1
    FROM core.staff_branch_assignments sba
    JOIN core.roles r ON r.id = sba.role_id AND r.deleted_at IS NULL
    WHERE sba.staff_id = p_staff_id
      AND sba.deleted_at IS NULL
      AND sba.active_from <= CURRENT_DATE
      AND (sba.active_to IS NULL OR sba.active_to >= CURRENT_DATE)
      AND r.key = 'chairman'
  ) INTO v_is_chairman;

  RETURN EXISTS (
    SELECT 1
    FROM core.staff_branch_assignments sba
    JOIN core.role_permissions rp
      ON rp.role_id = sba.role_id
     AND rp.deleted_at IS NULL
    JOIN core.permissions p
      ON p.id = rp.permission_id
     AND p.deleted_at IS NULL
    WHERE sba.staff_id = p_staff_id
      AND sba.deleted_at IS NULL
      AND sba.active_from <= CURRENT_DATE
      AND (sba.active_to IS NULL OR sba.active_to >= CURRENT_DATE)
      AND p.key = p_key
      AND (
        p_branch_id IS NULL
        OR sba.branch_id = p_branch_id
        OR v_is_chairman
      )
  );
END;
$$;

-- 3. Print helpers
CREATE OR REPLACE FUNCTION print.page_range_valid(p_range text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = print, public
AS $$
DECLARE
  v_part text;
  v_bounds text[];
  v_start integer;
  v_end integer;
BEGIN
  IF p_range IS NULL OR p_range = '' THEN
    RETURN true;
  END IF;
  IF char_length(p_range) > 500 THEN
    RETURN false;
  END IF;
  IF p_range !~ '^\d{1,7}(-\d{0,7})?(,\d{1,7}(-\d{0,7})?)*$' THEN
    RETURN false;
  END IF;
  FOREACH v_part IN ARRAY string_to_array(p_range, ',') LOOP
    v_bounds := string_to_array(v_part, '-');
    v_start := v_bounds[1]::integer;
    IF v_start < 1 OR v_start > 1000000 THEN
      RETURN false;
    END IF;
    IF array_length(v_bounds, 1) = 2 AND COALESCE(v_bounds[2], '') <> '' THEN
      v_end := v_bounds[2]::integer;
      IF v_end < v_start OR v_end > 1000000 THEN
        RETURN false;
      END IF;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION print.page_range_count(p_range text, p_page_count integer)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
SET search_path = print, public
AS $$
DECLARE
  v_pages integer;
  v_s integer;
  v_e integer;
  v_cur_s integer;
  v_cur_e integer;
  v_total integer := 0;
BEGIN
  v_pages := GREATEST(LEAST(COALESCE(p_page_count, 1), 1000000), 1);
  IF p_range IS NULL OR p_range = '' OR NOT print.page_range_valid(p_range) THEN
    RETURN v_pages;
  END IF;

  FOR v_s, v_e IN
    SELECT s, e
    FROM (
      SELECT
        split_part(part, '-', 1)::integer AS s,
        LEAST(
          CASE
            WHEN strpos(part, '-') = 0 THEN split_part(part, '-', 1)::integer
            WHEN split_part(part, '-', 2) = '' THEN v_pages
            ELSE split_part(part, '-', 2)::integer
          END,
          v_pages
        ) AS e
      FROM unnest(string_to_array(p_range, ',')) AS part
    ) AS ranges
    WHERE s <= v_pages AND e >= s
    ORDER BY s, e
  LOOP
    IF v_cur_s IS NULL THEN
      v_cur_s := v_s;
      v_cur_e := v_e;
    ELSIF v_s <= v_cur_e + 1 THEN
      v_cur_e := GREATEST(v_cur_e, v_e);
    ELSE
      v_total := v_total + (v_cur_e - v_cur_s + 1);
      v_cur_s := v_s;
      v_cur_e := v_e;
    END IF;
  END LOOP;

  IF v_cur_s IS NOT NULL THEN
    v_total := v_total + (v_cur_e - v_cur_s + 1);
  END IF;
  RETURN GREATEST(v_total, 1);
END;
$$;

CREATE OR REPLACE FUNCTION print.agent_is_online(p_agent_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM core.agents a
    WHERE a.id = p_agent_id
      AND a.deleted_at IS NULL
      AND a.is_active = true
      AND a.revoked_at IS NULL
      AND a.last_heartbeat_at IS NOT NULL
      AND a.last_heartbeat_at > now() - make_interval(
        secs => GREATEST(30, core.get_setting_int('agent_offline_after_seconds', a.branch_id, 150))
      )
  );
$$;

CREATE OR REPLACE FUNCTION print.daily_pages_used(
  p_staff_id uuid,
  p_branch_id uuid,
  p_exclude_job_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
DECLARE
  v_tz text;
  v_used integer;
BEGIN
  SELECT COALESCE(NULLIF(b.timezone, ''), 'Asia/Kolkata')
  INTO v_tz
  FROM core.branches b
  WHERE b.id = p_branch_id;

  SELECT COALESCE(SUM(
    print.page_range_count(COALESCE(j.page_range, ''), COALESCE(j.page_count, 1)) * j.copies
  ), 0)::integer
  INTO v_used
  FROM print.print_jobs j
  WHERE j.requested_by = p_staff_id
    AND j.branch_id = p_branch_id
    AND j.deleted_at IS NULL
    AND j.status NOT IN ('failed', 'cancelled', 'rejected')
    AND (p_exclude_job_id IS NULL OR j.id <> p_exclude_job_id)
    AND (j.created_at AT TIME ZONE v_tz)::date = (now() AT TIME ZONE v_tz)::date;

  RETURN COALESCE(v_used, 0);
END;
$$;

-- Effective limits for the Upload & Print screen
CREATE OR REPLACE FUNCTION print.get_print_limits(p_branch_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
DECLARE
  v_staff_id uuid;
  v_max_copies integer;
  v_daily_limit integer;
  v_used integer;
  v_threshold integer;
  v_max_upload integer;
BEGIN
  v_staff_id := core.current_staff_id();
  IF v_staff_id IS NULL THEN
    RAISE EXCEPTION 'Active staff profile required';
  END IF;
  IF p_branch_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM core.branches b WHERE b.id = p_branch_id AND b.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Branch not found';
  END IF;
  IF NOT (
    core.is_super_admin()
    OR (
      p_branch_id IN (SELECT core.user_branch_ids())
      AND (
        core.has_permission('print.job.create', p_branch_id)
        OR core.has_permission('print.manage', p_branch_id)
      )
    )
  ) THEN
    RAISE EXCEPTION 'Not authorized to view print limits for this branch';
  END IF;

  v_max_copies := GREATEST(1, LEAST(core.get_setting_int('print_max_copies', p_branch_id, 20), 1000));
  v_daily_limit := GREATEST(0, core.get_setting_int('print_daily_page_limit', p_branch_id, 0));
  v_threshold := GREATEST(0, core.get_setting_int('print_approval_page_threshold', p_branch_id, 0));
  v_max_upload := GREATEST(1, core.get_setting_int('max_upload_size_mb', p_branch_id, 5));
  v_used := print.daily_pages_used(v_staff_id, p_branch_id, NULL);

  RETURN jsonb_build_object(
    'branch_id', p_branch_id,
    'max_copies', v_max_copies,
    'daily_limit', v_daily_limit,
    'used_today', v_used,
    'remaining_pages', CASE WHEN v_daily_limit > 0 THEN GREATEST(v_daily_limit - v_used, 0) ELSE NULL END,
    'approval_threshold', v_threshold,
    'max_upload_size_mb', v_max_upload
  );
END;
$$;

-- Active printers plus their agent online/tool readiness, for Upload & Print
CREATE OR REPLACE FUNCTION print.list_available_printers(p_branch_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
DECLARE
  v_staff_id uuid;
  v_result jsonb;
BEGIN
  v_staff_id := core.current_staff_id();
  IF v_staff_id IS NULL THEN
    RAISE EXCEPTION 'Active staff profile required';
  END IF;
  IF p_branch_id IS NOT NULL AND NOT (
    core.is_super_admin()
    OR (
      p_branch_id IN (SELECT core.user_branch_ids())
      AND (
        core.has_permission('print.job.create', p_branch_id)
        OR core.has_permission('print.manage', p_branch_id)
      )
    )
  ) THEN
    RAISE EXCEPTION 'Not authorized to view printers for this branch';
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', p.id,
      'branch_id', p.branch_id,
      'agent_id', p.agent_id,
      'windows_name', p.windows_name,
      'label', p.label,
      'connection', p.connection,
      'capabilities', p.capabilities,
      'windows_status', p.windows_status,
      'last_seen_at', p.last_seen_at,
      'is_present', p.is_present,
      'is_default', p.is_default,
      'is_active', p.is_active,
      'agent_online', print.agent_is_online(p.agent_id),
      'agent_name', a.name,
      'agent_version', a.version,
      'agent_tools', COALESCE(a.tools, '{}'::jsonb)
    ) ORDER BY p.label
  ), '[]'::jsonb)
  INTO v_result
  FROM print.printers p
  LEFT JOIN core.agents a ON a.id = p.agent_id AND a.deleted_at IS NULL
  WHERE p.deleted_at IS NULL
    AND p.is_active = true
    AND p.is_present = true
    AND (p_branch_id IS NULL OR p.branch_id = p_branch_id)
    AND (
      core.is_super_admin()
      OR (
        p.branch_id IN (SELECT core.user_branch_ids())
        AND (
          core.has_permission('print.job.create', p.branch_id)
          OR core.has_permission('print.manage', p.branch_id)
        )
      )
    );

  RETURN v_result;
END;
$$;

-- Soft-delete a freshly uploaded print file if job creation fails
CREATE OR REPLACE FUNCTION print.discard_uploaded_file(p_file_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
DECLARE
  v_staff_id uuid := core.current_staff_id();
  v_file core.files%ROWTYPE;
BEGIN
  IF v_staff_id IS NULL THEN
    RAISE EXCEPTION 'Active staff profile required';
  END IF;
  SELECT * INTO v_file FROM core.files
  WHERE id = p_file_id AND deleted_at IS NULL AND upload_confirmed = true
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'File not found';
  END IF;
  IF NOT (core.is_super_admin() OR v_file.owner_id = v_staff_id) THEN
    RAISE EXCEPTION 'You can only discard files you uploaded';
  END IF;
  IF v_file.module_key IS DISTINCT FROM 'print' THEN
    RAISE EXCEPTION 'Only print uploads can be discarded here';
  END IF;
  IF EXISTS (
    SELECT 1 FROM print.print_jobs
    WHERE file_id = p_file_id AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'This file is already used by a print job';
  END IF;

  UPDATE core.files SET deleted_at = now() WHERE id = p_file_id;
  RETURN jsonb_build_object('ok', true, 'file_id', p_file_id);
END;
$$;

-- 4. Larger copies constraint (create_print_job clamps to settings, max 1000)
ALTER TABLE print.print_jobs DROP CONSTRAINT IF EXISTS print_jobs_copies_check;
ALTER TABLE print.print_jobs
  ADD CONSTRAINT print_jobs_copies_check CHECK (copies BETWEEN 1 AND 1000);

-- 5. Enqueue: single attempt only (never auto-retry a print job)
CREATE OR REPLACE FUNCTION print.enqueue_print_job(p_print_job_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
DECLARE
  v_print print.print_jobs%ROWTYPE;
  v_printer print.printers%ROWTYPE;
  v_agent core.agents%ROWTYPE;
  v_job_id uuid := gen_random_uuid();
  v_timeout integer;
BEGIN
  SELECT * INTO v_print FROM print.print_jobs
  WHERE id = p_print_job_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Print job not found';
  END IF;
  SELECT * INTO v_printer FROM print.printers
  WHERE id = v_print.printer_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Printer not found';
  END IF;
  IF v_printer.agent_id IS NULL THEN
    RAISE EXCEPTION 'This printer is not linked to a branch agent. Ask IT Admin to run printer discovery.';
  END IF;
  SELECT * INTO v_agent FROM core.agents
  WHERE id = v_printer.agent_id AND deleted_at IS NULL;
  IF NOT FOUND OR v_agent.revoked_at IS NOT NULL OR NOT v_agent.is_active THEN
    RAISE EXCEPTION 'The agent for this printer has been revoked or is inactive.';
  END IF;
  IF NOT print.agent_is_online(v_agent.id) THEN
    RAISE EXCEPTION 'The branch computer agent is offline. Check that the branch computer is switched on and the NKPS Local Agent is running, then try again.';
  END IF;

  v_timeout := GREATEST(30, core.get_setting_int('print_job_timeout_seconds', v_print.branch_id, 300));

  INSERT INTO core.agent_jobs (
    id, branch_id, agent_id, type, payload, status, max_attempts, timeout_seconds, created_by
  ) VALUES (
    v_job_id,
    v_print.branch_id,
    v_printer.agent_id,
    'print',
    print.agent_job_payload(v_print, v_printer),
    'queued',
    1,
    v_timeout,
    auth.uid()
  );

  UPDATE print.print_jobs
  SET agent_job_id = v_job_id,
      status = 'queued',
      error = NULL,
      result = NULL,
      started_at = NULL,
      finished_at = NULL,
      cancelled_at = NULL
  WHERE id = p_print_job_id;

  RETURN v_job_id;
END;
$$;

-- 6. Agent job state sync: do not overwrite pending_approval when the agent
--    stops for approval, and emit completion/failure events with details.
CREATE OR REPLACE FUNCTION print.after_agent_job_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
DECLARE
  v_print print.print_jobs%ROWTYPE;
  v_page_count integer;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'claimed' AND OLD.status = 'queued' THEN
    UPDATE print.print_jobs SET status = 'claimed'
    WHERE agent_job_id = NEW.id AND status = 'queued' AND deleted_at IS NULL;

  ELSIF NEW.status = 'running' THEN
    UPDATE print.print_jobs
    SET status = 'printing', started_at = COALESCE(started_at, now())
    WHERE agent_job_id = NEW.id AND status IN ('queued', 'claimed') AND deleted_at IS NULL;

  ELSIF NEW.status = 'queued' AND OLD.status IN ('claimed', 'running') THEN
    UPDATE print.print_jobs
    SET status = 'queued', error = NEW.error
    WHERE agent_job_id = NEW.id AND status IN ('claimed', 'printing') AND deleted_at IS NULL;

  ELSIF NEW.status = 'done' THEN
    v_page_count := CASE
      WHEN (NEW.result ->> 'pageCount') ~ '^\d{1,7}$' THEN (NEW.result ->> 'pageCount')::integer
      ELSE NULL
    END;
    UPDATE print.print_jobs
    SET status = 'completed',
        finished_at = COALESCE(NEW.finished_at, now()),
        started_at = COALESCE(started_at, NEW.started_at),
        result = NEW.result,
        error = NULL,
        page_count = COALESCE(v_page_count, page_count)
    WHERE agent_job_id = NEW.id
      AND status IN ('queued', 'claimed', 'printing')
      AND deleted_at IS NULL
    RETURNING * INTO v_print;
    IF FOUND THEN
      INSERT INTO core.events (event_type, branch_id, actor_staff_id, payload, created_by)
      VALUES (
        'print.job.completed',
        v_print.branch_id,
        v_print.requested_by,
        jsonb_build_object(
          'print_job_id', v_print.id,
          'agent_job_id', NEW.id,
          'file_id', v_print.file_id,
          'printer_id', v_print.printer_id,
          'requested_by', v_print.requested_by,
          'copies', v_print.copies,
          'colour_mode', v_print.colour_mode,
          'page_count', v_print.page_count,
          'source_module', v_print.source_module,
          'source_id', v_print.source_id,
          'status', 'completed'
        ),
        NEW.created_by
      );
    END IF;

  ELSIF NEW.status = 'failed' THEN
    UPDATE print.print_jobs
    SET status = 'failed',
        finished_at = COALESCE(NEW.finished_at, now()),
        started_at = COALESCE(started_at, NEW.started_at),
        result = NEW.result,
        error = COALESCE(NEW.error, 'Printing failed.')
    WHERE agent_job_id = NEW.id
      AND status NOT IN ('cancelled', 'completed', 'pending_approval')
      AND deleted_at IS NULL
    RETURNING * INTO v_print;
    IF FOUND THEN
      INSERT INTO core.events (event_type, branch_id, actor_staff_id, payload, created_by)
      VALUES (
        'print.job.failed',
        v_print.branch_id,
        v_print.requested_by,
        jsonb_build_object(
          'print_job_id', v_print.id,
          'agent_job_id', NEW.id,
          'file_id', v_print.file_id,
          'printer_id', v_print.printer_id,
          'requested_by', v_print.requested_by,
          'error', v_print.error,
          'source_module', v_print.source_module,
          'source_id', v_print.source_id,
          'status', 'failed'
        ),
        NEW.created_by
      );
    END IF;

  ELSIF NEW.status = 'cancelled' THEN
    UPDATE print.print_jobs
    SET status = 'cancelled',
        cancelled_at = COALESCE(cancelled_at, now()),
        finished_at = COALESCE(finished_at, now()),
        error = COALESCE(error, NEW.error, 'Cancelled')
    WHERE agent_job_id = NEW.id AND status NOT IN ('completed', 'failed', 'cancelled') AND deleted_at IS NULL;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION print.on_agent_updated()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
BEGIN
  IF NEW.revoked_at IS NOT NULL OR NEW.is_active = false THEN
    UPDATE print.printers
    SET is_present = false, is_default = false
    WHERE agent_id = NEW.id AND deleted_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;

-- 7. Create print job (hardened)
CREATE OR REPLACE FUNCTION print.create_print_job(
  p_file_id uuid,
  p_printer_id uuid,
  p_options jsonb DEFAULT '{}'::jsonb,
  p_source_module text DEFAULT 'print',
  p_source_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
DECLARE
  v_staff_id uuid;
  v_staff_name text;
  v_file core.files%ROWTYPE;
  v_printer print.printers%ROWTYPE;
  v_agent core.agents%ROWTYPE;
  v_branch_tz text;
  v_opts jsonb := COALESCE(p_options, '{}'::jsonb);
  v_text text;
  v_copies integer;
  v_max_copies integer;
  v_colour text;
  v_duplex text;
  v_paper text;
  v_orientation text;
  v_fit text;
  v_page_range text;
  v_page_count integer;
  v_effective_pages integer;
  v_daily_limit integer;
  v_used_today integer;
  v_threshold integer;
  v_needs_approval boolean;
  v_print_id uuid := gen_random_uuid();
  v_print print.print_jobs%ROWTYPE;
BEGIN
  v_staff_id := core.current_staff_id();
  IF v_staff_id IS NULL THEN
    RAISE EXCEPTION 'Active staff profile required';
  END IF;
  IF jsonb_typeof(v_opts) <> 'object' THEN
    RAISE EXCEPTION 'Print options must be a JSON object';
  END IF;

  SELECT * INTO v_printer FROM print.printers
  WHERE id = p_printer_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Printer not found';
  END IF;
  IF NOT (core.is_super_admin() OR core.has_permission('print.job.create', v_printer.branch_id)) THEN
    RAISE EXCEPTION 'Not authorized to create print jobs in this branch';
  END IF;
  IF NOT v_printer.is_active THEN
    RAISE EXCEPTION 'This printer is inactive. Choose another printer or enable it in Printers.';
  END IF;
  IF NOT v_printer.is_present THEN
    RAISE EXCEPTION 'This printer is not currently detected on its agent. Run printer discovery or choose another printer.';
  END IF;
  IF v_printer.agent_id IS NULL THEN
    RAISE EXCEPTION 'This printer is not linked to a branch agent. Ask IT Admin to run printer discovery.';
  END IF;
  SELECT * INTO v_agent FROM core.agents WHERE id = v_printer.agent_id AND deleted_at IS NULL;
  IF NOT FOUND OR v_agent.revoked_at IS NOT NULL OR NOT v_agent.is_active THEN
    RAISE EXCEPTION 'The agent for this printer has been revoked or is inactive.';
  END IF;
  IF NOT print.agent_is_online(v_agent.id) THEN
    RAISE EXCEPTION 'The branch computer agent is offline. Check that the branch computer is switched on and the NKPS Local Agent is running, then try again.';
  END IF;

  SELECT * INTO v_file FROM core.files
  WHERE id = p_file_id AND deleted_at IS NULL AND upload_confirmed = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'File not found or upload has not been confirmed';
  END IF;
  IF v_file.branch_id IS DISTINCT FROM v_printer.branch_id THEN
    RAISE EXCEPTION 'File and printer must belong to the same branch';
  END IF;
  IF v_file.bucket = 'nkps-sensitive' THEN
    IF NOT (
      core.is_super_admin()
      OR (
        core.has_permission('students.sensitive.view', v_printer.branch_id)
        AND v_file.branch_id IN (SELECT core.user_branch_ids())
      )
    ) THEN
      RAISE EXCEPTION 'You need permission to view sensitive student data to print this file.';
    END IF;
  ELSIF NOT (
    core.is_super_admin()
    OR v_file.owner_id = v_staff_id
    OR core.has_permission('core.files.read', v_printer.branch_id)
  ) THEN
    RAISE EXCEPTION 'Not authorized to print this file';
  END IF;

  -- Copies
  v_text := btrim(COALESCE(v_opts ->> 'copies', '1'));
  IF v_text !~ '^\d{1,4}$' THEN
    RAISE EXCEPTION 'Copies must be a whole number';
  END IF;
  v_copies := v_text::integer;
  v_max_copies := GREATEST(1, LEAST(core.get_setting_int('print_max_copies', v_printer.branch_id, 20), 1000));
  IF v_copies < 1 OR v_copies > v_max_copies THEN
    RAISE EXCEPTION 'Copies must be between 1 and %', v_max_copies;
  END IF;

  -- Colour / duplex / paper / orientation / fit
  v_colour := lower(btrim(COALESCE(NULLIF(v_opts ->> 'colourMode', ''), 'monochrome')));
  IF v_colour NOT IN ('monochrome', 'colour') THEN
    RAISE EXCEPTION 'Colour mode must be monochrome or colour';
  END IF;
  IF v_colour = 'colour' THEN
    IF COALESCE((v_printer.capabilities ->> 'colour')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'This printer does not support colour printing.';
    END IF;
    IF NOT (core.is_super_admin() OR core.has_permission('print.colour.use', v_printer.branch_id)) THEN
      RAISE EXCEPTION 'You do not have permission to print in colour.';
    END IF;
  END IF;

  v_duplex := lower(btrim(COALESCE(NULLIF(v_opts ->> 'duplexMode', ''), 'simplex')));
  IF v_duplex NOT IN ('simplex', 'duplexshort', 'duplexlong') THEN
    RAISE EXCEPTION 'Duplex mode is not valid';
  END IF;
  IF v_duplex <> 'simplex' AND COALESCE((v_printer.capabilities ->> 'duplex')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'This printer does not support double-sided printing.';
  END IF;

  v_paper := upper(btrim(COALESCE(NULLIF(v_opts ->> 'paperSize', ''), 'A4')));
  IF NOT EXISTS (
    SELECT 1
    FROM jsonb_array_elements_text(v_printer.capabilities -> 'paperSizes') AS s(value)
    WHERE upper(s.value) = v_paper
  ) THEN
    RAISE EXCEPTION 'This printer does not support % paper.', v_paper;
  END IF;

  v_orientation := lower(btrim(COALESCE(NULLIF(v_opts ->> 'orientation', ''), 'auto')));
  IF v_orientation NOT IN ('auto', 'portrait', 'landscape') THEN
    RAISE EXCEPTION 'Orientation is not valid';
  END IF;

  v_fit := lower(btrim(COALESCE(NULLIF(v_opts ->> 'fit', ''), 'fit')));
  IF v_fit NOT IN ('fit', 'shrink', 'noscale') THEN
    RAISE EXCEPTION 'Fit mode is not valid';
  END IF;

  v_page_range := regexp_replace(COALESCE(v_opts ->> 'pageRange', ''), '\s+', '', 'g');
  v_page_range := regexp_replace(v_page_range, ',+', ',', 'g');
  v_page_range := btrim(v_page_range, ',');
  IF NOT print.page_range_valid(v_page_range) THEN
    RAISE EXCEPTION 'Page range is not valid. Use examples like 1-3,5.';
  END IF;

  v_text := btrim(COALESCE(NULLIF(v_opts ->> 'pageCount', ''), '1'));
  IF v_text !~ '^\d{1,7}$' THEN
    RAISE EXCEPTION 'Page count must be a positive whole number';
  END IF;
  v_page_count := v_text::integer;
  IF v_page_count < 1 OR v_page_count > 1000000 THEN
    RAISE EXCEPTION 'Page count must be between 1 and 1000000';
  END IF;
  v_effective_pages := print.page_range_count(v_page_range, v_page_count) * v_copies;

  SELECT COALESCE(NULLIF(b.timezone, ''), 'Asia/Kolkata') INTO v_branch_tz
  FROM core.branches b WHERE b.id = v_printer.branch_id;

  -- Serialize daily usage checks for this user/branch/day.
  PERFORM pg_advisory_xact_lock(hashtext(
    v_staff_id::text || ':' || v_printer.branch_id::text || ':' || (now() AT TIME ZONE v_branch_tz)::date::text
  ));

  -- Daily page limit per user per branch (0 disables the limit)
  v_daily_limit := GREATEST(0, core.get_setting_int('print_daily_page_limit', v_printer.branch_id, 0));
  IF v_daily_limit > 0 THEN
    v_used_today := print.daily_pages_used(v_staff_id, v_printer.branch_id, NULL);
    IF v_used_today + v_effective_pages > v_daily_limit THEN
      RAISE EXCEPTION 'Daily print page limit reached (% pages per day, % already used today).', v_daily_limit, v_used_today;
    END IF;
  END IF;

  v_threshold := GREATEST(0, core.get_setting_int('print_approval_page_threshold', v_printer.branch_id, 0));
  v_needs_approval := v_threshold > 0 AND v_effective_pages > v_threshold;

  SELECT full_name INTO v_staff_name FROM core.staff WHERE id = v_staff_id;

  INSERT INTO print.print_jobs (
    id, branch_id, file_id, printer_id, requested_by, requested_by_name,
    file_name, file_mime, copies, colour_mode, duplex_mode, paper_size,
    orientation, fit, page_range, page_count, options, status, needs_approval,
    source_module, source_id, created_by
  ) VALUES (
    v_print_id,
    v_printer.branch_id,
    v_file.id,
    v_printer.id,
    v_staff_id,
    COALESCE(v_staff_name, 'Staff'),
    COALESCE(NULLIF(v_file.original_filename, ''), 'document'),
    v_file.mime,
    v_copies,
    v_colour,
    v_duplex,
    v_paper,
    v_orientation,
    v_fit,
    v_page_range,
    v_page_count,
    jsonb_build_object(
      'copies', v_copies,
      'colourMode', v_colour,
      'duplexMode', v_duplex,
      'paperSize', v_paper,
      'orientation', v_orientation,
      'fit', v_fit,
      'pageRange', v_page_range,
      'pageCount', v_page_count
    ),
    CASE WHEN v_needs_approval THEN 'pending_approval' ELSE 'queued' END,
    v_needs_approval,
    COALESCE(NULLIF(btrim(p_source_module), ''), 'print'),
    NULLIF(btrim(COALESCE(p_source_id, '')), ''),
    auth.uid()
  )
  RETURNING * INTO v_print;

  IF NOT v_needs_approval THEN
    PERFORM print.enqueue_print_job(v_print_id);
    SELECT * INTO v_print FROM print.print_jobs WHERE id = v_print_id;
  END IF;

  RETURN to_jsonb(v_print);
END;
$$;

-- 8. Approve / reject / cancel / retry
CREATE OR REPLACE FUNCTION print.approve_print_job(p_job_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
DECLARE
  v_staff_id uuid := core.current_staff_id();
  v_print print.print_jobs%ROWTYPE;
  v_printer print.printers%ROWTYPE;
  v_branch_tz text;
  v_effective integer;
  v_daily_limit integer;
  v_used_other integer;
BEGIN
  IF v_staff_id IS NULL THEN
    RAISE EXCEPTION 'Active staff profile required';
  END IF;
  SELECT * INTO v_print FROM print.print_jobs
  WHERE id = p_job_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Print job not found';
  END IF;
  IF NOT (core.is_super_admin() OR core.has_permission('print.manage', v_print.branch_id)) THEN
    RAISE EXCEPTION 'Not authorized to approve print jobs in this branch';
  END IF;
  IF v_print.status <> 'pending_approval' THEN
    RAISE EXCEPTION 'Only jobs awaiting approval can be approved';
  END IF;
  SELECT * INTO v_printer FROM print.printers
  WHERE id = v_print.printer_id AND deleted_at IS NULL;
  IF NOT FOUND OR NOT v_printer.is_active OR NOT v_printer.is_present THEN
    RAISE EXCEPTION 'The selected printer is unavailable';
  END IF;

  SELECT COALESCE(NULLIF(b.timezone, ''), 'Asia/Kolkata') INTO v_branch_tz
  FROM core.branches b WHERE b.id = v_print.branch_id;
  PERFORM pg_advisory_xact_lock(hashtext(
    v_print.requested_by::text || ':' || v_print.branch_id::text || ':' || (now() AT TIME ZONE v_branch_tz)::date::text
  ));

  v_daily_limit := GREATEST(0, core.get_setting_int('print_daily_page_limit', v_print.branch_id, 0));
  IF v_daily_limit > 0 THEN
    v_effective := print.page_range_count(COALESCE(v_print.page_range, ''), COALESCE(v_print.page_count, 1)) * v_print.copies;
    v_used_other := print.daily_pages_used(v_print.requested_by, v_print.branch_id, v_print.id);
    IF v_used_other + v_effective > v_daily_limit THEN
      RAISE EXCEPTION 'Daily print page limit reached (% pages per day, % already used today).', v_daily_limit, v_used_other;
    END IF;
  END IF;

  UPDATE print.print_jobs
  SET approved_by = v_staff_id, approved_at = now()
  WHERE id = p_job_id;

  PERFORM print.enqueue_print_job(p_job_id);
  SELECT * INTO v_print FROM print.print_jobs WHERE id = p_job_id;
  RETURN to_jsonb(v_print);
END;
$$;

CREATE OR REPLACE FUNCTION print.reject_print_job(p_job_id uuid, p_reason text DEFAULT 'Rejected')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
DECLARE
  v_staff_id uuid := core.current_staff_id();
  v_print print.print_jobs%ROWTYPE;
BEGIN
  IF v_staff_id IS NULL THEN
    RAISE EXCEPTION 'Active staff profile required';
  END IF;
  SELECT * INTO v_print FROM print.print_jobs
  WHERE id = p_job_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Print job not found';
  END IF;
  IF NOT (core.is_super_admin() OR core.has_permission('print.manage', v_print.branch_id)) THEN
    RAISE EXCEPTION 'Not authorized to reject print jobs in this branch';
  END IF;
  IF v_print.status <> 'pending_approval' THEN
    RAISE EXCEPTION 'Only jobs awaiting approval can be rejected';
  END IF;

  UPDATE print.print_jobs
  SET status = 'rejected',
      approved_by = v_staff_id,
      approved_at = now(),
      error = COALESCE(NULLIF(btrim(p_reason), ''), 'Rejected'),
      finished_at = now()
  WHERE id = p_job_id
  RETURNING * INTO v_print;
  RETURN to_jsonb(v_print);
END;
$$;

CREATE OR REPLACE FUNCTION print.cancel_print_job(p_job_id uuid, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
DECLARE
  v_staff_id uuid := core.current_staff_id();
  v_print print.print_jobs%ROWTYPE;
  v_reason text := COALESCE(NULLIF(btrim(p_reason), ''), 'Cancelled');
BEGIN
  IF v_staff_id IS NULL THEN
    RAISE EXCEPTION 'Active staff profile required';
  END IF;
  SELECT * INTO v_print FROM print.print_jobs
  WHERE id = p_job_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Print job not found';
  END IF;
  IF NOT (
    core.is_super_admin()
    OR v_print.requested_by = v_staff_id
    OR core.has_permission('print.manage', v_print.branch_id)
  ) THEN
    RAISE EXCEPTION 'Not authorized to cancel this print job';
  END IF;
  IF v_print.status IN ('completed', 'failed', 'cancelled', 'rejected') THEN
    RAISE EXCEPTION 'This print job is already finished';
  END IF;

  UPDATE print.print_jobs
  SET status = 'cancelled',
      cancelled_at = now(),
      finished_at = COALESCE(finished_at, now()),
      error = v_reason
  WHERE id = p_job_id
  RETURNING * INTO v_print;

  IF v_print.agent_job_id IS NOT NULL THEN
    UPDATE core.agent_jobs
    SET status = 'cancelled',
        finished_at = COALESCE(finished_at, now()),
        error = COALESCE(NULLIF(error, ''), v_reason)
    WHERE id = v_print.agent_job_id
      AND status IN ('queued', 'claimed', 'running')
      AND deleted_at IS NULL;
  END IF;

  RETURN to_jsonb(v_print);
END;
$$;

CREATE OR REPLACE FUNCTION print.retry_print_job(p_job_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
DECLARE
  v_staff_id uuid := core.current_staff_id();
  v_print print.print_jobs%ROWTYPE;
  v_printer print.printers%ROWTYPE;
  v_branch_tz text;
  v_effective integer;
  v_daily_limit integer;
  v_used_other integer;
  v_threshold integer;
BEGIN
  IF v_staff_id IS NULL THEN
    RAISE EXCEPTION 'Active staff profile required';
  END IF;
  SELECT * INTO v_print FROM print.print_jobs
  WHERE id = p_job_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Print job not found';
  END IF;
  IF NOT (
    core.is_super_admin()
    OR core.has_permission('print.manage', v_print.branch_id)
    OR (v_print.requested_by = v_staff_id AND core.has_permission('print.job.create', v_print.branch_id))
  ) THEN
    RAISE EXCEPTION 'Not authorized to retry this print job';
  END IF;
  IF v_print.status NOT IN ('failed', 'cancelled') THEN
    RAISE EXCEPTION 'Only failed or cancelled jobs can be retried';
  END IF;

  SELECT * INTO v_printer FROM print.printers
  WHERE id = v_print.printer_id AND deleted_at IS NULL;
  IF NOT FOUND OR NOT v_printer.is_active OR NOT v_printer.is_present THEN
    RAISE EXCEPTION 'The selected printer is unavailable';
  END IF;

  IF v_print.colour_mode = 'colour' THEN
    IF COALESCE((v_printer.capabilities ->> 'colour')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'This printer does not support colour printing.';
    END IF;
    IF NOT (core.is_super_admin() OR core.has_permission('print.colour.use', v_print.branch_id)) THEN
      RAISE EXCEPTION 'You do not have permission to print in colour.';
    END IF;
  END IF;
  IF v_print.duplex_mode <> 'simplex'
     AND COALESCE((v_printer.capabilities ->> 'duplex')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'This printer does not support double-sided printing.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements_text(v_printer.capabilities -> 'paperSizes') AS s(value)
    WHERE upper(s.value) = upper(v_print.paper_size)
  ) THEN
    RAISE EXCEPTION 'This printer does not support % paper.', v_print.paper_size;
  END IF;

  SELECT COALESCE(NULLIF(b.timezone, ''), 'Asia/Kolkata') INTO v_branch_tz
  FROM core.branches b WHERE b.id = v_print.branch_id;
  PERFORM pg_advisory_xact_lock(hashtext(
    v_print.requested_by::text || ':' || v_print.branch_id::text || ':' || (now() AT TIME ZONE v_branch_tz)::date::text
  ));

  v_effective := print.page_range_count(COALESCE(v_print.page_range, ''), COALESCE(v_print.page_count, 1)) * v_print.copies;

  v_daily_limit := GREATEST(0, core.get_setting_int('print_daily_page_limit', v_print.branch_id, 0));
  IF v_daily_limit > 0 THEN
    v_used_other := print.daily_pages_used(v_print.requested_by, v_print.branch_id, v_print.id);
    IF v_used_other + v_effective > v_daily_limit THEN
      RAISE EXCEPTION 'Daily print page limit reached (% pages per day, % already used today).', v_daily_limit, v_used_other;
    END IF;
  END IF;

  v_threshold := GREATEST(0, core.get_setting_int('print_approval_page_threshold', v_print.branch_id, 0));
  IF v_threshold > 0 AND v_effective > v_threshold AND v_print.approved_by IS NULL THEN
    UPDATE print.print_jobs
    SET status = 'pending_approval',
        needs_approval = true,
        error = NULL,
        result = NULL,
        started_at = NULL,
        finished_at = NULL,
        cancelled_at = NULL
    WHERE id = p_job_id
    RETURNING * INTO v_print;
    RETURN to_jsonb(v_print);
  END IF;

  UPDATE print.print_jobs
  SET needs_approval = false
  WHERE id = p_job_id;

  PERFORM print.enqueue_print_job(p_job_id);
  SELECT * INTO v_print FROM print.print_jobs WHERE id = p_job_id;
  RETURN to_jsonb(v_print);
END;
$$;

-- 9. Agent pre-print authorization: enforce actual converted page count
CREATE OR REPLACE FUNCTION print.authorize_print_execution(
  p_agent_job_id uuid,
  p_page_count integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
DECLARE
  v_print print.print_jobs%ROWTYPE;
  v_printer print.printers%ROWTYPE;
  v_branch_tz text;
  v_effective integer;
  v_daily_limit integer;
  v_used_other integer;
  v_threshold integer;
BEGIN
  IF NOT core.is_agent_active() THEN
    RAISE EXCEPTION 'Agent is not active or has been revoked.' USING ERRCODE = '28000';
  END IF;
  IF p_page_count IS NULL OR p_page_count < 1 OR p_page_count > 1000000 THEN
    RAISE EXCEPTION 'Page count must be between 1 and 1000000';
  END IF;

  SELECT pj.* INTO v_print
  FROM print.print_jobs pj
  JOIN core.agent_jobs aj ON aj.id = pj.agent_job_id
  WHERE pj.agent_job_id = p_agent_job_id
    AND pj.deleted_at IS NULL
    AND aj.deleted_at IS NULL
    AND aj.type = 'print'
    AND aj.agent_id = core.current_agent_id()
    AND aj.branch_id = core.current_agent_branch_id()
    AND aj.status IN ('claimed', 'running')
    AND pj.status IN ('queued', 'claimed', 'printing')
  FOR UPDATE OF pj;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'not_assigned',
      'message', 'This print job is no longer assigned to this agent or was cancelled.'
    );
  END IF;

  SELECT * INTO v_printer FROM print.printers
  WHERE id = v_print.printer_id AND deleted_at IS NULL;
  IF NOT FOUND OR NOT v_printer.is_active OR NOT v_printer.is_present THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'printer_unavailable',
      'message', 'The selected printer is no longer available. Choose another printer and submit the job again.'
    );
  END IF;

  UPDATE print.print_jobs
  SET page_count = p_page_count,
      options = jsonb_set(COALESCE(options, '{}'::jsonb), '{pageCount}', to_jsonb(p_page_count), true)
  WHERE id = v_print.id;

  SELECT COALESCE(NULLIF(b.timezone, ''), 'Asia/Kolkata') INTO v_branch_tz
  FROM core.branches b WHERE b.id = v_print.branch_id;
  PERFORM pg_advisory_xact_lock(hashtext(
    v_print.requested_by::text || ':' || v_print.branch_id::text || ':' || (now() AT TIME ZONE v_branch_tz)::date::text
  ));

  v_effective := print.page_range_count(COALESCE(v_print.page_range, ''), p_page_count) * v_print.copies;

  v_daily_limit := GREATEST(0, core.get_setting_int('print_daily_page_limit', v_print.branch_id, 0));
  IF v_daily_limit > 0 THEN
    v_used_other := print.daily_pages_used(v_print.requested_by, v_print.branch_id, v_print.id);
    IF v_used_other + v_effective > v_daily_limit THEN
      RETURN jsonb_build_object(
        'allowed', false,
        'reason', 'daily_limit',
        'message', format(
          'Daily print page limit reached (%s pages per day, %s already used today). This job has %s effective pages.',
          v_daily_limit, v_used_other, v_effective
        )
      );
    END IF;
  END IF;

  v_threshold := GREATEST(0, core.get_setting_int('print_approval_page_threshold', v_print.branch_id, 0));
  IF v_threshold > 0 AND v_effective > v_threshold AND v_print.approved_by IS NULL THEN
    UPDATE print.print_jobs
    SET status = 'pending_approval',
        needs_approval = true,
        error = NULL,
        started_at = NULL,
        finished_at = NULL
    WHERE id = v_print.id;
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'approval_required',
      'message', format(
        'This job needs approval because it has %s effective pages, above the %s page threshold. Ask the Principal or IT Admin to approve it in the Print Queue.',
        v_effective, v_threshold
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'page_count', p_page_count,
    'effective_pages', v_effective
  );
END;
$$;

-- 10. Printer discovery sync: new printers start inactive; unseen lose default
CREATE OR REPLACE FUNCTION print.sync_printers(p_printers jsonb DEFAULT '[]'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
DECLARE
  v_agent core.agents%ROWTYPE;
  v_item jsonb;
  v_name text;
  v_driver text;
  v_port text;
  v_status text;
  v_default boolean;
  v_connection text;
  v_seen text[] := ARRAY[]::text[];
  v_existing print.printers%ROWTYPE;
BEGIN
  IF NOT core.is_agent_active() THEN
    RAISE EXCEPTION 'Agent is not active or has been revoked.' USING ERRCODE = '28000';
  END IF;
  SELECT * INTO v_agent FROM core.agents WHERE id = core.current_agent_id();
  IF p_printers IS NULL OR jsonb_typeof(p_printers) <> 'array' THEN
    RAISE EXCEPTION 'Printers payload must be a JSON array';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_printers) LOOP
    IF jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION 'Each printer must be a JSON object';
    END IF;
    v_name := btrim(COALESCE(v_item ->> 'name', ''));
    IF v_name = '' OR char_length(v_name) > 255 THEN
      RAISE EXCEPTION 'Printer name is required';
    END IF;
    v_driver := NULLIF(btrim(COALESCE(v_item ->> 'driverName', '')), '');
    v_port := NULLIF(btrim(COALESCE(v_item ->> 'portName', '')), '');
    v_status := NULLIF(btrim(COALESCE(v_item ->> 'printerStatus', v_item ->> 'status', '')), '');
    v_default := lower(COALESCE(v_item ->> 'isDefault', 'false')) IN ('true', 't', '1');
    v_connection := CASE
      WHEN v_port IS NOT NULL AND v_port ~* '^(\\\\|https?:|IP_)' THEN 'network'
      ELSE 'usb'
    END;

    SELECT * INTO v_existing FROM print.printers
    WHERE branch_id = v_agent.branch_id
      AND agent_id = v_agent.id
      AND lower(windows_name) = lower(v_name)
      AND deleted_at IS NULL
    FOR UPDATE;

    IF FOUND THEN
      UPDATE print.printers
      SET driver_name = COALESCE(v_driver, driver_name),
          port_name = COALESCE(v_port, port_name),
          windows_status = COALESCE(v_status, windows_status),
          is_present = true,
          is_default = v_default,
          last_seen_at = now()
      WHERE id = v_existing.id;
    ELSE
      INSERT INTO print.printers (
        branch_id, agent_id, windows_name, label, connection,
        driver_name, port_name, windows_status, is_present, is_default, is_active, last_seen_at, created_by
      ) VALUES (
        v_agent.branch_id, v_agent.id, v_name, v_name, v_connection,
        v_driver, v_port, v_status, true, v_default, false, now(), auth.uid()
      );
    END IF;

    v_seen := array_append(v_seen, lower(v_name));
  END LOOP;

  UPDATE print.printers
  SET is_present = false,
      is_default = false
  WHERE branch_id = v_agent.branch_id
    AND agent_id = v_agent.id
    AND deleted_at IS NULL
    AND lower(windows_name) <> ALL (v_seen)
    AND (is_present = true OR is_default = true);

  RETURN jsonb_build_object(
    'ok', true,
    'count', COALESCE(array_length(v_seen, 1), 0),
    'printers', COALESCE((
      SELECT jsonb_agg(to_jsonb(p) ORDER BY p.label)
      FROM print.printers p
      WHERE p.branch_id = v_agent.branch_id
        AND p.agent_id = v_agent.id
        AND p.deleted_at IS NULL
    ), '[]'::jsonb)
  );
END;
$$;

-- 11. File authorization: tighter agent print-job check and sensitive gate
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
  v_agent_id uuid;
  v_allowed boolean := false;
  v_ttl integer := 90;
  v_setting_val jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;

  -- Agent role: only files belonging to a print job this agent currently owns.
  IF (auth.jwt() ->> 'role') = 'agent' THEN
    v_agent_id := core.current_agent_id();
    IF v_agent_id IS NULL OR p_action <> 'download' OR NOT core.is_agent_active() THEN
      RETURN jsonb_build_object('allowed', false);
    END IF;
    SELECT * INTO v_file
    FROM core.files f
    WHERE f.id = p_file_id AND f.deleted_at IS NULL AND f.upload_confirmed = true;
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

    IF EXISTS (
      SELECT 1
      FROM print.print_jobs pj
      JOIN core.agent_jobs aj ON aj.id = pj.agent_job_id
      WHERE pj.file_id = p_file_id
        AND pj.branch_id = core.current_agent_branch_id()
        AND pj.deleted_at IS NULL
        AND pj.status IN ('claimed', 'printing')
        AND aj.agent_id = v_agent_id
        AND aj.branch_id = core.current_agent_branch_id()
        AND aj.type = 'print'
        AND aj.deleted_at IS NULL
        AND aj.status IN ('claimed', 'running')
        AND (
          v_file.bucket <> 'nkps-sensitive'
          OR (
            EXISTS (
              SELECT 1
              FROM core.staff_branch_assignments sba
              WHERE sba.staff_id = pj.requested_by
                AND sba.branch_id = pj.branch_id
                AND sba.deleted_at IS NULL
                AND sba.active_from <= CURRENT_DATE
                AND (sba.active_to IS NULL OR sba.active_to >= CURRENT_DATE)
            )
            AND core.staff_has_permission(pj.requested_by, 'students.sensitive.view', pj.branch_id)
          )
        )
    ) THEN
      RETURN jsonb_build_object(
        'allowed', true,
        'bucket', v_file.bucket,
        'r2_key', v_file.r2_key,
        'mime', v_file.mime,
        'storage_tier', v_file.storage_tier,
        'ttl_seconds', v_ttl
      );
    END IF;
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

-- 12. Audit: skip printer updates that only change heartbeat fields
DROP TRIGGER IF EXISTS trg_printers_audit ON print.printers;
CREATE TRIGGER trg_printers_audit
  AFTER INSERT OR DELETE ON print.printers
  FOR EACH ROW EXECUTE FUNCTION core.audit();
CREATE TRIGGER trg_printers_audit_update
  AFTER UPDATE ON print.printers
  FOR EACH ROW
  WHEN (
    (to_jsonb(OLD) - 'last_seen_at' - 'updated_at')
    IS DISTINCT FROM (to_jsonb(NEW) - 'last_seen_at' - 'updated_at')
  )
  EXECUTE FUNCTION core.audit();

-- 13. Business data is never hard-deleted: remove printer DELETE access
DROP POLICY IF EXISTS printers_delete ON print.printers;
REVOKE DELETE ON print.printers FROM authenticated;

-- 14. Grants for new functions
-- Internal helpers are only invoked by SECURITY DEFINER functions; do not expose
-- cross-staff permission/usage checks to authenticated clients.
REVOKE ALL ON FUNCTION core.staff_has_permission(uuid, text, uuid) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION print.page_range_count(text, integer) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION print.agent_is_online(uuid) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION print.daily_pages_used(uuid, uuid, uuid) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION print.page_range_valid(text) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION print.get_print_limits(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION print.list_available_printers(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION print.discard_uploaded_file(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION print.authorize_print_execution(uuid, integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION core.staff_has_permission(uuid, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION print.page_range_count(text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION print.agent_is_online(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION print.daily_pages_used(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION print.page_range_valid(text) TO service_role;
GRANT EXECUTE ON FUNCTION print.get_print_limits(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION print.list_available_printers(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION print.discard_uploaded_file(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION print.authorize_print_execution(uuid, integer) TO agent, service_role;
