import { Mail } from 'lucide-react';
import { PERMISSION_KEYS } from '@nkps/shared';
import type { AppModule } from '../types';
import { ModulePlaceholderPage } from '../ModulePlaceholderPage';

export const mailModule: AppModule = {
  key: 'mail',
  name: 'Email (Hostinger)',
  icon: <Mail className="h-4 w-4" />,
  permissions: [PERMISSION_KEYS.MAIL_INBOX_USE, PERMISSION_KEYS.MAIL_SYSTEM_MANAGE],
  menu: [
    {
      label: 'Email',
      path: '/modules/mail',
      requiredPermission: PERMISSION_KEYS.MAIL_INBOX_USE,
    },
  ],
  routes: [
    {
      path: '/modules/mail',
      element: (
        <ModulePlaceholderPage
          title="Email (Hostinger)"
          milestone="M12"
          description="Hostinger IMAP/SMTP mailbox client, folders, compose, and system notifications will be integrated in M12."
        />
      ),
    },
  ],
};
