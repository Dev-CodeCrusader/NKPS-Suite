import { Printer } from 'lucide-react';
import { PERMISSION_KEYS } from '@nkps/shared';
import type { AppModule } from '../types';
import { AgentsPage } from './AgentsPage';
import { PrintersPage } from './PrintersPage';
import { PrintQueuePage } from './PrintQueuePage';
import { UploadAndPrintPage } from './UploadAndPrintPage';

export const printModule: AppModule = {
  key: 'print',
  name: 'Print Service',
  icon: <Printer className="h-4 w-4" />,
  permissions: [
    PERMISSION_KEYS.PRINT_JOB_CREATE,
    PERMISSION_KEYS.PRINT_JOB_READ,
    PERMISSION_KEYS.PRINT_MANAGE,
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
      element: <UploadAndPrintPage />,
    },
    {
      path: '/modules/print/queue',
      element: <PrintQueuePage />,
    },
    {
      path: '/modules/print/printers',
      element: <PrintersPage />,
    },
    {
      path: '/modules/print/agents',
      element: <AgentsPage />,
    },
  ],
};
