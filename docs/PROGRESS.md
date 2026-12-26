# Progress log

Update this file at the end of every session. Keep it short and factual.

## Status
| Milestone | Status | Last updated | Notes |
|---|---|---|---|
| M0 Foundation | Live backend complete; hosting upload complete | 2026-12-15 | Local gates green. Live Supabase `iqofuauuzzuqtjelwhgv` is fully migrated, module schemas are exposed to the Data API, `admin-create-user` is deployed, and the first IT Admin exists (login verified end-to-end). Hostinger deployment is successful |
| M1 Local Agent skeleton | Live backend deployed; installed on BBSR laptop | 2026-12-26 | Agent workspace package, migrations, Edge Functions, worker release endpoints, and signed releases live. Installed on HP LAPTOP (BBSR); remaining manual checks: reboot auto-start and revoke/re-pair |
| M2 Print Service | Hardened; hardware acceptance pending | 2026-12-26 | Hardening migration live; server-side pre-print authorization, sensitive-file gate, tool readiness, async page count, in-app dialogs, Realtime queue and expanded RLS coverage. Android screens deferred to M4; physical printer checklist pending |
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

## M1/M2 — what was built (2026-12-23)

- **Deployment (live 2026-12-23).** Migrations `20261223120000_core_agents_and_jobs.sql` and `20261223120100_print_service.sql` applied to `iqofuauuzzuqtjelwhgv`; remote history matches the repo (9/9). A stale partially-applied `20261215164446_core_agents_and_jobs` record, old function overloads, and obsolete settings were removed first. Edge Functions `agent-register` and `agent-auth` are deployed (`ACTIVE`, `verify_jwt: false`); the files worker was redeployed; signed agent `0.1.0` is published under `releases/agent/` in `nkps-private`.
- **Agent package (`agent/`).** Node/TypeScript workspace package bundled by esbuild to a single `dist/index.cjs`. Outbound-only: polling with exponential backoff plus best-effort Realtime nudge, never listens on a port. Structured rotating JSON-lines log. Handlers: `ping`, `printers.sync` (`Get-Printer`/`Get-CimInstance` via static PowerShell scripts, no user input concatenation), and `print` (signed download → LibreOffice headless for non-PDF → SumatraPDF `-print-to ... -print-settings ...`, printer status pre-check, plain-language failures, temp folder always removed). `agent/README.md` documents build, NSSM install, service-account trade-off, tools/fonts, update, rollback and acceptance checks.
- **Registration and auth.** Installer writes `config.json` with the one-time pairing code and starts the NSSM service (`NKPSLocalAgent`, auto-start, restart on crash, log rotation). Agent calls `agent-register` once, stores the credential encrypted with Windows DPAPI (`LocalMachine` scope) in `credential.dpapi`, and strips the pairing code from config. `agent-auth` issues 15-minute HS256 JWTs (`role=agent`, `branch_id`, `agent_id`, `auth_epoch`). Agent caches/refreshes tokens; a 401/403 on `agent-auth` deletes the local credential and reports revoked. Installer/uninstaller PowerShell scripts included; ACL restricts the data folder.
- **Auto-update.** `agent-release.yml` builds on `agent-v*` tags or manual dispatch, signs the manifest with Ed25519, verifies with the public-key secret, and uploads bundle + manifest + `.sig` to the R2 release prefix. The worker serves public `GET /agent/releases/latest` and `GET /agent/releases/package/:filename`. Agent verifies the manifest signature and package SHA-256 before swapping `index.cjs`, keeps `index.cjs.prev`, skips while a job runs (retry in 5 min), and restarts via NSSM (or spawns a child outside service mode). Manual `--rollback` restores the previous bundle.
- **Database (`core` agents).** Migration `20261223120000_core_agents_and_jobs.sql`: `agent` DB role, `core.agents`, `core.agent_credentials` (hashed, never exposed via RLS), `core.agent_jobs`, `core.agent_status` view, RPCs for admin create/reissue-credential/ping/printer-sync/revoke and agent heartbeat/claim/start/complete, audit + `updated_at` triggers, branch-scoped RLS, Realtime publication. Revoking bumps `auth_epoch`, cancels active jobs, marks printers absent, and invalidates existing agent JWTs through `core.is_agent_active()`. `core.authorize_file` now lets an agent download only files belonging to its active claimed job.
- **Database (`print` schema).** Migration `20261223120100_print_service.sql`: `print.printers` (branch/agent, Windows name, label, usb/network, capabilities, presence/default/active) and `print.print_jobs` (statuses `pending_approval|queued|claimed|printing|completed|failed|cancelled|rejected`, options, source module/id, approval, error, timestamps, page count). `print.create_print_job` validates file access, printer capability (colour/duplex/paper sizes), `print.colour.use`, copy limits, page range, daily per-user page limit, and Principal/IT Admin approval threshold from `core.settings`; approval enqueues the agent job. `approve/reject/cancel/retry` RPCs, state-sync triggers between `core.agent_jobs` and `print.print_jobs`, `sync_printers` agent RPC, completion/failure events (`print.job.completed` / `print.job.failed`) via `core.emit_event`. RLS: branch + `print.manage`/`print.job.read` scope.
- **Shared package.** `packages/shared/src/print.ts`: types/constants, `normalizePageRange`, `isValidPageRange`, `normalizePrintOptions`, `validatePrintOptions`, `buildSumatraSettings`, `countPdfPagesFromBytes`, `createPrintJob` helper calling the SQL RPC; `print.colour.use` permission key added.
- **Web screens (`apps/web/src/modules/print`).** Upload & Print (file upload, printer picker, options, PDF page-count preview + page range, approval-aware submit), Print Queue (active/history, live polling, approve/reject, cancel, retry, who/what summary), Printers (IT Admin capability labels/connection/active), Agents (pairing code flow with copy + expiry, online/offline status, version, last seen, ping, sync printers, reissue credential, revoke, recent jobs). Routes under `/modules/print`, `/modules/print/queue`, `/modules/print/printers`, `/modules/print/agents`.
- **Tests.** Shared print rules; agent print parsing/status mapping, signed manifest/checksum rejection, config, auth/DPAPI flow with fake protector, logger rotation, handler registry/ping, API retry; worker release endpoints; `supabase/tests/rls.sql` M01/M02 block covering branch isolation, agent credential non-exposure, printer RLS, approval threshold, colour permission, daily limit, agent claim/start/complete, agent file authorization, revocation and JWT invalidation. Static `verify-migrations-rls.mjs` passes (20 tables).

## M2 hardening (2026-12-26)

- **Migration `20261226120000_print_service_hardening.sql` live.** Applied to `iqofuauuzzuqtjelwhgv`; migration history matches the repo (10/10). Adds `core.agents.tools`, pending-approval state handling, server-side page/range validation, daily-limit accounting and sensitive-bucket gating. `print.create_print_job` now requires an active present printer, a linked active online agent, matching branch, valid copies/colour/duplex/paper/orientation/fit/page range, and `students.sensitive.view` for `nkps-sensitive` files. Printer rows are never hard-deleted (soft delete/deactivate only). Internal helpers (`core.staff_has_permission`, `print.page_range_count`, `print.daily_pages_used`, `print.agent_is_online`, `print.page_range_valid`) are revoked from `authenticated`; UI RPCs remain executable by `authenticated`; `print.authorize_print_execution` is executable by `agent`/`service_role` only. `core.agent_status` is `security_invoker` and includes `tools`.
- **Pre-print authorization and state safety.** `print.authorize_print_execution` runs at print time with locks, checks the claiming agent and converted effective page count, enforces the daily limit and approval threshold, and moves over-threshold jobs to `pending_approval` (`reason='approval_required'`). Print agent jobs use `max_attempts = 1`; agent failures never overwrite `pending_approval`, and explicit staff retry creates a fresh single-attempt agent job. Completion/failure emits `print.job.completed` / `print.job.failed`.
- **Agent hardening.** `agent/src/print.ts` enforces pre-print authorization, validates options and plain-language errors, always cleans temp folders; `agent/src/runner.ts` reports `tools` readiness on heartbeat and enforces job timeout. `agent` version bumped to `0.2.0`.
- **Shared hardening.** `packages/shared/src/print.ts` adds `pdf-lib` page counting, normalized page ranges and option/capability checks aligned with SQL; shared tests cover the rules.
- **Web hardening.** Upload and Print shows effective limits, quota/approval estimates, tool/agent readiness and async PDF page counts with cleanup on failure; Print Queue adds Realtime updates with polling fallback, filters, pagination, in-app confirmation modals and safe cancel/retry/approve/reject; Printers and Agents show tools/online readiness with in-app dialogs; print routes are permission-guarded. No `window.prompt`/`window.confirm` in the updated screens.
- **Verification.** `node scripts/verify-migrations-rls.mjs` passes (20 tables). Full `supabase/tests/rls.sql` was run against live in a rolled-back transaction (branch-code alias `DASP` applied and rolled back; live data unchanged) and passed, covering sync edge cases, invalid payloads/options, direct-write denial, sensitive-file gating, limit/approval escalation, retry, cancel, failure/completion events and branch isolation. Local `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` pass.
- **Agent 0.2.0 release live.** Tag `agent-v0.2.0` triggered `.github/workflows/agent-release.yml` (successful run); the files worker serves the signed `0.2.0` manifest and package (`1,219,538` bytes, size matches). The BBSR laptop should pick it up on its next update check or service restart; verify `core.agents.tools` and the portal tool badges afterwards.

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

## M1/M2 live deployment (2026-12-23)

- **Migrations:** `20261223120000_core_agents_and_jobs` and `20261223120100_print_service` applied to `iqofuauuzzuqtjelwhgv`; `supabase_migrations.schema_migrations` now has 9/9 versions matching repo filenames. Removed stale partial `20261215164446_core_agents_and_jobs` record, old `core.agent_is_active` / `core.is_agent` / `core.retry_agent_job` functions, old `core.get_setting_int(text, integer, uuid)` overload, and obsolete agent settings. Fixed M01 ordering so `core.is_agent_active()` is created after `core.agents`. All 5 new tables exist with RLS enabled (`core.agents`, `core.agent_credentials`, `core.agent_jobs`, `print.printers`, `print.print_jobs`).
- **RLS suite:** `supabase/tests/rls.sql` passed against live inside its rolled-back transaction. Because live branch code is `DSP` while the test fixture seeds `DASP`, the live run used a transaction-local alias (`UPDATE core.branches SET code = 'DASP' WHERE code = 'DSP'`) that was rolled back; live data was unchanged.
- **Edge Functions:** `agent-register` and `agent-auth` deployed (`ACTIVE`, version 1, `verify_jwt: false`). `agent-register` reached validation (dummy pairing code → `401 Pairing code is invalid or expired`). `AGENT_JWT_SECRET` is now set to the project legacy JWT secret: a throwaway agent was registered (`agent-register` `200`), obtained a token (`agent-auth` `200`), and called `core.agent_heartbeat` through PostgREST with that token (`200`, `ok: true`), proving PostgREST accepts agent JWTs signed by the function. Test records were removed afterwards.
- **Files worker:** `nkps-files` redeployed (`c306745a-feef-4fea-a296-c0f6f0d040a4`); live `/health` → `200 {"ok":true}` and `/agent/releases/latest` → `200` with signed manifest. Existing R2 worker secrets continue to work.
- **Release key + first release:** generated Ed25519 key pair outside the repo at `..\secrets\release-private.pem` / `release-public.pem`; set GitHub repo secrets `AGENT_RELEASE_SIGNING_KEY` and `AGENT_RELEASE_PUBLIC_KEY` (status 201). Built/signed agent `0.1.0` (`nkps-agent-0.1.0.cjs`, `latest.json`, `latest.json.sig`) and uploaded to `nkps-private/releases/agent/` via Wrangler. Live worker response verified: Ed25519 signature valid, package `200`, size and SHA-256 match manifest.
- **GitHub release automation (2026-12-26):** added repo secrets `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`; fixed `agent-release.yml` to pass them to AWS CLI as `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`. Manual workflow dispatch (`Release Local Agent`, run 21) succeeded through build, sign, signature verification, and R2 upload. Live worker still serves `0.1.0` manifest and package (`200`, size matches).
- **First branch install (2026-12-26):** installed `NKPSLocalAgent` `0.1.0` on BBSR laptop **HP LAPTOP** (`DESKTOP-FRNMRJA`) as an automatic `LocalSystem` service. Copied SumatraPDF `3.6.1` into the agent tools folder and installed Noto Sans Oriya + Noto Sans Devanagari (Regular/Bold) system-wide. Verified live: registration stored DPAPI credential, pairing cleared, heartbeat online, `ping` returned `pong` with `sumatraPdf: true` and `libreoffice: true`, and `printers.sync` discovered 10 printers (Brother DCP-T820DW showed Offline). Stale pre-install data folder was preserved at `C:\ProgramData\NKPS\Agent.backup-20261226-173833`.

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
- 2026-12-23 · M1 · **Generic `core.agents` + `core.agent_jobs` instead of `print.agents`.** M01 explicitly suggested renaming to a general `core.agents`; one agent host can run print and later WhatsApp jobs (`kind = 'print' | 'whatsapp'`), with per-job `type` routing through the handler registry. Print-specific endpoints live in `print.printers` / `print.print_jobs` referencing `core.agents`.
- 2026-12-23 · M1 · **Agent lives in the monorepo as workspace package `agent/`.** Node/TypeScript bundled to a single `dist/index.cjs`, NSSM service, DPAPI `LocalMachine` credential encryption, outbound-only. Installer script configures/pairs it; `agent/README.md` documents ops.
- 2026-12-23 · M1 · **Auto-update via Ed25519-signed R2 releases served by the files worker.** Worker release endpoints are public (`/agent/releases/*`), manifest + package are verified by signature/SHA-256 before swap, previous bundle kept as `index.cjs.prev`; GitHub Actions builds/signs/uploads on `agent-v*` tags.
- 2026-12-23 · M2 · **Android print screens (Upload and Print, queue) deferred to M4** as a catch-up item once the Android shell exists. The print service/RPC/helper is available through the API now.
- 2026-12-23 · M2 · **Print limits/approval come from `core.settings`, not hard-coded school data.** Seeded `print_max_copies` (20), `print_daily_page_limit` (0 = unlimited) and `print_approval_page_threshold` (0 = disabled); IT Admin can override per branch in Settings. `rls.sql` sets temporary branch-scoped values in its rolled-back transaction to test the approval and daily-limit paths. Colour printing requires `print.colour.use` in addition to `print.job.create`.
- 2026-12-26 · M2 · **The database is the source of truth for print limits, capabilities and approval.** `print.authorize_print_execution` enforces effective converted page counts immediately before printing; over-threshold jobs move to `pending_approval` rather than silently printing, and the agent-facing RPCs use least-privilege grants. Print jobs never auto-retry (`max_attempts = 1`); staff retry creates a new single-attempt job.
- 2026-12-26 · M2 · **Sensitive-bucket print jobs require `students.sensitive.view`** in addition to file access. Newly discovered printers start inactive and must be reviewed/enabled by IT Admin; printers are deactivated or soft-deleted, never hard-deleted.
- 2026-12-26 · M2 · **PDF page counts use `pdf-lib` in `@nkps/shared`** for accurate previews/limits, with the existing byte-scan fallback retained.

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

Deployed (live DB): all 10 migrations are applied and the repo filenames match the live version stamps, so `supabase db push` reports nothing to do:

```bash
supabase link --project-ref iqofuauuzzuqtjelwhgv
supabase db push          # expect "Remote database is up to date"
```

The `admin-create-user`, `agent-register`, and `agent-auth` Edge Functions are deployed. Redeploy after editing with `supabase functions deploy admin-create-user agent-register agent-auth`; keep `AGENT_JWT_SECRET` set to the project JWT secret.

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
- **M1/M2 remaining manual items:** HP LAPTOP (BBSR) is installed and online, with ping and printer sync verified. Still verify reboot auto-start, agent update to `0.2.0` (tools readiness), and revoke/re-pair in the portal; set the desired default printer and deactivate unused virtual printers on the Printers screen; run the physical print acceptance checklist below.
- **M2 manual print acceptance checklist (pending hardware):** USB printer; network printer; monochrome vs colour on a colour printer; duplex; 3 copies; DOCX; PPTX; Odia PDF; Hindi PDF (fonts correct); printer switched off → failed job with clear plain-language reason; retry works; two jobs queued at once print one after the other and never twice; a user without `print.colour.use` cannot choose colour; closing the browser after submit does not affect the job; daily limit and approval-threshold flows against live settings. Re-run the live RLS suite after the agent update and after IT Admin reviews printers/tools.
