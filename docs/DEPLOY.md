# Deployment & Infrastructure Guide (M00 Foundation)

This document covers the free-tier setup for **NKPS All In One Suite** (`suite.nkps.in`).

---

## 1. Hostinger hPanel Setup (`suite.nkps.in`)

1. Sign in to **Hostinger hPanel** for `nkps.in`.
2. **Subdomain is already created:** `suite.nkps.in` exists as an independent website with document root `/home/u738929575/domains/suite.nkps.in/public_html` (this is `HOSTINGER_REMOTE_DIR`).
3. Go to **Security -> SSL** and enable an SSL certificate for `suite.nkps.in` and turn on **Force HTTPS**.
4. **FTP account for GitHub Actions:** Open **Files -> FTP Accounts** and create a dedicated account scoped to the `suite` document root. Note the host (`ftp.nkps.in` or the server IP), username, password, and port (`21`). These fill the `HOSTINGER_SFTP_*` secrets. Choose a sibling folder for `HOSTINGER_BACKUP_DIR` (e.g. `.../suite_prev`).
5. **Email DNS safety:** Do **not** alter existing `MX`, `SPF`, or `DKIM` DNS records on `nkps.in` so Hostinger mailboxes continue delivering reliably.
6. **SPA routing & caching:** The build output (`apps/web/dist/.htaccess`) is uploaded automatically and:
   - Forces HTTPS.
   - Rewrites deep links (such as `/admin/staff`, `/exams`) to `index.html`.
   - Sets `no-cache` on `index.html`, `sw.js`, `registerSW.js`, and `manifest.webmanifest`.
   - Sets long-term immutable caching on `/assets/*`.
7. **System mailbox for Supabase Auth:** In **Emails -> Email Accounts**, create a dedicated system mailbox such as `noreply@nkps.in` and note its SMTP settings (typically `smtp.hostinger.com`, port `465` SSL or `587` STARTTLS).

---

## 2. Supabase Project Setup

> **Current project:** `iqofuauuzzuqtjelwhgv` → `https://iqofuauuzzuqtjelwhgv.supabase.co`. The base M0 schema, seeds, SQL functions, and RLS are already applied there. Migrations `0005`/`0006` still need applying (see `docs/PROGRESS.md`), and the first IT Admin still needs seeding.

1. **Exposed Schemas (Required):**
   - Open **Supabase Dashboard -> Project Settings -> Data API -> Exposed schemas**.
   - Add `core` (and future module schemas `attendance, academics, exams, print, messaging, mail, letters`) alongside `public, graphql_public`:
     ```
     public, graphql_public, core, attendance, academics, exams, print, messaging, mail, letters
     ```
2. **Auth & URL Configuration:**
   - Go to **Authentication -> Providers -> Email** and **disable public sign-up** ("Allow new users to sign up" = OFF). Staff are only created by IT Admin via `admin-create-user`.
   - Go to **Authentication -> URL Configuration**:
     - Site URL: `https://suite.nkps.in`
     - Redirect URLs: `https://suite.nkps.in`, `https://suite.nkps.in/**`, `http://localhost:5173/**`
3. **Custom SMTP (Required for reliability):**
   - Supabase's built-in email sender is heavily rate-limited.
   - Go to **Project Settings -> Authentication -> SMTP Settings -> Enable Custom SMTP**.
   - Enter Hostinger mailbox credentials (`smtp.hostinger.com`, port `465`, sender `noreply@nkps.in`, name `NKPS Suite`).
4. **Deploy Edge Function (`admin-create-user`):**
   ```bash
   npx supabase login
   npx supabase link --project-ref <PROJECT_REF>
   npx supabase secrets set ALLOWED_ORIGINS="https://suite.nkps.in,http://localhost:5173"
   npx supabase functions deploy admin-create-user
   ```
5. **Seed the first IT Admin:**
   Set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SEED_ADMIN_EMAIL`, and `SEED_ADMIN_PASSWORD` in your shell (or `.env`, never committed) and run:
   ```bash
   pnpm seed:admin
   ```

---

## 3. Cloudflare R2 & Files Worker (`workers/files`)

1. In Cloudflare Dashboard -> **R2 Object Storage**, confirm two private buckets exist (no public access):
   - `nkps-private`
   - `nkps-sensitive`
2. Create an R2 S3 API Token with Object Read & Write permissions limited to those two buckets.
3. Configure Worker secrets and deploy from `workers/files`:
   ```bash
   cd workers/files
   npx wrangler secret put SUPABASE_ANON_KEY
   npx wrangler secret put R2_ACCOUNT_ID
   npx wrangler secret put R2_ACCESS_KEY_ID
   npx wrangler secret put R2_SECRET_ACCESS_KEY
   npx wrangler deploy
   ```
4. Update `VITE_FILE_WORKER_URL` to the deployed `https://nkps-files.<subdomain>.workers.dev` URL.

---

## 4. GitHub Actions Secrets & Variables

Set these in **GitHub Repository -> Settings -> Secrets and variables -> Actions**:

**Variables:**
- `HOSTINGER_DEPLOY_ENABLED`: `true` (once Hostinger FTP/SFTP credentials are ready)

**Secrets:**
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`
- `VITE_FILE_WORKER_URL`
- `HOSTINGER_SFTP_HOST`
- `HOSTINGER_SFTP_PORT` (e.g. `21` for Hostinger FTP/FTPS, or `65002` for Hostinger SSH/SFTP)
- `HOSTINGER_FTP_PROTOCOL` (optional: `ftp` (default) on port 21, `ftps` for encrypted FTP on 21, or `sftp` on port 65002)
- `HOSTINGER_SFTP_USER`
- `HOSTINGER_SFTP_PASSWORD`
- `HOSTINGER_REMOTE_DIR` — `suite.nkps.in` document root: `/home/u738929575/domains/suite.nkps.in/public_html` (this is the default if the secret is unset)
- `HOSTINGER_BACKUP_DIR` — rollback folder outside the web root: `/home/u738929575/domains/suite.nkps.in/suite_prev` (default if unset; must differ from the remote dir)
- `SUPABASE_DB_URL` (optional, enables live DB RLS check in CI)

### Rollback Procedure
Before uploading a new build, `deploy-web.yml` mirrors the current live directory into `HOSTINGER_BACKUP_DIR`. To roll back immediately via Hostinger File Manager or FTP/SFTP, copy the contents of `suite_prev` back into `suite`.
