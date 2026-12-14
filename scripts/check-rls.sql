-- Fails if any base table in any application schema lacks Row Level Security.
DO $$
DECLARE
  v_missing text;
BEGIN
  SELECT string_agg(n.nspname || '.' || c.relname, ', ' ORDER BY n.nspname, c.relname)
  INTO v_missing
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname IN (
    'core',
    'attendance',
    'academics',
    'exams',
    'print',
    'messaging',
    'mail',
    'letters'
  )
    AND c.relkind IN ('r', 'p')
    AND NOT c.relrowsecurity;

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'Tables missing RLS: %', v_missing;
  END IF;
END $$;
