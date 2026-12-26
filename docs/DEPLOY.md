# Deployment & Infrastructure Guide (M00 Foundation)

This document covers the free-tier setup for **NKPS All In One Suite** (`suite.nkps.in`).

---

## 1. Hostinger hPanel Setup (`suite.nkps.in`)

1. Sign in to **Hostinger hPanel** for `nkps.in`.
2. **Subdomain is already created:** `suite.nkps.in` exists as an independent website with document root `/home/u738929575/domains/suite.nkps.in/public_html` (this is `HOSTINGER_REMOTE_DIR`).
3. Go to **Security -> SSL** and enable an SSL certificate for `suite.nkps.in` and turn on **Force HTTPS**.
4. **SFTP account for GitHub Actions (this repo deploys over SFTP):**
   - Open **Advanced -> SSH Access** and enable SSH access if it is not already on. Hostinger shows the **host** (server IP or `sftp://…`) and notes that SFTP runs on **port 65002**.
   - Open **Files -> FTP Accounts** and create (or reuse) the account that can reach `/home/u738929575/domains/suite.nkps.in/public_html`. The **same username/password works for SFTP** on port 65002.
   - Note: host, username, password. If the account is chrooted to the subdomain, its root is `.` and `HOSTINGER_REMOTE_DIR` must match that chroot; using the main hosting account (`u738929575`) keeps absolute paths working.
   - `HOSTINGER_BACKUP_DIR` must be a sibling the account can also write, e.g. `/home/u738929575/domains/suite.nkps.in/suite_prev`.
5. **Email DNS safety:** Do **not** alter existing `MX`, `SPF`, or `DKIM` DNS records on `nkps.in` so Hostinger mailboxes continue delivering reliably.
6. **SPA routing & caching:** The build output (`apps/web/dist/.htaccess`) is uploaded automatically and:
   - Forces HTTPS.
   - Rewrites deep links (such as `/admin/staff`, `/exams`) to `index.html`.
   - Sets `no-cache` on `index.html`, `sw.js`, `registerSW.js`, and `manifest.webmanifest`.
   - Sets long-term immutable caching on `/assets/*`.
7. **System mailbox for Supabase Auth:** In **Emails -> Email Accounts**, create a dedicated system mailbox such as `noreply@nkps.in` and note its SMTP settings (typically `smtp.hostinger.com`, port `465` SSL or `587` STARTTLS).

---

## 2. Supabase Project Setup

> **Current project:** `iqofuauuzzuqtjelwhgv` → `https://iqofuauuzzuqtjelwhgv.supabase.co`. All 7 migrations, the seeds, SQL functions, RLS, the exposed-schema setting, and the `admin-create-user` Edge Function are applied there, and the first IT Admin (`lalatendu.nanda@nkps.in`) is seeded. Login was verified end-to-end. Only the Dashboard-only auth settings below remain.

1. **Exposed Schemas (already applied via migration):**
   - `20261214210545_core_expose_module_schemas.sql` sets `pgrst.db_schemas` to `public, graphql_public, core, attendance, academics, exams, print, messaging, mail, letters` and reloads PostgREST.
   - Verify in **Supabase Dashboard -> Project Settings -> Data API -> Exposed schemas**; if the platform ever resets it, add the list there.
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

Free-tier notes: R2 includes **10 GB storage** and no egress fees; the Worker runs on the free Workers plan. Nothing here needs a paid subscription.

1. **Create the two buckets** — Cloudflare Dashboard → **R2 Object Storage** → *Create bucket*:
   - `nkps-private` (general documents/photos)
   - `nkps-sensitive` (same access rules as sensitive student data)
   Leave **public access OFF** on both. Location: *Automatic*.
2. **Copy the Account ID** — R2 overview right sidebar (or Workers & Pages → Account ID). This is `R2_ACCOUNT_ID`.
3. **Create an S3 API token** — R2 → **Manage R2 API Tokens** → *Create API token*:
   - Permissions: **Object Read & Write**
   - Specify bucket: `nkps-private` **and** `nkps-sensitive` (not "all buckets")
   - Copy the **Access Key ID** and **Secret Access Key** (the secret is shown only once).
4. **Log in to Cloudflare from this machine** (needs your browser; I can't do this step):
   ```bash
   cd workers/files
   npx wrangler login
   ```
5. **Set the Worker secrets** (each command prompts for the value; nothing is written to disk or committed) — already done for this project:
   ```bash
   npx wrangler secret put SUPABASE_ANON_KEY      # sb_publishable_svdbHE13ZSlSYiPv5384hQ_jsQPz-iO
   npx wrangler secret put R2_ACCOUNT_ID          # step 2
   npx wrangler secret put R2_ACCESS_KEY_ID       # step 3
   npx wrangler secret put R2_SECRET_ACCESS_KEY   # step 3
   ```
   `SUPABASE_URL` and `ALLOWED_ORIGINS` are already set in `wrangler.toml`, so no action needed.
   Note: the R2 access key/secret can only be minted in the dashboard — wrangler's OAuth session cannot create API tokens (`GET /user/tokens/permission_groups` → `403`).
6. **Deploy and smoke-test** — already done for this project (`nkps-files`, version `7e2ffa3d`):
   ```bash
   pnpm --filter @nkps/files-worker exec wrangler deploy
   curl https://nkps-files.nkps-suite.workers.dev/health   # -> {"ok":true}
   ```
   The deployed URL is **`https://nkps-files.nkps-suite.workers.dev`**.
   Gotcha that cost a deploy: `compatibility_date` must not be in the *future* in UTC. `2026-12-15` was rejected at 21:28 UTC on 2026-12-14 ("Can't set compatibility date in the future"), so `wrangler.toml` now uses `2026-12-01`.
7. **Point the web app at it** — the GitHub secret `VITE_FILE_WORKER_URL` = `https://nkps-files.nkps-suite.workers.dev`, then re-run *Deploy Web*. Uploads/downloads stay disabled (buttons error out) until this is set.

Signing flow to expect: the app hashes the file (SHA-256), asks `POST /upload-url` → Worker calls `core.authorize_file` with your JWT → presigned PUT to R2 (60–120 s) → `POST /confirm-upload` writes the real size. Downloads go through `GET /download-url/:fileId`, so `nkps-sensitive` stays gated by `students.sensitive.view`.

---

## 4. GitHub Actions Secrets & Variables

Set these in **GitHub Repository -> Settings -> Secrets and variables -> Actions**:

**Variables:**

| Name | Value | Required |
|---|---|---|
| `HOSTINGER_DEPLOY_ENABLED` | `true` — without it the deploy job is skipped | yes |

**Secrets:**

| Name | Value | Required |
|---|---|---|
| `VITE_SUPABASE_URL` | `https://iqofuauuzzuqtjelwhgv.supabase.co` | yes |
| `VITE_SUPABASE_ANON_KEY` | `sb_publishable_svdbHE13ZSlSYiPv5384hQ_jsQPz-iO` | yes |
| `VITE_FILE_WORKER_URL` | `https://nkps-files.nkps-suite.workers.dev` | strongly recommended |
| `HOSTINGER_SFTP_HOST` | SFTP host from hPanel (server IP or `sftp.nkps.in`) | yes |
| `HOSTINGER_SFTP_PORT` | `65002` for SFTP (defaults to 65002 when protocol is `sftp`) | optional |
| `HOSTINGER_FTP_PROTOCOL` | `sftp` (default) | optional |
| `HOSTINGER_SFTP_USER` | hosting/FTP username, e.g. `u738929575` | yes |
| `HOSTINGER_SFTP_PASSWORD` | that account's password | yes |
| `HOSTINGER_REMOTE_DIR` | `/home/u738929575/domains/suite.nkps.in/public_html` (default) | optional |
| `HOSTINGER_BACKUP_DIR` | `/home/u738929575/domains/suite.nkps.in/suite_prev` (default; must differ from the remote dir) | optional |
| `SUPABASE_DB_URL` | Postgres connection string; enables the live RLS check job | optional |
| `AGENT_RELEASE_SIGNING_KEY` | Ed25519 private key (base64/PEM) used by `agent-release.yml` to sign `latest.json` | for agent releases |
| `AGENT_RELEASE_PUBLIC_KEY` | matching public key; workflow verifies the signature before upload | for agent releases |
| `R2_ACCOUNT_ID` | Cloudflare account ID for R2 S3 endpoint | for agent releases |
| `R2_ACCESS_KEY_ID` | R2 S3 Access Key ID; workflow maps it to `AWS_ACCESS_KEY_ID` | for agent releases |
| `R2_SECRET_ACCESS_KEY` | R2 S3 Secret Access Key; workflow maps it to `AWS_SECRET_ACCESS_KEY` | for agent releases |

The workflow defaults to **SFTP on port 65002**, so in the common case you only need to add `HOSTINGER_SFTP_HOST`, `HOSTINGER_SFTP_USER`, `HOSTINGER_SFTP_PASSWORD`, plus the two `VITE_*` values and the `HOSTINGER_DEPLOY_ENABLED` variable.

### Direct upload without GitHub secrets
`pnpm build && pnpm deploy:ftp` uploads `apps/web/dist` from your machine using `scripts/deploy-ftp.mjs`. It reads `HOSTINGER_FTP_HOST`, `HOSTINGER_FTP_PORT`, `HOSTINGER_FTP_PROTOCOL`, `HOSTINGER_FTP_USER`, `HOSTINGER_FTP_PASSWORD`, and `HOSTINGER_REMOTE_DIR` from `.env`, creates directories as needed, and only uploads (never deletes). It supports **FTP/FTPS only** (curl has no SFTP support) — for SFTP use the workflow above.

### Rollback Procedure
Before uploading a new build, `deploy-web.yml` mirrors the current live directory into `HOSTINGER_BACKUP_DIR`. To roll back immediately via Hostinger File Manager or FTP/SFTP, copy the contents of `suite_prev` back into `suite`.
