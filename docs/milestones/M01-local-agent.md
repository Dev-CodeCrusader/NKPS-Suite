# M1: Local Agent skeleton

**Goal:** a small Windows service that runs in the background on a branch computer, registers securely, reports it is alive, and runs jobs sent from the portal. Print, PDF rendering and WhatsApp plug into it in later milestones.
**Depends on:** M0. **Read:** PLAN sections 8.2 and 9, CLAUDE.md section 8.

## Build
1. **Project** `agent/` in Node.js (current LTS) and TypeScript, bundled to a single executable folder. Low memory use (target under 150 MB idle with no jobs). Structured, rotating log files.
2. **Windows service.** Installer script (PowerShell) that installs the agent as a service (NSSM or node-windows), starts at boot, restarts after a crash. Uninstall script. Runs as a dedicated low-privilege account where possible (printing needs access to installed printers; document the trade-off).
3. **Registration.** In the portal (IT Admin) create an Agent for a branch; the portal shows a one-time pairing code (expires in 15 minutes). The agent exchanges it through Edge Function `agent-register` for a long-lived agent credential, stored encrypted with Windows DPAPI. Edge Function `agent-auth` issues short-lived JWTs (claim `role=agent`, `branch_id`, `agent_id`). RLS lets an agent see only its own branch's jobs. IT Admin can revoke an agent at any time.
4. **Connectivity.** Outbound only. Connect to Supabase Realtime for new jobs, with a polling fallback every 30 seconds and exponential backoff when offline. No listening ports.
5. **Heartbeat.** Every 60 seconds update `print.agents` (rename to a general `core.agents` if you prefer: agent id, branch, hostname, agent version, last_heartbeat, capabilities list, free disk space). Portal shows Online/Offline per agent with last seen time.
6. **Job framework.** Generic `core.agent_jobs` table (type, payload, status `queued|claimed|running|done|failed|cancelled`, attempts, result, error, agent_id). Atomic claim through an RPC so two agents never run the same job. Handler registry: `registerHandler(type, fn)` with a `ping` handler to prove the loop. Timeouts, retry limits, cancellation, and results written back.
7. **Auto-update.** The agent checks a signed release manifest (stored in R2) daily; downloads, verifies an Ed25519 signature, swaps files and restarts itself. Keep the previous version for rollback. A GitHub Actions workflow builds and signs releases.
8. **Admin screen** (web): Agents list, pairing flow, status, version, last jobs, revoke button, "send ping" test button.

## Acceptance criteria
- On a clean Windows machine, running the installer registers the agent and it shows Online in the portal within 2 minutes.
- Pressing "send ping" returns a result from the agent in under 5 seconds; restarting the computer brings the agent back automatically.
- Revoking the agent in the portal stops it from receiving jobs.
- A tampered update package is rejected.
- No inbound ports are open (verify with a port listing).

## Not in this milestone
Printing, PDF rendering, WhatsApp (they only register handlers in later milestones).
