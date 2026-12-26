# NKPS Local Agent

Windows service that runs on a branch computer. It registers with the NKPS Suite
portal, heartbeats its status, and runs jobs sent from the portal (printing and
printer discovery today; other modules add handlers later). The agent makes
**outbound** connections only — it never opens a listening port.

## What it does

- **Registration & auth.** An IT Admin creates an Agent in the portal and gets a
  one-time pairing code (valid 15 minutes). The agent exchanges it through the
  `agent-register` Edge Function for a long-lived credential, which is encrypted
  with Windows DPAPI (`LocalMachine` scope) and stored in
  `credential.dpapi`. Every 15 minutes the agent exchanges the credential through
  `agent-auth` for a short-lived JWT (`role=agent`, `branch_id`, `agent_id`,
  `auth_epoch`). If the portal rejects the credential (e.g. the agent was
  revoked), the local credential is deleted and the agent waits for re-pairing.
- **Connectivity.** Best-effort Supabase Realtime nudge plus polling every
  `pollSeconds` (default 30 s) with exponential backoff when offline.
- **Heartbeat.** Every `heartbeatSeconds` (default 60 s) updates hostname,
  version, platform, capabilities, and free disk space.
- **Job framework.** Claims jobs through `core.claim_agent_job` (atomic, so two
  agents never get the same job), reports start/completion through
  `core.start_agent_job` / `core.complete_agent_job`, with timeouts and retries.
  Handlers:
  - `ping` — connectivity test used by the portal's "Send ping" button.
  - `printers.sync` — lists Windows printers with `Get-Printer` and reports them
    to the portal. Colour/duplex/paper capabilities are set by IT Admin in the
    portal because Windows does not report them reliably.
  - `print` — downloads the job file to a temp folder, converts to PDF with
    LibreOffice when needed, checks the printer status, prints with SumatraPDF
    (`-print-to "<printer>" -silent -print-settings "<settings>"`), and always
    deletes temporary files. Failures are reported as plain-language reasons.
- **Auto-update.** Checks a signed release manifest daily (initially 60 s after
  start), verifies an Ed25519 signature plus the package SHA-256, swaps
  `index.cjs` in place (keeping the previous bundle as `index.cjs.prev`), and
  restarts. A tampered manifest or package is rejected.
- **Logging.** Structured JSON-lines log at `logs\agent.log` (2 MB, 5 rotated
  files) plus NSSM stdout/stderr logs.

## Prerequisites on the server side

The agent needs these once in the Supabase project and Cloudflare worker:

1. Apply migrations, including `core_agents_and_jobs` and `print_service`.
2. Deploy Edge Functions `agent-register` and `agent-auth` (both have
   `verify_jwt = true` overridden to `false` in `supabase/config.toml` because
   they do their own credential checks).
3. `agent-auth` signs agent JWTs. Set the function secret `AGENT_JWT_SECRET` to
   the Supabase project's JWT secret (or rely on the function's
   `SUPABASE_JWT_SECRET`). It must be the secret PostgREST uses to accept those
   tokens.
4. Deploy the `workers/files` worker with `ALLOWED_ORIGINS`, `SUPABASE_URL`, and
   its secrets (`SUPABASE_ANON_KEY`, `R2_*`). Optionally set
   `AGENT_RELEASE_BUCKET` (default `nkps-private`) and `AGENT_RELEASE_PREFIX`
   (default `releases/agent`) as worker vars.
5. Generate an Ed25519 release signing key pair:
   ```powershell
   node agent/scripts/generate-release-key.mjs ..\..\secrets
   ```
   - Put `release-public.pem` into each agent's `config.json` as
     `releasePublicKey` (or pass `-ReleasePublicKey` to the installer).
   - Add the base64/one-line contents of `release-private.pem` as the GitHub
     secret `AGENT_RELEASE_SIGNING_KEY` and `release-public.pem` as
     `AGENT_RELEASE_PUBLIC_KEY`.
   - Keep the private key out of the repository.

## Build and test

From the repository root (Node.js 20 LTS or newer):

```powershell
pnpm install
pnpm --filter @nkps/agent build     # produces agent\dist\index.cjs
pnpm --filter @nkps/agent test
pnpm --filter @nkps/agent typecheck
```

The agent imports `@nkps/shared` from the workspace. From the repository root,
`pnpm build` builds all packages in order; tests use `pnpm --filter @nkps/agent test`.

## Install as a Windows service

On the branch PC, install [Node.js 20 LTS+](https://nodejs.org/) system-wide
(for all users), then open an **elevated** PowerShell window and run:

```powershell
cd C:\path\to\NKPS-Suite\agent
.\scripts\install-agent.ps1 `
  -PairingCode "ABC123DEF0" `
  -SupabaseUrl "https://<project>.supabase.co" `
  -SupabaseAnonKey "<publishable-or-anon-key>" `
  -WorkerUrl "https://nkps-files.nkps-suite.workers.dev" `
  -ReleasePublicKey "<contents of release-public.pem>"
```

The script:

- merges settings into `%ProgramData%\NKPS\Agent\config.json` (existing values
  are kept on reinstall);
- copies the bundle to `%ProgramData%\NKPS\Agent\app\index.cjs`;
- downloads NSSM 2.24 (or uses `-NssmExe`) and registers the `NKPSLocalAgent`
  service with auto-start, restart-on-crash, and 2 MB rolling stdout/stderr logs;
- restricts the data folder ACL to `SYSTEM`, `Administrators`, and the service
  account;
- starts the service and waits until `credential.dpapi` appears (up to
  `-WaitSeconds`, default 90).

Optional parameters: `-SumatraPath`, `-LibreOfficePath`, `-ServiceAccount`,
`-ServicePassword`, `-ConfigPath`, `-BundlePath`, `-ServiceName`.

> The pairing code is one-time and expires 15 minutes after it is created in
> Portal → Print Service → Agents. After registration the agent removes it from
> `config.json`.

### Service account trade-off

By default the service runs as `LocalSystem`, which can see all installed
printers without extra setup. For least privilege, create a dedicated local
account (member of the local `Print Operators` / with access to the printer
queues and the shared folder if needed), grant it "Log on as a service", and
install with:

```powershell
.\scripts\install-agent.ps1 -ServiceAccount ".\nkps-agent" -ServicePassword "<password>" ...
```

The dedicated account must have access to installed printers (including network
printer credentials) and to the data folder; the installer grants it modify
rights there. Note that DPAPI is used with `LocalMachine` scope so the service
can decrypt the credential regardless of account changes, while the folder ACL
restricts who can read the file.

### Tools for printing

Install on each branch PC:

- [SumatraPDF](https://www.sumatrapdfreader.org/download-free-pdf-viewer) —
  required for all printing.
- [LibreOffice](https://www.libreoffice.org/download/) — required for DOCX,
  PPTX, XLSX, images, and text conversion to PDF.
- Noto fonts (English, Odia, Hindi/Devanagari) — install system-wide so PDFs
  and converted documents print with correct scripts.

The agent auto-detects default install locations and `PATH`; override with
`-SumatraPath` / `-LibreOfficePath` in the installer (stored under `tools` in
config) or the `NKPS_SUMATRA_PATH` / `NKPS_LIBREOFFICE_PATH` environment
variables. Missing tools are reported in the portal.

## Configuration (`config.json`)

| Field | Default | Notes |
|---|---|---|
| `supabaseUrl` | required | Project URL, no trailing slash |
| `supabaseAnonKey` | required | Publishable/anon key |
| `workerUrl` | required | Files/releases worker URL |
| `releasePublicKey` | env `NKPS_AGENT_RELEASE_PUBLIC_KEY` | Ed25519 SPKI PEM |
| `dataDir` | folder containing config | Logs, credentials, temp jobs |
| `heartbeatSeconds` | 60 | Clamped 10–3600 |
| `pollSeconds` | 30 | Clamped 5–300 |
| `updateCheckSeconds` | 86400 | Clamped 300–604800 |
| `realtimeEnabled` | true | Set false to force polling only |
| `tools.sumatraPdfPath` | auto-detected | Executable path |
| `tools.libreofficePath` | auto-detected | `soffice.exe` path |

Environment variables: `NKPS_AGENT_CONFIG` (config path), `NKPS_AGENT_LOG_LEVEL`
(`debug|info|warn|error`), `NKPS_AGENT_STDIO=1` (also echo logs to console),
`NKPS_POWERSHELL_PATH`.

## Updates and rollback

Releases are built and signed by `.github/workflows/agent-release.yml` (runs on
an `agent-v*` tag or manual dispatch). Bump `agent/package.json` version, push a
tag such as `agent-v0.2.0`, and the workflow builds, signs `latest.json`, and
uploads the bundle, manifest, and `.sig` to R2. The worker serves
`GET /agent/releases/latest` and `GET /agent/releases/package/:filename` from
that prefix.

The workflow needs GitHub Actions repo secrets `AGENT_RELEASE_SIGNING_KEY`,
`AGENT_RELEASE_PUBLIC_KEY`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, and
`R2_SECRET_ACCESS_KEY`. It exposes the R2 key pair to AWS CLI as
`AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`.

The agent compares the manifest version to its own, downloads the bundle,
verifies size/SHA-256, writes `index.cjs.new`, copies the current
`index.cjs` to `index.cjs.prev`, and renames the new bundle into place. It skips
updates while a job is running and retries in 5 minutes. As a service it then
exits so NSSM restarts it into the new version.

Rollback after a bad update (or to revert manually):

```powershell
Stop-Service NKPSLocalAgent
& "C:\Program Files\nodejs\node.exe" "C:\ProgramData\NKPS\Agent\app\index.cjs" --rollback
Start-Service NKPSLocalAgent
```

`--rollback` restores `index.cjs.prev` over `index.cjs` (the failed bundle is
kept as `index.cjs.failed`). Check the running version with
`node ...\index.cjs --version`.

## Uninstall

```powershell
cd C:\path\to\NKPS-Suite\agent
.\scripts\uninstall-agent.ps1              # removes service and app bundle
.\scripts\uninstall-agent.ps1 -RemoveData  # also removes config, credential, logs, tools
```

Only the admin who uninstalls needs elevation. Re-pair the agent in the portal
before reinstalling if data was removed.

## Acceptance checks / troubleshooting

- **Online within 2 minutes:** Portal → Print Service → Agents shows Online and
  a recent "last seen". Check `logs\agent.log` and `logs\service.err.log`.
  Common causes: expired/reused pairing code, wrong URL/key, no outbound HTTPS.
- **Ping under 5 seconds:** click "Send ping" on the Agents page. The job
  appears in the Recent Jobs table.
- **Reboot auto-start:** restart Windows and confirm the service is running
  (`Get-Service NKPSLocalAgent`) and the agent returns Online.
- **Revoke:** clicking Revoke invalidates the agent's auth epoch; its queued
  jobs are cancelled, printers marked not present, and the next auth attempt
  clears the local credential.
- **No inbound ports:** `Get-NetTCPConnection -OwningProcess (Get-CimInstance
  Win32_Service -Filter "Name='NKPSLocalAgent'").ProcessId` should show only
  outbound connections.
- **Duplex/colour not offered:** set capabilities for the printer in Portal →
  Print Service → Printers, then use "Sync printers" on the Agents page.
- **Print fails with a plain-language reason:** confirm the printer is online
  and has paper, the service account can print to it, and SumatraPDF/LibreOffice
  paths are configured. Temp files are under
  `%ProgramData%\NKPS\Agent\tmp\job-<id>` and are deleted after each job.
