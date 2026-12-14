import { Link } from 'react-router-dom';
import { Building2, Shield, Users } from 'lucide-react';
import { ALL_BRANCHES_ID, PERMISSION_KEYS } from '@nkps/shared';
import { StorageUsageCard } from '../components/StorageUsageCard';
import { useAuth } from '../lib/authContext';
import { getVisibleModules } from '../modules/registry';

export function DashboardPage() {
  const {
    staff,
    branches,
    activeBranchId,
    activeBranch,
    primaryRoleLabel,
    isModuleEnabledForActiveBranch,
    can,
  } = useAuth();

  const visibleModules = getVisibleModules(isModuleEnabledForActiveBranch, can);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 sm:text-2xl">
            Welcome, {staff?.full_name}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Active scope:{' '}
            <span className="font-medium text-slate-900">
              {activeBranchId === ALL_BRANCHES_ID
                ? 'All branches'
                : (activeBranch?.name ?? 'No branch assigned')}
            </span>{' '}
            · Role: <span className="font-medium text-indigo-800">{primaryRoleLabel}</span>
          </p>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2.5">
            <div className="rounded-lg bg-slate-100 p-2 text-slate-700">
              <Building2 className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs text-slate-500">Accessible branches</p>
              <p className="text-lg font-bold text-slate-900">{branches.length}</p>
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-500">
            {branches.map((b) => b.code).join(' · ') || 'None'}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2.5">
            <div className="rounded-lg bg-slate-100 p-2 text-slate-700">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs text-slate-500">Enabled modules for you</p>
              <p className="text-lg font-bold text-slate-900">{visibleModules.length}</p>
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-500">
            Controlled by branch module toggles and your role permissions.
          </p>
        </div>

        {(can(PERMISSION_KEYS.CORE_STORAGE_READ) || can(PERMISSION_KEYS.CORE_FILES_READ)) && (
          <StorageUsageCard />
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">Your Modules</h2>
          {can(PERMISSION_KEYS.CORE_STAFF_READ) && (
            <Link
              to="/admin/staff"
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:underline"
            >
              <Users className="h-3.5 w-3.5" />
              Manage staff
            </Link>
          )}
        </div>

        {visibleModules.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">
            No modules are enabled for your current branch and permissions.
          </p>
        ) : (
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {visibleModules.map((mod) => (
              <Link
                key={mod.key}
                to={mod.menu[0]?.path ?? '/'}
                className="flex items-center gap-3 rounded-lg border border-slate-200 p-3.5 transition hover:border-indigo-300 hover:bg-indigo-50/30"
              >
                <div className="rounded-lg bg-indigo-50 p-2 text-indigo-700">{mod.icon}</div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-slate-900">{mod.name}</p>
                  <p className="text-xs text-slate-500">Ready for module rollout</p>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-900">Unicode Script Preview</h2>
        <p className="mt-1 text-xs text-slate-500">
          Noto Sans, Noto Sans Oriya, and Noto Sans Devanagari loaded for documents and question
          papers:
        </p>
        <div className="mt-3 grid gap-2 text-sm text-slate-800 sm:grid-cols-3">
          <div className="rounded-lg bg-slate-50 px-3 py-2">English: N K Public School</div>
          <div className="rounded-lg bg-slate-50 px-3 py-2">ଓଡ଼ିଆ: ଏନ୍ କେ ପବ୍ଲିକ୍ ସ୍କୁଲ୍</div>
          <div className="rounded-lg bg-slate-50 px-3 py-2">हिन्दी: एन के पब्लिक स्कूल</div>
        </div>
      </div>
    </div>
  );
}
