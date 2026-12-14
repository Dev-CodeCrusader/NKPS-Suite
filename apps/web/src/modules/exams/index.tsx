import { FileText } from 'lucide-react';
import { PERMISSION_KEYS } from '@nkps/shared';
import type { AppModule } from '../types';
import { ModulePlaceholderPage } from '../ModulePlaceholderPage';

export const examsModule: AppModule = {
  key: 'exams',
  name: 'Examinations & Results',
  icon: <FileText className="h-4 w-4" />,
  permissions: [
    PERMISSION_KEYS.EXAMS_SCHEDULE_READ,
    PERMISSION_KEYS.EXAMS_SCHEDULE_WRITE,
    PERMISSION_KEYS.EXAMS_PAPER_UPLOAD,
    PERMISSION_KEYS.EXAMS_PAPER_PROCESS,
    PERMISSION_KEYS.EXAMS_PAPER_APPROVE,
    PERMISSION_KEYS.EXAMS_RESULTS_READ,
    PERMISSION_KEYS.EXAMS_RESULTS_WRITE,
    PERMISSION_KEYS.EXAMS_REPORTS_ISSUE,
  ],
  menu: [
    {
      label: 'Examinations',
      path: '/modules/exams',
      requiredPermission: PERMISSION_KEYS.EXAMS_SCHEDULE_READ,
    },
  ],
  routes: [
    {
      path: '/modules/exams',
      element: (
        <ModulePlaceholderPage
          title="Examinations & Results"
          milestone="M6–M9"
          description="Exam schedules, Question Paper workflow (English, Odia, Hindi), Marks entry grid, and Performance Report Cards will be plugged in here."
        />
      ),
    },
  ],
};
