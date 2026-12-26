import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Check, RefreshCw, RotateCcw, Search, X } from 'lucide-react';
import {
  ALL_BRANCHES_ID,
  PERMISSION_KEYS,
  PRINT_JOB_STATUSES,
  type PrintJobRecord,
  type PrintJobStatus,
} from '@nkps/shared';
import { useAuth } from '../../lib/authContext';
import { requireSupabase } from '../../lib/supabase';
import {
  ACTIVE_PRINT_STATUSES,
  formatDateTime,
  isActivePrintStatus,
  PRINT_STATUS_LABELS,
  printOptionsSummary,
  printStatusClass,
  relativeTime,
} from './ui';

type QueueStatusFilter = 'active' | 'all' | PrintJobStatus;
type JobAction = 'cancel' | 'retry' | 'approve' | 'reject';

const PAGE_SIZE = 25;

interface PrinterLite {
  id: string;
  label: string;
  windows_name: string;
  branch_id: string;
}

interface ActionDialog {
  job: PrintJobRecord;
  action: JobAction;
}

function printDb() {
  return requireSupabase().schema('print');
}

function sanitizeSearch(value: string): string {
  return value
    .replace(/[(),%*\\"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function PrintQueuePage() {
  const { activeBranchId, branches, can, staff } = useAuth();
  const qc = useQueryClient();

  const [statusFilter, setStatusFilter] = useState<QueueStatusFilter>('active');
  const [search, setSearch] = useState('');
  const [printerFilter, setPrinterFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<ActionDialog | null>(null);
  const [rejectReason, setRejectReason] = useState('Rejected by approver');
  const [realtimeConnected, setRealtimeConnected] = useState(false);

  // Realtime nudges for the visible page; polling remains as a fallback.
  useEffect(() => {
    const client = requireSupabase();
    const channel = client
      .channel('print-jobs-queue')
      .on('postgres_changes', { event: '*', schema: 'print', table: 'print_jobs' }, () => {
        void qc.invalidateQueries({ queryKey: ['print-jobs'] });
      })
      .subscribe((status) => {
        setRealtimeConnected(status === 'SUBSCRIBED');
      });
    return () => {
      setRealtimeConnected(false);
      void client.removeChannel(channel);
    };
  }, [qc]);

  const { data, isLoading, error, isFetching, dataUpdatedAt } = useQuery({
    queryKey: [
      'print-jobs',
      activeBranchId,
      statusFilter,
      search,
      printerFilter,
      dateFrom,
      dateTo,
      page,
    ],
    queryFn: async () => {
      let jobsQuery = printDb()
        .from('print_jobs')
        .select('*', { count: 'exact' })
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
      if (activeBranchId && activeBranchId !== ALL_BRANCHES_ID) {
        jobsQuery = jobsQuery.eq('branch_id', activeBranchId);
      }
      if (statusFilter === 'active') {
        jobsQuery = jobsQuery.in('status', [...ACTIVE_PRINT_STATUSES]);
      } else if (statusFilter !== 'all') {
        jobsQuery = jobsQuery.eq('status', statusFilter);
      }
      const queryText = sanitizeSearch(search);
      if (queryText) {
        jobsQuery = jobsQuery.or(
          `file_name.ilike.%${queryText}%,requested_by_name.ilike.%${queryText}%`,
        );
      }
      if (printerFilter) jobsQuery = jobsQuery.eq('printer_id', printerFilter);
      if (dateFrom) {
        const from = new Date(`${dateFrom}T00:00:00`);
        if (!Number.isNaN(from.getTime())) {
          jobsQuery = jobsQuery.gte('created_at', from.toISOString());
        }
      }
      if (dateTo) {
        const to = new Date(`${dateTo}T23:59:59.999`);
        if (!Number.isNaN(to.getTime())) {
          jobsQuery = jobsQuery.lte('created_at', to.toISOString());
        }
      }
      const [jobsRes, printersRes] = await Promise.all([
        jobsQuery,
        printDb()
          .from('printers')
          .select('id, label, windows_name, branch_id')
          .is('deleted_at', null)
          .order('label'),
      ]);
      if (jobsRes.error) throw new Error(jobsRes.error.message);
      if (printersRes.error) throw new Error(printersRes.error.message);
      return {
        jobs: (jobsRes.data ?? []) as unknown as PrintJobRecord[],
        total: typeof jobsRes.count === 'number' ? jobsRes.count : (jobsRes.data?.length ?? 0),
        printers: (printersRes.data ?? []) as unknown as PrinterLite[],
      };
    },
    refetchInterval: realtimeConnected ? 30_000 : 5_000,
  });

  const printerById = useMemo(() => {
    const map = new Map<string, PrinterLite>();
    for (const p of data?.printers ?? []) map.set(p.id, p);
    return map;
  }, [data?.printers]);

  const branchName = (branchId: string) =>
    branches.find((b) => b.id === branchId)?.code ?? '—';

  const jobs = data?.jobs ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = Boolean(
    statusFilter !== 'active' || search.trim() || printerFilter || dateFrom || dateTo,
  );

  const resetPage = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value);
    setPage(1);
  };

  const clearFilters = () => {
    setStatusFilter('active');
    setSearch('');
    setPrinterFilter('');
    setDateFrom('');
    setDateTo('');
    setPage(1);
  };

  const actionMutation = useMutation({
    mutationFn: async ({
      job,
      action,
      reason,
    }: {
      job: PrintJobRecord;
      action: JobAction;
      reason?: string;
    }) => {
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
        result = await rpc.rpc('reject_print_job', {
          p_job_id: job.id,
          p_reason: reason?.trim() || 'Rejected by approver',
        });
      }
      if (result.error) throw new Error(result.error.message);
      return action;
    },
    onSuccess: async (action) => {
      setActionError(null);
      setDialog(null);
      setActionNotice(
        action === 'cancel'
          ? 'Job cancelled.'
          : action === 'retry'
            ? 'Job re-queued for printing.'
            : action === 'approve'
              ? 'Job approved and queued.'
              : 'Job rejected.',
      );
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['print-jobs'] }),
        qc.invalidateQueries({ queryKey: ['print-limits'] }),
      ]);
    },
    onError: (err) => {
      setActionNotice(null);
      setActionError(err instanceof Error ? err.message : 'Could not update the print job.');
    },
  });

  const openAction = (job: PrintJobRecord, action: JobAction) => {
    setActionNotice(null);
    setActionError(null);
    if (action === 'reject') setRejectReason('Rejected by approver');
    setDialog({ job, action });
  };

  const confirmAction = () => {
    if (!dialog) return;
    setActionError(null);
    actionMutation.mutate({
      job: dialog.job,
      action: dialog.action,
      reason: rejectReason,
    });
  };

  const canManageJob = (job: PrintJobRecord) =>
    can(PERMISSION_KEYS.PRINT_MANAGE, job.branch_id);

  const dialogPrinterLabel = dialog
    ? (printerById.get(dialog.job.printer_id)?.label ?? 'the selected printer')
    : '';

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
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
              realtimeConnected
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                : 'border-slate-200 bg-slate-50 text-slate-600'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                realtimeConnected ? 'animate-pulse bg-emerald-500' : 'bg-slate-400'
              }`}
            />
            {realtimeConnected ? 'Live' : 'Polling'} · refreshed{' '}
            {dataUpdatedAt ? relativeTime(new Date(dataUpdatedAt).toISOString()) : 'now'}
          </span>
          <Link
            to="/modules/print"
            className="rounded-lg bg-indigo-900 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-800"
          >
            Upload &amp; Print
          </Link>
        </div>
      </div>

      {actionNotice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          {actionNotice}
        </div>
      )}
      {actionError && !dialog && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {actionError}
        </div>
      )}

      <div className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-5">
        <div className="relative sm:col-span-2 lg:col-span-1">
          <label className="block text-[11px] font-medium text-slate-600" htmlFor="queue-search">
            Search
          </label>
          <Search className="pointer-events-none absolute left-2.5 top-[27px] h-3.5 w-3.5 text-slate-400" />
          <input
            id="queue-search"
            type="search"
            placeholder="File or staff"
            value={search}
            onChange={(e) => resetPage(setSearch)(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 py-1.5 pl-8 pr-2 text-xs"
          />
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-600" htmlFor="queue-status">
            Status
          </label>
          <select
            id="queue-status"
            value={statusFilter}
            onChange={(e) => resetPage(setStatusFilter)(e.target.value as QueueStatusFilter)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
          >
            <option value="active">In progress (active)</option>
            <option value="all">All statuses</option>
            {PRINT_JOB_STATUSES.map((status) => (
              <option key={status} value={status}>
                {PRINT_STATUS_LABELS[status]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-600" htmlFor="queue-printer">
            Printer
          </label>
          <select
            id="queue-printer"
            value={printerFilter}
            onChange={(e) => resetPage(setPrinterFilter)(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
          >
            <option value="">All printers</option>
            {(data?.printers ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-600" htmlFor="queue-from">
            From date
          </label>
          <input
            id="queue-from"
            type="date"
            value={dateFrom}
            onChange={(e) => resetPage(setDateFrom)(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
          />
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-600" htmlFor="queue-to">
            To date
          </label>
          <input
            id="queue-to"
            type="date"
            value={dateTo}
            onChange={(e) => resetPage(setDateTo)(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
          />
        </div>
        {hasFilters && (
          <div className="flex items-end sm:col-span-2 lg:col-span-5">
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
            >
              <X className="h-3 w-3" /> Clear filters
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          Could not load print jobs: {error instanceof Error ? error.message : 'error'}
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        {isLoading ? (
          <p className="p-5 text-sm text-slate-500">Loading print queue…</p>
        ) : jobs.length === 0 ? (
          <div className="p-6 text-sm text-slate-500">
            {hasFilters
              ? 'No print jobs match these filters.'
              : 'No print jobs are in progress.'}
          </div>
        ) : (
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Created</th>
                <th className="px-4 py-3 font-semibold">File &amp; options</th>
                <th className="px-4 py-3 font-semibold">Printer</th>
                <th className="px-4 py-3 font-semibold">Requested by</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {jobs.map((job) => {
                const printer = printerById.get(job.printer_id);
                const canManage = canManageJob(job);
                const isOwn = job.requested_by === staff?.id;
                const isActive = isActivePrintStatus(job.status);
                const canCancel = isActive && (canManage || isOwn);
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
                              : job.status === 'pending_approval'
                                ? 'Waiting for approval'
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
                              onClick={() => openAction(job, 'approve')}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                            >
                              <Check className="h-3.5 w-3.5" /> Approve
                            </button>
                            <button
                              type="button"
                              disabled={actionMutation.isPending}
                              onClick={() => openAction(job, 'reject')}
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
                            onClick={() => openAction(job, 'retry')}
                            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
                          >
                            <RotateCcw className="h-3.5 w-3.5" /> Retry
                          </button>
                        )}
                        {canCancel && (
                          <button
                            type="button"
                            disabled={actionMutation.isPending}
                            onClick={() => openAction(job, 'cancel')}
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

      {!isLoading && !error && total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
          <span>
            Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}
            {isFetching ? ' · updating…' : ''}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || isFetching}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              Previous
            </button>
            <span>
              Page {page} of {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages || isFetching}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {dialog && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="print-action-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !actionMutation.isPending) setDialog(null);
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <h2 id="print-action-title" className="text-sm font-bold text-slate-900">
              {dialog.action === 'cancel'
                ? 'Cancel print job?'
                : dialog.action === 'retry'
                  ? 'Retry print job?'
                  : dialog.action === 'approve'
                    ? 'Approve and queue print job?'
                    : 'Reject print job'}
            </h2>
            <p className="mt-2 text-xs text-slate-600">
              {dialog.action === 'cancel' && (
                <>
                  Cancel <strong>{dialog.job.file_name}</strong> on {dialogPrinterLabel}? This
                  cannot be undone; if the agent is already printing, the printer may still
                  finish the physical copy.
                </>
              )}
              {dialog.action === 'retry' && (
                <>
                  Queue <strong>{dialog.job.file_name}</strong> again for {dialogPrinterLabel}.
                </>
              )}
              {dialog.action === 'approve' && (
                <>
                  Approve <strong>{dialog.job.file_name}</strong> ({printOptionsSummary(dialog.job)})
                  and send it to {dialogPrinterLabel}?
                </>
              )}
              {dialog.action === 'reject' && (
                <>
                  Reject <strong>{dialog.job.file_name}</strong> requested by{' '}
                  {dialog.job.requested_by_name}? They will see your reason.
                </>
              )}
            </p>
            {dialog.action === 'reject' && (
              <label className="mt-3 block text-xs font-medium text-slate-700" htmlFor="reject-reason">
                Reason
                <textarea
                  id="reject-reason"
                  rows={3}
                  maxLength={300}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </label>
            )}
            {actionError && (
              <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                {actionError}
              </p>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                disabled={actionMutation.isPending}
                onClick={() => setDialog(null)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Keep job
              </button>
              <button
                type="button"
                disabled={actionMutation.isPending}
                onClick={confirmAction}
                className={`rounded-lg px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-50 ${
                  dialog.action === 'reject' || dialog.action === 'cancel'
                    ? 'bg-rose-700 hover:bg-rose-800'
                    : 'bg-indigo-900 hover:bg-indigo-800'
                }`}
              >
                {actionMutation.isPending
                  ? 'Working…'
                  : dialog.action === 'cancel'
                    ? 'Cancel job'
                    : dialog.action === 'retry'
                      ? 'Retry job'
                      : dialog.action === 'approve'
                        ? 'Approve job'
                        : 'Reject job'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
