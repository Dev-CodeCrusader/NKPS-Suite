import { GraduationCap } from 'lucide-react';
import { PERMISSION_KEYS } from '@nkps/shared';
import type { AppModule } from '../types';
import { ModulePlaceholderPage } from '../ModulePlaceholderPage';

export const academicsModule: AppModule = {
  key: 'academics',
  name: 'Students & Academics',
  icon: <GraduationCap className="h-4 w-4" />,
  permissions: [
    PERMISSION_KEYS.STUDENTS_RECORD_READ,
    PERMISSION_KEYS.STUDENTS_RECORD_WRITE,
    PERMISSION_KEYS.STUDENTS_SENSITIVE_VIEW,
    PERMISSION_KEYS.ACADEMICS_MASTER_WRITE,
  ],
  menu: [
    {
      label: 'Students & Academics',
      path: '/modules/academics',
      requiredPermission: PERMISSION_KEYS.STUDENTS_RECORD_READ,
    },
  ],
  routes: [
    {
      path: '/modules/academics',
      element: (
        <ModulePlaceholderPage
          title="Students & Academics"
          milestone="M5"
          description="Master data (academic years, classes, sections, subjects), student profiles, completion progress bar, sensitive data access, and Excel import will live in this isolated module."
        />
      ),
    },
  ],
};
