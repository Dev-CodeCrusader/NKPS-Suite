import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppShell } from './components/AppShell';
import { AuthProvider, useAuth } from './lib/authContext';
import { REGISTERED_MODULES } from './modules/registry';
import { ChangePasswordPage } from './pages/ChangePasswordPage';
import { DashboardPage } from './pages/DashboardPage';
import { LoginPage } from './pages/LoginPage';
import { AuditLogPage } from './pages/admin/AuditLogPage';
import { BranchesPage } from './pages/admin/BranchesPage';
import { ModulesPage } from './pages/admin/ModulesPage';
import { RolesPage } from './pages/admin/RolesPage';
import { SettingsPage } from './pages/admin/SettingsPage';
import { StaffPage } from './pages/admin/StaffPage';
import { StoragePage } from './pages/admin/StoragePage';
import { UserGrantsPage } from './pages/admin/UserGrantsPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
    },
  },
});

function AppRoutes() {
  const { session, loading, error, staff, signOut } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-600">
        Loading NKPS Suite…
      </div>
    );
  }

  if (!session) {
    return (
      <Routes>
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
  }

  if (error || !staff) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <div className="w-full max-w-md rounded-xl border border-rose-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-base font-bold text-slate-900">Account setup issue</h1>
          <p className="mt-2 text-xs text-rose-700">
            {error ?? 'Your staff profile could not be loaded.'}
          </p>
          <button
            type="button"
            onClick={() => void signOut()}
            className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white"
          >
            Sign out
          </button>
        </div>
      </div>
    );
  }

  if (staff.must_change_password) {
    return (
      <Routes>
        <Route path="*" element={<ChangePasswordPage forced />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<DashboardPage />} />
        <Route path="/change-password" element={<ChangePasswordPage />} />
        <Route path="/admin/branches" element={<BranchesPage />} />
        <Route path="/admin/staff" element={<StaffPage />} />
        <Route path="/admin/roles" element={<RolesPage />} />
        <Route path="/admin/grants" element={<UserGrantsPage />} />
        <Route path="/admin/modules" element={<ModulesPage />} />
        <Route path="/admin/settings" element={<SettingsPage />} />
        <Route path="/admin/audit" element={<AuditLogPage />} />
        <Route path="/admin/storage" element={<StoragePage />} />

        {REGISTERED_MODULES.flatMap((mod) =>
          mod.routes.map((r) => (
            <Route key={`${mod.key}-${r.path}`} path={r.path} element={r.element} />
          )),
        )}

        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}
