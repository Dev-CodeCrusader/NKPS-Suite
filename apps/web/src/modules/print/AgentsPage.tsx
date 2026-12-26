import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Monitor,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldOff,
  Wifi,
} from 'lucide-react';
import {
  AGENT_KINDS,
  ALL_BRANCHES_ID,
  PERMISSION_KEYS,
  type AgentKind,
  type AgentJobRecord,
  type AgentJobStatus,
  formatBytes,
} from '@nkps/shared';
import { useAuth } from '../../lib/authContext';
import { coreDb } from '../../lib/supabase';
import { formatDateTime, relativeTime } from './ui';

interface AgentTools {
  sumatraPdf?: boolean;
  libreoffice?: boolean;
}

interface AgentStatusRow {
  id: string;
  branch_id: string;
  name: string;
  kind: AgentKind;
  hostname: string | null;
  version: string | null;
  platform: string | null;
  capabilities: string[];
  tools: AgentTools | null;
  free_disk_bytes: number | null;
  last_heartbeat_at: string | null;
  registered_at: string | null;
  revoked_at: string | null;
  is_active: boolean;
  is_online: boolean;
  active_job_count: number;
  created_at: string;
}

interface ConfirmDialog {
  type: 'reissue' | 'revoke';
  agent: AgentStatusRow;
}

function toolLabel(value: boolean | undefined): string {
  if (value === true) return 'Ready';
  if (value === false) return 'Missing';
  return 'Not reported';
}

function toolClass(value: boolean | undefined): string {
  if (value === true) return 'text-emerald-700';
  if (value === false) return 'text-rose-700';
  return 'text-slate-600';
}

interface PairingInfo {
  agentName: string;
  code: string;
  expiresAt: string;
}

const JOB_STATUS_CLASS: Record<AgentJobStatus, string> = {
  queued: 'border-sky-200 bg-sky-50 text-sky-700',
  claimed: 'border-indigo-200 bg-indigo-50 text-indigo-700',
  running: 'border-indigo-200 bg-indigo-50 text-indigo-700',
  done: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  failed: 'border-rose-200 bg-rose-50 text-rose-700',
  cancelled: 'border-slate-200 bg-slate-100 text-slate-600',
};

function uniquePairingCode(result: unknown): { code: string; expiresAt: string } | null {
  if (!result || typeof result !== 'object') return null;
  const row = result as { pairing_code?: unknown; pairing_expires_at?: unknown };
  if (typeof row.pairing_code !== 'string' || !row.pairing_code) return null;
  return {
    code: row.pairing_code,
    expiresAt:
      typeof row.pairing_expires_at === 'string'
        ? row.pairing_expires_at
        : new Date(Date.now() + 15 * 60_000).toISOString(),
  };
}

export function AgentsPage() {
  const { activeBranchId, branches, can, isSuperAdmin } = useAuth();
  const qc = useQueryClient();

  const [name, setName] = useState('');
  const [kind, setKind] = useState<AgentKind>('print');
  const [branchId, setBranchId] = useState('');
  const [pairing, setPairing] = useState<PairingInfo | null>(null);
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expandedAgentId, setExpandedAgentId] = useState<string | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialog | null>(null);
  const [reissuing, setReissuing] = useState(false);

  const manageableBranches = useMemo(
    () =>
      branches.filter(
        (b) =>
          isSuperAdmin || can(PERMISSION_KEYS.PRINT_MANAGE, b.id),
      ),
    [branches, can, isSuperAdmin],
  );

  const selectedBranchId = useMemo(() => {
    if (activeBranchId && activeBranchId !== ALL_BRANCHES_ID) return activeBranchId;
    if (branchId) return branchId;
    return manageableBranches[0]?.id ?? '';
  }, [activeBranchId, branchId, manageableBranches]);

  const { data, isLoading, error } = useQuery({
    queryKey: ['print-agents', activeBranchId],
    queryFn: async () => {
      let agentsQuery = coreDb()
        .from('agent_status')
        .select('*')
        .is('deleted_at', null)
        .order('name');
      if (activeBranchId && activeBranchId !== ALL_BRANCHES_ID) {
        agentsQuery = agentsQuery.eq('branch_id', activeBranchId);
      }
      const [agentsRes, jobsRes] = await Promise.all([
        agentsQuery,
        coreDb()
          .from('agent_jobs')
          .select('*')
          .is('deleted_at', null)
          .order('created_at', { ascending: false })
          .limit(100),
      ]);
      if (agentsRes.error) throw new Error(agentsRes.error.message);
      if (jobsRes.error) throw new Error(jobsRes.error.message);
      let jobs = (jobsRes.data ?? []) as unknown as AgentJobRecord[];
      if (activeBranchId && activeBranchId !== ALL_BRANCHES_ID) {
        jobs = jobs.filter((j) => j.branch_id === activeBranchId);
      }
      return {
        agents: (agentsRes.data ?? []) as unknown as AgentStatusRow[],
        jobs,
      };
    },
    refetchInterval: 10_000,
  });

  const jobsByAgent = useMemo(() => {
    const map = new Map<string, AgentJobRecord[]>();
    for (const job of data?.jobs ?? []) {
      if (!job.agent_id) continue;
      const list = map.get(job.agent_id) ?? [];
      list.push(job);
      map.set(job.agent_id, list);
    }
    return map;
  }, [data?.jobs]);

  const refreshAll = async () => {
    await qc.invalidateQueries({ queryKey: ['print-agents'] });
  };

  const rpcMutation = useMutation({
    mutationFn: async (params: {
      fn: string;
      args: Record<string, unknown>;
      label: string;
    }) => {
      const { data: result, error: rpcErr } = await coreDb().rpc(params.fn, params.args);
      if (rpcErr) throw new Error(rpcErr.message);
      return { result, label: params.label };
    },
    onSuccess: async ({ label }) => {
      setErrorMsg(null);
      setNotice(label);
      await refreshAll();
    },
    onError: (err) => {
      setNotice(null);
      setErrorMsg(err instanceof Error ? err.message : 'The agent request failed.');
    },
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      const trimmed = name.trim();
      if (!trimmed) throw new Error('Enter a name for this branch computer (for example "Office PC").');
      if (!selectedBranchId) throw new Error('Choose a branch for this agent.');
      const { data: result, error: rpcErr } = await coreDb().rpc('create_agent', {
        p_branch_id: selectedBranchId,
        p_name: trimmed,
        p_kind: kind,
      });
      if (rpcErr) throw new Error(rpcErr.message);
      const code = uniquePairingCode(result);
      if (!code) throw new Error('The agent was created but no pairing code was returned.');
      return { name: trimmed, ...code };
    },
    onSuccess: async (created) => {
      setErrorMsg(null);
      setName('');
      setPairing({ agentName: created.name, code: created.code, expiresAt: created.expiresAt });
      setCopied(false);
      setNotice('Agent created. Use the one-time pairing code on the branch computer.');
      await refreshAll();
    },
    onError: (err) => {
      setNotice(null);
      setErrorMsg(err instanceof Error ? err.message : 'Could not create the agent.');
    },
  });

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNotice(null);
    createMutation.mutate();
  };

  // Reissue returns the code; capture it so the admin can see it immediately.
  const performReissue = async (agent: AgentStatusRow) => {
    setErrorMsg(null);
    setNotice(null);
    setReissuing(true);
    try {
      const { data: result, error: rpcErr } = await coreDb().rpc('reissue_agent_pairing_code', {
        p_agent_id: agent.id,
      });
      if (rpcErr) throw new Error(rpcErr.message);
      const code = uniquePairingCode(result);
      if (!code) throw new Error('No pairing code was returned.');
      setPairing({ agentName: agent.name, code: code.code, expiresAt: code.expiresAt });
      setCopied(false);
      setNotice(`New pairing code generated for ${agent.name}.`);
      await refreshAll();
    } catch (err) {
      setNotice(null);
      setErrorMsg(err instanceof Error ? err.message : 'Could not reissue the pairing code.');
    } finally {
      setReissuing(false);
    }
  };

  const performRevoke = (agent: AgentStatusRow) => {
    setErrorMsg(null);
    setNotice(null);
    rpcMutation.mutate({
      fn: 'revoke_agent',
      args: { p_agent_id: agent.id },
      label: `${agent.name} was revoked.`,
    });
  };

  const openConfirm = (type: ConfirmDialog['type'], agent: AgentStatusRow) => {
    setErrorMsg(null);
    setNotice(null);
    setConfirmDialog({ type, agent });
  };

  const confirmDialogAction = () => {
    if (!confirmDialog) return;
    const { type, agent } = confirmDialog;
    setConfirmDialog(null);
    if (type === 'reissue') {
      void performReissue(agent);
    } else {
      performRevoke(agent);
    }
  };

  const busy = reissuing || rpcMutation.isPending;

  const copyPairingCode = async () => {
    if (!pairing) return;
    try {
      await navigator.clipboard.writeText(pairing.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setErrorMsg('Copy failed. Select and copy the pairing code manually.');
    }
  };

  const branchName = (id: string) => {
    const b = branches.find((x) => x.id === id);
    return b ? `${b.name} (${b.code})` : 'Unknown branch';
  };

  const canManageSelected = selectedBranchId
    ? isSuperAdmin || can(PERMISSION_KEYS.PRINT_MANAGE, selectedBranchId)
    : false;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Local Agents</h1>
        <p className="text-xs text-slate-500">
          Each branch computer runs a small Local Agent that prints jobs and discovers installed
          Windows printers. Pair a new computer below using a one-time code.
        </p>
      </div>

      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          {notice}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {errorMsg}
        </div>
      )}

      {pairing && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-indigo-900">
                <KeyRound className="mr-1.5 inline h-4 w-4" />
                One-time pairing code for {pairing.agentName}
              </h2>
              <p className="mt-1 text-xs text-indigo-700">
                Enter this code in the installer on the branch computer. It works once and expires{' '}
                {formatDateTime(pairing.expiresAt)} ({relativeTime(pairing.expiresAt).replace(' ago', '')}).
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPairing(null)}
              className="text-xs font-semibold text-indigo-700 hover:text-indigo-900"
            >
              Hide
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <code className="rounded-lg border border-indigo-300 bg-white px-4 py-2 font-mono text-xl font-bold tracking-[0.25em] text-indigo-900">
              {pairing.code}
            </code>
            <button
              type="button"
              onClick={() => void copyPairingCode()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-900 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-800"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy code'}
            </button>
          </div>
          <p className="mt-3 text-[11px] text-indigo-700">
            On the branch computer, open PowerShell as Administrator in the <code>agent</code> folder
            and run:
            <code className="mt-1 block break-all rounded bg-indigo-100 px-2 py-1.5 font-mono text-[11px]">
              .\scripts\install-agent.ps1 -PairingCode &quot;{pairing.code}&quot; -SupabaseUrl
              &quot;&lt;project-url&gt;&quot; -SupabaseAnonKey &quot;&lt;anon-key&gt;&quot;
              -WorkerUrl &quot;https://nkps-files.nkps-suite.workers.dev&quot; -ReleasePublicKey
              &quot;&lt;public-key&gt;&quot;
            </code>
          </p>
        </div>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-900">
          <Plus className="mr-1 inline h-4 w-4" />
          Pair a new branch computer
        </h2>
        {manageableBranches.length === 0 || !canManageSelected ? (
          <p className="mt-2 text-xs text-slate-500">
            You need the <code>print.manage</code> permission for a branch to create or manage its
            agents.
          </p>
        ) : (
          <form onSubmit={handleCreate} className="mt-4 grid gap-3 sm:grid-cols-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700" htmlFor="agent-name">
                Name on the portal
              </label>
              <input
                id="agent-name"
                type="text"
                maxLength={120}
                placeholder="e.g. Front Office Computer"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700" htmlFor="agent-kind">
                Agent type
              </label>
              <select
                id="agent-kind"
                value={kind}
                onChange={(e) => setKind(e.target.value as AgentKind)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                {AGENT_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k === 'print' ? 'Print' : 'WhatsApp'}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700" htmlFor="agent-branch">
                Branch
              </label>
              <select
                id="agent-branch"
                value={selectedBranchId}
                onChange={(e) => setBranchId(e.target.value)}
                disabled={Boolean(activeBranchId && activeBranchId !== ALL_BRANCHES_ID)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
              >
                {manageableBranches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.code})
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-4">
              <button
                type="submit"
                disabled={createMutation.isPending}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-900 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-800 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                {createMutation.isPending ? 'Creating…' : 'Create agent & show pairing code'}
              </button>
            </div>
          </form>
        )}
      </section>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          Could not load agents: {error instanceof Error ? error.message : 'error'}
        </div>
      )}

      <div className="space-y-3">
        {isLoading ? (
          <p className="text-sm text-slate-500">Loading agents…</p>
        ) : (data?.agents ?? []).length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500 shadow-sm">
            No agents yet. Create one above, then run the installer on the branch computer with the
            pairing code.
          </div>
        ) : (
          (data?.agents ?? []).map((agent) => {
            const revoked = Boolean(agent.revoked_at) || !agent.is_active;
            const agentJobs = jobsByAgent.get(agent.id) ?? [];
            const expanded = expandedAgentId === agent.id;
            const canManage = isSuperAdmin || can(PERMISSION_KEYS.PRINT_MANAGE, agent.branch_id);
            const tools = agent.tools ?? {};
            const sumatraMissing = tools.sumatraPdf === false;
            const libreofficeMissing = tools.libreoffice === false;
            return (
              <section
                key={agent.id}
                className="rounded-xl border border-slate-200 bg-white shadow-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-4 p-5">
                  <div className="flex min-w-0 items-start gap-3">
                    <div
                      className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                        revoked
                          ? 'bg-rose-50 text-rose-600'
                          : agent.is_online
                            ? 'bg-emerald-50 text-emerald-600'
                            : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      <Monitor className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-bold text-slate-900">{agent.name}</h3>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                            agent.kind === 'print'
                              ? 'border-sky-200 bg-sky-50 text-sky-700'
                              : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {agent.kind}
                        </span>
                        {revoked ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                            <ShieldOff className="h-3 w-3" /> Revoked
                          </span>
                        ) : agent.is_online ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                            <Wifi className="h-3 w-3" /> Online
                          </span>
                        ) : (
                          <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                            {agent.last_heartbeat_at ? 'Offline' : 'Waiting for first connection'}
                          </span>
                        )}
                        {!revoked && sumatraMissing && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                            <AlertTriangle className="h-3 w-3" /> SumatraPDF missing
                          </span>
                        )}
                        {!revoked && libreofficeMissing && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                            <AlertTriangle className="h-3 w-3" /> LibreOffice missing
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-slate-500">{branchName(agent.branch_id)}</p>
                      <dl className="mt-2 grid gap-x-6 gap-y-1 text-[11px] text-slate-500 sm:grid-cols-2">
                        <div>
                          <dt className="inline text-slate-400">Computer: </dt>
                          <dd className="inline font-medium text-slate-700">
                            {agent.hostname ?? 'Not reported yet'}
                          </dd>
                        </div>
                        <div>
                          <dt className="inline text-slate-400">Version: </dt>
                          <dd className="inline font-medium text-slate-700">
                            {agent.version ?? '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="inline text-slate-400">Last heartbeat: </dt>
                          <dd
                            className="inline font-medium text-slate-700"
                            title={formatDateTime(agent.last_heartbeat_at)}
                          >
                            {relativeTime(agent.last_heartbeat_at)}
                          </dd>
                        </div>
                        <div>
                          <dt className="inline text-slate-400">Free disk: </dt>
                          <dd className="inline font-medium text-slate-700">
                            {agent.free_disk_bytes != null
                              ? formatBytes(agent.free_disk_bytes)
                              : '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="inline text-slate-400">Paired: </dt>
                          <dd className="inline font-medium text-slate-700">
                            {formatDateTime(agent.registered_at)}
                          </dd>
                        </div>
                        <div>
                          <dt className="inline text-slate-400">Active jobs: </dt>
                          <dd className="inline font-medium text-slate-700">
                            {agent.active_job_count}
                          </dd>
                        </div>
                        <div>
                          <dt className="inline text-slate-400">SumatraPDF: </dt>
                          <dd className={`inline font-medium ${toolClass(tools.sumatraPdf)}`}>
                            {toolLabel(tools.sumatraPdf)}
                          </dd>
                        </div>
                        <div>
                          <dt className="inline text-slate-400">LibreOffice: </dt>
                          <dd className={`inline font-medium ${toolClass(tools.libreoffice)}`}>
                            {toolLabel(tools.libreoffice)}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  </div>

                  {canManage && !revoked && (
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={busy || !agent.is_online}
                        onClick={() => {
                          setErrorMsg(null);
                          setNotice(null);
                          rpcMutation.mutate({
                            fn: 'send_agent_ping',
                            args: { p_agent_id: agent.id },
                            label: `Ping queued for ${agent.name}. It runs as soon as the agent checks in.`,
                          });
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                      >
                        <Wifi className="h-3.5 w-3.5" /> Ping
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setErrorMsg(null);
                          setNotice(null);
                          rpcMutation.mutate({
                            fn: 'request_agent_sync',
                            args: { p_agent_id: agent.id },
                            label: `Printer discovery queued for ${agent.name}. Check Printers in a few seconds.`,
                          });
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-40"
                      >
                        <RefreshCw className="h-3.5 w-3.5" /> Sync printers
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => openConfirm('reissue', agent)}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-40"
                      >
                        <KeyRound className="h-3.5 w-3.5" /> Re-pair
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => openConfirm('revoke', agent)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-40"
                      >
                        <ShieldOff className="h-3.5 w-3.5" /> Revoke
                      </button>
                    </div>
                  )}
                </div>

                {!revoked && (sumatraMissing || libreofficeMissing) && (
                  <div className="mx-5 mb-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      {sumatraMissing && (
                        <>
                          SumatraPDF was not detected on this computer, so print jobs cannot
                          run. Ask IT Admin to install SumatraPDF (or set NKPS_SUMATRA_PATH) and
                          restart the agent.
                        </>
                      )}
                      {sumatraMissing && libreofficeMissing && ' '}
                      {libreofficeMissing && (
                        <>
                          LibreOffice was not detected, so Word, Excel, PowerPoint, text and
                          image files cannot be converted to PDF. PDFs still print.
                        </>
                      )}
                    </span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-5 py-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedAgentId(expanded ? null : agent.id)
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 hover:text-indigo-900"
                  >
                    <RotateCcw className="h-3 w-3" />
                    {expanded ? 'Hide' : 'Show'} recent agent jobs ({agentJobs.length})
                  </button>
                  {agent.platform && (
                    <span className="text-[11px] text-slate-400">{agent.platform}</span>
                  )}
                </div>

                {expanded && (
                  <div className="border-t border-slate-100 bg-slate-50/60 p-4">
                    {agentJobs.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        No jobs have been claimed by this agent yet. Use Ping or Sync printers to
                        test it.
                      </p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="min-w-full text-left text-[11px]">
                          <thead className="text-slate-500">
                            <tr>
                              <th className="px-2 py-1.5 font-semibold">Queued</th>
                              <th className="px-2 py-1.5 font-semibold">Type</th>
                              <th className="px-2 py-1.5 font-semibold">Status</th>
                              <th className="px-2 py-1.5 font-semibold">Attempts</th>
                              <th className="px-2 py-1.5 font-semibold">Result / error</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200">
                            {agentJobs.slice(0, 10).map((job) => (
                              <tr key={job.id}>
                                <td className="whitespace-nowrap px-2 py-1.5 text-slate-600">
                                  {formatDateTime(job.created_at)}
                                </td>
                                <td className="px-2 py-1.5 font-mono text-slate-700">{job.type}</td>
                                <td className="px-2 py-1.5">
                                  <span
                                    className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${JOB_STATUS_CLASS[job.status]}`}
                                  >
                                    {job.status}
                                  </span>
                                </td>
                                <td className="px-2 py-1.5 text-slate-600">
                                  {job.attempts}/{job.max_attempts}
                                </td>
                                <td className="max-w-[260px] truncate px-2 py-1.5 text-slate-600" title={job.error ?? JSON.stringify(job.result ?? {})}>
                                  {job.error ? (
                                    <span className="text-rose-700">{job.error}</span>
                                  ) : job.result ? (
                                    JSON.stringify(job.result)
                                  ) : (
                                    '—'
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </section>
            );
          })
        )}
      </div>

      {confirmDialog && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="agent-confirm-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setConfirmDialog(null);
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <h2 id="agent-confirm-title" className="text-sm font-bold text-slate-900">
              {confirmDialog.type === 'reissue' ? 'Re-pair branch computer?' : 'Revoke branch computer?'}
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              {confirmDialog.type === 'reissue' ? (
                <>
                  Generate a new pairing code for <strong>{confirmDialog.agent.name}</strong>? The
                  current credential stops working and pending jobs are cancelled until the
                  computer is paired again.
                </>
              ) : (
                <>
                  Revoke <strong>{confirmDialog.agent.name}</strong>? Its credential stops working
                  immediately and jobs assigned to it are cancelled. You can pair this computer
                  again later with a new pairing code.
                </>
              )}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmDialog(null)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {confirmDialog.type === 'reissue' ? 'Keep current pairing' : 'Keep agent'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={confirmDialogAction}
                className={`rounded-lg px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-50 ${
                  confirmDialog.type === 'reissue'
                    ? 'bg-amber-700 hover:bg-amber-800'
                    : 'bg-rose-700 hover:bg-rose-800'
                }`}
              >
                {busy
                  ? 'Working…'
                  : confirmDialog.type === 'reissue'
                    ? 'Generate pairing code'
                    : 'Revoke agent'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
