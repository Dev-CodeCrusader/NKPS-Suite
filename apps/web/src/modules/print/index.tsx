import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Printer } from 'lucide-react';
import { PERMISSION_KEYS } from '@nkps/shared';
import { useAuth } from '../../lib/authContext';
import type { AppModule } from '../types';
import { AgentsPage } from './AgentsPage';
import { PrintersPage } from './PrintersPage';
import { PrintQueuePage } from './PrintQueuePage';
import { UploadAndPrintPage } from './UploadAndPrintPage';

function PrintPermissionGuard({
  permission,
  title,
  children,
}: {
  permission: string;
  title: string;
  children: ReactNode;
}) {
  const { can } = useAuth();
  if (!can(permission)) {
    return (
      <div className="mx-auto max-w-2xl rounded-xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900 shadow-sm">
        <h1 className="text-base font-bold">You cannot open {title}</h1>
        <p className="mt-2 text-xs leading-relaxed">
          Your role does not include the <code>{permission}</code> permission for the active
          branch. Ask IT Admin if you need access.
        </p>
        <Link
          to="/"
          className="mt-4 inline-flex rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
        >
          Back to Dashboard
        </Link>
      </div>
    );
  }
  return <>{children}</>;
}

export const printModule: AppModule = {
  key: 'print',
  name: 'Print Service',
  icon: <Printer className="h-4 w-4" />,
  permissions: [
    PERMISSION_KEYS.PRINT_JOB_CREATE,
    PERMISSION_KEYS.PRINT_JOB_READ,
    PERMISSION_KEYS.PRINT_MANAGE,
    PERMISSION_KEYS.PRINT_COLOUR_USE,
  ],
  menu: [
    {
      label: 'Upload & Print',
      path: '/modules/print',
      requiredPermission: PERMISSION_KEYS.PRINT_JOB_CREATE,
    },
    {
      label: 'Print Queue',
      path: '/modules/print/queue',
      requiredPermission: PERMISSION_KEYS.PRINT_JOB_READ,
    },
    {
      label: 'Printers',
      path: '/modules/print/printers',
      requiredPermission: PERMISSION_KEYS.PRINT_MANAGE,
    },
    {
      label: 'Local Agents',
      path: '/modules/print/agents',
      requiredPermission: PERMISSION_KEYS.PRINT_MANAGE,
    },
  ],
  routes: [
    {
      path: '/modules/print',
      element: (
        <PrintPermissionGuard
          permission={PERMISSION_KEYS.PRINT_JOB_CREATE}
          title="Upload & Print"
        >
          <UploadAndPrintPage />
        </PrintPermissionGuard>
      ),
    },
    {
      path: '/modules/print/queue',
      element: (
        <PrintPermissionGuard permission={PERMISSION_KEYS.PRINT_JOB_READ} title="Print Queue">
          <PrintQueuePage />
        </PrintPermissionGuard>
      ),
    },
    {
      path: '/modules/print/printers',
      element: (
        <PrintPermissionGuard permission={PERMISSION_KEYS.PRINT_MANAGE} title="Printers">
          <PrintersPage />
        </PrintPermissionGuard>
      ),
    },
    {
      path: '/modules/print/agents',
      element: (
        <PrintPermissionGuard permission={PERMISSION_KEYS.PRINT_MANAGE} title="Local Agents">
          <AgentsPage />
        </PrintPermissionGuard>
      ),
    },
  ],
};
