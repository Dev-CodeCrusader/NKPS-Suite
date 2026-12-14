export const MODULE_KEYS = [
  'attendance',
  'academics',
  'exams',
  'print',
  'messaging',
  'mail',
  'letters',
] as const;

export type ModuleKey = (typeof MODULE_KEYS)[number];

export const ALL_BRANCHES_ID = '__all__';

export interface BranchSummary {
  id: string;
  name: string;
  code: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  geofence_radius_m: number | null;
  timezone: string;
  is_active: boolean;
}
