import { useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import {
  Building2,
  ChevronDown,
  FileSearch,
  HardDrive,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Puzzle,
  Settings,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { ALL_BRANCHES_ID, PERMISSION_KEYS } from '@nkps/shared';
import { useAuth } from '../lib/authContext';
import { getVisibleModules } from '../modules/registry';
import { NotificationBell } from './NotificationBell';
import { PwaUpdateBanner } from './PwaUpdateBanner';

export function AppShell() {
  const {
    staff,
    branches,
    activeBranchId,
    setActiveBranchId,
    canChooseAllBranches,
    primaryRoleLabel,
    isModuleEnabledForActiveBranch,
    can,
    signOut,
  } = useAuth();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  const visibleModules = getVisibleModules(isModuleEnabledForActiveBranch, can);

  const adminNav = [
    {
      label: 'Branches',
      path: '/admin/branches',
      icon: <Building2 className="h-4 w-4" />,
      visible: can(PERMISSION_KEYS.CORE_BRANCHES_READ) || can(PERMISSION_KEYS.CORE_BRANCHES_WRITE),
    },
    {
      label: 'Staff',
      path: '/admin/staff',
      icon: <Users className="h-4 w-4" />,
      visible: can(PERMISSION_KEYS.CORE_STAFF_READ) || can(PERMISSION_KEYS.CORE_STAFF_WRITE),
    },
    {
      label: 'Roles & Matrix',
      path: '/admin/roles',
      icon: <ShieldCheck className="h-4 w-4" />,
      visible: can(PERMISSION_KEYS.CORE_ROLES_READ) || can(PERMISSION_KEYS.CORE_ROLES_WRITE),
    },
    {
      label: 'Per-User Grants',
      path: '/admin/grants',
      icon: <KeyRound className="h-4 w-4" />,
      visible: can(PERMISSION_KEYS.CORE_ROLES_READ) || can(PERMISSION_KEYS.CORE_ROLES_WRITE),
    },
    {
      label: 'Modules',
      path: '/admin/modules',
      icon: <Puzzle className="h-4 w-4" />,
      visible: can(PERMISSION_KEYS.CORE_MODULES_READ) || can(PERMISSION_KEYS.CORE_MODULES_WRITE),
    },
    {
      label: 'Settings',
      path: '/admin/settings',
      icon: <Settings className="h-4 w-4" />,
      visible: can(PERMISSION_KEYS.CORE_SETTINGS_READ) || can(PERMISSION_KEYS.CORE_SETTINGS_WRITE),
    },
    {
      label: 'Audit Log',
      path: '/admin/audit',
      icon: <FileSearch className="h-4 w-4" />,
      visible: can(PERMISSION_KEYS.CORE_AUDIT_READ),
    },
    {
      label: 'Storage & Files',
      path: '/admin/storage',
      icon: <HardDrive className="h-4 w-4" />,
      visible:
        can(PERMISSION_KEYS.CORE_STORAGE_READ) ||
        can(PERMISSION_KEYS.CORE_FILES_READ) ||
        can(PERMISSION_KEYS.CORE_FILES_WRITE),
    },
  ].filter((item) => item.visible);

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
      isActive
        ? 'bg-indigo-50 text-indigo-800'
        : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
    }`;

  const sidebarContent = (
    <div className="flex h-full flex-col bg-white">
      <div className="flex h-16 items-center justify-between border-b border-slate-200 px-4">
        <Link
          to="/"
          onClick={() => setMobileMenuOpen(false)}
          className="flex items-center gap-2.5"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-900 text-xs font-bold text-white">
            NKPS
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-bold text-slate-900">N K Public School</p>
            <p className="truncate text-[11px] text-slate-500">All In One Suite</p>
          </div>
        </Link>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="Close navigation"
          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-4">
        <div className="space-y-1">
          <NavLink to="/" end className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
            <LayoutDashboard className="h-4 w-4" />
            <span>Dashboard</span>
          </NavLink>
        </div>

        {visibleModules.length > 0 && (
          <div>
            <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Modules
            </p>
            <div className="space-y-1">
              {visibleModules.map((mod) =>
                mod.menu
                  .filter((m) => !m.requiredPermission || can(m.requiredPermission))
                  .map((item) => (
                    <NavLink
                      key={item.path}
                      to={item.path}
                      className={navLinkClass}
                      onClick={() => setMobileMenuOpen(false)}
                    >
                      {mod.icon}
                      <span>{item.label}</span>
                    </NavLink>
                  )),
              )}
            </div>
          </div>
        )}

        {adminNav.length > 0 && (
          <div>
            <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Administration
            </p>
            <div className="space-y-1">
              {adminNav.map((item) => (
                <NavLink
                  key={item.path}
                  to={item.path}
                  className={navLinkClass}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </NavLink>
              ))}
            </div>
          </div>
        )}
      </nav>

      <div className="border-t border-slate-200 p-3 text-xs text-slate-500">
        <p className="font-medium text-slate-700">{staff?.full_name}</p>
        <p className="mt-0.5">{primaryRoleLabel}</p>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50">
      {/* Desktop sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white lg:block">
        {sidebarContent}
      </aside>

      {/* Mobile drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-50 w-72 max-w-[85vw] border-r border-slate-200 bg-white shadow-xl">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>

            {/* Branch switcher */}
            <label className="sr-only" htmlFor="branch-switcher">
              Active branch
            </label>
            <select
              id="branch-switcher"
              value={activeBranchId}
              onChange={(e) => setActiveBranchId(e.target.value)}
              className="max-w-[175px] truncate rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-indigo-600 focus:outline-none sm:max-w-xs sm:text-sm"
            >
              {canChooseAllBranches && <option value={ALL_BRANCHES_ID}>All branches</option>}
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1 sm:gap-2">
            <NotificationBell />

            <div className="relative">
              <button
                type="button"
                onClick={() => setUserMenuOpen((o) => !o)}
                className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-100"
              >
                <div className="flex h-8 w-8 items-center justify-center rounded-full bg-indigo-100 text-xs font-semibold text-indigo-800">
                  {staff?.full_name
                    ?.split(' ')
                    .map((p) => p[0])
                    .join('')
                    .slice(0, 2)
                    .toUpperCase() || 'NK'}
                </div>
                <div className="hidden sm:block">
                  <p className="max-w-[140px] truncate text-xs font-semibold text-slate-900">
                    {staff?.full_name}
                  </p>
                  <p className="text-[11px] text-slate-500">{primaryRoleLabel}</p>
                </div>
                <ChevronDown className="h-4 w-4 text-slate-500" />
              </button>

              {userMenuOpen && (
                <div className="absolute right-0 mt-2 w-56 rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
                  <div className="border-b border-slate-100 px-4 py-2.5">
                    <p className="truncate text-xs font-semibold text-slate-900">
                      {staff?.full_name}
                    </p>
                    <p className="truncate text-[11px] text-slate-500">{staff?.email}</p>
                    <span className="mt-1 inline-block rounded bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
                      {primaryRoleLabel}
                    </span>
                  </div>
                  <Link
                    to="/change-password"
                    onClick={() => setUserMenuOpen(false)}
                    className="flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    Change password
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      setUserMenuOpen(false);
                      void signOut();
                    }}
                    className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs font-medium text-rose-700 hover:bg-rose-50"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="flex-1 p-3 sm:p-6">
          <Outlet />
        </main>
      </div>

      <PwaUpdateBanner />
    </div>
  );
}
