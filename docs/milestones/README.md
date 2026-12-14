# Milestone instructions: how to use

Each milestone has its own file. Build them in order; each depends on the ones before it.

| File | Milestone | Depends on |
|---|---|---|
| M00-foundation.md | Foundation: auth, branches, roles, RLS, files, web shell, deployment | none |
| M01-local-agent.md | Local Agent skeleton (Windows service) | M0 |
| M02-print-service.md | Print Service | M0, M1 |
| M03-attendance-web.md | Attendance rules, manual check-in, reports | M0 |
| M04-android-attendance.md | Android app foundation and automatic attendance | M0, M3 |
| M05-students.md | Students module | M0, M4 |
| M06-examinations.md | Examinations and schedules | M5 |
| M07-question-paper.md | Question Paper workflow | M2, M6 |
| M08-results.md | Results | M6 |
| M09-report-cards.md | Performance report cards | M1, M2, M8 |
| M10-letters.md | Letters | M1, M2 |
| M11-whatsapp.md | WhatsApp notifications | M1 |
| M12-email.md | Email on Hostinger (spike first, then build) | M0, M4 |
| M13-hardening.md | Backups, 2FA, archive job, docs, release | all |

M3 and M1 can be built in either order. M11 and M12 can be built any time after their dependencies.

## Starting a session (copy this)
> Read `CLAUDE.md`, `docs/PROGRESS.md` and `docs/milestones/<file>`. Build exactly that milestone as specified, using `docs/PLAN.md` for detail. Make a short plan first, then build, test, and update `docs/PROGRESS.md` before you finish.

## Setup before M0
1. Create a Git repository. Put the Plan & Build Document at `docs/PLAN.md` (export the doc as Markdown), and this kit's files in place.
2. Create free accounts: Supabase, Cloudflare (R2 and Workers), Backblaze B2, Firebase (for FCM only), GitHub.
3. Keep all keys in a password manager. Add them as GitHub Actions secrets and Supabase/Cloudflare secrets when a milestone asks for them.

## If a session runs out of room
Ask Claude to finish by updating `docs/PROGRESS.md` with exactly what is done and what remains, then start a new session with the same prompt. Milestones are written so they can be split this way.
