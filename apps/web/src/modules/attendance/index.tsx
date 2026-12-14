import { Clock } from 'lucide-react';
import { PERMISSION_KEYS } from '@nkps/shared';
import type { AppModule } from '../types';
import { ModulePlaceholderPage } from '../ModulePlaceholderPage';

export const attendanceModule: AppModule = {
  key: 'attendance',
  name: 'Staff Attendance',
  icon: <Clock className="h-4 w-4" />,
  permissions: [
    PERMISSION_KEYS.ATTENDANCE_OWN_READ,
    PERMISSION_KEYS.ATTENDANCE_OWN_CHECKIN,
    PERMISSION_KEYS.ATTENDANCE_BRANCH_READ,
    PERMISSION_KEYS.ATTENDANCE_BRANCH_MANAGE,
    PERMISSION_KEYS.ATTENDANCE_RULES_WRITE,
  ],
  menu: [
    {
      label: 'Staff Attendance',
      path: '/modules/attendance',
      requiredPermission: PERMISSION_KEYS.ATTENDANCE_OWN_READ,
    },
  ],
  routes: [
    {
      path: '/modules/attendance',
      element: (
        <ModulePlaceholderPage
          title="Staff Attendance"
          milestone="M3 & M4"
          description="Geofence automatic check-in (Android), manual GPS check-in (web), shift rules, and branch attendance reports will be added here without touching other modules."
        />
      ),
    },
  ],
};
