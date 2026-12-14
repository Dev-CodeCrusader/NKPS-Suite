import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, HardDrive } from 'lucide-react';
import {
  ALL_BRANCHES_ID,
  formatBytes,
  getStorageAlertLevel,
  STORAGE_DEFAULTS,
} from '@nkps/shared';
import { useAuth } from '../lib/authContext';
import { coreDb } from '../lib/supabase';
import type { StorageUsageRow } from '../lib/types';

export function StorageUsageCard() {
  const { activeBranchId } = useAuth();

  const { data, isLoading, error } = useQuery({
    queryKey: ['storage-usage', activeBranchId],
    queryFn: async () => {
      let query = coreDb().from('storage_usage').select('*');
      if (activeBranchId && activeBranchId !== ALL_BRANCHES_ID) {
        query = query.eq('branch_id', activeBranchId);
      }
      const [usageRes, settingsRes] = await Promise.all([
        query,
        coreDb()
          .from('settings')
          .select('key, value')
          .in('key', ['r2_quota_gb', 'r2_alert_warn_pct', 'r2_alert_crit_pct'])
          .is('branch_id', null)
          .is('deleted_at', null),
      ]);
      if (usageRes.error) throw new Error(usageRes.error.message);

      const settingsMap = new Map<string, number>();
      for (const s of settingsRes.data ?? []) {
        const num = Number(s.value);
        if (Number.isFinite(num)) settingsMap.set(s.key as string, num);
      }

      const rows = (usageRes.data ?? []) as StorageUsageRow[];
      const quotaBytes =
        (settingsMap.get('r2_quota_gb') ?? 10) * 1024 * 1024 * 1024;
      const warnPct = settingsMap.get('r2_alert_warn_pct') ?? STORAGE_DEFAULTS.WARN_THRESHOLD_PCT;
      const critPct =
        settingsMap.get('r2_alert_crit_pct') ?? STORAGE_DEFAULTS.CRITICAL_THRESHOLD_PCT;

      const totalUsed = rows.reduce((sum, r) => sum + Number(r.total_size_bytes || 0), 0);
      const totalFiles = rows.reduce((sum, r) => sum + Number(r.file_count || 0), 0);

      return { rows, quotaBytes, warnPct, critPct, totalUsed, totalFiles };
    },
  });

  if (isLoading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <p className="text-sm text-slate-500">Loading storage usage…</p>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-800">
        Could not load storage usage.
      </div>
    );
  }

  const alert = getStorageAlertLevel(data.totalUsed, data.quotaBytes, data.warnPct, data.critPct);

  const barColor =
    alert.level === 'critical'
      ? 'bg-rose-600'
      : alert.level === 'warning'
        ? 'bg-amber-500'
        : 'bg-indigo-600';

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="rounded-lg bg-indigo-50 p-2 text-indigo-700">
            <HardDrive className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Cloudflare R2 Storage</h2>
            <p className="text-xs text-slate-500">
              {data.totalFiles} confirmed file{data.totalFiles === 1 ? '' : 's'} ·{' '}
              {formatBytes(data.totalUsed)} of {formatBytes(data.quotaBytes)}
            </p>
          </div>
        </div>
        <span className="text-sm font-semibold text-slate-800">{alert.percent}%</span>
      </div>

      <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
        <div
          className={`h-full rounded-full transition-all ${barColor}`}
          style={{ width: `${Math.min(100, Math.max(alert.percent, data.totalUsed > 0 ? 2 : 0))}%` }}
        />
      </div>

      {alert.level !== 'ok' && (
        <div
          className={`mt-3 flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium ${
            alert.level === 'critical'
              ? 'bg-rose-50 text-rose-800'
              : 'bg-amber-50 text-amber-800'
          }`}
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            {alert.level === 'critical'
              ? `Storage exceeded ${data.critPct}% of the free 10 GB allowance. Archive old files to Backblaze B2.`
              : `Storage reached ${data.warnPct}% of the free 10 GB allowance.`}
          </span>
        </div>
      )}
    </div>
  );
}
