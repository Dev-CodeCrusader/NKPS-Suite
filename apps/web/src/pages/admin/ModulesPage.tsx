import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PERMISSION_KEYS, type BranchSummary } from '@nkps/shared';
import { useAuth } from '../../lib/authContext';
import { coreDb } from '../../lib/supabase';
import type { BranchModuleRecord, ModuleRecord } from '../../lib/types';

export function ModulesPage() {
  const { can, refreshProfile } = useAuth();
  const qc = useQueryClient();
  const canWrite = can(PERMISSION_KEYS.CORE_MODULES_WRITE);

  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-modules'],
    queryFn: async () => {
      const db = coreDb();
      const [modRes, branchRes, bmRes] = await Promise.all([
        db.from('modules').select('*').is('deleted_at', null).order('sort_order'),
        db.from('branches').select('id, name, code').is('deleted_at', null).order('name'),
        db.from('branch_modules').select('*').is('deleted_at', null),
      ]);

      if (modRes.error) throw new Error(modRes.error.message);
      if (branchRes.error) throw new Error(branchRes.error.message);
      if (bmRes.error) throw new Error(bmRes.error.message);

      const bmMap = new Map<string, BranchModuleRecord>();
      for (const row of (bmRes.data ?? []) as BranchModuleRecord[]) {
        bmMap.set(`${row.branch_id}:${row.module_id}`, row);
      }

      return {
        modules: (modRes.data ?? []) as ModuleRecord[],
        branches: (branchRes.data ?? []) as BranchSummary[],
        bmMap,
      };
    },
  });

  const toggleMutation = useMutation({
    mutationFn: async (params: {
      branchId: string;
      moduleId: string;
      existing?: BranchModuleRecord;
      nextEnabled: boolean;
    }) => {
      const db = coreDb();
      if (params.existing) {
        const { error: err } = await db
          .from('branch_modules')
          .update({ enabled: params.nextEnabled })
          .eq('id', params.existing.id);
        if (err) throw new Error(err.message);
      } else {
        const { error: err } = await db.from('branch_modules').insert({
          branch_id: params.branchId,
          module_id: params.moduleId,
          enabled: params.nextEnabled,
        });
        if (err) throw new Error(err.message);
      }
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['admin-modules'] });
      await refreshProfile();
    },
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Module Toggles</h1>
        <p className="text-xs text-slate-500">
          Enable or disable modules per branch. Disabled modules disappear from the sidebar for that
          branch.
        </p>
      </div>

      {isLoading ? (
        <p className="text-sm text-slate-500">Loading modules…</p>
      ) : error ? (
        <p className="text-sm text-rose-600">Could not load module toggles.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <thead className="bg-slate-50 text-slate-700">
              <tr>
                <th className="px-4 py-3 text-left font-semibold">Module</th>
                {(data?.branches ?? []).map((b) => (
                  <th key={b.id} className="px-4 py-3 text-center font-semibold">
                    {b.code} ({b.name})
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(data?.modules ?? []).map((mod) => (
                <tr key={mod.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <p className="text-sm font-semibold text-slate-900">{mod.name}</p>
                    <p className="text-xs text-slate-500">{mod.description}</p>
                  </td>
                  {(data?.branches ?? []).map((branch) => {
                    const existing = data?.bmMap.get(`${branch.id}:${mod.id}`);
                    const enabled = existing ? existing.enabled : false;
                    return (
                      <td key={branch.id} className="px-4 py-3 text-center">
                        <button
                          type="button"
                          disabled={!canWrite || toggleMutation.isPending}
                          onClick={() =>
                            toggleMutation.mutate({
                              branchId: branch.id,
                              moduleId: mod.id,
                              existing,
                              nextEnabled: !enabled,
                            })
                          }
                          className={`rounded-full px-3 py-1 text-xs font-semibold transition disabled:opacity-50 ${
                            enabled
                              ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          {enabled ? 'Enabled' : 'Disabled'}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
