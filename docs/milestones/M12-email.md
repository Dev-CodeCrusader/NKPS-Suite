# M12: Email (built around Hostinger)

**Goal:** a full web and Android mail client for the school's existing Hostinger mailboxes. No school computer is used and no mail server is run. Mail is read and sent through Hostinger's IMAP and SMTP.
**Depends on:** M0, M4. **Read:** PLAN section 10, CLAUDE.md section 8.

## Step 1: feasibility spike (do this FIRST, one day)
The school's Hostinger Premium web hosting plan **cannot run Node.js apps** (Node.js hosting needs the Business or Cloud plans), but it supports PHP and cron jobs. Hostinger cron jobs stop after 30 minutes and always-running workers are not supported, so every option below works as short sync runs.

First write `docs/mail-gateway-contract.md`: ONE fixed HTTP interface (for example `POST /sync`, `GET /folders`, `GET /messages`, `GET /message/:id`, `POST /send`, `POST /flag`, `GET /attachment/:id`) with request and response shapes and authentication (a shared secret between the gateway and Supabase, plus the Supabase user token for user-specific calls). The apps only ever talk to this interface, so the hosting option can change without touching any screen.

Then prove, with one test mailbox, in this order and stopping at the first that works:
1. **Option 1: Supabase Edge Functions** (TypeScript with `imapflow`, `nodemailer`, `mailparser`): log in over IMAP, list the inbox, read one message, send one message over SMTP. A scheduled run (pg_cron) triggers syncs and the apps trigger an on-demand sync.
2. **Option 2: PHP mail gateway on the Hostinger Premium plan** (for example `suite.nkps.in/mail-api/` or a separate subdomain), using Composer libraries (an IMAP client library that does not depend on the PHP imap extension, and PHPMailer for SMTP) or the PHP imap extension if hPanel provides it. Triggered by Hostinger cron jobs and by protected web calls. Keep it a thin layer over the same contract.
3. **Option 3 (last resort):** the TypeScript service on a free always-on cloud VM.
Record which option works, the server settings used (host names and ports from Hostinger's hPanel, usually IMAP and SMTP over SSL), timings, PHP or Edge limits hit, and any problems. **Stop and show the user the result before building the screens.**

## Build
1. **Gateway implementation** that follows `docs/mail-gateway-contract.md`: `services/mail` (TypeScript: `imapflow`, `nodemailer`, `mailparser`) for options 1 and 3, or `services/mail-php` for option 2. Build only the option the spike selected. Short sync runs only. Keep sync logic (UID tracking, caching rules, limits) identical across implementations, with a shared test suite that runs against the contract.
2. **Tables (`mail` schema):** `mailboxes` (user, address, encrypted credentials, status, last_sync), `mail_folders` (mailbox, name, special use, uidvalidity, uidnext), `mail_messages` (mailbox, folder, uid, message-id, from, to, cc, subject, date, flags, preview text, body cache with expiry), `mail_attachments` (metadata only), `mail_drafts`, `mail_outbox` (queued sends with status).
3. **Credentials.** Each user connects their own mailbox once (address and password, mailbox-specific password if Hostinger offers one). Encrypt with AES-256-GCM using a key held only in the secret store of the runner. Decrypt only inside the mail service. Never send credentials to the browser or the app, never log them. Provide a "disconnect mailbox" action that deletes them.
4. **Sync.** Incremental per folder using UIDVALIDITY and UIDNEXT. Cache only headers and a short preview for the last 60 to 90 days per mailbox (protects the 500 MB free database). Bodies are fetched when a message is opened and cached briefly. Older mail is searched live on Hostinger. Attachments are streamed on demand from Hostinger and not copied to R2, except when the user presses "Save to files".
5. **Sending.** Outbox queue; honour Hostinger's sending limits with clear error messages; copy each sent message to the Sent folder on Hostinger; handle attachments (temporary upload, size limit from settings).
6. **UI (web and Android).** Folders (inbox, sent, drafts, trash, spam, custom), message list with infinite scroll, search, read or unread, star, move, delete, multi-select, reply, reply-all, forward, CC and BCC, rich-text compose (TipTap) with signature, attachments, multiple mailboxes per user, "Sync now", and a button "Open in Hostinger Webmail" as a backup.
7. **Security of rendered mail.** Sanitise HTML (DOMPurify or equivalent) on the server and client, block remote images by default with a "show images" option, no scripts, links open with a warning for suspicious domains, a strict Content Security Policy.
8. **New-mail alerts.** Checked every few minutes; push notification on Android and a bell notification on web. Tell users that alerts can lag by a few minutes; opening the inbox syncs immediately.
9. **Integration hooks.** "Email this letter or report card as PDF" (M9, M10). A designated system mailbox for system emails (also used for Supabase Auth SMTP from M0).
10. **Permissions:** `mail.mailbox.connect`, `mail.send`, `mail.system.send`, `mail.admin.view_status` (IT Admin sees sync health, never message content).

## Tests and acceptance
- Spike result and the mail gateway contract documented and approved by the user before the UI work.
- Send and receive between two real mailboxes; attachments up to the limit work; Odia and Hindi subject lines and bodies display correctly.
- A mailbox with thousands of messages syncs in short runs without hitting the 30-minute or free-tier limits, and the database stays small.
- Credentials never appear in logs, API responses or the database in clear text (verify).
- HTML mail with a tracking image and a script shows neither by default.
