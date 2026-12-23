export const PERMISSION_KEYS = {
  // Core
  CORE_BRANCHES_READ: 'core.branches.read',
  CORE_BRANCHES_WRITE: 'core.branches.write',
  CORE_STAFF_READ: 'core.staff.read',
  CORE_STAFF_WRITE: 'core.staff.write',
  CORE_ROLES_READ: 'core.roles.read',
  CORE_ROLES_WRITE: 'core.roles.write',
  CORE_MODULES_READ: 'core.modules.read',
  CORE_MODULES_WRITE: 'core.modules.write',
  CORE_SETTINGS_READ: 'core.settings.read',
  CORE_SETTINGS_WRITE: 'core.settings.write',
  CORE_AUDIT_READ: 'core.audit.read',
  CORE_FILES_READ: 'core.files.read',
  CORE_FILES_WRITE: 'core.files.write',
  CORE_STORAGE_READ: 'core.storage.read',

  // Attendance
  ATTENDANCE_OWN_READ: 'attendance.own.read',
  ATTENDANCE_OWN_CHECKIN: 'attendance.own.checkin',
  ATTENDANCE_BRANCH_READ: 'attendance.branch.read',
  ATTENDANCE_BRANCH_MANAGE: 'attendance.branch.manage',
  ATTENDANCE_RULES_WRITE: 'attendance.rules.write',

  // Academics / Students
  STUDENTS_RECORD_READ: 'students.record.read',
  STUDENTS_RECORD_WRITE: 'students.record.write',
  STUDENTS_SENSITIVE_VIEW: 'students.sensitive.view',
  ACADEMICS_MASTER_WRITE: 'academics.master.write',

  // Exams / Question Papers / Results / Report Cards
  EXAMS_SCHEDULE_READ: 'exams.schedule.read',
  EXAMS_SCHEDULE_WRITE: 'exams.schedule.write',
  EXAMS_PAPER_UPLOAD: 'exams.paper.upload',
  EXAMS_PAPER_PROCESS: 'exams.paper.process',
  EXAMS_PAPER_APPROVE: 'exams.paper.approve',
  EXAMS_RESULTS_READ: 'exams.results.read',
  EXAMS_RESULTS_WRITE: 'exams.results.write',
  EXAMS_RESULTS_UNLOCK: 'exams.results.unlock',
  EXAMS_REPORTS_ISSUE: 'exams.reports.issue',

  // Print
  PRINT_JOB_CREATE: 'print.job.create',
  PRINT_JOB_READ: 'print.job.read',
  PRINT_MANAGE: 'print.manage',
  PRINT_COLOUR_USE: 'print.colour.use',

  // Messaging (WhatsApp)
  MESSAGING_TEMPLATE_READ: 'messaging.template.read',
  MESSAGING_SEND_SINGLE: 'messaging.send.single',
  MESSAGING_SEND_BULK: 'messaging.send.bulk',
  MESSAGING_MANAGE: 'messaging.manage',

  // Mail
  MAIL_INBOX_USE: 'mail.inbox.use',
  MAIL_SYSTEM_MANAGE: 'mail.system.manage',

  // Letters
  LETTERS_RECORD_READ: 'letters.record.read',
  LETTERS_RECORD_WRITE: 'letters.record.write',
  LETTERS_TEMPLATE_MANAGE: 'letters.template.manage',
} as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[keyof typeof PERMISSION_KEYS];

export interface UserPermissionGrant {
  permissionKey: string;
  branchId: string | null;
  granted: boolean;
  expiresAt: string | null;
}

export interface EffectivePermissionContext {
  isSuperAdmin: boolean;
  /** Chairmen apply their role permissions across all branches (read-focused). */
  isChairman?: boolean;
  rolePermissionsByBranch: Record<string, string[]>;
  userGrants: UserPermissionGrant[];
  now?: Date;
}

/**
 * Pure mirror of `core.has_permission(key, branch_id)` for UI gating.
 * Security enforcement always happens in Postgres RLS and RPCs.
 */
export function hasEffectivePermission(
  ctx: EffectivePermissionContext,
  permissionKey: string,
  branchId: string | null = null,
): boolean {
  if (ctx.isSuperAdmin) return true;

  const now = ctx.now ?? new Date();
  const activeGrants = ctx.userGrants.filter((grant) => {
    if (grant.permissionKey !== permissionKey) return false;
    if (grant.expiresAt && new Date(grant.expiresAt) <= now) return false;
    if (branchId !== null && grant.branchId !== null && grant.branchId !== branchId) {
      return false;
    }
    return true;
  });

  if (activeGrants.some((g) => !g.granted)) {
    return false;
  }
  if (activeGrants.some((g) => g.granted)) {
    return true;
  }

  // Chairmen see across all branches, so their role permissions are not
  // limited to the branch recorded on their assignment.
  if (ctx.isChairman) {
    return Object.values(ctx.rolePermissionsByBranch).some((keys) =>
      keys.includes(permissionKey),
    );
  }

  if (branchId !== null) {
    return (ctx.rolePermissionsByBranch[branchId] ?? []).includes(permissionKey);
  }

  return Object.values(ctx.rolePermissionsByBranch).some((keys) => keys.includes(permissionKey));
}
