import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ALL_BRANCHES_ID } from '@nkps/shared';
import { useAuth } from '../../lib/authContext';
import { coreDb } from '../../lib/supabase';
import type { AuditLogRecord } from '../../lib/types';

export function AuditLogPage() {
  const { activeBranchId, activeBranch, branches } = useAuth();
  const [actionFilter, setActionFilter] = useState('');
  const [tableFilter, setTableFilter] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const timezone = activeBranch?.timezone ?? 'Asia/Kolkata';

  const { data: logs, isLoading, error } = useQuery({
    queryKey: ['admin-audit-log', activeBranchId, actionFilter, tableFilter],
    queryFn: async () => {
      let query = coreDb()
        .from('audit_log')
        .select('*')
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(100);

      if (activeBranchId && activeBranchId !== ALL_BRANCHES_ID) {
        query = query.eq('branch_id', activeBranchId);
      }
      if (actionFilter) {
        query = query.eq('action', actionFilter);
      }
      if (tableFilter.trim()) {
        query = query.ilike('table_name', `%${tableFilter.trim()}%`);
      }

      const { data: rows, error: err } = await query;
      if (err) throw new Error(err.message);
      return (rows ?? []) as AuditLogRecord[];
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Audit Log</h1>
          <p className="text-xs text-slate-500">
            Every create, update, delete, approval, and sensitive view is recorded automatically.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          >
            <option value="">All actions</option>
            <option value="INSERT">INSERT</option>
            <option value="UPDATE">UPDATE</option>
            <option value="DELETE">DELETE</option>
            <option value="VIEW">VIEW</option>
            <option value="AUTH">AUTH</option>
          </select>
          <input
            type="search"
            placeholder="Filter by table…"
            value={tableFilter}
            onChange={(e) => setTableFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          />
        </div>
      </div>

      {isLoading ? (
        <p className="text-sm text-slate-500">Loading audit log…</p>
      ) : error ? (
        <p className="text-sm text-rose-600">Could not load audit log.</p>
      ) : (logs ?? []).length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
          No audit log entries match your filter.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Time ({timezone})</th>
                <th className="px-4 py-3 font-semibold">Action</th>
                <th className="px-4 py-3 font-semibold">Table</th>
                <th className="px-4 py-3 font-semibold">Branch</th>
                <th className="px-4 py-3 font-semibold">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(logs ?? []).map((log) => {
                const branchCode = log.branch_id
                  ? (branches.find((b) => b.id === log.branch_id)?.code ?? log.branch_id)
                  : 'Global';
                const expanded = expandedId === log.id;
                return (
                  <tr key={log.id} className="align-top">
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                      {new Date(log.created_at).toLocaleString('en-IN', {
                        timeZone: timezone,
                        dateStyle: 'short',
                        timeStyle: 'medium',
                      })}
                    </td>
                    <td className="px-4 py-3">
                      <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-800">
                        {log.action}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-slate-800">
                      {log.schema_name}.{log.table_name}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{branchCode}</td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => setExpandedId(expanded ? null : log.id)}
                        className="text-indigo-700 hover:underline"
                      >
                        {expanded ? 'Hide payload' : 'Inspect'}
                      </button>
                      {log.reason && <span className="ml-2 text-slate-500">({log.reason})</span>}
                      {expanded && (
                        <pre className="mt-2 max-w-md overflow-x-auto rounded bg-slate-900 p-2 text-[11px] text-slate-100">
                          {JSON.stringify(
                            {
                              record_id: log.record_id,
                              actor_staff_id: log.actor_staff_id,
                              old_values: log.old_values,
                              new_values: log.new_values,
                            },
                            null,
                            2,
                          )}
                        </pre>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
