# M13: Hardening, backups, archive and release

**Goal:** make the Phase 1 system safe, recoverable, fast, documented and ready for the whole staff.
**Depends on:** all earlier milestones. **Read:** PLAN sections 3.4, 12.

## Build
1. **Backups and restore.** GitHub Actions weekly job: `pg_dump` of the Supabase database (use a read-only role), compress, upload to Backblaze B2 (S3-compatible API), keep the last 4 weekly and 3 monthly copies. Weekly sync of R2 buckets to B2. Write and TEST a restore procedure on an empty project; record the steps and timings in `docs/RUNBOOK.md`.
2. **Archive job.** Monthly job moves files to B2 by retention rules (for example handwritten papers 12 months after printing, former students' documents), updates `core.files.storage_tier`, and the file service transparently fetches archived files with a "retrieving from archive" message. Soft-deleted files are removed after 30 days. Retention rules are editable by IT Admin.
3. **Storage dashboard.** Finish usage reports by branch, module and file type; alerts at 70% and 85% of R2 free allowance; monthly report to IT Admin.
4. **Two-factor login.** Supabase Auth TOTP: required for IT Admin, Chairman and Principal, optional for others. Session timeout setting, login history, and "sign out everywhere".
5. **Security review.** Script that lists tables without RLS, policies that allow anonymous access, functions that are `SECURITY DEFINER` without a fixed `search_path`, public buckets (there must be none), and secrets present in the repo (use a secret scanner). Review every Edge Function and the Worker for authorisation. Add rate limiting where the free tier allows. Fix everything found; record the rest in the runbook.
6. **Privacy.** Review how student data is stored and shown against India's Digital Personal Data Protection Act, 2023 (children's data). Produce a one-page checklist for the school (consent records, who can see what, retention, deletion on request) and flag questions for a legal adviser. Do not claim legal compliance.
7. **Performance.** Indexes for the main queries, pagination everywhere, query review with `EXPLAIN` for the 10 slowest screens, image lazy loading, and PWA caching review. Test with 600 students, 25 staff, 2 years of attendance (about 12,000 records per staff-year is fine) and 4 exams.
8. **Reliability.** Error monitoring (free tier of a tool, or a simple error table and admin screen), agent and mail health on one admin "System health" page (agents online, last backup, last archive run, Supabase keep-alive, storage usage, WhatsApp status, mail sync status).
9. **Accessibility and polish.** Keyboard navigation, readable contrast, large tap targets on Android, empty and error states reviewed everywhere, consistent wording.
10. **Documentation.** `docs/ADMIN-GUIDE.md` (IT Admin: setup order, users, branches, rules, printers, agents, WhatsApp, backups), `docs/USER-GUIDE-<role>.md` for Teacher, Principal, Chairman, Caretaker and Driver (short, with screenshots placeholders), `docs/RUNBOOK.md` (incidents: agent offline, Supabase paused, R2 full, WhatsApp restricted, mail sync failing, lost phone, restore from backup), `docs/ARCHITECTURE.md` (how to add a new module in a day).
11. **Release process.** Versioning, changelog, web deploy and rollback, APK signing and in-app update manifest, agent release signing. Staff onboarding checklist and a pilot plan (one branch, five staff, two weeks).

## Acceptance criteria
- A full restore from backup into a fresh Supabase project works and the app runs against it.
- IT Admin cannot sign in without 2FA; a staff member who lost their phone can be reset by IT Admin.
- Security script passes with no critical findings; no public buckets; no secrets in the repository history.
- System health page shows real status for every component.
- A new developer can add a dummy module following only `docs/ARCHITECTURE.md`.
- Pilot checklist is ready.
