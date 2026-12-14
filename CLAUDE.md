# NKPS All In One Suite: Project Instructions for Claude

Read this file at the start of every session. It is the standing context for the whole project.

## 1. What this project is
An internal school management system for **N K PUBLIC SCHOOL** (2 branches: Bhubaneswar and Daspalla; some staff work at both). Used by staff only for now (about 25 users, about 400 student records). Students are NOT users yet. Web app at **suite.nkps.in** (desktop) plus a **native Android app** with every module. Phase 1 modules: Staff Attendance, Academics (Students, Examinations, Question Paper, Results, Performance Report), Print Service, WhatsApp, Email (Hostinger), Letters. More modules will come later, so everything must be modular.

The full plan is in `docs/PLAN.md` (the "Plan & Build Document"). If this file and the plan disagree, ask the user.

## 2. How to work (every session)
1. Read `docs/PROGRESS.md`, then the milestone file you were given in `docs/milestones/`.
2. Build ONLY that milestone. Do not start the next one. Do not refactor unrelated code.
3. Write a short plan (files to create, tables, screens) before coding. Then build in small steps, committing often (`feat(M3): ...`).
4. Write tests as the milestone file says. Run lint, typecheck and tests before finishing.
5. Anything not decided in the plan: choose the simplest option, write it under "Decisions" in `docs/PROGRESS.md`, and mention it in your final message. Ask the user only if the choice is expensive to reverse.
6. Finish by updating `docs/PROGRESS.md` (done, pending, decisions, how to test, known issues).

## 3. Hard rules
- **Free only.** Never add a paid service or a dependency that needs a paid plan. If a free limit blocks you, stop and tell the user.
- **No hard-coded school data.** Shift times, thresholds, geofence radius, classes, grading, sensitive-field list, printers, phone numbers, template text all live in the database/settings and are edited by IT Admin in the portal.
- **Security in the database.** Row Level Security on every table. The client is never trusted. Sensitive student data is hidden from everyone except IT Admin and users with `students.sensitive.view`.
- **Branch-aware.** Every business table has `branch_id`. All lists and reports are filtered by the active branch.
- **Audit everything important** (create, update, delete, approvals, sensitive views, print jobs).
- **Soft delete** (`deleted_at`). Never hard-delete business data except through a documented retention job.
- **Unicode first.** English, Odia and Hindi must render and print correctly. Use Noto Sans, Noto Sans Odia, Noto Sans Devanagari. Test with real Odia and Hindi text.
- **Secrets** only in environment variables or provider secret stores. Never commit keys. Keep `.env.example` up to date.
- **Web and Android parity.** From M5 onward a milestone is not done until its screens exist in both the web app and the Android app.
- **Typography in UI text:** use proper apostrophes and quotation marks in user-visible text.
- The Super Admin role is stored as `super_admin` but displayed everywhere as **"IT Admin"**.

## 4. Stack
| Area | Choice |
|---|---|
| Web app | React + TypeScript (strict) + Vite + Tailwind, React Router, TanStack Query, installable PWA |
| Android app | Kotlin + Jetpack Compose, supabase-kt, Room, WorkManager, Geofencing API, FCM |
| Backend | Supabase: PostgreSQL (schema per module), Auth, RLS, Realtime, Edge Functions, pg_cron |
| Files | Cloudflare R2 (hot), Backblaze B2 (archive and backups), signed links via Cloudflare Worker |
| School agent | Node.js + TypeScript Windows service (print, PDF rendering, WhatsApp) |
| Mail service | One fixed HTTP contract (`docs/mail-gateway-contract.md`) with the implementation chosen by the M12 spike: Supabase Edge Functions (TypeScript), a PHP gateway on the Hostinger Premium plan, or a free VM |
| Web hosting | Static build uploaded to Hostinger shared hosting at suite.nkps.in |
| Push | Firebase Cloud Messaging only |

## 5. Repo layout
```
apps/web/            React web app and PWA
apps/android/        Kotlin Android app
agent/               NKPS Local Agent (Windows service)
services/mail/       Mail gateway, TypeScript (Edge Functions or VM)
services/mail-php/   Mail gateway, PHP (only if chosen by the M12 spike)
workers/files/       Cloudflare Worker for signed R2 links
packages/shared/     Types, permission keys, status enums, pure business rules (attendance rules, paper state machine)
supabase/migrations/ SQL migrations (one numbered file per change)
supabase/functions/  Edge Functions
supabase/tests/      SQL/RLS tests
docs/                PLAN.md, PROGRESS.md, DEPLOY.md, milestones/
```
Module code lives in its own folder (`apps/web/src/modules/<key>`) exporting `{ key, routes, menu, permissions }`. New modules must plug in without editing other modules.

## 6. Conventions
- DB: snake_case; uuid primary keys; `created_at`, `updated_at`, `created_by`, `deleted_at`; schema per module (`core`, `attendance`, `academics`, `exams`, `print`, `messaging`, `mail`, `letters`). Enums as Postgres enums or check constraints; mirror them in `packages/shared`.
- Permission keys: `<module>.<resource>.<action>` (for example `exams.paper.approve`). Roles are bundles of keys. Per-user grants and optional expiry are supported.
- Business rules that must behave the same on web and Android live in the database (functions, constraints) or Edge Functions, not in screens.
- Cross-module communication goes through `core.events` (outbox), the notification service, the file service and the print-job service. Modules never read each other's tables directly except through views or functions.
- Errors shown to users are short and plain. Every list has loading, empty and error states.
- Dates and times: store UTC (`timestamptz`), display in the branch timezone (default `Asia/Kolkata`).

## 7. Definition of done (every milestone)
- Acceptance criteria in the milestone file all pass.
- Migrations apply cleanly on an empty database; RLS enabled on all new tables; RLS tests added.
- Lint, typecheck and tests pass in CI.
- Works on a low-end Android phone width (360 px) and on desktop.
- `docs/PROGRESS.md` updated. No secrets committed.

## 8. Known constraints to respect
- WhatsApp uses the unofficial Baileys library on the school's official contact number: single notifications have no limits by default, bulk sends have several adjustable limits, opt-in only, instant kill switch, a runaway guard, fallback to in-app notifications, and IT Admin is alerted (in-app, push, email) when the one WhatsApp computer is off while messages are waiting.
- The school has Hostinger Premium hosting: static files, PHP and cron jobs only, NO Node.js apps. Cron jobs stop after 30 minutes and always-running workers are not supported, so the mail service runs as short sync runs and WhatsApp runs on one school computer.
- Supabase free projects pause after about a week of inactivity: keep the daily keep-alive job.
- Free storage is limited (R2 10 GB, database about 500 MB): follow the storage plan in the PLAN, section 3.4.
