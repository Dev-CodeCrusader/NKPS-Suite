-- ============================================================================
-- M01 Local Agent: Agents, Credentials, Agent Jobs, RPCs, RLS
-- ============================================================================

-- Database role used by short-lived agent JWTs (role=agent).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agent') THEN
    CREATE ROLE agent NOLOGIN NOINHERIT;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
    GRANT agent TO authenticator;
  END IF;
END $$;

GRANT USAGE ON SCHEMA core TO agent;

CREATE OR REPLACE FUNCTION core.current_agent_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
  SELECT CASE
    WHEN (auth.jwt() ->> 'agent_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (auth.jwt() ->> 'agent_id')::uuid
    ELSE NULL
  END;
$$;

CREATE OR REPLACE FUNCTION core.current_agent_branch_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
  SELECT CASE
    WHEN (auth.jwt() ->> 'branch_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (auth.jwt() ->> 'branch_id')::uuid
    ELSE NULL
  END;
$$;

CREATE OR REPLACE FUNCTION core.get_setting_int(
  p_key text,
  p_branch_id uuid DEFAULT NULL,
  p_default integer DEFAULT 0
)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v jsonb;
BEGIN
  SELECT s.value INTO v
  FROM core.settings s
  WHERE s.key = p_key
    AND s.deleted_at IS NULL
    AND (s.branch_id = p_branch_id OR s.branch_id IS NULL)
  ORDER BY s.branch_id NULLS LAST
  LIMIT 1;

  IF v IS NULL THEN
    RETURN p_default;
  END IF;
  IF jsonb_typeof(v) = 'number' THEN
    RETURN (v #>> '{}')::integer;
  END IF;
  IF jsonb_typeof(v) = 'string' AND (v #>> '{}') ~ '^-?\d+$' THEN
    RETURN (v #>> '{}')::integer;
  END IF;
  RETURN p_default;
EXCEPTION WHEN others THEN
  RETURN p_default;
END;
$$;

-- 1. Agents
CREATE TABLE core.agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES core.branches(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  kind text NOT NULL DEFAULT 'print' CHECK (kind IN ('print', 'whatsapp')),
  hostname text,
  version text,
  platform text,
  capabilities jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(capabilities) = 'array'),
  free_disk_bytes bigint CHECK (free_disk_bytes IS NULL OR free_disk_bytes >= 0),
  last_heartbeat_at timestamptz,
  registered_at timestamptz,
  revoked_at timestamptz,
  auth_epoch integer NOT NULL DEFAULT 1,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE UNIQUE INDEX agents_branch_name_unique_idx
  ON core.agents (branch_id, lower(name))
  WHERE deleted_at IS NULL;
CREATE INDEX agents_branch_active_idx
  ON core.agents (branch_id, is_active)
  WHERE deleted_at IS NULL;
CREATE INDEX agents_created_by_idx ON core.agents (created_by);

-- 2. Agent credentials and one-time pairing state (never readable by clients)
CREATE TABLE core.agent_credentials (
  agent_id uuid PRIMARY KEY REFERENCES core.agents(id) ON DELETE CASCADE,
  pairing_code_hash text,
  pairing_expires_at timestamptz,
  credential_hash text,
  credential_rotated_at timestamptz,
  last_auth_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE INDEX agent_credentials_pairing_idx
  ON core.agent_credentials (pairing_code_hash)
  WHERE pairing_code_hash IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX agent_credentials_credential_idx
  ON core.agent_credentials (credential_hash)
  WHERE credential_hash IS NOT NULL AND deleted_at IS NULL;

-- 3. Generic agent job queue
CREATE TABLE core.agent_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES core.branches(id) ON DELETE CASCADE,
  agent_id uuid REFERENCES core.agents(id) ON DELETE SET NULL,
  type text NOT NULL CHECK (type ~ '^[a-z][a-z0-9_.]*$'),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'claimed', 'running', 'done', 'failed', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  timeout_seconds integer NOT NULL DEFAULT 120 CHECK (timeout_seconds BETWEEN 5 AND 3600),
  result jsonb,
  error text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid(),
  deleted_at timestamptz
);

CREATE INDEX agent_jobs_branch_queue_idx
  ON core.agent_jobs (branch_id, status, created_at)
  WHERE deleted_at IS NULL;
CREATE INDEX agent_jobs_agent_idx
  ON core.agent_jobs (agent_id, status)
  WHERE deleted_at IS NULL;
CREATE INDEX agent_jobs_branch_created_idx
  ON core.agent_jobs (branch_id, created_at DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX agent_jobs_created_by_idx ON core.agent_jobs (created_by);

CREATE TRIGGER trg_agents_updated_at BEFORE UPDATE ON core.agents
  FOR EACH ROW EXECUTE FUNCTION core.set_updated_at();
CREATE TRIGGER trg_agent_credentials_updated_at BEFORE UPDATE ON core.agent_credentials
  FOR EACH ROW EXECUTE FUNCTION core.set_updated_at();
CREATE TRIGGER trg_agent_jobs_updated_at BEFORE UPDATE ON core.agent_jobs
  FOR EACH ROW EXECUTE FUNCTION core.set_updated_at();

CREATE TRIGGER trg_agents_audit AFTER INSERT OR UPDATE OR DELETE ON core.agents
  FOR EACH ROW EXECUTE FUNCTION core.audit();
CREATE TRIGGER trg_agent_jobs_audit AFTER INSERT OR UPDATE OR DELETE ON core.agent_jobs
  FOR EACH ROW EXECUTE FUNCTION core.audit();

-- 3b. Helper used by RLS policies (defined after core.agents exists so SQL bodies validate)
CREATE OR REPLACE FUNCTION core.is_agent_active()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM core.agents a
    WHERE a.id = core.current_agent_id()
      AND a.branch_id = core.current_agent_branch_id()
      AND a.is_active = true
      AND a.revoked_at IS NULL
      AND a.deleted_at IS NULL
      AND CASE
        WHEN (auth.jwt() ->> 'auth_epoch') ~ '^[0-9]{1,9}$'
          THEN (auth.jwt() ->> 'auth_epoch')::integer = a.auth_epoch
        ELSE false
      END
  );
$$;

-- 4. RPCs: portal-side management
CREATE OR REPLACE FUNCTION core.create_agent(
  p_branch_id uuid,
  p_name text,
  p_kind text DEFAULT 'print'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_name text := btrim(COALESCE(p_name, ''));
  v_kind text := COALESCE(NULLIF(btrim(p_kind), ''), 'print');
  v_code text;
  v_expires timestamptz;
  v_agent core.agents%ROWTYPE;
  v_ttl_minutes integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  IF p_branch_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM core.branches b WHERE b.id = p_branch_id AND b.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Branch not found';
  END IF;
  IF NOT (core.is_super_admin() OR core.has_permission('print.manage', p_branch_id)) THEN
    RAISE EXCEPTION 'Not authorized to manage agents for this branch';
  END IF;
  IF char_length(v_name) < 1 OR char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'Agent name must be between 1 and 120 characters';
  END IF;
  IF v_kind NOT IN ('print', 'whatsapp') THEN
    RAISE EXCEPTION 'Unsupported agent kind: %', v_kind;
  END IF;
  IF EXISTS (
    SELECT 1 FROM core.agents
    WHERE branch_id = p_branch_id AND lower(name) = lower(v_name) AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'An agent named "%" already exists in this branch', v_name;
  END IF;

  v_code := upper(substr(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 1, 10));
  v_ttl_minutes := GREATEST(1, core.get_setting_int('agent_pairing_ttl_minutes', p_branch_id, 15));
  v_expires := now() + make_interval(mins => v_ttl_minutes);

  INSERT INTO core.agents (branch_id, name, kind, created_by)
  VALUES (p_branch_id, v_name, v_kind, auth.uid())
  RETURNING * INTO v_agent;

  INSERT INTO core.agent_credentials (agent_id, pairing_code_hash, pairing_expires_at, created_by)
  VALUES (
    v_agent.id,
    encode(extensions.digest(upper(v_code), 'sha256'), 'hex'),
    v_expires,
    auth.uid()
  );

  RETURN jsonb_build_object(
    'agent', to_jsonb(v_agent),
    'pairing_code', v_code,
    'pairing_expires_at', v_expires
  );
END;
$$;

CREATE OR REPLACE FUNCTION core.reissue_agent_pairing_code(p_agent_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_agent core.agents%ROWTYPE;
  v_code text;
  v_expires timestamptz;
  v_ttl_minutes integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  SELECT * INTO v_agent FROM core.agents
  WHERE id = p_agent_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Agent not found';
  END IF;
  IF NOT (core.is_super_admin() OR core.has_permission('print.manage', v_agent.branch_id)) THEN
    RAISE EXCEPTION 'Not authorized to manage agents for this branch';
  END IF;
  IF v_agent.revoked_at IS NOT NULL OR NOT v_agent.is_active THEN
    RAISE EXCEPTION 'Revoked agents cannot be re-paired';
  END IF;

  v_code := upper(substr(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 1, 10));
  v_ttl_minutes := GREATEST(1, core.get_setting_int('agent_pairing_ttl_minutes', v_agent.branch_id, 15));
  v_expires := now() + make_interval(mins => v_ttl_minutes);

  UPDATE core.agents
  SET auth_epoch = auth_epoch + 1, registered_at = NULL
  WHERE id = p_agent_id;

  UPDATE core.agent_credentials
  SET pairing_code_hash = encode(extensions.digest(upper(v_code), 'sha256'), 'hex'),
      pairing_expires_at = v_expires,
      credential_hash = NULL,
      credential_rotated_at = NULL
  WHERE agent_id = p_agent_id;

  RETURN jsonb_build_object(
    'agent_id', p_agent_id,
    'pairing_code', v_code,
    'pairing_expires_at', v_expires
  );
END;
$$;

CREATE OR REPLACE FUNCTION core.revoke_agent(p_agent_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_agent core.agents%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  SELECT * INTO v_agent FROM core.agents
  WHERE id = p_agent_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Agent not found';
  END IF;
  IF NOT (core.is_super_admin() OR core.has_permission('print.manage', v_agent.branch_id)) THEN
    RAISE EXCEPTION 'Not authorized to revoke this agent';
  END IF;

  UPDATE core.agents
  SET is_active = false,
      revoked_at = COALESCE(revoked_at, now()),
      auth_epoch = auth_epoch + 1
  WHERE id = p_agent_id;

  UPDATE core.agent_credentials
  SET pairing_code_hash = NULL,
      pairing_expires_at = NULL,
      credential_hash = NULL
  WHERE agent_id = p_agent_id;

  UPDATE core.agent_jobs
  SET status = 'cancelled',
      finished_at = COALESCE(finished_at, now()),
      error = COALESCE(error, 'Agent was revoked.')
  WHERE agent_id = p_agent_id
    AND status IN ('queued', 'claimed', 'running')
    AND deleted_at IS NULL;

  RETURN jsonb_build_object('ok', true, 'agent_id', p_agent_id);
END;
$$;

CREATE OR REPLACE FUNCTION core.enqueue_agent_job(
  p_agent_id uuid,
  p_type text,
  p_payload jsonb DEFAULT '{}'::jsonb,
  p_max_attempts integer DEFAULT 2,
  p_timeout_seconds integer DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_agent core.agents%ROWTYPE;
  v_job core.agent_jobs%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  SELECT * INTO v_agent FROM core.agents
  WHERE id = p_agent_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Agent not found';
  END IF;
  IF NOT (core.is_super_admin() OR core.has_permission('print.manage', v_agent.branch_id)) THEN
    RAISE EXCEPTION 'Not authorized to manage agents for this branch';
  END IF;
  IF v_agent.revoked_at IS NOT NULL OR NOT v_agent.is_active THEN
    RAISE EXCEPTION 'Agent has been revoked';
  END IF;

  INSERT INTO core.agent_jobs (
    branch_id, agent_id, type, payload, status, max_attempts, timeout_seconds, created_by
  ) VALUES (
    v_agent.branch_id,
    v_agent.id,
    p_type,
    COALESCE(p_payload, '{}'::jsonb),
    'queued',
    GREATEST(1, LEAST(p_max_attempts, 10)),
    GREATEST(5, LEAST(p_timeout_seconds, 3600)),
    auth.uid()
  )
  RETURNING * INTO v_job;

  RETURN to_jsonb(v_job);
END;
$$;

CREATE OR REPLACE FUNCTION core.send_agent_ping(p_agent_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
BEGIN
  RETURN core.enqueue_agent_job(
    p_agent_id,
    'ping',
    jsonb_build_object('requested_by', core.current_staff_id(), 'requested_at', now()),
    2,
    30
  );
END;
$$;

CREATE OR REPLACE FUNCTION core.request_agent_sync(p_agent_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
BEGIN
  RETURN core.enqueue_agent_job(
    p_agent_id,
    'printers.sync',
    jsonb_build_object('requested_by', core.current_staff_id(), 'requested_at', now()),
    2,
    60
  );
END;
$$;

-- 5. RPCs: agent-side (role=agent JWT)
CREATE OR REPLACE FUNCTION core.reap_stale_agent_jobs(p_branch_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_count integer := 0;
BEGIN
  UPDATE core.agent_jobs j
  SET status = CASE WHEN j.attempts < j.max_attempts THEN 'queued' ELSE 'failed' END,
      agent_id = CASE WHEN j.attempts < j.max_attempts THEN NULL ELSE j.agent_id END,
      started_at = CASE WHEN j.attempts < j.max_attempts THEN NULL ELSE j.started_at END,
      finished_at = CASE WHEN j.attempts < j.max_attempts THEN NULL ELSE now() END,
      error = CASE WHEN j.attempts < j.max_attempts THEN 'Timed out; re-queued.' ELSE 'Timed out.' END
  WHERE j.branch_id = p_branch_id
    AND j.deleted_at IS NULL
    AND j.status IN ('claimed', 'running')
    AND j.started_at IS NOT NULL
    AND j.started_at + make_interval(secs => j.timeout_seconds) < now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION core.claim_agent_job(p_types text[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_agent core.agents%ROWTYPE;
  v_job core.agent_jobs%ROWTYPE;
BEGIN
  IF NOT core.is_agent_active() THEN
    RAISE EXCEPTION 'Agent is not active or has been revoked.' USING ERRCODE = '28000';
  END IF;

  SELECT * INTO v_agent FROM core.agents WHERE id = core.current_agent_id();
  PERFORM core.reap_stale_agent_jobs(v_agent.branch_id);

  SELECT * INTO v_job
  FROM core.agent_jobs
  WHERE branch_id = v_agent.branch_id
    AND deleted_at IS NULL
    AND status = 'queued'
    AND (agent_id IS NULL OR agent_id = v_agent.id)
    AND (p_types IS NULL OR type = ANY(p_types))
  ORDER BY created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  UPDATE core.agent_jobs
  SET status = 'claimed',
      agent_id = v_agent.id,
      attempts = attempts + 1,
      started_at = now(),
      error = NULL
  WHERE id = v_job.id
  RETURNING * INTO v_job;

  RETURN to_jsonb(v_job);
END;
$$;

CREATE OR REPLACE FUNCTION core.start_agent_job(p_job_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_job core.agent_jobs%ROWTYPE;
BEGIN
  IF NOT core.is_agent_active() THEN
    RAISE EXCEPTION 'Agent is not active or has been revoked.' USING ERRCODE = '28000';
  END IF;

  UPDATE core.agent_jobs
  SET status = 'running',
      started_at = COALESCE(started_at, now())
  WHERE id = p_job_id
    AND agent_id = core.current_agent_id()
    AND status = 'claimed'
    AND deleted_at IS NULL
  RETURNING * INTO v_job;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job is not claimed by this agent or cannot be started.';
  END IF;

  RETURN to_jsonb(v_job);
END;
$$;

CREATE OR REPLACE FUNCTION core.complete_agent_job(
  p_job_id uuid,
  p_result jsonb DEFAULT '{}'::jsonb,
  p_error text DEFAULT NULL,
  p_retry boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = core, public, auth
AS $$
DECLARE
  v_job core.agent_jobs%ROWTYPE;
  v_error text := NULLIF(btrim(COALESCE(p_error, '')), '');
  v_result jsonb := COALESCE(p_result, '{}'::jsonb);
BEGIN
  IF NOT core.is_agent_active() THEN
    RAISE EXCEPTION 'Agent is not active or has been revoked.' USING ERRCODE = '28000';
  END IF;

  SELECT * INTO v_job
  FROM core.agent_jobs
  WHERE id = p_job_id AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job not found';
  END IF;
  IF v_job.agent_id IS DISTINCT FROM core.current_agent_id() THEN
    RAISE EXCEPTION 'Job is not assigned to this agent';
  END IF;
  IF v_job.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', false, 'status', 'cancelled', 'job', to_jsonb(v_job));
  END IF;
  IF v_job.status NOT IN ('claimed', 'running') THEN
    RETURN jsonb_build_object('ok', false, 'status', v_job.status, 'job', to_jsonb(v_job));
  END IF;

  IF v_error IS NOT NULL AND p_retry AND v_job.attempts < v_job.max_attempts THEN
    UPDATE core.agent_jobs
    SET status = 'queued',
        agent_id = NULL,
        started_at = NULL,
        finished_at = NULL,
        result = v_result,
        error = v_error
    WHERE id = p_job_id
    RETURNING * INTO v_job;
  ELSE
    UPDATE core.agent_jobs
    SET status = CASE WHEN v_error IS NULL THEN 'done' ELSE 'failed' END,
        result = v_result,
        error = v_error,
        finished_at = now()
    WHERE id = p_job_id
    RETURNING * INTO v_job;
  END IF;

  RETURN jsonb_build_object('ok', true, 'job', to_jsonb(v_job));
END;
$$;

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
      free_disk_bytes = CASE
        WHEN (v_payload ->> 'freeDiskBytes') ~ '^\d+$' THEN (v_payload ->> 'freeDiskBytes')::bigint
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

-- 6. Roster view (security_invoker so core.agents RLS applies)
CREATE OR REPLACE VIEW core.agent_status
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

-- 7. RLS
ALTER TABLE core.agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.agent_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.agent_jobs ENABLE ROW LEVEL SECURITY;

CREATE POLICY agents_select_staff ON core.agents
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND (
      core.is_super_admin()
      OR (
        branch_id IN (SELECT core.user_branch_ids())
        AND core.has_permission('print.manage', branch_id)
      )
    )
  );

CREATE POLICY agent_credentials_no_client_access ON core.agent_credentials
  FOR SELECT TO authenticated
  USING (false);

CREATE POLICY agent_jobs_select_staff ON core.agent_jobs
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
        )
      )
    )
  );

CREATE POLICY agent_jobs_select_agent ON core.agent_jobs
  FOR SELECT TO agent
  USING (
    deleted_at IS NULL
    AND core.is_agent_active()
    AND branch_id = core.current_agent_branch_id()
    AND (agent_id IS NULL OR agent_id = core.current_agent_id())
  );

-- 8. Grants
REVOKE ALL ON core.agents, core.agent_credentials, core.agent_jobs, core.agent_status FROM PUBLIC;
GRANT SELECT ON core.agents, core.agent_jobs, core.agent_status TO authenticated;
GRANT SELECT ON core.agent_jobs TO agent;
GRANT ALL ON core.agents, core.agent_credentials, core.agent_jobs, core.agent_status TO service_role;

REVOKE ALL ON FUNCTION core.current_agent_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION core.current_agent_branch_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION core.is_agent_active() FROM PUBLIC;
REVOKE ALL ON FUNCTION core.get_setting_int(text, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.create_agent(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.reissue_agent_pairing_code(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.revoke_agent(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.enqueue_agent_job(uuid, text, jsonb, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.send_agent_ping(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.request_agent_sync(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.reap_stale_agent_jobs(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.claim_agent_job(text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.start_agent_job(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.complete_agent_job(uuid, jsonb, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.agent_heartbeat(jsonb) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION core.current_agent_id() TO authenticated, agent, service_role;
GRANT EXECUTE ON FUNCTION core.current_agent_branch_id() TO authenticated, agent, service_role;
GRANT EXECUTE ON FUNCTION core.is_agent_active() TO authenticated, agent, service_role;
GRANT EXECUTE ON FUNCTION core.get_setting_int(text, uuid, integer) TO authenticated, agent, service_role;
GRANT EXECUTE ON FUNCTION core.create_agent(uuid, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.reissue_agent_pairing_code(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.revoke_agent(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.enqueue_agent_job(uuid, text, jsonb, integer, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.send_agent_ping(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.request_agent_sync(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION core.claim_agent_job(text[]) TO agent, service_role;
GRANT EXECUTE ON FUNCTION core.start_agent_job(uuid) TO agent, service_role;
GRANT EXECUTE ON FUNCTION core.complete_agent_job(uuid, jsonb, text, boolean) TO agent, service_role;
GRANT EXECUTE ON FUNCTION core.agent_heartbeat(jsonb) TO agent, service_role;
GRANT EXECUTE ON FUNCTION core.reap_stale_agent_jobs(uuid) TO service_role;

-- 9. Operational settings
INSERT INTO core.settings (branch_id, key, value, description)
VALUES
  (NULL, 'agent_pairing_ttl_minutes', '15'::jsonb, 'One-time agent pairing code lifetime in minutes'),
  (NULL, 'agent_heartbeat_seconds', '60'::jsonb, 'Agent heartbeat interval in seconds'),
  (NULL, 'agent_offline_after_seconds', '150'::jsonb, 'Agent is shown Offline after this many seconds without a heartbeat')
ON CONFLICT DO NOTHING;

-- 10. Realtime for agent jobs (agents subscribe to queued jobs for their branch)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'core'
      AND tablename = 'agent_jobs'
  ) THEN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE core.agent_jobs';
  END IF;
END $$;
