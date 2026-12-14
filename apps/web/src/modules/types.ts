import type { ReactNode } from 'react';
import type { RouteObject } from 'react-router-dom';
import type { ModuleKey } from '@nkps/shared';

export interface ModuleMenuItem {
  label: string;
  path: string;
  requiredPermission?: string;
}

export interface AppModule {
  key: ModuleKey;
  name: string;
  icon: ReactNode;
  permissions: readonly string[];
  menu: ModuleMenuItem[];
  routes: RouteObject[];
}
