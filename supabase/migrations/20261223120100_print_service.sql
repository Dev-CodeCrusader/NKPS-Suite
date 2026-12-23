-- ============================================================================
-- M02 Print Service: Printers, Print Jobs, RPCs, Triggers, RLS, Permissions
-- ============================================================================

GRANT USAGE ON SCHEMA print TO authenticated, agent, service_role;

-- 1. Printers
CREATE TABLE print.printers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES core.branches(id) ON DELETE CASCADE,
  agent_id uuid REFERENCES core.agents(id) ON DELETE SET NULL,
  windows_name text NOT NULL,
  label text NOT NULL,
  connection text NOT NULL DEFAULT 'usb' CHECK (connection IN ('usb', 'network')),
  capabilities jsonb NOT NULL DEFAULT '{"colour":false,"duplex":false,"paperSizes":["A4"]}'::jsonb
    CHECK (jsonb_typeof(capabilities) = 'object'),
  driver_name text,
  port_name text,
  windows_status text,
  is_present boolean NOT NULL DEFAULT true,
  is_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE UNIQUE INDEX printers_identity_unique_idx
  ON print.printers (branch_id, COALESCE(agent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(windows_name))
  WHERE deleted_at IS NULL;
CREATE INDEX printers_branch_active_idx
  ON print.printers (branch_id, is_active)
  WHERE deleted_at IS NULL;
CREATE INDEX printers_agent_idx
  ON print.printers (agent_id)
  WHERE deleted_at IS NULL;
CREATE INDEX printers_created_by_idx ON print.printers (created_by);

-- 2. Print jobs
CREATE TABLE print.print_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES core.branches(id) ON DELETE CASCADE,
  agent_job_id uuid REFERENCES core.agent_jobs(id) ON DELETE SET NULL,
  file_id uuid NOT NULL REFERENCES core.files(id) ON DELETE RESTRICT,
  printer_id uuid NOT NULL REFERENCES print.printers(id) ON DELETE RESTRICT,
  requested_by uuid NOT NULL REFERENCES core.staff(id) ON DELETE RESTRICT,
  requested_by_name text NOT NULL,
  file_name text NOT NULL,
  file_mime text,
  copies integer NOT NULL DEFAULT 1 CHECK (copies BETWEEN 1 AND 100),
  colour_mode text NOT NULL DEFAULT 'monochrome' CHECK (colour_mode IN ('monochrome', 'colour')),
  duplex_mode text NOT NULL DEFAULT 'simplex'
    CHECK (duplex_mode IN ('simplex', 'duplexshort', 'duplexlong')),
  paper_size text NOT NULL DEFAULT 'A4',
  orientation text NOT NULL DEFAULT 'auto' CHECK (orientation IN ('auto', 'portrait', 'landscape')),
  fit text NOT NULL DEFAULT 'fit' CHECK (fit IN ('fit', 'shrink', 'noscale')),
  page_range text NOT NULL DEFAULT '',
  page_count integer CHECK (page_count IS NULL OR page_count >= 1),
  options jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(options) = 'object'),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN (
      'pending_approval', 'queued', 'claimed', 'printing',
      'completed', 'failed', 'cancelled', 'rejected'
    )),
  needs_approval boolean NOT NULL DEFAULT false,
  approved_by uuid REFERENCES core.staff(id) ON DELETE SET NULL,
  approved_at timestamptz,
  result jsonb,
  error text,
  started_at timestamptz,
  finished_at timestamptz,
  cancelled_at timestamptz,
  source_module text NOT NULL DEFAULT 'print',
  source_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE UNIQUE INDEX print_jobs_agent_job_unique_idx
  ON print.print_jobs (agent_job_id)
  WHERE agent_job_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX print_jobs_branch_queue_idx
  ON print.print_jobs (branch_id, status, created_at DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX print_jobs_requested_idx
  ON print.print_jobs (requested_by, created_at DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX print_jobs_printer_idx ON print.print_jobs (printer_id);
CREATE INDEX print_jobs_file_idx ON print.print_jobs (file_id);
CREATE INDEX print_jobs_approved_by_idx ON print.print_jobs (approved_by);
CREATE INDEX print_jobs_agent_job_idx ON print.print_jobs (agent_job_id);
CREATE INDEX print_jobs_created_by_idx ON print.print_jobs (created_by);
CREATE INDEX print_jobs_branch_created_idx
  ON print.print_jobs (branch_id, created_at DESC)
  WHERE deleted_at IS NULL;

-- 3. Validation triggers
CREATE OR REPLACE FUNCTION print.validate_printer()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = print, core, public, auth
AS $$
DECLARE
  v_caps jsonb;
  v_sizes jsonb;
  v_agent_branch uuid;
  v_name text;
BEGIN
  v_name := btrim(COALESCE(NEW.windows_name, ''));
  IF v_name = '' OR char_length(v_name) > 255 THEN
    RAISE EXCEPTION 'Printer Windows name is required (max 255 characters).';
  END IF;
  NEW.windows_name := v_name;

  IF NEW.label IS NULL OR btrim(NEW.label) = '' THEN
    NEW.label := v_name;
  ELSE
    NEW.label := btrim(NEW.label);
  END IF;

  IF NEW.connection NOT IN ('usb', 'network') THEN
    RAISE EXCEPTION 'Printer connection must be usb or network.';
  END IF;

  IF NEW.agent_id IS NOT NULL THEN
    SELECT branch_id INTO v_agent_branch FROM core.agents
    WHERE id = NEW.agent_id AND deleted_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Printer agent not found.';
    END IF;
    IF v_agent_branch <> NEW.branch_id THEN
      RAISE EXCEPTION 'Printer agent must belong to the same branch as the printer.';
    END IF;
  END IF;

  v_caps := COALESCE(NEW.capabilities, '{}'::jsonb);
  IF jsonb_typeof(v_caps) <> 'object' THEN
    RAISE EXCEPTION 'Printer capabilities must be a JSON object.';
  END IF;

  IF jsonb_typeof(v_caps -> 'paperSizes') = 'array' THEN
    SELECT COALESCE(jsonb_agg(DISTINCT upper(btrim(value))), '["A4"]'::jsonb)
    INTO v_sizes
    FROM jsonb_array_elements_text(v_caps -> 'paperSizes') AS value
    WHERE btrim(value) <> '';
  ELSE
    v_sizes := '["A4"]'::jsonb;
  END IF;
  IF v_sizes IS NULL OR jsonb_array_length(v_sizes) = 0 THEN
    v_sizes := '["A4"]'::jsonb;
  END IF;

  NEW.capabilities := jsonb_build_object(
    'colour', CASE WHEN lower(COALESCE(v_caps ->> 'colour', 'false')) IN ('true', 't', '1') THEN true ELSE false END,
    'duplex', CASE WHEN lower(COALESCE(v_caps ->> 'duplex', 'false')) IN ('true', 't', '1') THEN true ELSE false END,
    'paperSizes', v_sizes
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_printers_validate BEFORE INSERT OR UPDATE ON print.printers
  FOR EACH ROW EXECUTE FUNCTION print.validate_printer();
CREATE TRIGGER trg_printers_updated_at BEFORE UPDATE ON print.printers
  FOR EACH ROW EXECUTE FUNCTION core.set_updated_at();
CREATE TRIGGER trg_print_jobs_updated_at BEFORE UPDATE ON print.print_jobs
  FOR EACH ROW EXECUTE FUNCTION core.set_updated_at();
CREATE TRIGGER trg_printers_audit AFTER INSERT OR UPDATE OR DELETE ON print.printers
  FOR EACH ROW EXECUTE FUNCTION core.audit();
CREATE TRIGGER trg_print_jobs_audit AFTER INSERT OR UPDATE OR DELETE ON print.print_jobs
  FOR EACH ROW EXECUTE FUNCTION core.audit();

-- 4. Helpers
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
  IF p_range !~ '^\d+(-\d*)?(,\d+(-\d*)?)*$' THEN
    RETURN false;
  END IF;
  FOREACH v_part IN ARRAY string_to_array(p_range, ',') LOOP
    v_bounds := string_to_array(v_part, '-');
    v_start := v_bounds[1]::integer;
    IF v_start < 1 THEN
      RETURN false;
    END IF;
    IF array_length(v_bounds, 1) = 2 AND COALESCE(v_bounds[2], '') <> '' THEN
      v_end := v_bounds[2]::integer;
      IF v_end < v_start THEN
        RETURN false;
      END IF;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION print.agent_job_payload(
  p_job print.print_jobs,
  p_printer print.printers
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = print, public
AS $$
  SELECT jsonb_build_object(
    'printJobId', p_job.id,
    'fileId', p_job.file_id,
    'fileName', p_job.file_name,
    'fileMime', p_job.file_mime,
    'pageCount', p_job.page_count,
    'printer', jsonb_build_object(
      'id', p_printer.id,
      'windowsName', p_printer.windows_name,
      'label', p_printer.label,
      'connection', p_printer.connection,
      'capabilities', p_printer.capabilities
    ),
    'options', jsonb_build_object(
      'copies', p_job.copies,
      'colourMode', p_job.colour_mode,
      'duplexMode', p_job.duplex_mode,
      'paperSize', p_job.paper_size,
      'orientation', p_job.orientation,
      'fit', p_job.fit,
      'pageRange', p_job.page_range,
      'pageCount', p_job.page_count
    )
  );
$$;

-- Internal: creates the core.agent_jobs row and links it to the print job.
CREATE OR REPLACE FUNCTION print.enqueue_print_job(p_print_job_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
DECLARE
  v_print print.print_jobs%ROWTYPE;
  v_printer print.printers%ROWTYPE;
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
    3,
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

-- 5. Sync agent job state into print_jobs and emit completion events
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
      WHEN (NEW.result ->> 'pageCount') ~ '^\d+$' THEN (NEW.result ->> 'pageCount')::integer
      ELSE NULL
    END;
    UPDATE print.print_jobs
    SET status = 'completed',
        finished_at = COALESCE(NEW.finished_at, now()),
        started_at = COALESCE(started_at, NEW.started_at),
        result = NEW.result,
        error = NULL,
        page_count = COALESCE(v_page_count, page_count)
    WHERE agent_job_id = NEW.id AND status <> 'cancelled' AND deleted_at IS NULL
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
    WHERE agent_job_id = NEW.id AND status NOT IN ('cancelled', 'completed') AND deleted_at IS NULL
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

CREATE TRIGGER trg_agent_jobs_print_sync AFTER UPDATE OF status ON core.agent_jobs
  FOR EACH ROW EXECUTE FUNCTION print.after_agent_job_update();

-- When an agent is revoked, its printers are marked not detected.
CREATE OR REPLACE FUNCTION print.on_agent_updated()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = print, core, public, auth
AS $$
BEGIN
  IF NEW.revoked_at IS NOT NULL OR NEW.is_active = false THEN
    UPDATE print.printers
    SET is_present = false
    WHERE agent_id = NEW.id AND deleted_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_agents_printers_presence AFTER UPDATE OF is_active, revoked_at ON core.agents
  FOR EACH ROW EXECUTE FUNCTION print.on_agent_updated();

-- 6. Public RPC: create print job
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
  IF v_printer.agent_id IS NOT NULL THEN
    SELECT * INTO v_agent FROM core.agents WHERE id = v_printer.agent_id AND deleted_at IS NULL;
    IF NOT FOUND OR v_agent.revoked_at IS NOT NULL OR NOT v_agent.is_active THEN
      RAISE EXCEPTION 'The agent for this printer has been revoked.';
    END IF;
  END IF;

  SELECT * INTO v_file FROM core.files
  WHERE id = p_file_id AND deleted_at IS NULL AND upload_confirmed = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'File not found or upload has not been confirmed';
  END IF;
  IF v_file.branch_id IS DISTINCT FROM v_printer.branch_id THEN
    RAISE EXCEPTION 'File and printer must belong to the same branch';
  END IF;
  IF NOT (
    core.is_super_admin()
    OR v_file.owner_id = v_staff_id
    OR core.has_permission('core.files.read', v_printer.branch_id)
  ) THEN
    RAISE EXCEPTION 'Not authorized to print this file';
  END IF;

  -- Copies
  v_text := btrim(COALESCE(v_opts ->> 'copies', '1'));
  IF v_text !~ '^\d+$' THEN
    RAISE EXCEPTION 'Copies must be a whole number';
  END IF;
  v_copies := v_text::integer;
  v_max_copies := GREATEST(1, core.get_setting_int('print_max_copies', v_printer.branch_id, 20));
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
  IF v_text !~ '^\d+$' OR v_text::integer < 1 THEN
    RAISE EXCEPTION 'Page count must be a positive whole number';
  END IF;
  v_page_count := v_text::integer;
  v_effective_pages := v_page_count * v_copies;

  -- Daily page limit per user per branch (0 disables the limit)
  SELECT COALESCE(NULLIF(b.timezone, ''), 'Asia/Kolkata') INTO v_branch_tz
  FROM core.branches b WHERE b.id = v_printer.branch_id;
  v_daily_limit := core.get_setting_int('print_daily_page_limit', v_printer.branch_id, 0);
  IF v_daily_limit > 0 THEN
    SELECT COALESCE(SUM(COALESCE(j.page_count, 1) * j.copies), 0)::integer
    INTO v_used_today
    FROM print.print_jobs j
    WHERE j.requested_by = v_staff_id
      AND j.branch_id = v_printer.branch_id
      AND j.deleted_at IS NULL
      AND j.status NOT IN ('failed', 'cancelled', 'rejected')
      AND (j.created_at AT TIME ZONE v_branch_tz)::date = (now() AT TIME ZONE v_branch_tz)::date;
    IF v_used_today + v_effective_pages > v_daily_limit THEN
      RAISE EXCEPTION 'Daily print page limit reached (% pages per day, % already used today).', v_daily_limit, v_used_today;
    END IF;
  END IF;

  v_threshold := core.get_setting_int('print_approval_page_threshold', v_printer.branch_id, 0);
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
  v_agent core.agents%ROWTYPE;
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
  IF v_printer.agent_id IS NOT NULL THEN
    SELECT * INTO v_agent FROM core.agents WHERE id = v_printer.agent_id AND deleted_at IS NULL;
    IF NOT FOUND OR v_agent.revoked_at IS NOT NULL OR NOT v_agent.is_active THEN
      RAISE EXCEPTION 'The agent for this printer has been revoked';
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
  v_agent core.agents%ROWTYPE;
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
  IF v_printer.agent_id IS NOT NULL THEN
    SELECT * INTO v_agent FROM core.agents WHERE id = v_printer.agent_id AND deleted_at IS NULL;
    IF NOT FOUND OR v_agent.revoked_at IS NOT NULL OR NOT v_agent.is_active THEN
      RAISE EXCEPTION 'The agent for this printer has been revoked';
    END IF;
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

  PERFORM print.enqueue_print_job(p_job_id);
  SELECT * INTO v_print FROM print.print_jobs WHERE id = p_job_id;
  RETURN to_jsonb(v_print);
END;
$$;

-- 7. Agent RPC: printer discovery sync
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
        driver_name, port_name, windows_status, is_present, is_default, last_seen_at, created_by
      ) VALUES (
        v_agent.branch_id, v_agent.id, v_name, v_name, v_connection,
        v_driver, v_port, v_status, true, v_default, now(), auth.uid()
      );
    END IF;

    v_seen := array_append(v_seen, lower(v_name));
  END LOOP;

  UPDATE print.printers
  SET is_present = false
  WHERE branch_id = v_agent.branch_id
    AND agent_id = v_agent.id
    AND deleted_at IS NULL
    AND lower(windows_name) <> ALL (v_seen);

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

-- 8. Extend file authorization so an agent can download the file of its own claimed print job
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
    IF EXISTS (
      SELECT 1
      FROM print.print_jobs pj
      JOIN core.agent_jobs aj ON aj.id = pj.agent_job_id
      WHERE pj.file_id = p_file_id
        AND pj.branch_id = core.current_agent_branch_id()
        AND pj.deleted_at IS NULL
        AND aj.agent_id = v_agent_id
        AND aj.branch_id = core.current_agent_branch_id()
        AND aj.deleted_at IS NULL
        AND aj.status IN ('claimed', 'running')
    ) THEN
      RETURN jsonb_build_object(
        'allowed', true,
        'bucket', v_file.bucket,
        'r2_key', v_file.r2_key,
        'mime', v_file.mime,
        'storage_tier', v_file.storage_tier,
        'ttl_seconds', 90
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

-- 9. RLS
ALTER TABLE print.printers ENABLE ROW LEVEL SECURITY;
ALTER TABLE print.print_jobs ENABLE ROW LEVEL SECURITY;

CREATE POLICY printers_select ON print.printers
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR (
        branch_id IN (SELECT core.user_branch_ids())
        AND (
          core.has_permission('print.manage', branch_id)
          OR core.has_permission('print.job.create', branch_id)
          OR core.has_permission('print.job.read', branch_id)
        )
      )
      OR (core.is_chairman() AND core.has_permission('print.job.read', branch_id))
    )
  );

CREATE POLICY printers_insert ON print.printers
  FOR INSERT TO authenticated
  WITH CHECK (
    core.is_super_admin()
    OR (
      branch_id IN (SELECT core.user_branch_ids())
      AND core.has_permission('print.manage', branch_id)
    )
  );

CREATE POLICY printers_update ON print.printers
  FOR UPDATE TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR (
        branch_id IN (SELECT core.user_branch_ids())
        AND core.has_permission('print.manage', branch_id)
      )
    )
  )
  WITH CHECK (
    core.is_super_admin()
    OR (
      branch_id IN (SELECT core.user_branch_ids())
      AND core.has_permission('print.manage', branch_id)
    )
  );

CREATE POLICY printers_delete ON print.printers
  FOR DELETE TO authenticated
  USING (
    core.is_super_admin()
    OR (
      branch_id IN (SELECT core.user_branch_ids())
      AND core.has_permission('print.manage', branch_id)
    )
  );

CREATE POLICY print_jobs_select ON print.print_jobs
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR (
        branch_id IN (SELECT core.user_branch_ids())
        AND (
          core.has_permission('print.manage', branch_id)
          OR core.has_permission('print.job.read', branch_id)
          OR requested_by = core.current_staff_id()
        )
      )
      OR (core.is_chairman() AND core.has_permission('print.job.read', branch_id))
    )
  );

-- 10. Grants
REVOKE ALL ON print.printers, print.print_jobs FROM PUBLIC;
GRANT SELECT ON print.printers, print.print_jobs TO authenticated;
GRANT INSERT, UPDATE, DELETE ON print.printers TO authenticated;
GRANT ALL ON print.printers, print.print_jobs TO service_role;

REVOKE ALL ON FUNCTION print.validate_printer() FROM PUBLIC;
REVOKE ALL ON FUNCTION print.page_range_valid(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION print.agent_job_payload(print.print_jobs, print.printers) FROM PUBLIC;
REVOKE ALL ON FUNCTION print.enqueue_print_job(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION print.after_agent_job_update() FROM PUBLIC;
REVOKE ALL ON FUNCTION print.on_agent_updated() FROM PUBLIC;
REVOKE ALL ON FUNCTION print.create_print_job(uuid, uuid, jsonb, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION print.approve_print_job(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION print.reject_print_job(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION print.cancel_print_job(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION print.retry_print_job(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION print.sync_printers(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.authorize_file(uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION print.page_range_valid(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION print.agent_job_payload(print.print_jobs, print.printers) TO service_role;
GRANT EXECUTE ON FUNCTION print.create_print_job(uuid, uuid, jsonb, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION print.approve_print_job(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION print.reject_print_job(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION print.cancel_print_job(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION print.retry_print_job(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION print.sync_printers(jsonb) TO agent, service_role;
GRANT EXECUTE ON FUNCTION print.enqueue_print_job(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION core.authorize_file(uuid, text) TO authenticated, agent, service_role;

-- 11. Permission, role mappings, and print settings
INSERT INTO core.permissions (key, module_key, description)
VALUES ('print.colour.use', 'print', 'Print jobs in colour')
ON CONFLICT DO NOTHING;

WITH rp(role_key, perm_key) AS (
  VALUES
    ('super_admin', 'print.colour.use'),
    ('principal', 'print.colour.use'),
    ('teacher', 'print.colour.use')
)
INSERT INTO core.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM rp
JOIN core.roles r ON r.key = rp.role_key AND r.deleted_at IS NULL
JOIN core.permissions p ON p.key = rp.perm_key AND p.deleted_at IS NULL
ON CONFLICT DO NOTHING;

INSERT INTO core.settings (branch_id, key, value, description)
VALUES
  (NULL, 'print_max_copies', '20'::jsonb, 'Maximum copies allowed per print job'),
  (NULL, 'print_daily_page_limit', '0'::jsonb, 'Optional per-user daily page limit per branch (0 = unlimited)'),
  (NULL, 'print_approval_page_threshold', '0'::jsonb, 'Optional Principal approval threshold in pages per job (0 = disabled)'),
  (NULL, 'print_job_timeout_seconds', '300'::jsonb, 'Agent timeout for a print job in seconds')
ON CONFLICT DO NOTHING;

-- 12. Realtime for live print queue updates
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'print'
      AND tablename = 'print_jobs'
  ) THEN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE print.print_jobs';
  END IF;
END $$;
