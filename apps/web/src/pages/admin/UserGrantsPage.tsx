import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { PERMISSION_KEYS, type BranchSummary } from '@nkps/shared';
import { useAuth } from '../../lib/authContext';
import { coreDb } from '../../lib/supabase';
import type { PermissionRecord, StaffProfile } from '../../lib/types';

interface GrantRow {
  id: string;
  staff_id: string;
  permission_id: string;
  branch_id: string | null;
  granted: boolean;
  expires_at: string | null;
  reason: string | null;
  granted_at: string;
  staff?: { full_name: string; email: string } | Array<{ full_name: string; email: string }>;
  permission?: { key: string } | Array<{ key: string }>;
  branch?: { name: string; code: string } | Array<{ name: string; code: string }> | null;
}

export function UserGrantsPage() {
  const { staff: currentStaff, can, refreshProfile } = useAuth();
  const qc = useQueryClient();
  const canWrite = can(PERMISSION_KEYS.CORE_ROLES_WRITE);

  const [staffId, setStaffId] = useState('');
  const [permissionId, setPermissionId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [granted, setGranted] = useState(true);
  const [expiresAt, setExpiresAt] = useState('');
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-user-grants'],
    queryFn: async () => {
      const db = coreDb();
      const [grantsRes, staffRes, permsRes, branchesRes] = await Promise.all([
        db
          .from('user_permissions')
          .select(
            '*, staff:staff!user_permissions_staff_id_fkey(full_name, email), permission:permissions(key), branch:branches(name, code)',
          )
          .is('deleted_at', null)
          .order('granted_at', { ascending: false }),
        db.from('staff').select('id, full_name, email').is('deleted_at', null).order('full_name'),
        db.from('permissions').select('id, key, module_key').is('deleted_at', null).order('key'),
        db.from('branches').select('id, name, code').is('deleted_at', null).order('name'),
      ]);

      if (grantsRes.error) throw new Error(grantsRes.error.message);
      if (staffRes.error) throw new Error(staffRes.error.message);
      if (permsRes.error) throw new Error(permsRes.error.message);
      if (branchesRes.error) throw new Error(branchesRes.error.message);

      return {
        grants: (grantsRes.data ?? []) as unknown as GrantRow[],
        staffList: (staffRes.data ?? []) as StaffProfile[],
        permissions: (permsRes.data ?? []) as PermissionRecord[],
        branches: (branchesRes.data ?? []) as BranchSummary[],
      };
    },
  });

  const addMutation = useMutation({
    mutationFn: async () => {
      const resolvedStaff = staffId || data?.staffList[0]?.id;
      const resolvedPerm = permissionId || data?.permissions[0]?.id;
      if (!resolvedStaff || !resolvedPerm) {
        throw new Error('Select a staff member and a permission.');
      }
      const { error: err } = await coreDb().from('user_permissions').insert({
        staff_id: resolvedStaff,
        permission_id: resolvedPerm,
        branch_id: branchId || null,
        granted,
        granted_by: currentStaff?.id ?? null,
        expires_at: expiresAt ? new Date(expiresAt).toISOString() : null,
        reason: reason.trim() || null,
      });
      if (err) throw new Error(err.message);
    },
    onSuccess: async () => {
      setReason('');
      setExpiresAt('');
      setFormError(null);
      await qc.invalidateQueries({ queryKey: ['admin-user-grants'] });
      await refreshProfile();
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : 'Could not save grant.');
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error: err } = await coreDb()
        .from('user_permissions')
        .update({ deleted_at: new Date().toISOString() })
        .eq('id', id);
      if (err) throw new Error(err.message);
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['admin-user-grants'] });
      await refreshProfile();
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    addMutation.mutate();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Per-User Permission Grants</h1>
        <p className="text-xs text-slate-500">
          Grant special permissions (such as <code>students.sensitive.view</code> or{' '}
          <code>exams.paper.process</code>) to individual staff with optional branch scope and
          expiry.
        </p>
      </div>

      {canWrite && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
        >
          <h2 className="text-sm font-semibold text-slate-900">Add grant or override</h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">Staff member</label>
              <select
                value={staffId || data?.staffList[0]?.id || ''}
                onChange={(e) => setStaffId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              >
                {(data?.staffList ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.full_name} ({s.email})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">Permission</label>
              <select
                value={permissionId || data?.permissions[0]?.id || ''}
                onChange={(e) => setPermissionId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              >
                {(data?.permissions ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.key}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">Branch scope</label>
              <select
                value={branchId}
                onChange={(e) => setBranchId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              >
                <option value="">All assigned branches</option>
                {(data?.branches ?? []).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">Mode</label>
              <select
                value={granted ? 'grant' : 'deny'}
                onChange={(e) => setGranted(e.target.value === 'grant')}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              >
                <option value="grant">Grant permission</option>
                <option value="deny">Explicit deny</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Expires at (optional)
              </label>
              <input
                type="datetime-local"
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">Reason</label>
              <input
                type="text"
                placeholder="e.g. Assigned paper typist for Term 1"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
          </div>

          {formError && <p className="mt-3 text-xs font-medium text-rose-600">{formError}</p>}

          <div className="mt-4 flex justify-end">
            <button
              type="submit"
              disabled={addMutation.isPending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-900 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-800 disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
              Save grant
            </button>
          </div>
        </form>
      )}

      {isLoading ? (
        <p className="text-sm text-slate-500">Loading grants…</p>
      ) : error ? (
        <p className="text-sm text-rose-600">Could not load user permission grants.</p>
      ) : (data?.grants ?? []).length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
          No per-user permission overrides configured.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Staff</th>
                <th className="px-4 py-3 font-semibold">Permission</th>
                <th className="px-4 py-3 font-semibold">Scope</th>
                <th className="px-4 py-3 font-semibold">Expiry</th>
                <th className="px-4 py-3 font-semibold">Reason</th>
                {canWrite && <th className="px-4 py-3 text-right font-semibold">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(data?.grants ?? []).map((g) => {
                const s = Array.isArray(g.staff) ? g.staff[0] : g.staff;
                const p = Array.isArray(g.permission) ? g.permission[0] : g.permission;
                const b = Array.isArray(g.branch) ? g.branch[0] : g.branch;
                const expired = g.expires_at ? new Date(g.expires_at) <= new Date() : false;

                return (
                  <tr key={g.id}>
                    <td className="px-4 py-3">
                      <p className="font-semibold text-slate-900">{s?.full_name}</p>
                      <p className="text-slate-500">{s?.email}</p>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-block rounded px-2 py-0.5 font-mono text-[11px] font-medium ${
                          g.granted
                            ? 'bg-emerald-50 text-emerald-800'
                            : 'bg-rose-50 text-rose-800'
                        }`}
                      >
                        {g.granted ? 'GRANT' : 'DENY'} · {p?.key}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{b?.name ?? 'All assigned branches'}</td>
                    <td className="px-4 py-3 text-slate-600">
                      {g.expires_at
                        ? `${new Date(g.expires_at).toLocaleString('en-IN')}${expired ? ' (Expired)' : ''}`
                        : 'No expiry'}
                    </td>
                    <td className="px-4 py-3 text-slate-500">{g.reason ?? '—'}</td>
                    {canWrite && (
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => revokeMutation.mutate(g.id)}
                          className="inline-flex items-center gap-1 text-rose-600 hover:underline"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Remove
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
