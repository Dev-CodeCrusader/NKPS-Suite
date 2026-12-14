import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  ALL_BRANCHES_ID,
  formatRoleName,
  hasEffectivePermission,
  type BranchSummary,
  type EffectivePermissionContext,
  type UserPermissionGrant,
} from '@nkps/shared';
import { coreDb, isSupabaseConfigured, supabase } from './supabase';
import type { RoleRecord, StaffAssignment, StaffProfile } from './types';

interface AuthContextValue {
  session: Session | null;
  loading: boolean;
  error: string | null;
  staff: StaffProfile | null;
  assignments: StaffAssignment[];
  branches: BranchSummary[];
  activeBranchId: string;
  setActiveBranchId: (branchId: string) => void;
  activeBranch: BranchSummary | null;
  canChooseAllBranches: boolean;
  isSuperAdmin: boolean;
  isChairman: boolean;
  primaryRoleLabel: string;
  enabledModulesByBranch: Record<string, string[]>;
  isModuleEnabledForActiveBranch: (moduleKey: string) => boolean;
  can: (permissionKey: string, branchId?: string | null) => boolean;
  refreshProfile: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const ACTIVE_BRANCH_STORAGE_KEY = 'nkps.activeBranchId';

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [staff, setStaff] = useState<StaffProfile | null>(null);
  const [assignments, setAssignments] = useState<StaffAssignment[]>([]);
  const [branches, setBranches] = useState<BranchSummary[]>([]);
  const [permCtx, setPermCtx] = useState<EffectivePermissionContext>({
    isSuperAdmin: false,
    rolePermissionsByBranch: {},
    userGrants: [],
  });
  const [enabledModulesByBranch, setEnabledModulesByBranch] = useState<Record<string, string[]>>(
    {},
  );
  const [activeBranchId, setActiveBranchIdState] = useState<string>(
    () => localStorage.getItem(ACTIVE_BRANCH_STORAGE_KEY) ?? '',
  );

  const setActiveBranchId = useCallback((branchId: string) => {
    setActiveBranchIdState(branchId);
    localStorage.setItem(ACTIVE_BRANCH_STORAGE_KEY, branchId);
  }, []);

  const loadUserContext = useCallback(async (currentSession: Session | null) => {
    if (!currentSession || !supabase) {
      setStaff(null);
      setAssignments([]);
      setBranches([]);
      setPermCtx({ isSuperAdmin: false, rolePermissionsByBranch: {}, userGrants: [] });
      setEnabledModulesByBranch({});
      setError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const db = coreDb();

      // 1. Load staff record for signed-in user
      const { data: staffRow, error: staffErr } = await db
        .from('staff')
        .select('*')
        .eq('user_id', currentSession.user.id)
        .is('deleted_at', null)
        .maybeSingle();

      if (staffErr) throw new Error(staffErr.message);
      if (!staffRow || !staffRow.is_active) {
        throw new Error('No active staff profile is linked to this account.');
      }

      const typedStaff = staffRow as StaffProfile;
      setStaff(typedStaff);

      // 2. Load active assignments, accessible branches, role permissions, user grants, and branch modules
      const today = new Date().toISOString().slice(0, 10);

      const [assignRes, branchesRes, userPermsRes, branchModulesRes] = await Promise.all([
        db
          .from('staff_branch_assignments')
          .select(
            'id, staff_id, branch_id, role_id, designation, active_from, active_to, is_primary, role:roles(id, key, display_name, description), branch:branches(id, name, code, address, latitude, longitude, geofence_radius_m, timezone, is_active)',
          )
          .eq('staff_id', typedStaff.id)
          .is('deleted_at', null),
        db
          .from('branches')
          .select(
            'id, name, code, address, latitude, longitude, geofence_radius_m, timezone, is_active',
          )
          .is('deleted_at', null)
          .order('name'),
        db
          .from('user_permissions')
          .select('branch_id, granted, expires_at, permission:permissions(key)')
          .eq('staff_id', typedStaff.id)
          .is('deleted_at', null),
        db
          .from('branch_modules')
          .select('branch_id, enabled, module:modules(key)')
          .eq('enabled', true)
          .is('deleted_at', null),
      ]);

      if (assignRes.error) throw new Error(assignRes.error.message);
      if (branchesRes.error) throw new Error(branchesRes.error.message);
      if (userPermsRes.error) throw new Error(userPermsRes.error.message);
      if (branchModulesRes.error) throw new Error(branchModulesRes.error.message);

      const activeAssignments = ((assignRes.data ?? []) as unknown as StaffAssignment[]).filter(
        (a) => a.active_from <= today && (!a.active_to || a.active_to >= today),
      );
      setAssignments(activeAssignments);

      const accessibleBranches = (branchesRes.data ?? []) as BranchSummary[];
      setBranches(accessibleBranches);

      const roleIds = Array.from(new Set(activeAssignments.map((a) => a.role_id)));
      const rolePermMap: Record<string, string[]> = {};

      if (roleIds.length > 0) {
        const { data: rpRows, error: rpErr } = await db
          .from('role_permissions')
          .select('role_id, permission:permissions(key)')
          .in('role_id', roleIds)
          .is('deleted_at', null);

        if (rpErr) throw new Error(rpErr.message);

        for (const row of rpRows ?? []) {
          const permObj = Array.isArray(row.permission) ? row.permission[0] : row.permission;
          const permKey = (permObj as { key?: string } | null)?.key;
          if (!permKey) continue;
          const roleId = row.role_id as string;
          if (!rolePermMap[roleId]) rolePermMap[roleId] = [];
          rolePermMap[roleId].push(permKey);
        }
      }

      const rolePermissionsByBranch: Record<string, string[]> = {};
      for (const a of activeAssignments) {
        const keys = rolePermMap[a.role_id] ?? [];
        const existing = rolePermissionsByBranch[a.branch_id] ?? [];
        rolePermissionsByBranch[a.branch_id] = Array.from(new Set([...existing, ...keys]));
      }

      const isSuperAdmin = activeAssignments.some((a) => {
        const r = Array.isArray(a.role) ? (a.role[0] as RoleRecord | undefined) : a.role;
        return r?.key === 'super_admin';
      });

      const isChairman = activeAssignments.some((a) => {
        const r = Array.isArray(a.role) ? (a.role[0] as RoleRecord | undefined) : a.role;
        return r?.key === 'chairman';
      });

      const userGrants: UserPermissionGrant[] = (userPermsRes.data ?? []).flatMap((up) => {
        const permObj = Array.isArray(up.permission) ? up.permission[0] : up.permission;
        const permissionKey = (permObj as { key?: string } | null)?.key;
        if (!permissionKey) return [];
        return [
          {
            permissionKey,
            branchId: (up.branch_id as string | null) ?? null,
            granted: Boolean(up.granted),
            expiresAt: (up.expires_at as string | null) ?? null,
          },
        ];
      });

      setPermCtx({ isSuperAdmin, isChairman, rolePermissionsByBranch, userGrants });

      const modMap: Record<string, string[]> = {};
      for (const bm of branchModulesRes.data ?? []) {
        const modObj = Array.isArray(bm.module) ? bm.module[0] : bm.module;
        const modKey = (modObj as { key?: string } | null)?.key;
        if (!modKey) continue;
        const bId = bm.branch_id as string;
        if (!modMap[bId]) modMap[bId] = [];
        modMap[bId].push(modKey);
      }
      setEnabledModulesByBranch(modMap);

      // Reconcile active branch selection
      const allowAll = isSuperAdmin || isChairman;
      const stored = localStorage.getItem(ACTIVE_BRANCH_STORAGE_KEY) ?? '';
      const validIds = new Set(accessibleBranches.map((b) => b.id));
      if (stored === ALL_BRANCHES_ID && allowAll) {
        setActiveBranchIdState(ALL_BRANCHES_ID);
      } else if (validIds.has(stored)) {
        setActiveBranchIdState(stored);
      } else {
        const primary =
          activeAssignments.find((a) => a.is_primary)?.branch_id ??
          accessibleBranches[0]?.id ??
          '';
        setActiveBranchIdState(primary);
        if (primary) localStorage.setItem(ACTIVE_BRANCH_STORAGE_KEY, primary);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load profile.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) {
      setLoading(false);
      return;
    }

    let mounted = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return;
      setSession(data.session);
      void loadUserContext(data.session);
    });

    const { data: sub } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      void loadUserContext(nextSession);
    });

    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, [loadUserContext]);

  const refreshProfile = useCallback(async () => {
    await loadUserContext(session);
  }, [loadUserContext, session]);

  const signOut = useCallback(async () => {
    if (!supabase) return;
    await supabase.auth.signOut();
  }, []);

  const isSuperAdmin = permCtx.isSuperAdmin;

  const isChairman = useMemo(
    () =>
      assignments.some((a) => {
        const r = Array.isArray(a.role) ? (a.role[0] as RoleRecord | undefined) : a.role;
        return r?.key === 'chairman';
      }),
    [assignments],
  );

  const canChooseAllBranches = isSuperAdmin || isChairman;

  const activeBranch = useMemo(
    () => branches.find((b) => b.id === activeBranchId) ?? null,
    [branches, activeBranchId],
  );

  const primaryRoleLabel = useMemo(() => {
    if (isSuperAdmin) return formatRoleName('super_admin');
    const matching =
      assignments.find((a) => a.branch_id === activeBranchId) ??
      assignments.find((a) => a.is_primary) ??
      assignments[0];
    if (!matching) return 'Staff';
    const r = Array.isArray(matching.role)
      ? (matching.role[0] as RoleRecord | undefined)
      : matching.role;
    return formatRoleName(r?.key);
  }, [assignments, activeBranchId, isSuperAdmin]);

  const can = useCallback(
    (permissionKey: string, branchId?: string | null) => {
      const resolvedBranch =
        branchId !== undefined
          ? branchId
          : activeBranchId === ALL_BRANCHES_ID || !activeBranchId
            ? null
            : activeBranchId;
      return hasEffectivePermission(permCtx, permissionKey, resolvedBranch);
    },
    [permCtx, activeBranchId],
  );

  const isModuleEnabledForActiveBranch = useCallback(
    (moduleKey: string) => {
      if (activeBranchId === ALL_BRANCHES_ID || !activeBranchId) {
        return Object.values(enabledModulesByBranch).some((list) => list.includes(moduleKey));
      }
      return (enabledModulesByBranch[activeBranchId] ?? []).includes(moduleKey);
    },
    [activeBranchId, enabledModulesByBranch],
  );

  const value: AuthContextValue = {
    session,
    loading,
    error,
    staff,
    assignments,
    branches,
    activeBranchId,
    setActiveBranchId,
    activeBranch,
    canChooseAllBranches,
    isSuperAdmin,
    isChairman,
    primaryRoleLabel,
    enabledModulesByBranch,
    isModuleEnabledForActiveBranch,
    can,
    refreshProfile,
    signOut,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
