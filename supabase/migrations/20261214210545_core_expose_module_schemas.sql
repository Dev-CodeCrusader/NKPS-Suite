-- ============================================================================
-- M00 Foundation: Expose module schemas to the Data API
--
-- The web client talks to `core` (and later to each module schema) through
-- supabase-js `.schema('core')`. PostgREST only serves schemas listed in
-- `pgrst.db_schemas`; by default Supabase exposes `public` only, so every
-- `.schema('core')` call failed with PGRST106 ("Invalid schema: core").
--
-- Supabase stores Dashboard → Project Settings → API → Exposed schemas in this
-- exact role setting, so applying it here is equivalent and reproducible.
-- ============================================================================

ALTER ROLE authenticator SET pgrst.db_schemas = 'public, graphql_public, core, attendance, academics, exams, print, messaging, mail, letters';

NOTIFY pgrst, 'reload config';
NOTIFY pgrst, 'reload schema';
