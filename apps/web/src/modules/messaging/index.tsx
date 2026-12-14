import { MessageSquare } from 'lucide-react';
import { PERMISSION_KEYS } from '@nkps/shared';
import type { AppModule } from '../types';
import { ModulePlaceholderPage } from '../ModulePlaceholderPage';

export const messagingModule: AppModule = {
  key: 'messaging',
  name: 'WhatsApp Notifications',
  icon: <MessageSquare className="h-4 w-4" />,
  permissions: [
    PERMISSION_KEYS.MESSAGING_TEMPLATE_READ,
    PERMISSION_KEYS.MESSAGING_SEND_SINGLE,
    PERMISSION_KEYS.MESSAGING_SEND_BULK,
    PERMISSION_KEYS.MESSAGING_MANAGE,
  ],
  menu: [
    {
      label: 'WhatsApp',
      path: '/modules/messaging',
      requiredPermission: PERMISSION_KEYS.MESSAGING_TEMPLATE_READ,
    },
  ],
  routes: [
    {
      path: '/modules/messaging',
      element: (
        <ModulePlaceholderPage
          title="WhatsApp Notifications"
          milestone="M11"
          description="Baileys QR pairing, opt-in contacts, templates, kill switch, runaway guard, and event-driven message queue will be added in M11."
        />
      ),
    },
  ],
};
