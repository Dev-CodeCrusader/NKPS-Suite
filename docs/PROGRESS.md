# Progress log

Update this file at the end of every session. Keep it short and factual.

## Status
| Milestone | Status | Last updated | Notes |
|---|---|---|---|
| M0 Foundation | Code complete; live DB provisioned; hosting wiring in progress | 2026-12-15 | Local gates green. Live Supabase `iqofuauuzzuqtjelwhgv` has the core schema + seeds (verified via MCP), but migrations 0005/0006, the `admin-create-user` Edge Function, and the first IT Admin are not applied yet. Hostinger deploy pending secrets. |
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

## Live Supabase project (verified 2026-12-15 via MCP)

- **Project / API URL:** `https://iqofuauuzzuqtjelwhgv.supabase.co` (ref `iqofuauuzzuqtjelwhgv`).
- **Schemas present:** `core`, `attendance`, `academics`, `exams`, `print`, `messaging`, `mail`, `letters`.
- **Tables:** all 15 `core` tables exist with RLS enabled and policies on each. No module tables yet (expected).
- **SQL functions present:** `audit`, `authorize_file`, `clear_must_change_password`, `confirm_file_upload`, `current_staff_id`, `emit_event`, `find_existing_file`, `has_permission`, `is_chairman`, `is_super_admin`, `keepalive`, `log_view`, `set_updated_at`, `user_branch_ids`.
- **Seed data present:** 2 branches, 6 roles (`super_admin` = “IT Admin”), 44 permission keys (incl. `students.sensitive.view`), 7 modules, 14 branch_modules, 6 settings, 4 notification channels, 118 role_permissions, 201 audit rows.
- **Migrations recorded:** the 4 base migrations (`core_schemas_and_tables`, `core_functions_and_rls`, `core_seed`, `core_indexes_and_policy_cleanup`) under version stamps `20261214193545`…`20261214193805` — provisioned outside the repo’s `2026121500000x` filenames, so the DB is functionally at the base M0 schema.
- **Gaps to close:**
  - Migrations `…0005_core_sensitive_files_hardening` and `…0006_core_chairman_scope` are **not applied** to the live DB.
  - **No Edge Functions deployed** (`admin-create-user` missing).
  - `core.staff` = 0 rows and `auth.users` = 0 → **no IT Admin yet**, so login is impossible until seeded.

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

Deployed (existing live DB): the base schema is already applied; only 0005/0006 remain. Either paste `supabase/migrations/20261215000005_*.sql` and `…0006_*.sql` into the Supabase SQL Editor (both are idempotent), or install the CLI and run:

```bash
supabase link --project-ref iqofuauuzzuqtjelwhgv
supabase migration repair --status applied 20261215000001 20261215000002 20261215000003 20261215000004
supabase db push
```

Then deploy the Edge Function (`supabase secrets set ALLOWED_ORIGINS=…`, `supabase functions deploy admin-create-user`) and the file Worker (`wrangler secret put …`, `wrangler deploy`).

Seed login: fill `SUPABASE_SERVICE_ROLE_KEY` and `SEED_ADMIN_*` in `.env`, then `pnpm seed:admin`. The first IT Admin is created from `SEED_ADMIN_*` (default `itadmin@nkps.in`) and must change the password on first login. Create other staff from Admin → Staff.

## Known issues / pending
- **Hosting not yet live**: Hostinger FTP/SFTP secrets and the `HOSTINGER_DEPLOY_ENABLED` repository variable are not set, so `deploy-web.yml` has not run. Acceptance items needing the deployed URL (login, deep-link refresh, PWA install, realtime bell) are pending.
- **Live DB gaps**: migrations 0005/0006 unapplied, no Edge Functions, and no IT Admin (`core.staff` empty) — see “Live Supabase project”. Apply 0005/0006 and seed the admin before go-live.
- **Migration version mismatch**: the live DB records the base migrations as `20261214193545`…`20261214193805`, while the repo uses `20261215000001`…`00004`. `supabase db push` will re-attempt the base files unless reconciled with `supabase migration repair` first (see above).
- **`rls-live-check` CI job** is skipped until `SUPABASE_DB_URL` is set; it then runs the full `supabase/tests/rls.sql` against the live DB.
- **Sensitive-view audit**: `core.log_view()` exists but UI screens that must call it arrive with the Students module (M5).
- **Notification delivery** is in-app (Realtime) only; push / WhatsApp / email channels are table-configured but wired in M11/M12.
- **Branch coordinates** intentionally blank in seed; geofence cannot be tested until IT Admin fills them.
