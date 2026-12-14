import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2, UserPlus } from 'lucide-react';
import {
  ALL_BRANCHES_ID,
  formatRoleName,
  PERMISSION_KEYS,
  type BranchSummary,
} from '@nkps/shared';
import { useAuth } from '../../lib/authContext';
import { coreDb, requireSupabase } from '../../lib/supabase';
import type { RoleRecord, StaffAssignment, StaffProfile } from '../../lib/types';

interface StaffWithAssignments extends StaffProfile {
  assignments: StaffAssignment[];
}

interface NewAssignmentRow {
  branchId: string;
  roleId: string;
  designation: string;
  isPrimary: boolean;
}

export function StaffPage() {
  const { activeBranchId, can, isSuperAdmin } = useAuth();
  const qc = useQueryClient();
  const canWrite = can(PERMISSION_KEYS.CORE_STAFF_WRITE);

  const [showCreate, setShowCreate] = useState(false);
  const [editingStaff, setEditingStaff] = useState<StaffWithAssignments | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Create form state
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [employeeCode, setEmployeeCode] = useState('');
  const [newAssignments, setNewAssignments] = useState<NewAssignmentRow[]>([]);

  // Add assignment to existing staff
  const [addAssignBranchId, setAddAssignBranchId] = useState('');
  const [addAssignRoleId, setAddAssignRoleId] = useState('');
  const [addAssignDesignation, setAddAssignDesignation] = useState('');

  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-staff', activeBranchId],
    queryFn: async () => {
      const db = coreDb();
      const [staffRes, assignRes, branchRes, roleRes] = await Promise.all([
        db.from('staff').select('*').is('deleted_at', null).order('full_name'),
        db
          .from('staff_branch_assignments')
          .select('*, branch:branches(id, name, code), role:roles(id, key, display_name)')
          .is('deleted_at', null),
        db.from('branches').select('id, name, code').is('deleted_at', null).order('name'),
        db.from('roles').select('id, key, display_name').is('deleted_at', null).order('key'),
      ]);

      if (staffRes.error) throw new Error(staffRes.error.message);
      if (assignRes.error) throw new Error(assignRes.error.message);
      if (branchRes.error) throw new Error(branchRes.error.message);
      if (roleRes.error) throw new Error(roleRes.error.message);

      const assignByStaff = new Map<string, StaffAssignment[]>();
      for (const a of (assignRes.data ?? []) as unknown as StaffAssignment[]) {
        const list = assignByStaff.get(a.staff_id) ?? [];
        list.push(a);
        assignByStaff.set(a.staff_id, list);
      }

      const staffList: StaffWithAssignments[] = (staffRes.data ?? []).map((s) => ({
        ...(s as StaffProfile),
        assignments: assignByStaff.get(s.id as string) ?? [],
      }));

      const filteredStaff =
        activeBranchId && activeBranchId !== ALL_BRANCHES_ID
          ? staffList.filter((s) => s.assignments.some((a) => a.branch_id === activeBranchId))
          : staffList;

      return {
        staffList: filteredStaff,
        branches: (branchRes.data ?? []) as BranchSummary[],
        roles: (roleRes.data ?? []) as RoleRecord[],
      };
    },
  });

  const visibleRoles = (data?.roles ?? []).filter(
    (r) => isSuperAdmin || r.key !== 'super_admin',
  );

  const openCreateForm = () => {
    setFormError(null);
    setFullName('');
    setEmail('');
    setPassword('');
    setPhone('');
    setEmployeeCode('');
    const defaultBranch =
      (activeBranchId && activeBranchId !== ALL_BRANCHES_ID
        ? activeBranchId
        : data?.branches[0]?.id) ?? '';
    const defaultRole =
      visibleRoles.find((r) => r.key === 'teacher')?.id ?? visibleRoles[0]?.id ?? '';
    setNewAssignments(
      defaultBranch && defaultRole
        ? [{ branchId: defaultBranch, roleId: defaultRole, designation: '', isPrimary: true }]
        : [],
    );
    setShowCreate(true);
  };

  const createMutation = useMutation({
    mutationFn: async () => {
      const client = requireSupabase();
      const { data: sessionData } = await client.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error('Please sign in again.');

      const { data: fnData, error: fnErr } = await client.functions.invoke('admin-create-user', {
        body: {
          fullName: fullName.trim(),
          email: email.trim().toLowerCase(),
          password,
          phone: phone.trim() || null,
          employeeCode: employeeCode.trim() || null,
          assignments: newAssignments.map((a, idx) => ({
            branchId: a.branchId,
            roleId: a.roleId,
            designation: a.designation.trim() || null,
            isPrimary: idx === 0,
          })),
        },
      });
      if (fnErr) throw new Error(fnErr.message);
      if (fnData && typeof fnData === 'object' && 'error' in fnData) {
        throw new Error(String((fnData as { error: string }).error));
      }
    },
    onSuccess: async () => {
      setShowCreate(false);
      setFormError(null);
      await qc.invalidateQueries({ queryKey: ['admin-staff'] });
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : 'Failed to create staff member.');
    },
  });

  const updateStaffMutation = useMutation({
    mutationFn: async (s: StaffWithAssignments) => {
      const { error: err } = await coreDb()
        .from('staff')
        .update({
          full_name: s.full_name.trim(),
          phone: s.phone?.trim() || null,
          employee_code: s.employee_code?.trim() || null,
          is_active: s.is_active,
        })
        .eq('id', s.id);
      if (err) throw new Error(err.message);
    },
    onSuccess: async () => {
      setEditingStaff(null);
      await qc.invalidateQueries({ queryKey: ['admin-staff'] });
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : 'Could not update staff.');
    },
  });

  const addAssignmentMutation = useMutation({
    mutationFn: async (staffId: string) => {
      const { error: err } = await coreDb().from('staff_branch_assignments').insert({
        staff_id: staffId,
        branch_id: addAssignBranchId,
        role_id: addAssignRoleId,
        designation: addAssignDesignation.trim() || null,
        is_primary: false,
      });
      if (err) throw new Error(err.message);
    },
    onSuccess: async () => {
      setAddAssignDesignation('');
      await qc.invalidateQueries({ queryKey: ['admin-staff'] });
      setEditingStaff(null);
    },
  });

  const removeAssignmentMutation = useMutation({
    mutationFn: async (assignmentId: string) => {
      const { error: err } = await coreDb()
        .from('staff_branch_assignments')
        .update({ deleted_at: new Date().toISOString() })
        .eq('id', assignmentId);
      if (err) throw new Error(err.message);
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['admin-staff'] });
      setEditingStaff(null);
    },
  });

  const handleCreateSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (newAssignments.length === 0) {
      setFormError('Add at least one branch assignment.');
      return;
    }
    createMutation.mutate();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Staff Directory</h1>
          <p className="text-xs text-slate-500">
            Create staff accounts, assign one or both branches, and manage roles.
          </p>
        </div>
        {canWrite && isSuperAdmin && (
          <button
            type="button"
            onClick={openCreateForm}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-800"
          >
            <UserPlus className="h-4 w-4" />
            Add staff
          </button>
        )}
      </div>

      {showCreate && (
        <form
          onSubmit={handleCreateSubmit}
          className="rounded-xl border border-indigo-200 bg-white p-5 shadow-sm"
        >
          <h2 className="text-sm font-semibold text-slate-900">Create staff account</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            The user will be prompted to set a new password on first login.
          </p>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700">Full name</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Temporary password
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Phone</label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Employee code</label>
              <input
                type="text"
                value={employeeCode}
                onChange={(e) => setEmployeeCode(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="mt-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">Branch assignments</span>
              <button
                type="button"
                onClick={() => {
                  const firstB = data?.branches[0]?.id ?? '';
                  const firstR = visibleRoles[0]?.id ?? '';
                  if (firstB && firstR) {
                    setNewAssignments([
                      ...newAssignments,
                      { branchId: firstB, roleId: firstR, designation: '', isPrimary: false },
                    ]);
                  }
                }}
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:underline"
              >
                <Plus className="h-3.5 w-3.5" />
                Add branch
              </button>
            </div>

            <div className="mt-2 space-y-2">
              {newAssignments.map((row, idx) => (
                <div
                  key={idx}
                  className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-4"
                >
                  <select
                    value={row.branchId}
                    onChange={(e) => {
                      const next = [...newAssignments];
                      next[idx] = { ...row, branchId: e.target.value };
                      setNewAssignments(next);
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    {(data?.branches ?? []).map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>

                  <select
                    value={row.roleId}
                    onChange={(e) => {
                      const next = [...newAssignments];
                      next[idx] = { ...row, roleId: e.target.value };
                      setNewAssignments(next);
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    {visibleRoles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {formatRoleName(r.key)}
                      </option>
                    ))}
                  </select>

                  <input
                    type="text"
                    placeholder="Designation (optional)"
                    value={row.designation}
                    onChange={(e) => {
                      const next = [...newAssignments];
                      next[idx] = { ...row, designation: e.target.value };
                      setNewAssignments(next);
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />

                  <div className="flex items-center justify-end">
                    {newAssignments.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setNewAssignments(newAssignments.filter((_, i) => i !== idx))
                        }
                        className="rounded p-1.5 text-rose-600 hover:bg-rose-50"
                        aria-label="Remove assignment"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {formError && <p className="mt-3 text-xs font-medium text-rose-600">{formError}</p>}

          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={createMutation.isPending}
              className="rounded-lg bg-indigo-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-800 disabled:opacity-50"
            >
              {createMutation.isPending ? 'Creating…' : 'Create staff account'}
            </button>
          </div>
        </form>
      )}

      {editingStaff && (
        <div className="rounded-xl border border-slate-300 bg-white p-5 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-900">
            Edit staff: {editingStaff.full_name}
          </h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <input
              type="text"
              value={editingStaff.full_name}
              onChange={(e) => setEditingStaff({ ...editingStaff, full_name: e.target.value })}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              placeholder="Phone"
              value={editingStaff.phone ?? ''}
              onChange={(e) => setEditingStaff({ ...editingStaff, phone: e.target.value })}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={editingStaff.is_active}
                onChange={(e) =>
                  setEditingStaff({ ...editingStaff, is_active: e.target.checked })
                }
              />
              Active account
            </label>
          </div>

          <div className="mt-4 border-t border-slate-100 pt-4">
            <p className="text-xs font-semibold text-slate-700">Current branch assignments</p>
            <div className="mt-2 space-y-2">
              {editingStaff.assignments.map((a) => {
                const roleObj = Array.isArray(a.role) ? a.role[0] : a.role;
                const branchObj = Array.isArray(a.branch) ? a.branch[0] : a.branch;
                return (
                  <div
                    key={a.id}
                    className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs"
                  >
                    <span>
                      <strong>{branchObj?.name ?? a.branch_id}</strong> ·{' '}
                      {formatRoleName(roleObj?.key)}
                      {a.designation ? ` (${a.designation})` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeAssignmentMutation.mutate(a.id)}
                      className="text-rose-600 hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                );
              })}
            </div>

            <div className="mt-3 grid gap-2 sm:grid-cols-4">
              <select
                value={addAssignBranchId || data?.branches[0]?.id || ''}
                onChange={(e) => setAddAssignBranchId(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              >
                {(data?.branches ?? []).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
              <select
                value={addAssignRoleId || visibleRoles[0]?.id || ''}
                onChange={(e) => setAddAssignRoleId(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              >
                {visibleRoles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {formatRoleName(r.key)}
                  </option>
                ))}
              </select>
              <input
                type="text"
                placeholder="Designation"
                value={addAssignDesignation}
                onChange={(e) => setAddAssignDesignation(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              />
              <button
                type="button"
                onClick={() => {
                  const bId = addAssignBranchId || data?.branches[0]?.id;
                  const rId = addAssignRoleId || visibleRoles[0]?.id;
                  if (bId && rId) {
                    setAddAssignBranchId(bId);
                    setAddAssignRoleId(rId);
                    addAssignmentMutation.mutate(editingStaff.id);
                  }
                }}
                className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-800"
              >
                Assign branch
              </button>
            </div>
          </div>

          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditingStaff(null)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => updateStaffMutation.mutate(editingStaff)}
              disabled={updateStaffMutation.isPending}
              className="rounded-lg bg-indigo-900 px-4 py-1.5 text-xs font-semibold text-white"
            >
              Save changes
            </button>
          </div>
        </div>
      )}

      {isLoading ? (
        <p className="text-sm text-slate-500">Loading staff…</p>
      ) : error ? (
        <p className="text-sm text-rose-600">Could not load staff directory.</p>
      ) : (data?.staffList ?? []).length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
          No staff members assigned to this branch yet.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Staff Member</th>
                <th className="px-4 py-3 font-semibold">Branch & Role Assignments</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                {canWrite && <th className="px-4 py-3 text-right font-semibold">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(data?.staffList ?? []).map((s) => (
                <tr key={s.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3">
                    <p className="font-semibold text-slate-900">{s.full_name}</p>
                    <p className="text-slate-500">{s.email}</p>
                    {s.phone && <p className="text-slate-400">{s.phone}</p>}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1.5">
                      {s.assignments.map((a) => {
                        const roleObj = Array.isArray(a.role) ? a.role[0] : a.role;
                        const branchObj = Array.isArray(a.branch) ? a.branch[0] : a.branch;
                        return (
                          <span
                            key={a.id}
                            className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-medium text-indigo-800"
                          >
                            {branchObj?.code ?? 'Branch'} · {formatRoleName(roleObj?.key)}
                          </span>
                        );
                      })}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        s.is_active
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {s.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  {canWrite && (
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setAddAssignBranchId(data?.branches[0]?.id ?? '');
                          setAddAssignRoleId(visibleRoles[0]?.id ?? '');
                          setEditingStaff(s);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Pencil className="h-3 w-3" />
                        Edit
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
