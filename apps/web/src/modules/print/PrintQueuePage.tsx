import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Check, RefreshCw, RotateCcw, X } from 'lucide-react';
import {
  ALL_BRANCHES_ID,
  PERMISSION_KEYS,
  type PrintJobRecord,
  type PrintJobStatus,
} from '@nkps/shared';
import { useAuth } from '../../lib/authContext';
import { requireSupabase } from '../../lib/supabase';
import {
  formatDateTime,
  isActivePrintStatus,
  PRINT_STATUS_LABELS,
  printOptionsSummary,
  printStatusClass,
  relativeTime,
} from './ui';

type QueueFilter = 'active' | 'history' | 'all';
type JobAction = 'cancel' | 'retry' | 'approve' | 'reject';

interface PrinterLite {
  id: string;
  label: string;
  windows_name: string;
  branch_id: string;
}

function printDb() {
  return requireSupabase().schema('print');
}

export function PrintQueuePage() {
  const { activeBranchId, branches, can, staff } = useAuth();
  const qc = useQueryClient();

  const [filter, setFilter] = useState<QueueFilter>('active');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const { data, isLoading, error, dataUpdatedAt } = useQuery({
    queryKey: ['print-jobs', activeBranchId],
    queryFn: async () => {
      let jobsQuery = printDb()
        .from('print_jobs')
        .select('*')
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(200);
      if (activeBranchId && activeBranchId !== ALL_BRANCHES_ID) {
        jobsQuery = jobsQuery.eq('branch_id', activeBranchId);
      }
      const [jobsRes, printersRes] = await Promise.all([
        jobsQuery,
        printDb()
          .from('printers')
          .select('id, label, windows_name, branch_id')
          .is('deleted_at', null),
      ]);
      if (jobsRes.error) throw new Error(jobsRes.error.message);
      if (printersRes.error) throw new Error(printersRes.error.message);
      return {
        jobs: (jobsRes.data ?? []) as unknown as PrintJobRecord[],
        printers: (printersRes.data ?? []) as unknown as PrinterLite[],
      };
    },
    refetchInterval: 5_000,
  });

  const printerById = useMemo(() => {
    const map = new Map<string, PrinterLite>();
    for (const p of data?.printers ?? []) map.set(p.id, p);
    return map;
  }, [data?.printers]);

  const branchName = (branchId: string) =>
    branches.find((b) => b.id === branchId)?.code ?? '—';

  const jobs = data?.jobs ?? [];
  const counts = useMemo(
    () => ({
      active: jobs.filter((j) => isActivePrintStatus(j.status)).length,
      history: jobs.filter((j) => !isActivePrintStatus(j.status)).length,
      all: jobs.length,
    }),
    [jobs],
  );
  const visibleJobs = useMemo(() => {
    if (filter === 'all') return jobs;
    if (filter === 'active') return jobs.filter((j) => isActivePrintStatus(j.status));
    return jobs.filter((j) => !isActivePrintStatus(j.status));
  }, [jobs, filter]);

  const actionMutation = useMutation({
    mutationFn: async ({ job, action }: { job: PrintJobRecord; action: JobAction }) => {
      const rpc = printDb();
      let result;
      if (action === 'cancel') {
        result = await rpc.rpc('cancel_print_job', {
          p_job_id: job.id,
          p_reason: 'Cancelled from Print Queue',
        });
      } else if (action === 'retry') {
        result = await rpc.rpc('retry_print_job', { p_job_id: job.id });
      } else if (action === 'approve') {
        result = await rpc.rpc('approve_print_job', { p_job_id: job.id });
      } else {
        const reason = window.prompt('Reason for rejecting this print job:', 'Rejected by approver');
        if (reason === null) return null;
        result = await rpc.rpc('reject_print_job', {
          p_job_id: job.id,
          p_reason: reason.trim() || 'Rejected by approver',
        });
      }
      if (result.error) throw new Error(result.error.message);
      return action;
    },
    onSuccess: async (action) => {
      setActionError(null);
      setActionNotice(
        action === 'cancel'
          ? 'Job cancelled.'
          : action === 'retry'
            ? 'Job re-queued for printing.'
            : action === 'approve'
              ? 'Job approved and queued.'
              : action === 'reject'
                ? 'Job rejected.'
                : null,
      );
      await qc.invalidateQueries({ queryKey: ['print-jobs'] });
    },
    onError: (err) => {
      setActionNotice(null);
      setActionError(err instanceof Error ? err.message : 'Could not update the print job.');
    },
  });

  const runAction = (job: PrintJobRecord, action: JobAction) => {
    if (action === 'cancel' && !window.confirm('Cancel this print job?')) return;
    setActionNotice(null);
    setActionError(null);
    actionMutation.mutate({ job, action });
  };

  const canManageJob = (job: PrintJobRecord) =>
    can(PERMISSION_KEYS.PRINT_MANAGE, job.branch_id);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Print Queue</h1>
          <p className="text-xs text-slate-500">
            Live job status from the branch agents, with history, approvals, retry and cancel.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-700">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
            Live · refreshed {dataUpdatedAt ? relativeTime(new Date(dataUpdatedAt).toISOString()) : 'now'}
          </span>
          <Link
            to="/modules/print"
            className="rounded-lg bg-indigo-900 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-800"
          >
            Upload & Print
          </Link>
        </div>
      </div>

      {actionNotice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          {actionNotice}
        </div>
      )}
      {actionError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {actionError}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {(
          [
            ['active', `In progress (${counts.active})`],
            ['history', `History (${counts.history})`],
            ['all', `All (${counts.all})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
              filter === key
                ? 'border-indigo-300 bg-indigo-50 text-indigo-800'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          Could not load print jobs: {error instanceof Error ? error.message : 'error'}
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        {isLoading ? (
          <p className="p-5 text-sm text-slate-500">Loading print queue…</p>
        ) : visibleJobs.length === 0 ? (
          <div className="p-6 text-sm text-slate-500">
            {filter === 'active'
              ? 'No print jobs are in progress.'
              : 'No print jobs match this filter yet.'}
          </div>
        ) : (
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Created</th>
                <th className="px-4 py-3 font-semibold">File & options</th>
                <th className="px-4 py-3 font-semibold">Printer</th>
                <th className="px-4 py-3 font-semibold">Requested by</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleJobs.map((job) => {
                const printer = printerById.get(job.printer_id);
                const canManage = canManageJob(job);
                const isOwn = job.requested_by === staff?.id;
                const isActive = isActivePrintStatus(job.status);
                const canCancel =
                  isActive && (canManage || (isOwn && job.status !== 'pending_approval'));
                const canRetry =
                  (job.status === 'failed' || job.status === 'cancelled') &&
                  (canManage ||
                    (isOwn && can(PERMISSION_KEYS.PRINT_JOB_CREATE, job.branch_id)));
                const canDecide = job.status === 'pending_approval' && canManage;
                return (
                  <tr key={job.id} className="align-top">
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                      <p>{formatDateTime(job.created_at)}</p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        {branchName(job.branch_id)}
                      </p>
                    </td>
                    <td className="max-w-[280px] px-4 py-3">
                      <p className="truncate font-semibold text-slate-900" title={job.file_name}>
                        {job.file_name}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {printOptionsSummary(job)}
                      </p>
                      {job.error && (job.status === 'failed' || job.status === 'rejected') && (
                        <p className="mt-1 rounded bg-rose-50 px-2 py-1 text-[11px] text-rose-700">
                          {job.error}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-800">
                        {printer?.label ?? 'Printer removed'}
                      </p>
                      {printer && (
                        <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                          {printer.windows_name}
                        </p>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-700">
                      {job.requested_by_name}
                      {isOwn && (
                        <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                          You
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${printStatusClass(job.status as PrintJobStatus)}`}
                      >
                        {PRINT_STATUS_LABELS[job.status as PrintJobStatus]}
                      </span>
                      <p className="mt-1 text-[11px] text-slate-500">
                        {job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled' || job.status === 'rejected'
                          ? `Ended ${formatDateTime(job.finished_at ?? job.cancelled_at)}`
                          : job.started_at
                            ? `Started ${relativeTime(job.started_at)}`
                            : job.agent_job_id
                              ? 'Waiting for agent'
                              : 'Not queued yet'}
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      <div className="inline-flex flex-wrap justify-end gap-1.5">
                        {canDecide && (
                          <>
                            <button
                              type="button"
                              disabled={actionMutation.isPending}
                              onClick={() => runAction(job, 'approve')}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                            >
                              <Check className="h-3.5 w-3.5" /> Approve
                            </button>
                            <button
                              type="button"
                              disabled={actionMutation.isPending}
                              onClick={() => runAction(job, 'reject')}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                            >
                              <X className="h-3.5 w-3.5" /> Reject
                            </button>
                          </>
                        )}
                        {canRetry && (
                          <button
                            type="button"
                            disabled={actionMutation.isPending}
                            onClick={() => runAction(job, 'retry')}
                            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
                          >
                            <RotateCcw className="h-3.5 w-3.5" /> Retry
                          </button>
                        )}
                        {canCancel && (
                          <button
                            type="button"
                            disabled={actionMutation.isPending}
                            onClick={() => runAction(job, 'cancel')}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                          >
                            <Ban className="h-3.5 w-3.5" /> Cancel
                          </button>
                        )}
                        {!canDecide && !canRetry && !canCancel && (
                          <span className="text-[11px] text-slate-400">
                            {isActive ? (
                              <RefreshCw className="ml-auto h-3.5 w-3.5 animate-spin" />
                            ) : (
                              '—'
                            )}
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
