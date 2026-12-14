# NKPS All In One Suite – Plan & Build Document

Prepared for N K Public School (2 branches) · Version 1.0 · Built entirely on free tiers

## 1. How to use this document

This document is written to be handed to Claude (ideally Claude Code, working inside a Git repository) one milestone at a time. Do not ask Claude to build everything in one go. For each session:

1. Paste Section 2 (Project Brief) and Section 3 (Architecture) as context.
2. Paste the one milestone from Section 13 you are working on, plus the module spec it refers to.
3. Ask Claude to build it, test it, and update a `docs/PROGRESS.md` file in the repo before ending.
4. Start the next session by asking Claude to read `docs/PROGRESS.md` first.

**Master prompt (paste at the start of every session):**

> You are the lead engineer for "NKPS All In One Suite", a multi-branch school management system for N K Public School. Follow the attached Plan & Build Document strictly: its stack, data model, role rules and free-tier constraints. Do not introduce paid services. Keep every module isolated so new modules can be added later. Before coding, read `docs/PROGRESS.md`. After coding, update it with what is done, what is pending and any decisions made.

## 2. Project Brief

**Product:** NKPS All In One Suite, an internal operations system for school staff.

**Organisation:** N K Public School with 2 branches. Some staff work at both branches.

**Users today:** about 20–25 staff. **Students (about 400)** exist as records only; they have no login. A separate students app/LMS already exists and stays separate for now.

**Roles:** Super Admin (displayed everywhere as "IT Admin"), Chairman/CEO, Principal, Teacher, Caretaker, Driver.

**Languages:** The interface is English. Documents, especially question papers, must support English, Odia and Hindi.

**Platforms:** Desktop web app for all modules, and a native Android app that also includes every module, with automatic attendance built in. The web app also opens in an Android browser as a fallback for staff who cannot install the app.

**Hard constraint:** the whole system must run for free. Every technology choice below is made with that in mind.

**Phase 1 modules:** Staff Attendance, Academics (Students, Examinations, Question Paper, Results, Performance Report), Print Service, WhatsApp Notifications, Email, Letters.

**Future phases (design for them now):** fees, transport, library, inventory, timetable, student/parent portal, LMS integration, staff leave and payroll.

## 3. Architecture

### 3.1 Technology choices (all free)

| Layer | Choice | Why |
| --- | --- | --- |
| Web app (desktop, plus Android browser fallback) | React + TypeScript + Vite, Tailwind, installable PWA | Used on desktop; also a fallback on Android for staff who cannot install the app |
| Hosting for the web app | Your Hostinger hosting at suite.nkps.in | Already paid for; the web app is static files and needs no server software |
| Main database + auth | Supabase (PostgreSQL, Auth, Row Level Security, Realtime, Edge Functions) | One relational database is far better for school data than several split databases |
| File storage | Cloudflare R2 (10 GB free, no download fees) | Handwritten papers, final papers, student documents, letterheads |
| Backups | Backblaze B2 (free tier) | Weekly database dumps stored off-platform |
| Push notifications | Firebase Cloud Messaging only | Free; used for Android app and web notifications |
| Native Android app | Kotlin with Jetpack Compose | Full suite on Android (all modules), plus reliable background geofencing |
| School-side services | One Node.js "NKPS Local Agent" per branch computer | Printing and WhatsApp only (email runs in the cloud) |
| Edge API helpers | Cloudflare Workers | Issue short-lived signed URLs for R2 files |
| Scheduled jobs | GitHub Actions (cron) and Supabase scheduled functions | Backups, keep-alive, reminders, Hostinger mail sync |

**Database decision:** use ONE Supabase PostgreSQL project with a separate schema per module (`core`, `attendance`, `academics`, `exams`, `print`, `messaging`, `mail`, `letters`). With about 450 people and mostly text rows, the free 500 MB database is enough for a long time, and all files go to R2, not the database. If space ever becomes tight, a module's schema can be moved to Neon without changing the app, because each module only talks to its own schema. Appwrite and Firebase databases are not needed.

**Free-tier watch-outs:** Supabase pauses free projects after about a week of no activity (daily staff use prevents this, and a keep-alive job is added anyway). Free tiers can change, so the document keeps all provider-specific code behind thin service files that are easy to swap.

### 3.2 System diagram (described)

- Staff use the **web app** on desktop and the **native Android app** on phones (every module, including automatic attendance). The web app also opens in an Android browser as a fallback for staff who cannot install the app.
- All of them talk to **Supabase** (data, auth) and request files through **Cloudflare Workers**, which hand out signed R2 links.
- Each branch computer runs the **NKPS Local Agent** for printing and WhatsApp. It never accepts incoming connections. It connects outward to Supabase, listens for jobs and reports its status.
- **Email** does not use any school computer. A cloud mail service connects to your Hostinger mailboxes (Section 10).

### 3.3 Core design principles (for versatility)

1. **Module registry.** Every module is a self-contained folder (`/modules/attendance`, `/modules/exams`, …) with its own routes, database schema, permissions and menu entry. A `modules` table switches modules on or off per branch.
2. **Branch-aware everywhere.** Every business table has a `branch_id`. Security is enforced in the database with Row Level Security, not only in the interface.
3. **Permissions, not hard-coded roles.** Roles are bundles of permission keys such as `exams.paper.approve`. New modules add new keys; no code rewrite.
4. **Shared services.** One notification service, one file service, one print-job service, one audit log. Modules call these instead of building their own.
5. **Event outbox.** Modules write events (e.g. `paper.approved`) into an `events` table. Notification, WhatsApp and print rules react to events, so modules stay decoupled.
6. **Audit trail.** Every create, update, delete, approval and sensitive view is logged with who, when, branch and old/new values.
7. **Unicode first.** Use Noto Sans, Noto Sans Odia and Noto Sans Devanagari everywhere text is shown or generated.

### 3.4 Storage plan for photos, documents and papers

About 2 GB of student files plus about 1.5 GB a year of exam and report files fits inside the free 10 GB for roughly five years without archiving, and for much longer with the archive rules below. These are planning estimates for about 600 students, 25 teachers and 4 exams a year; real sizes are measured after the first term.

Cloudflare R2's free allowance (as of December 2026) is 10 GB-months of standard storage, 1 million write and 10 million read operations a month, and no download fees ([Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/)).

| File type | Rule on upload | Size each | Count | Estimated total |
| --- | --- | --- | --- | --- |
| Student profile photo | Resize to 512 px, convert to WebP, keep a 96 px thumbnail | about 65 KB | 600 | about 40 MB |
| Student documents (birth and transfer certificates, previous marksheets, address and parent ID proofs) | Scan at about 150 dpi, grayscale or JPEG, 5 MB hard limit | about 400 KB | about 8 per student, 4,800 | about 1.9 GB |
| Handwritten question papers (PDF) | Compress on upload; archive 12 months after printing | about 1.5 MB | about 600 a year | about 0.9 GB a year |
| Final question papers | PDF or Word | about 0.5 MB | about 600 a year | about 0.3 GB a year |
| Report cards (PDF) | Generated, stored once per issue | about 150 KB | about 1,600 a year | about 0.25 GB a year |
| Letters, templates, letterheads | PDF | 100 to 300 KB | a few hundred a year | under 0.1 GB a year |
| Email attachments | Not copied; read from Hostinger when opened | n/a | n/a | 0 |
| Print temporary files | Deleted after printing | n/a | n/a | 0 |

Storage rules:

1. **Two private buckets, none public.** `nkps-private` holds photos, papers, report cards and letters. `nkps-sensitive` holds identity and other sensitive student documents, with the same access rules as sensitive data. Every file opens through a short-lived signed link issued by a Cloudflare Worker after a permission check.
2. **Compress before upload, on the device.** Both the web app and the Android app shrink photos and scans before sending them. Files above the limit (5 MB by default, adjustable by IT Admin) are rejected with a message.
3. **Two tiers.** Hot = R2 (current year and active students). Archive = Backblaze B2 (previous years' handwritten papers, former students' documents, database backups). A monthly job moves files by retention rule; the database keeps the file record with its tier, so an archived file still appears and opens, with a short "retrieving from archive" wait.
4. **Retention rules per file type**, editable by IT Admin. Deleted files stay recoverable for 30 days. Print temporary files are removed immediately.
5. **No duplicates.** A SHA-256 checksum is stored for every file; the same scan is never stored twice.
6. **Thumbnails in lists.** Lists and pickers show the 96 px thumbnail; the full photo loads only when a profile opens. Cache headers keep repeat reads low.
7. **Quota dashboard for IT Admin.** Usage by branch, module and file type, with alerts at 70% and 85% of the free allowance and a monthly report.
8. **The database holds only file records**, never file contents, which protects the free database limit of about 500 MB.
9. **Last-resort overflow.** If free space ever runs out, archive more first. Paid R2 standard storage is $0.015 per GB-month (same Cloudflare page), so a small overflow costs cents, but the plan is designed not to need it.

### 3.5 Domain and web hosting (suite.nkps.in)

The web app is served at **suite.nkps.in** from the school's existing Hostinger hosting plan, so it adds no cost. It is a static build (HTML, JavaScript, CSS), so it needs no server software on the plan; all data and logic live in Supabase, and the Android app uses the same Supabase backend.

1. In hPanel, create the subdomain `suite` for nkps.in, turn on the SSL certificate and force HTTPS (the installable web app and location features both require HTTPS).
2. Upload the build into that subdomain's folder with an `.htaccess` file that sends every route to `index.html` (so refreshing a page such as `/exams` works) and sets caching: long cache for versioned assets, no cache for `index.html` and the service worker.
3. Deploy automatically: GitHub Actions builds the app and uploads it by SFTP or FTP on each release (or by Hostinger's Git deployment if the plan offers it). Keep the previous build so a bad release can be rolled back in minutes.
4. Add `https://suite.nkps.in` to Supabase's allowed redirect URLs and CORS settings.
5. Host the Android App Links verification file at `/.well-known/assetlinks.json`, so a link to suite.nkps.in opens the Android app when it is installed.
6. Leave the existing MX, SPF and DKIM email records untouched when adding the subdomain, so Hostinger email keeps working.

Not everything can live on the hosting plan: WhatsApp needs an always-running process, which Hostinger's Node.js hosting does not support, so it stays in the Local Agent on a school computer. Your Premium plan cannot run Node.js apps, so the mail service runs elsewhere (Section 10).

## 4. Multi-Branch, Roles and Permissions

### 4.1 Multi-branch model

- `branches`: id, name, code, address, geofence centre (lat/lng), geofence radius, letterhead config, timezone.
- `staff` (a person) is separate from `staff_branch_assignments` (which branch, which role, which designation, active dates). A teacher working at both branches has two assignment rows.
- The signed-in user picks an **active branch** (switcher in the header). Everything on screen is filtered to it. Super Admin and Chairman/CEO can also choose **All branches**.

### 4.2 Roles and default access

| Role | Default scope |
| --- | --- |
| IT Admin (Super Admin) | Everything, all branches, user and permission management, sensitive student data, system settings |
| Chairman/CEO | Read-focused access across all branches: attendance, academics, reports; approvals where granted |
| Principal | Full operational access for their branch(es): staff attendance, students, exams, results, report cards, letters |
| Teacher | Own attendance, assigned classes/subjects, creating exams, uploading handwritten papers, approving papers, entering results |
| Caretaker | Own attendance, print requests, limited tasks assigned by IT Admin |
| Driver | Own attendance, limited tasks assigned by IT Admin |

The interface always shows the Super Admin as **"IT Admin"** to other users (name label and role badge). The real role key stays `super_admin` in the database.

### 4.3 Special permissions

- `students.sensitive.view`: only IT Admin by default; can be granted to named users individually (a per-user grant table with granter, date and optional expiry).
- `exams.paper.process`: the staff who type final question papers (the "assigned user"). Assigned per branch.
- `print.manage`: manage printers and the print queue.
- Every permission can be granted to a role or to a single user.

## 5. Data Model (core tables)

Use UUID primary keys, `created_at`, `updated_at`, `created_by`, and soft-delete (`deleted_at`) on every table.

**Core:** `branches`, `users` (linked to Supabase Auth), `staff`, `staff_branch_assignments`, `roles`, `permissions`, `role_permissions`, `user_permissions`, `modules`, `branch_modules`, `audit_log`, `events`, `notifications`, `files` (R2 key, storage tier, size, original size, checksum, type, owner, branch, retention rule, archived date), `settings`.

**Attendance:** `shifts` (per branch/role: start, end, working days), `attendance_rules` (thresholds), `attendance_records` (staff, branch, date, arrival\_at, arrival\_status, arrival\_diff\_minutes, departure\_at, departure\_status, departure\_diff\_minutes, method: `auto`|`manual`, verification flags), `attendance_events` (raw geofence enter/exit log), `holidays`, `devices` (device binding).

**Academics:** `academic_years`, `classes`, `sections`, `subjects`, `class_subjects`, `students`, `student_enrollments` (year, class, section, roll no), `student_documents`, `student_sensitive` (separate table, strict RLS), `student_completion` (computed percentage and missing fields), `teacher_assignments` (teacher ↔ class/section/subject).

**Exams:** `exams` (name, year, branch, type, dates), `exam_schedules` (exam, class, subject, date, time, max marks, language), `question_papers` (schedule, status, language, current\_file), `question_paper_versions` (file, uploaded\_by, kind: `handwritten`|`final`, notes), `question_paper_history` (status transitions), `results` (exam, student, subject, marks, grade, absent flag), `result_batches`, `grading_schemes`, `report_cards`, `report_card_templates`.

**Print:** `printers` (branch, name, connection: `usb`|`network`, agent, capabilities: colour, duplex, paper sizes), `print_jobs` (file, printer, options, status, requested\_by, source\_module, source\_id, error), `agents` (branch, last\_heartbeat, version).

**Messaging:** `whatsapp_sessions`, `message_templates`, `messages` (recipient, body, status, attempt count), `contacts`, `opt_ins`.

**Mail:** `mailboxes` (user, address, encrypted credentials), `mail_folders`, `mail_messages` (cached headers and bodies), `mail_attachments`, `mail_drafts`.

**Letters:** `letter_templates`, `letterheads` (per branch), `letters` (reference no., status, body, merge data), `letter_numbering` (per branch per year).

## 6. Module Spec: Staff Attendance

### 6.1 Android native app (Kotlin)

- Login with the same account as the web app (Supabase Auth). The device is **bound** to the user; changing devices needs IT Admin approval.
- Uses Android's **Geofencing API** with the Fused Location Provider. One geofence per branch the staff member is assigned to (radius set per branch, adjustable by IT Admin).
- On **enter** → record arrival. On **exit** → record departure. Use a short **dwell delay** (configurable) to avoid false triggers at the boundary.
- The app must request "Allow all the time" location, notification permission, and guide the user to disable battery optimisation. Re-register geofences after phone restart and after app update.
- **Offline-safe:** events are stored on the device and uploaded when internet returns. The server records both the device time and the server receive time and flags big differences.
- **Anti-cheating checks:** reject mock locations, flag rooted devices, check location accuracy, bind device, flag impossible movement. All flags are visible to Principal and IT Admin.
- Shows the staff member today's status, a monthly calendar, and late/early summary.

### 6.2 Manual check-in fallback (web/PWA)

- Button "Check in" / "Check out" on the attendance page. The browser reads GPS at that moment.
- The server verifies: accuracy better than a configurable limit, inside the branch geofence, recent timestamp, not a repeat of identical coordinates, and the staff member's shift.
- Marked as `method = manual`. Optional rules IT Admin can switch on: Principal approval for manual entries, or a limited number of manual check-ins per month per staff member.
- Outside the geofence → blocked, with a clear message. No override for normal users; only IT Admin can add a correction with a reason (audited).

### 6.3 Status rules (all configurable per branch and shift)

**Arrival:** On time (up to shift start plus grace), Late (after grace, up to the "too late" limit), Too late (beyond the limit). **Departure:** Left too early, Left early, Left (normal or after shift end). The default minute values are placeholders to be set by the school in Settings; the code must never hard-code them.

Every record stores the exact timestamp and the **difference in minutes** from the expected time (for example "Late by 12 min", "Left 25 min early"). The display shows both.

### 6.4 Rules for shared staff and special cases

- A staff member with two branch assignments can have separate records per branch per day. If a shift crosses branches, arrival at branch B is recorded under branch B.
- Holidays, approved leave and non-working days suppress "absent".
- A daily job at the end of the shift marks missing records as **Absent** (unless leave/holiday), and closes open arrivals with "No departure recorded".
- Drivers and caretakers use the same attendance, with their own shifts.

### 6.5 Screens

Today board (per branch, live), staff monthly view, attendance report (filter by branch/role/status, export to Excel/PDF), geofence and rules settings, correction requests, device approvals.

## 7. Module Spec: Academics

### 7.1 Students

- Master data first: academic year, classes, sections, subjects, class-subject mapping, teacher assignments (all per branch).
- Student profile with tabs: Basic, Guardian, Academic, Documents, Sensitive, Timeline.
- **Completion progress bar:** a configurable checklist of required fields and documents; the percentage and the list of missing items are stored in `student_completion` and recalculated on every save.
- **Sensitive information** (for example identity numbers, health notes, family income details; the school decides the exact list) lives in `student_sensitive`, visible only to IT Admin and users with `students.sensitive.view`. Every view of it is audit logged. Sensitive fields are hidden in lists, exports and printouts unless allowed.
- Bulk import from Excel with a validation report. Promotion tool for moving students to the next class at year end.
- Profile photos and documents go to R2 (private buckets, signed links only), are compressed on upload, and count against the storage budget in Section 3.4. Identity documents use a separate sensitive bucket with the same access rules as sensitive data.

### 7.2 Examination Module

A dashboard with exam counts, papers by status per class, pending approvals and results progress, then four sub-modules.

**A. Examinations:** create an exam (name, year, type, dates, branch) and add a schedule row for each class and subject (date, time, max marks, language of paper).

**B. Question Paper:** data is pulled from the exam schedule, so teachers never retype class, subject or exam. Each schedule row becomes one question-paper record that moves through this workflow:

| Status | Who acts | What happens | Next |
| --- | --- | --- | --- |
| Question Upload Pending | Teacher | Waiting for handwritten paper | Handwritten Question Paper Uploaded |
| Handwritten Question Paper Uploaded | Teacher | PDF uploaded | Under Process |
| Under Process | Assigned user (`exams.paper.process`) | Downloads handwritten PDF, prepares the final paper, uploads it | Question Pending For Approval |
| Question Pending For Approval | Teacher | Reviews final paper | Approve → Ready to Print, or Send for Correction → Under Process (with comment) |
| Question Ready to Print | Teacher | Approved | Question Sent for Printing |
| Question Sent for Printing | Teacher | Creates a print job (printer, copies, colour/mono) via the Print Service | Print Completed |
| Question Paper Print Completed | Automatic | Marked when the print job succeeds | End |

Rules: every transition is logged with user, time and comment; each upload creates a new version and old versions stay; only allowed roles can make each transition; Principal can see all papers in the branch; notifications go to the next actor at each step (in-app, plus WhatsApp if enabled). Final papers can be PDF or Word. Fonts for Odia and Hindi are embedded so printing is correct.

**C. Results:** teachers enter marks per exam, class and subject (grid entry or Excel upload). The exam schedule and enrolled students are fetched automatically. Validation: marks cannot exceed maximum, absent/exempt flags, lock after submission, Principal unlock with reason. Grading schemes are configurable (CBSE-style grades or marks only).

**D. Performance Report Issue:** builds report cards from results using a template per branch and class group (school header, student block, subject marks, grade, attendance if available, remarks, signatures). Workflow: Draft → Principal Review → Approved → Issued (printed or downloaded as PDF). Supports batch generation for a whole section, and re-issue with a version number. PDFs are stored in R2.

## 8. Module Spec: Print Service

### 8.1 Concept

The web app never prints directly. It creates a **print job** in the database. A **Local Agent** on the branch computer picks it up and prints it. This works for both kinds of printer you have.

- **Printers without wifi** (USB): connected to a Windows computer; the agent prints to the local Windows printer name.
- **Wifi/network printers:** the agent on any computer in the same network prints to the printer's Windows printer entry or network address. One agent per branch can serve all its printers.

### 8.2 The Local Agent (Node.js, runs as a Windows service)

- Starts automatically with Windows, runs in the background, low memory use, auto-restarts after a crash, auto-updates from a signed release.
- Connects **outbound only** to Supabase Realtime (with a polling fallback). No ports opened on the school network.
- Sends a heartbeat every minute; the web app shows each branch agent as Online/Offline and each printer's status.
- **Printer discovery:** lists installed printers and capabilities (colour, duplex, paper size) and registers them for the branch.
- **Printing PDF:** SumatraPDF command line with settings such as monochrome/colour, duplex, paper size, copies and page ranges.
- **Other file types** (DOCX, PPTX, XLSX, images, text): converted to PDF with LibreOffice in headless mode, then printed through the same path. This keeps printing consistent and uses minimal resources.
- Download from R2 through a short-lived signed URL, print, then delete the temporary file.
- Reports a result for every job: success, failed (with the reason), or cancelled.

### 8.3 Print job options and states

Options: printer, copies, colour or monochrome, single or double sided, paper size, orientation, page range, and (for letters) with/without letterhead. States: Queued → Claimed → Printing → Completed, or Failed / Cancelled. Failed jobs can be retried. A queue screen shows live status, history, and who printed what.

### 8.4 Standalone use and integration

- **Standalone:** an "Upload and Print" page for any file.
- **Integrated:** any module calls the same print-job service (`createPrintJob(fileId, options, sourceModule, sourceId)`), and the module gets the result back through events. Question papers, letters and report cards all use this.
- Permissions: who can print, who can use colour, optional daily page limit per user, and a Principal approval option for large jobs.

## 9. Module Spec: WhatsApp Notifications

**Approach:** the unofficial WhatsApp Web protocol through the Baileys library, running on ONE school computer chosen by IT Admin. Every message from both branches goes into one central queue and is sent by that computer. No paid WhatsApp API is used.

**Honest risk:** unofficial automation can get a number restricted or banned. The number in use is the school's official contact number (+91 9861422834), so a ban would hit the number that parents and others already know. The safest choice is a separate SIM used only for the suite; if the official number is used, the safeguards below matter more.

- **Two kinds of sending.** Single notifications (one message to one person, from an event or sent by hand) have no limits by default. Bulk sends (one message to many people, such as a notice to all staff) have several limits that IT Admin can adjust: batch size, messages per minute, per hour and per day, a random delay between messages, a pause between batches, and quiet hours.
- **Runaway guard.** If a fault ever turns single notifications into a flood, sending pauses and IT Admin is alerted. The trigger level is high and adjustable, so normal use is never affected.
- Send only to people who have **opted in** (staff first). Keep a contact and opt-in list.
- Prefer short template messages with the recipient's name; avoid identical text to many people.
- Always have a **fallback**: if WhatsApp is down or restricted, notifications still appear in the app and by push or email.
- A **kill switch** in the portal stops all sending instantly.

**Features:** QR-code pairing page for IT Admin, session health, message templates with variables, a message queue with retry, delivery status, and a log. **Standalone mode:** compose and send to a person or a staff group. **Integrated mode:** modules emit events, and rules map events to templates, for example "paper sent for approval" to a message to the teacher, or "late arrival" to a message to the Principal.

**If the WhatsApp computer is off:** a check runs every few minutes. If messages have waited longer than a set time (default 10 minutes) and the computer is not reporting in, IT Admin is alerted by the in-app bell, push notification and email (never by WhatsApp). The alert says how many messages are pending and how old the oldest is, and repeats at a set interval (default hourly) until the computer is back. When it returns, queued messages are sent in order and IT Admin gets a summary. Messages too old to be useful (a limit set per template, for example a late-arrival alert after one day) are marked expired instead of being sent late.

## 10. Module Spec: Email (connected to Hostinger)

The school already has Hostinger mailboxes, so the suite becomes a **web mail client and workflow layer** on top of them. It does not run its own mail server, and it does not depend on any school computer: everything runs in the cloud.

- **Cloud mail service.** A mail service with one fixed interface (the same for all three hosting options below) talks to Hostinger over **IMAP** (reading, folders, search) and **SMTP** (sending), using the mailbox settings shown in Hostinger's hPanel (typically `imap.hostinger.com` and `smtp.hostinger.com` over SSL; confirm there). A browser or phone app cannot speak IMAP or SMTP directly, so this service is required.
- **Where it runs, free.** Three options behind one fixed interface, so the apps never change. (1) Supabase Edge Functions (TypeScript): a scheduled run every few minutes, plus a call the apps make when a user opens the inbox, presses "Sync now" or sends a message. (2) A small PHP mail gateway on your Hostinger Premium plan, run by Hostinger cron jobs and a protected web address; this keeps mail traffic inside Hostinger. Premium cannot run Node.js apps, which is why this option is PHP. (3) The TypeScript service on a free always-on cloud VM. Use the first option that passes the feasibility test. Hostinger's cron jobs stop after 30 minutes and always-running workers are not supported, so every option works as short sync runs, and the screens do not change whichever option is used.
- **Feasibility test first (first step of milestone M12).** Before building any mail screen, run a one-day test: log in to one Hostinger mailbox from option 1 (and from option 2 if option 1 fails), list the inbox, read one message and send one message. This confirms that Hostinger accepts logins from cloud servers and that the free limits are enough.
- **Light storage.** Cache only headers and a short preview for the last 60 to 90 days per mailbox, because headers for 25 mailboxes could otherwise fill the free database. Full bodies are fetched from Hostinger when a message is opened and kept briefly. Attachments are streamed from Hostinger on demand and not copied to R2 unless the user chooses "Save to files". Older mail is searched live on Hostinger.
- **Credentials.** Each user connects their own mailbox once. The password is encrypted (AES-256-GCM) with a key held only in Supabase secrets, decrypted only inside the mail service, never sent to the browser or the Android app, and never logged. Use a mailbox-specific password if Hostinger offers one.
- **Features.** Inbox, sent, drafts, trash, spam, folders, read/unread, star, search, reply, reply-all, forward, CC/BCC, rich-text compose with signature, attachments, multiple mailboxes per user, and new-mail alerts (push on the Android app, bell on the web). Sending goes through an outbox queue and a copy is saved to Sent on Hostinger.
- **Alert delay.** Mail is checked every few minutes rather than pushed instantly, so alerts can lag a few minutes. "Sync now" and opening the inbox fetch immediately.
- **Limits to respect.** Hostinger applies sending limits per hour and per day; the outbox obeys them and shows clear errors. An "Open in Hostinger Webmail" button is always available as a backup if sync has a problem.
- **Integration hooks.** "Email this letter or report card as PDF", and system emails from a designated system mailbox.

## 11. Module Spec: Letters

- **Letterheads** per branch: header image/logo, footer, margins, watermark, signature and stamp images; stored as templates.
- **Editor:** a rich-text editor (TipTap) with fonts for English/Odia/Hindi, tables, lists, alignment, and **merge fields** (staff name, student name, class, date, reference number).
- **Templates:** common letters (leave, transfer certificate request, notice, circular, appointment, experience, permission letters). IT Admin and Principal manage templates.
- **Reference numbers:** automatic and unique per branch per year (e.g. `NKPS-B1/2026/0042`).
- **Workflow:** Draft → Finalised (locked, numbered) → Printed or Sent. Finalised letters cannot be edited; a revision creates a new version linked to the original.
- **Output:** PDF generation with the correct letterhead, preview before print.
- **Print options:** Print letter only (plain paper) / Print with letterhead (blank paper with letterhead already on it), colour or monochrome, copies, and printer choice. When printing on pre-printed letterhead paper, the header/footer area is left blank; when printing the letterhead digitally, it is drawn on the page.
- **Register:** searchable log of all letters, with status and who issued them.
- Share by email (Email module) or WhatsApp (as a PDF).

## 12. Cross-Cutting Requirements

### 12.1 Security and privacy

- Row Level Security on every table; the app never trusts the client.
- Private storage only; files open through short-lived signed links.
- Student data belongs to children. India's Digital Personal Data Protection Act, 2023 has specific rules for children's data (including parental consent). Please check the school's obligations with a legal adviser; the system's access controls and audit logs are designed to support compliance.
- Optional two-factor login for IT Admin, Chairman/CEO and Principal; session timeout; login history.
- Secrets (service keys, encryption keys, agent keys) live only in environment variables and Cloudflare/Supabase secrets, never in the repo.
- **Backups:** a weekly automatic database dump to Backblaze B2 by GitHub Actions, and a tested restore procedure. R2 files get a periodic sync to B2.

### 12.2 Notifications

One service with channels: in-app bell, push (FCM), WhatsApp, email. Each event type has configurable recipients and channels.

### 12.3 Reporting and exports

Every list can be filtered and exported to Excel and PDF. Dashboards for attendance, exam progress and results.

### 12.4 Quality

TypeScript strict mode, automated tests for the attendance rules, the question-paper state machine and the permission checks, database migrations kept in the repo, and an `.env.example` file. The interface is responsive and works on low-end Android phones.

## 13. Build Plan (milestones to give Claude one by one)

| # | Milestone | Deliverable |
| --- | --- | --- |
| M0 | Foundation | Repo, Supabase schema `core`, auth, branches, roles, permissions, RLS, branch switcher, audit log, file service (R2, storage tiers, quota tracking), module registry, base UI shell and PWA |
| M1 | Local Agent skeleton | Windows service, secure registration, heartbeat, job listener, auto-update |
| M2 | Print Service | Printers, job queue, SumatraPDF/LibreOffice pipeline, standalone print page, queue screen |
| M3 | Attendance (web + rules) | Shifts, rules, records, manual check-in with GPS verification, reports, absent job |
| M4 | Android app + Attendance | Native Kotlin app foundation (login, branch switcher, navigation, offline sync) plus attendance: geofencing, offline queue, device binding, anti-spoof checks |
| M5 | Students | Master data, profiles, photo and document compression, completion bar, sensitive-data controls, Excel import |
| M6 | Examinations | Exams and schedules, dashboard |
| M7 | Question Paper | Full workflow, versions, notifications, print integration |
| M8 | Results | Entry grid, Excel upload, grading, locking |
| M9 | Report cards | Templates, review workflow, PDF generation, batch issue |
| M10 | Letters | Letterheads, editor, templates, numbering, print options |
| M11 | WhatsApp | Baileys worker, pairing, templates, queue, rules from events |
| M12 | Email | Mail feasibility test first (Hostinger IMAP/SMTP from a PHP script on your Hostinger plan or a Supabase Edge Function), then mail service, mail UI, on-demand attachments, system emails |
| M13 | Hardening | Backups, 2FA, performance, documentation, user training notes |

**Android rule:** the native app covers every module, so each milestone from M5 to M12 is finished on the web app and the Android app before it is marked done. Business rules (permissions, status changes, attendance rules, numbering) live in the database and server functions, never in screens, so web and Android behave the same. Expect interface work to be roughly double; M4 builds the shared Android foundation once.

**Suggested order of rollout to staff:** M0–M4 first (attendance is the most visible win), then M5–M9 (exam cycle), then M10–M12.

### Sample milestone prompt (M7)

> Read `docs/PROGRESS.md`. Build milestone M7: the Question Paper module exactly as specified in Section 7.2-B. Create the `question_papers`, `question_paper_versions` and `question_paper_history` tables with RLS, a server-side state machine that only allows the listed transitions and roles, the teacher, assigned-user and Principal screens, version history, correction comments, notifications through the shared notification service, and a "Send for printing" action that calls the Print Service. Add tests for every allowed and forbidden transition. Update `docs/PROGRESS.md`.

## 14. Assumptions to confirm

1. School computers run **Windows** (the Local Agent, SumatraPDF and printer discovery assume this).
2. The native Android app (Kotlin) includes **every module**; the web app is used on desktop and as a fallback on Android, for example manual check-in by staff who cannot install the app.
3. One computer per branch stays on during school hours and runs the Local Agent for printing and WhatsApp. **Email does not depend on it.**
4. Staff phones are Android; iPhone users use the web app in the browser, including manual check-in.
5. Supabase Edge Functions can run the mail sync within free limits; if not, a small PHP gateway on the Hostinger Premium plan (cron jobs, no Node.js) is used. Hostinger must accept IMAP and SMTP logins from whichever host is used. This is tested first in milestone M12; if both fail, the TypeScript service moves to a free always-on cloud VM.
6. Student photo and document sizes follow the planning estimates in Section 3.4 and are measured after the first term.
7. The attendance thresholds, geofence radius, grading scheme and the list of sensitive student fields will be supplied by the school during M3, M5 and M8.
8. Odia and Hindi question papers are prepared as typed documents by the assigned user; the system stores, routes and prints them but does not translate or auto-type from handwriting.

## 15. School information and decisions

**Confirmed by the school**

- Branches: N K PUBLIC SCHOOL, Bhubaneswar and N K PUBLIC SCHOOL, Daspalla.
- Web address: suite.nkps.in. The school has Hostinger Premium web hosting and the DNS for nkps.in is managed at Hostinger, so the subdomain and SSL are created in hPanel (Section 3.5).
- WhatsApp: +91 9861422834, the school's official contact number, paired in milestone M11. Bulk sends have several adjustable limits; single notifications have none by default. One school computer runs WhatsApp for the whole system, and IT Admin is alerted when it is off while messages are waiting (Section 9).
- Letterhead: sample available in DOCX and PDF; uploaded while building the Letters module (M10).
- Entered by IT Admin inside the portal, after M0, not supplied up front: shift timings and attendance rules, the staff list with branch assignments and roles, the assigned user for typing question papers in each branch, and classes, sections and subjects. The build must therefore include admin screens for all of these and no hard-coded values.

**Still needed**

1. Which branch computer will run WhatsApp (Bhubaneswar or Daspalla). It should be the one that is most reliably switched on during school hours.
2. A decision on the WhatsApp number. Using the official contact number is possible, but a restriction would affect it. A separate SIM used only for the suite is safer, and the number can be changed later in the portal by pairing again.
3. A Hostinger system mailbox for system emails and sign-in emails (for example noreply@nkps.in), created in hPanel.
