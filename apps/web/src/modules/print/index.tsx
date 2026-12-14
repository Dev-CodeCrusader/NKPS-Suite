import { Printer } from 'lucide-react';
import { PERMISSION_KEYS } from '@nkps/shared';
import type { AppModule } from '../types';
import { ModulePlaceholderPage } from '../ModulePlaceholderPage';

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
      label: 'Print Service',
      path: '/modules/print',
      requiredPermission: PERMISSION_KEYS.PRINT_JOB_READ,
    },
  ],
  routes: [
    {
      path: '/modules/print',
      element: (
        <ModulePlaceholderPage
          title="Print Service"
          milestone="M2"
          description="Printer discovery, Local Agent status, standalone Upload & Print, and shared print queue will plug into this module."
        />
      ),
    },
  ],
};
