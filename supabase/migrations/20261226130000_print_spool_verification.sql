-- ============================================================================
-- M02 Print Service: spooler verification
--
-- SumatraPDF exiting with code 0 only proves Windows accepted the job into the
-- print queue. The agent now watches the Windows print spooler and only marks
-- a job completed once the spooler finishes the job without a printer error.
-- This migration passes a configurable spooler wait budget to the agent.
-- ============================================================================

INSERT INTO core.settings (branch_id, key, value, description)
VALUES (
  NULL,
  'print_spool_timeout_seconds',
  '120'::jsonb,
  'Maximum seconds the agent waits for a print job to finish in the Windows spooler before cancelling it'
)
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION print.agent_job_payload(
  p_job print.print_jobs,
  p_printer print.printers
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = print, core, public
AS $$
  SELECT jsonb_build_object(
    'printJobId', p_job.id,
    'fileId', p_job.file_id,
    'fileName', p_job.file_name,
    'fileMime', p_job.file_mime,
    'pageCount', p_job.page_count,
    'completionTimeoutSeconds', GREATEST(5, LEAST(
      core.get_setting_int('print_spool_timeout_seconds', p_job.branch_id, 120),
      600
    )),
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

REVOKE ALL ON FUNCTION print.agent_job_payload(print.print_jobs, print.printers) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION print.agent_job_payload(print.print_jobs, print.printers) TO service_role;
