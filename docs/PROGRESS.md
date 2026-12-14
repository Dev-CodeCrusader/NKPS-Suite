# Progress log

Update this file at the end of every session. Keep it short and factual.

## Status
| Milestone | Status | Last updated | Notes |
|---|---|---|---|
| M0 Foundation | Code complete — deploy verification pending | 2026-12-15 | Auth, DB+RLS, roles/permissions, audit/events, files Worker, module registry, web shell, admin screens, PWA, CI + deploy jobs all built. Local gates (lint/typecheck/test/build) green. Awaiting live Supabase + Hostinger + R2 wiring. |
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
  - `…0001_core_schemas_and_tables` — 15 core tables (`branches`, `staff`, `staff_branch_assignments`, `roles`, `permissions`, `role_permissions`, `user_permissions`, `modules`, `branch_modules`, `audit_log`, `events`, `notifications`, `files`, `settings`) plus empty `attendance/academics/exams/print/messaging/mail/letters` schemas. Standard columns (id, timestamps, soft delete) everywhere.
  - `…0002_core_functions_and_rls` — `core.current_staff_id()`, `user_branch_ids()`, `has_permission()`, `is_super_admin()`, `is_chairman()`; generic `core.audit()` trigger; `core.log_view()`, `core.emit_event()`; file RPCs; RLS policies on every table.
  - `…0003_core_seed` — 2 branches, 6 roles, 44 permission keys, 7 modules, default settings.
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
- **Deployment.** `deploy-web.yml` builds then mirrors `apps/web/dist` to Hostinger via lftp (SFTP/FTP), snapshots previous build for rollback. `.htaccess` forces HTTPS, SPA fallback to `index.html`, long cache for hashed assets, no-cache for `index.html`/`sw.js`/`registerSW.js`/manifest. `docs/DEPLOY.md` covers hPanel, SSL, MX/SPF/DKIM, Supabase redirect URLs + CORS, R2 + Worker secrets. Daily keep-alive pings `core.keepalive` RPC.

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

## Open questions for the school
- Exact branch coordinates + geofence radii for Bhubaneswar and Daspalla (left blank on purpose; IT Admin enters them on the Branches screen).
- Hostinger mailbox SMTP host/port/user for Supabase Auth custom SMTP (see `docs/DEPLOY.md`).
- Confirm 10 GB R2 budget and the 70 % / 85 % alert thresholds before go-live.

## How to run and test

Prerequisites: Node 20+, pnpm 9+; Supabase CLI + Docker for a local stack; a Supabase project for deployed testing.

```bash
pnpm install
cp .env.example .env        # fill in VITE_SUPABASE_*, SUPABASE_*, R2/Wrangler, seed vars

pnpm lint
pnpm typecheck
pnpm test
pnpm build
node scripts/verify-migrations-rls.mjs     # static "no table without RLS" check
```

Database (local): `supabase start`, `supabase db reset` (applies migrations + seeds), then `psql "$SUPABASE_DB_URL" -f supabase/tests/rls.sql`.

Deployed: `supabase db push --linked`, set Edge Function secrets, `wrangler secret put …` for the file Worker, deploy Worker + web.

Seed login: first IT Admin is created by `node scripts/seed-admin.mjs` from `SEED_ADMIN_*` env (default `itadmin@nkps.in`). IT Admin must change the password on first login. Create other staff from Admin → Staff.

## Known issues / pending
- **Live deploy not yet verified**: no Supabase project, Hostinger SFTP secrets, or R2 credentials are configured in this environment, so acceptance items that need the deployed URL (login, deep-link refresh, PWA install, realtime bell, live RLS suite) are pending. Local gates are green.
- **`rls-live-check` CI job** is skipped until `SUPABASE_DB_URL` is set; it then runs the full `supabase/tests/rls.sql` against the live DB.
- **Sensitive-view audit**: `core.log_view()` exists but UI screens that must call it arrive with the Students module (M5).
- **Notification delivery** is in-app (Realtime) only; push / WhatsApp / email channels are table-configured but wired in M11/M12.
- **Branch coordinates** intentionally blank in seed; geofence cannot be tested until IT Admin fills them.
