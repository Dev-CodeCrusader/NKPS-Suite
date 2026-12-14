# Progress log

Update this file at the end of every session. Keep it short and factual.

## Status
| Milestone | Status | Last updated | Notes |
|---|---|---|---|
| M0 Foundation | Live backend complete; hosting upload pending | 2026-12-15 | Local gates green. Live Supabase `iqofuauuzzuqtjelwhgv` is fully migrated, module schemas are exposed to the Data API, `admin-create-user` is deployed, and the first IT Admin exists (login verified end-to-end). Only the Hostinger upload is outstanding. |
| M1 Local Agent skeleton | not started | | |
| M2 Print Service | not started | | |
| M3 Attendance (web and rules) | not started | | |
| M4 Android app and Attendance | not started | | |
| M5 Students | not started | | |
| M6 Examinations | not started | | |
| M7 Question Paper | not started | | |
| M8 Results | not started | | |
| M9 Report cards | not started | | |
| M10 Letters | not started | | |
| M11 WhatsApp | not started | | |
| M12 Email | not started | | |
| M13 Hardening | not started | | |

## M0 — what was built

- **Repo & tooling.** pnpm workspaces monorepo (`apps/web`, `packages/shared`, `workers/files`, `supabase/`). TypeScript strict, ESLint + Prettier, Vitest. `.env.example` documents every variable. GitHub Actions: `ci.yml` (lint, typecheck, tests, static RLS check, optional live RLS suite), `deploy-web.yml`, `supabase-keepalive.yml`.
- **Database (`core` + empty module schemas).** Migrations only, in `supabase/migrations/`:
  - `…0001_core_schemas_and_tables` — 15 core tables (`branches`, `staff`, `staff_branch_assignments`, `roles`, `permissions`, `role_permissions`, `user_permissions`, `modules`, `branch_modules`, `audit_log`, `events`, `notification_channels`, `notifications`, `files`, `settings`) plus empty `attendance/academics/exams/print/messaging/mail/letters` schemas. Standard columns (id, timestamps, soft delete) everywhere.
  - `…0002_core_functions_and_rls` — `core.current_staff_id()`, `user_branch_ids()`, `has_permission()`, `is_super_admin()`, `is_chairman()`; generic `core.audit()` trigger; `core.log_view()`, `core.emit_event()`; file RPCs; RLS policies on every table.
  - `…0003_core_seed` — 2 branches, 6 roles, 44 permission keys, 7 modules, default settings.
  - `…0004_core_indexes_and_policy_cleanup` — supporting indexes and policy cleanup.
  - `…0005_core_sensitive_files_hardening` — bucket-aware file authz: `nkps-sensitive` requires `students.sensitive.view` (upload, confirm, download, RLS).
  - `…0006_core_chairman_scope` — Chairman read permissions apply across all branches in `has_permission()`.
- **Auth & users.** Supabase email/password, public sign-up off (`supabase/config.toml`). Edge Function `supabase/functions/admin-create-user` (service role, IT Admin only) creates auth user + `staff` row + branch assignment, rolls back on failure. First-login forced password change (`/change-password`).
- **Roles & permissions.** Seeded `super_admin` (displayed **IT Admin** everywhere via `formatRoleName`), `chairman`, `principal`, `teacher`, `caretaker`, `driver`. Per-user grants/denials with expiry + granter. `hasEffectivePermission` in `packages/shared` mirrors the SQL logic (deny overrides grant; Chairman cross-branch read).
- **RLS everywhere.** Enabled on all 15 tables. `supabase/tests/rls.sql` proves branch A teacher cannot read/write branch B, multi-assignment users see both, IT Admin sees all, Chairman read-across, sensitive-bucket gating. `scripts/check-rls.sql` + `scripts/verify-migrations-rls.mjs` fail if any table lacks RLS.
- **Audit, events, notifications.** Generic `core.audit()` trigger records actor/branch/table/row/old/new. `core.log_view()` for sensitive reads. `core.emit_event()` → `core.events`. In-app notifications table (bell icon, Realtime-ready).
- **File service.** `workers/files` (Cloudflare Worker): `POST /upload-url`, `GET /download-url/:fileId`, forwards JWT to `core.authorize_file`; presigned R2 URLs 60–120 s. Two private buckets `nkps-private` / `nkps-sensitive`. Client `uploadFile()` (`apps/web/src/lib/fileService.ts`): image compression (photos→WebP 512 px + 96 px thumb, scans→JPEG), size limit from `max_upload_size_mb` setting (default 5 MB), SHA-256 dedup. `core.storage_usage` + dashboard card, alerts at 70 % / 85 % of 10 GB.
- **Module registry.** `core.modules` seeds attendance/academics/exams/print/messaging/mail/letters; web menu built from enabled modules ∩ user permissions. Each module exports `{ key, routes, menu, permissions }` (placeholders wired, screens arrive in later milestones).
- **Web shell & admin.** Layout with sidebar, top bar, branch switcher (IT Admin + Chairman get “All branches”), notification bell, user menu. Admin screens: Branches (lat/lng/radius), Staff (create/edit/assignments), Roles matrix, Per-user grants, Module toggles, Settings, Audit log, Storage usage. Installable PWA (manifest, icons, update prompt). Responsive to 360 px.
- **Seeds.** Two branches (“N K PUBLIC SCHOOL, Bhubaneswar” / “Daspalla”, coordinates left blank). `scripts/seed-admin.mjs` creates first IT Admin from env, promotes an existing assignment to `super_admin` if needed (idempotent).
- **Deployment.** `deploy-web.yml` builds then mirrors `apps/web/dist` to Hostinger via lftp (FTP port 21 by default, or SFTP), snapshots previous build for rollback. `.htaccess` forces HTTPS, SPA fallback to `index.html`, long cache for hashed assets, no-cache for `index.html`/`sw.js`/`registerSW.js`/manifest. `docs/DEPLOY.md` covers hPanel, SSL, MX/SPF/DKIM, Supabase redirect URLs + CORS, R2 + Worker secrets. Daily keep-alive pings `core.keepalive` RPC.

## Live Supabase project (verified 2026-12-15)

- **Project / API URL:** `https://iqofuauuzzuqtjelwhgv.supabase.co` (ref `iqofuauuzzuqtjelwhgv`).
- **Schemas present:** `core`, `attendance`, `academics`, `exams`, `print`, `messaging`, `mail`, `letters`.
- **Data API exposure:** `pgrst.db_schemas` on the `authenticator` role now lists `public, graphql_public, core, attendance, academics, exams, print, messaging, mail, letters`. Without this every `.schema('core')` call failed with `PGRST106 Invalid schema: core`; verified fixed against the live API.
- **Tables:** all 15 `core` tables exist with RLS enabled and policies on each. No module tables yet (expected).
- **SQL functions present:** `audit`, `authorize_file`, `confirm_file_upload`, `clear_must_change_password`, `current_staff_id`, `emit_event`, `find_existing_file`, `has_permission`, `is_chairman`, `is_super_admin`, `keepalive`, `log_view`, `set_updated_at`, `user_branch_ids`.
- **Migrations applied (7/7, filenames match the live version stamps):**
  | Version | Name |
  |---|---|
  | `20261214193545` | `core_schemas_and_tables` |
  | `20261214193624` | `core_functions_and_rls` |
  | `20261214193717` | `core_seed` |
  | `20261214193805` | `core_indexes_and_policy_cleanup` |
  | `20261214210411` | `core_sensitive_files_hardening` |
  | `20261214210416` | `core_chairman_scope` |
  | `20261214210545` | `core_expose_module_schemas` |

  The repo filenames were renamed to these stamps, so `supabase db push` is a no-op against the live DB (no `migration repair` needed). The two function bodies from 0005/0006 were verified byte-identical (`md5(prosrc)` compared to the files).
- **Seed data present:** 2 branches, 6 roles (`super_admin` = “IT Admin”), 44 permission keys (incl. `students.sensitive.view`), 7 modules, 14 branch_modules, 6 settings, 4 notification channels, 118 role_permissions.
- **Edge Function:** `admin-create-user` deployed (`version 1`, `ACTIVE`, `verify_jwt: true`, entrypoint `index.ts`, import map from `deno.json`). `ALLOWED_ORIGINS` is unset, so the code default `https://suite.nkps.in,http://localhost:5173` applies.
- **First IT Admin:** `lalatendu.nanda@nkps.in` exists in `auth.users` (email confirmed) with `core.staff` (`NKPS-IT-001`, `must_change_password = true`) and a `super_admin` / “IT Admin” primary assignment on `BBSR`. Seeded through SQL mirroring `scripts/seed-admin.mjs` because the service-role key is not on the dev machine.
- **End-to-end checks (real HTTP against the live project):** password grant returns 200 + JWT; `core.branches`, `core.staff` and `core.modules` read successfully with that JWT; `is_super_admin()` → `true`; `has_permission('core.staff.read')` → `true`. `admin-create-user` was called with the IT Admin JWT and returned `201` (correct CORS origin, staff row + assignment + audit written), then a teacher-scoped login saw **only** `BBSR` and only its own staff row (`is_super_admin` → `false`), proving branch RLS live. The smoke-test user was then removed; the project is back to 1 auth user / 1 staff / 1 assignment.
- **Remaining Dashboard-only settings** (no SQL equivalent): Authentication → Site URL / redirect URLs, disable new sign-ups, custom SMTP.

## Cloudflare R2 & files Worker (verified 2026-12-15)

- **Account:** `3a337f5986b7da67f62c5b74c7b1f08c` (`nandalalatendu9@gmail.com`), workers.dev subdomain `nkps-suite`.
- **Buckets:** `nkps-private` and `nkps-sensitive` created with `wrangler r2 bucket create`; both private, no public access.
- **Worker:** `nkps-files` deployed (version `7e2ffa3d-9afa-49d6-96d3-b6ee0708d323`) → `https://nkps-files.nkps-suite.workers.dev`. `/health` returns `{"ok":true}`; an `OPTIONS` preflight from `https://suite.nkps.in` returns `204` with the correct `Access-Control-Allow-Origin`.
- **Secrets set:** `SUPABASE_ANON_KEY`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (last two are a dashboard-created R2 S3 token scoped to the two buckets). `SUPABASE_URL` and `ALLOWED_ORIGINS` come from `wrangler.toml`.
- **End-to-end verified (real bytes through R2):** SQL `core.files` row → `POST /upload-url` (`200`, 90 s TTL) → `PUT` to the presigned R2 URL (`200`) → `POST /confirm-upload` (`200`, `sizeBytes: 24` read back from R2 `HEAD`) → `GET /download-url/:id` (`200`, 90 s TTL) → downloaded bytes **identical** to what was uploaded. Test file, row, temp admin user, and R2 object all removed afterwards.
- **Fix applied:** `compatibility_date` moved `2026-12-15` → `2026-12-01`. Cloudflare rejects a date ahead of UTC "today" (`Can't set compatibility date in the future`) — the dev clock is IST, so 2026-12-15 local was still 2026-12-14 UTC.

## Decisions
- 2026-12-15 · M0 · **`users` is represented by `staff`.** Supabase Auth owns credentials (`auth.users`); `core.staff.user_id` links to it. No separate app-level users table; RLS helpers resolve `auth.uid() → staff`. Reason: single source of identity, avoids drift.
- 2026-12-15 · M0 · **One schema per module** (`attendance`, `academics`, …) with a shared `core`. Reason: module isolation; later milestones add tables without touching core.
- 2026-12-15 · M0 · **Deny-overrides-grant for per-user permissions.** An explicit denial wins even if a role grants the key; grants survive role changes. Mirrored in SQL `has_permission()` and shared `hasEffectivePermission()`.
- 2026-12-15 · M0 · **Chairman cross-branch read.** Read policies and `has_permission()` bypass branch scope for chairmen; write permissions are unaffected.
- 2026-12-15 · M0 · **File dedup by SHA-256.** Identical content reuses one R2 object; references tracked per row. Saves R2 storage/quota.
- 2026-12-15 · M0 · **Storage tiers hot/archive.** `files.storage_tier` allows later cold-storage migration without schema change.
- 2026-12-15 · M0 · **Sensitive bucket gated by `students.sensitive.view`**, not just `core.files.write`. Reason: PLAN §3.4 — `nkps-sensitive` follows sensitive-student-data rules.
- 2026-12-15 · M0 · **`workbox-window` is an explicit web dependency.** `virtual:pwa-register/react` imports it directly; relying on the transitive copy broke the Rollup build.
- 2026-12-15 · M0 · **PWA assets served from `public/`** (icons, `.htaccess`) so they survive `vite build` into `dist/` unchanged.
- 2026-12-15 · M0 · **Local `.env` uses the modern publishable key** (`sb_publishable_…`) for `VITE_SUPABASE_ANON_KEY`; the legacy anon JWT remains available in Supabase if needed.

## Open questions for the school
- Exact branch coordinates + geofence radii for Bhubaneswar and Daspalla (left blank on purpose; IT Admin enters them on the Branches screen).
- Hostinger mailbox SMTP host/port/user for Supabase Auth custom SMTP (see `docs/DEPLOY.md`).
- Confirm 10 GB R2 budget and the 70 % / 85 % alert thresholds before go-live.

## How to run and test

Prerequisites: Node 20+, pnpm 9+; Supabase CLI + Docker for a local stack; a Supabase project for deployed testing.

```bash
pnpm install
# .env is already wired to the live project; fill SUPABASE_SERVICE_ROLE_KEY and R2_* when needed
pnpm lint
pnpm typecheck
pnpm test
pnpm build
node scripts/verify-migrations-rls.mjs     # static "no table without RLS" check
```

Database (local): `supabase start`, `supabase db reset` (applies migrations + seeds), then `psql "$SUPABASE_DB_URL" -f supabase/tests/rls.sql`.

Deployed (live DB): all 7 migrations are already applied and the repo filenames match the live version stamps, so `supabase db push` reports nothing to do:

```bash
supabase link --project-ref iqofuauuzzuqtjelwhgv
supabase db push          # expect "Remote database is up to date"
```

The `admin-create-user` Edge Function is deployed. Redeploy after editing it with `supabase functions deploy admin-create-user`.

Sign in at `https://suite.nkps.in` with the seeded IT Admin (`lalatendu.nanda@nkps.in`, password from `SEED_ADMIN_PASSWORD` in `.env`, already changed at first login and not stored in this repo) — the app forces a password change on first login. Create other staff from Admin → Staff. `pnpm seed:admin` remains the idempotent way to re-seed/re-promote the first IT Admin once `SUPABASE_SERVICE_ROLE_KEY` is set locally.

## Known issues / pending
- **Hosting not yet live**: `apps/web/dist` is built against the live project, but nothing has been uploaded. Chosen path: **SFTP** — add `HOSTINGER_SFTP_HOST/_USER/_PASSWORD` + `VITE_SUPABASE_URL/_ANON_KEY`, set the `HOSTINGER_DEPLOY_ENABLED=true` variable, then run `deploy-web.yml` (defaults: protocol `sftp`, port `65002`, remote dir `/home/u738929575/domains/suite.nkps.in/public_html`). Acceptance items needing the deployed URL (deep-link refresh, PWA install, realtime bell) are pending.
- **Dashboard-only auth settings outstanding**: Site URL / redirect URLs (`https://suite.nkps.in`, `http://localhost:5173/**`), disable new sign-ups, custom SMTP. Nothing in SQL can set these.
- **File service is operational**: `nkps-files` is live at `https://nkps-files.nkps-suite.workers.dev`, both R2 buckets exist, and the upload/confirm/download chain was verified with real bytes.
- **`rls-live-check` CI job** is skipped until the `SUPABASE_DB_URL` secret is set; it then runs the full `supabase/tests/rls.sql` against the live DB.
- **Sensitive-view audit**: `core.log_view()` exists but UI screens that must call it arrive with the Students module (M5).
- **Notification delivery** is in-app (Realtime) only; push / WhatsApp / email channels are table-configured but wired in M11/M12.
- **Branch coordinates** intentionally blank in seed; geofence cannot be tested until IT Admin fills them.
- **Seeded admin password** is no longer the placeholder: it was changed at first login (`core.staff.must_change_password` is now `false`). Keep it out of the repo.
