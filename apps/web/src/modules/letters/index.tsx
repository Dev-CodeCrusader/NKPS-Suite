import { ScrollText } from 'lucide-react';
import { PERMISSION_KEYS } from '@nkps/shared';
import type { AppModule } from '../types';
import { ModulePlaceholderPage } from '../ModulePlaceholderPage';

export const lettersModule: AppModule = {
  key: 'letters',
  name: 'Letters & Circulars',
  icon: <ScrollText className="h-4 w-4" />,
  permissions: [
    PERMISSION_KEYS.LETTERS_RECORD_READ,
    PERMISSION_KEYS.LETTERS_RECORD_WRITE,
    PERMISSION_KEYS.LETTERS_TEMPLATE_MANAGE,
  ],
  menu: [
    {
      label: 'Letters',
      path: '/modules/letters',
      requiredPermission: PERMISSION_KEYS.LETTERS_RECORD_READ,
    },
  ],
  routes: [
    {
      path: '/modules/letters',
      element: (
        <ModulePlaceholderPage
          title="Letters & Circulars"
          milestone="M10"
          description="Branch letterheads, rich-text editor with English/Odia/Hindi fonts, automatic reference numbering, and print options will live here."
        />
      ),
    },
  ],
};
