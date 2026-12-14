import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatRoleName, PERMISSION_KEYS } from '@nkps/shared';
import { useAuth } from '../../lib/authContext';
import { coreDb } from '../../lib/supabase';
import type { PermissionRecord, RoleRecord } from '../../lib/types';

export function RolesPage() {
  const { can, refreshProfile } = useAuth();
  const qc = useQueryClient();
  const canWrite = can(PERMISSION_KEYS.CORE_ROLES_WRITE);

  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-roles-matrix'],
    queryFn: async () => {
      const db = coreDb();
      const [rolesRes, permsRes, rpRes] = await Promise.all([
        db.from('roles').select('*').is('deleted_at', null).order('display_name'),
        db
          .from('permissions')
          .select('*')
          .is('deleted_at', null)
          .order('module_key')
          .order('key'),
        db.from('role_permissions').select('id, role_id, permission_id').is('deleted_at', null),
      ]);

      if (rolesRes.error) throw new Error(rolesRes.error.message);
      if (permsRes.error) throw new Error(permsRes.error.message);
      if (rpRes.error) throw new Error(rpRes.error.message);

      const rpMap = new Map<string, string>();
      for (const row of rpRes.data ?? []) {
        rpMap.set(`${row.role_id}:${row.permission_id}`, row.id as string);
      }

      return {
        roles: (rolesRes.data ?? []) as RoleRecord[],
        permissions: (permsRes.data ?? []) as PermissionRecord[],
        rpMap,
      };
    },
  });

  const toggleMutation = useMutation({
    mutationFn: async (params: {
      roleId: string;
      permissionId: string;
      existingId?: string;
    }) => {
      const db = coreDb();
      if (params.existingId) {
        // Soft-delete so the audit trail and grant history stay intact.
        const { error: err } = await db
          .from('role_permissions')
          .update({ deleted_at: new Date().toISOString() })
          .eq('id', params.existingId);
        if (err) throw new Error(err.message);
      } else {
        const { error: err } = await db
          .from('role_permissions')
          .insert({ role_id: params.roleId, permission_id: params.permissionId });
        if (err) throw new Error(err.message);
      }
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['admin-roles-matrix'] });
      await refreshProfile();
    },
  });

  const grouped = new Map<string, PermissionRecord[]>();
  for (const p of data?.permissions ?? []) {
    const list = grouped.get(p.module_key) ?? [];
    list.push(p);
    grouped.set(p.module_key, list);
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Roles & Permissions Matrix</h1>
        <p className="text-xs text-slate-500">
          Super Admin is displayed as “IT Admin” across the system and always retains full access.
        </p>
      </div>

      {isLoading ? (
        <p className="text-sm text-slate-500">Loading matrix…</p>
      ) : error ? (
        <p className="text-sm text-rose-600">Could not load roles matrix.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <thead className="bg-slate-50 text-slate-700">
              <tr>
                <th className="sticky left-0 bg-slate-50 px-4 py-3 text-left font-semibold">
                  Permission
                </th>
                {(data?.roles ?? []).map((role) => (
                  <th key={role.id} className="px-3 py-3 text-center font-semibold">
                    {formatRoleName(role.key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {Array.from(grouped.entries()).map(([moduleKey, perms]) => (
                <>
                  <tr key={`group-${moduleKey}`} className="bg-slate-50/70">
                    <td
                      colSpan={(data?.roles.length ?? 0) + 1}
                      className="px-4 py-2 text-[11px] font-bold uppercase tracking-wider text-slate-500"
                    >
                      {moduleKey}
                    </td>
                  </tr>
                  {perms.map((perm) => (
                    <tr key={perm.id} className="hover:bg-slate-50">
                      <td className="sticky left-0 bg-white px-4 py-2.5">
                        <p className="font-mono text-[11px] font-medium text-slate-900">
                          {perm.key}
                        </p>
                        {perm.description && (
                          <p className="text-[11px] text-slate-500">{perm.description}</p>
                        )}
                      </td>
                      {(data?.roles ?? []).map((role) => {
                        const existingId = data?.rpMap.get(`${role.id}:${perm.id}`);
                        const checked = role.key === 'super_admin' || Boolean(existingId);
                        const disabled =
                          !canWrite || role.key === 'super_admin' || toggleMutation.isPending;

                        return (
                          <td key={role.id} className="px-3 py-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={disabled}
                              aria-label={`${perm.key} for ${formatRoleName(role.key)}`}
                              onChange={() =>
                                toggleMutation.mutate({
                                  roleId: role.id,
                                  permissionId: perm.id,
                                  existingId,
                                })
                              }
                              className="h-4 w-4 rounded border-slate-300 text-indigo-800 focus:ring-indigo-600 disabled:opacity-60"
                            />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
