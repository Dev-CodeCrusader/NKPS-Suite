import type { AppModule } from './types';
import { attendanceModule } from './attendance';
import { academicsModule } from './academics';
import { examsModule } from './exams';
import { printModule } from './print';
import { messagingModule } from './messaging';
import { mailModule } from './mail';
import { lettersModule } from './letters';

export const REGISTERED_MODULES: AppModule[] = [
  attendanceModule,
  academicsModule,
  examsModule,
  printModule,
  messagingModule,
  mailModule,
  lettersModule,
];

export function getVisibleModules(
  isModuleEnabled: (key: string) => boolean,
  can: (permissionKey: string) => boolean,
): AppModule[] {
  return REGISTERED_MODULES.filter((mod) => {
    if (!isModuleEnabled(mod.key)) return false;
    return mod.permissions.some((perm) => can(perm));
  });
}
