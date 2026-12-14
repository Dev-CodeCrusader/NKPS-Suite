export const ROLE_KEYS = [
  'super_admin',
  'chairman',
  'principal',
  'teacher',
  'caretaker',
  'driver',
] as const;

export type RoleKey = (typeof ROLE_KEYS)[number];

export const ROLE_DISPLAY_NAMES: Record<RoleKey, string> = {
  super_admin: 'IT Admin',
  chairman: 'Chairman / CEO',
  principal: 'Principal',
  teacher: 'Teacher',
  caretaker: 'Caretaker',
  driver: 'Driver',
};

/**
 * Formats a role key for user-facing display.
 * Super Admin (`super_admin`) is always displayed as "IT Admin".
 */
export function formatRoleName(roleKey: string | null | undefined): string {
  if (!roleKey) return 'Staff';
  if (roleKey in ROLE_DISPLAY_NAMES) {
    return ROLE_DISPLAY_NAMES[roleKey as RoleKey];
  }
  return roleKey
    .split('_')
    .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : ''))
    .join(' ');
}

export function isGlobalBranchRole(roleKey: string | null | undefined): boolean {
  return roleKey === 'super_admin' || roleKey === 'chairman';
}
