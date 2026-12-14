import type { BranchSummary, RoleKey } from '@nkps/shared';

export interface StaffProfile {
  id: string;
  user_id: string | null;
  full_name: string;
  email: string;
  phone: string | null;
  employee_code: string | null;
  must_change_password: boolean;
  is_active: boolean;
  created_at: string;
}

export interface RoleRecord {
  id: string;
  key: RoleKey | string;
  display_name: string;
  description: string | null;
}

export interface StaffAssignment {
  id: string;
  staff_id: string;
  branch_id: string;
  role_id: string;
  designation: string | null;
  active_from: string;
  active_to: string | null;
  is_primary: boolean;
  branch?: BranchSummary;
  role?: RoleRecord;
}

export interface PermissionRecord {
  id: string;
  key: string;
  module_key: string;
  description: string | null;
}

export interface ModuleRecord {
  id: string;
  key: string;
  name: string;
  description: string | null;
  icon: string | null;
  sort_order: number;
  is_core: boolean;
}

export interface BranchModuleRecord {
  id: string;
  branch_id: string;
  module_id: string;
  enabled: boolean;
}

export interface NotificationRecord {
  id: string;
  recipient_staff_id: string;
  branch_id: string | null;
  title: string;
  body: string;
  link: string | null;
  channel: string;
  read_at: string | null;
  created_at: string;
}

export interface AuditLogRecord {
  id: string;
  actor_user_id: string | null;
  actor_staff_id: string | null;
  branch_id: string | null;
  action: string;
  schema_name: string;
  table_name: string;
  record_id: string | null;
  old_values: Record<string, unknown> | null;
  new_values: Record<string, unknown> | null;
  reason: string | null;
  created_at: string;
}

export interface SettingRecord {
  id: string;
  branch_id: string | null;
  key: string;
  value: unknown;
  description: string | null;
  updated_at: string;
}

export interface StorageUsageRow {
  branch_id: string | null;
  module_key: string;
  file_kind: string;
  storage_tier: 'hot' | 'archive';
  file_count: number;
  total_size_bytes: number;
  total_original_size_bytes: number;
}
