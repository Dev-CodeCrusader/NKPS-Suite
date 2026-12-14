import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Save } from 'lucide-react';
import { ALL_BRANCHES_ID, PERMISSION_KEYS } from '@nkps/shared';
import { useAuth } from '../../lib/authContext';
import { coreDb } from '../../lib/supabase';
import type { SettingRecord } from '../../lib/types';

export function SettingsPage() {
  const { activeBranchId, branches, can } = useAuth();
  const qc = useQueryClient();
  const canWrite = can(PERMISSION_KEYS.CORE_SETTINGS_WRITE);

  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const [newKey, setNewKey] = useState('');
  const [newVal, setNewVal] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newScopeBranchId, setNewScopeBranchId] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const { data: settings, isLoading, error } = useQuery({
    queryKey: ['admin-settings', activeBranchId],
    queryFn: async () => {
      let query = coreDb().from('settings').select('*').is('deleted_at', null).order('key');
      if (activeBranchId && activeBranchId !== ALL_BRANCHES_ID) {
        query = query.or(`branch_id.is.null,branch_id.eq.${activeBranchId}`);
      }
      const { data: rows, error: err } = await query;
      if (err) throw new Error(err.message);
      return (rows ?? []) as SettingRecord[];
    },
  });

  const saveMutation = useMutation({
    mutationFn: async (params: { id: string; rawValue: string }) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(params.rawValue);
      } catch {
        parsed = params.rawValue;
      }
      const { error: err } = await coreDb()
        .from('settings')
        .update({ value: parsed })
        .eq('id', params.id);
      if (err) throw new Error(err.message);
    },
    onSuccess: async () => {
      setErrorMsg(null);
      await qc.invalidateQueries({ queryKey: ['admin-settings'] });
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update setting.');
    },
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(newVal);
      } catch {
        parsed = newVal;
      }
      const { error: err } = await coreDb().from('settings').insert({
        branch_id: newScopeBranchId || null,
        key: newKey.trim(),
        value: parsed,
        description: newDesc.trim() || null,
      });
      if (err) throw new Error(err.message);
    },
    onSuccess: async () => {
      setNewKey('');
      setNewVal('');
      setNewDesc('');
      setErrorMsg(null);
      await qc.invalidateQueries({ queryKey: ['admin-settings'] });
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Could not create setting.');
    },
  });

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    if (!newKey.trim()) return;
    createMutation.mutate();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Settings</h1>
        <p className="text-xs text-slate-500">
          All school thresholds, storage limits, and operational defaults live in the database—never
          hard-coded.
        </p>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {errorMsg}
        </div>
      )}

      {canWrite && (
        <form
          onSubmit={handleCreate}
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
        >
          <h2 className="text-sm font-semibold text-slate-900">Add setting</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <input
              type="text"
              required
              placeholder="key (e.g. grace_minutes)"
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono"
            />
            <input
              type="text"
              required
              placeholder='JSON value (e.g. 15 or "Asia/Kolkata")'
              value={newVal}
              onChange={(e) => setNewVal(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono"
            />
            <select
              value={newScopeBranchId}
              onChange={(e) => setNewScopeBranchId(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
            >
              <option value="">Global (all branches)</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Description"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
          </div>
          <div className="mt-3 flex justify-end">
            <button
              type="submit"
              disabled={createMutation.isPending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-900 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-800"
            >
              <Plus className="h-3.5 w-3.5" />
              Add setting
            </button>
          </div>
        </form>
      )}

      {isLoading ? (
        <p className="text-sm text-slate-500">Loading settings…</p>
      ) : error ? (
        <p className="text-sm text-rose-600">Could not load settings.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Key & Description</th>
                <th className="px-4 py-3 font-semibold">Scope</th>
                <th className="px-4 py-3 font-semibold">Value (JSON)</th>
                {canWrite && <th className="px-4 py-3 text-right font-semibold">Save</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(settings ?? []).map((s) => {
                const currentText = draftValues[s.id] ?? JSON.stringify(s.value);
                const branchName = s.branch_id
                  ? (branches.find((b) => b.id === s.branch_id)?.code ?? s.branch_id)
                  : 'Global';
                return (
                  <tr key={s.id}>
                    <td className="px-4 py-3">
                      <p className="font-mono font-semibold text-slate-900">{s.key}</p>
                      {s.description && <p className="text-slate-500">{s.description}</p>}
                    </td>
                    <td className="px-4 py-3">
                      <span className="rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                        {branchName}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <input
                        type="text"
                        disabled={!canWrite}
                        value={currentText}
                        onChange={(e) =>
                          setDraftValues((prev) => ({ ...prev, [s.id]: e.target.value }))
                        }
                        className="w-full min-w-[140px] rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-50"
                      />
                    </td>
                    {canWrite && (
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            saveMutation.mutate({ id: s.id, rawValue: currentText })
                          }
                          disabled={saveMutation.isPending}
                          className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 font-semibold text-indigo-800 hover:bg-indigo-100"
                        >
                          <Save className="h-3.5 w-3.5" />
                          Save
                        </button>
                      </td>
                    )}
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
