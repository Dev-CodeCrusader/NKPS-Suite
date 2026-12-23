import type { PrintJobRecord, PrintJobStatus } from '@nkps/shared';

export const PRINT_STATUS_LABELS: Record<PrintJobStatus, string> = {
  pending_approval: 'Awaiting approval',
  queued: 'Queued',
  claimed: 'Claimed by agent',
  printing: 'Printing',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  rejected: 'Rejected',
};

export const ACTIVE_PRINT_STATUSES: readonly PrintJobStatus[] = [
  'pending_approval',
  'queued',
  'claimed',
  'printing',
];

export function isActivePrintStatus(status: PrintJobStatus): boolean {
  return ACTIVE_PRINT_STATUSES.includes(status);
}

export function printStatusClass(status: PrintJobStatus): string {
  switch (status) {
    case 'completed':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'failed':
    case 'rejected':
      return 'bg-rose-50 text-rose-700 border-rose-200';
    case 'cancelled':
      return 'bg-slate-100 text-slate-600 border-slate-200';
    case 'printing':
    case 'claimed':
      return 'bg-indigo-50 text-indigo-700 border-indigo-200';
    case 'pending_approval':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    default:
      return 'bg-sky-50 text-sky-700 border-sky-200';
  }
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return 'Never';
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.round(hr / 24);
  return `${days}d ago`;
}

export function printOptionsSummary(job: PrintJobRecord): string {
  const parts = [
    `${job.copies} ${job.copies === 1 ? 'copy' : 'copies'}`,
    job.colour_mode === 'colour' ? 'Colour' : 'Monochrome',
    job.duplex_mode === 'simplex' ? 'Single-sided' : 'Double-sided',
    job.paper_size,
  ];
  if (job.orientation && job.orientation !== 'auto') parts.push(job.orientation);
  if (job.page_range) parts.push(`Pages ${job.page_range}`);
  if (job.page_count) parts.push(`${job.page_count} pg`);
  return parts.join(' · ');
}
