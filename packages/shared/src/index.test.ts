import { describe, expect, it } from 'vitest';
import {
  clampSignedUrlTtl,
  formatBytes,
  formatRoleName,
  getStorageAlertLevel,
  hasEffectivePermission,
  isGlobalBranchRole,
  PERMISSION_KEYS,
} from './index.js';

describe('@nkps/shared', () => {
  it('displays super_admin as IT Admin everywhere', () => {
    expect(formatRoleName('super_admin')).toBe('IT Admin');
    expect(formatRoleName('chairman')).toBe('Chairman / CEO');
    expect(formatRoleName('teacher')).toBe('Teacher');
    expect(isGlobalBranchRole('super_admin')).toBe(true);
    expect(isGlobalBranchRole('chairman')).toBe(true);
    expect(isGlobalBranchRole('teacher')).toBe(false);
  });

  it('evaluates role and per-user permission grants with expiry and branch scope', () => {
    const branchA = 'branch-a';
    const branchB = 'branch-b';

    expect(
      hasEffectivePermission(
        {
          isSuperAdmin: true,
          rolePermissionsByBranch: {},
          userGrants: [],
        },
        PERMISSION_KEYS.STUDENTS_SENSITIVE_VIEW,
        branchB,
      ),
    ).toBe(true);

    const teacherCtx = {
      isSuperAdmin: false,
      rolePermissionsByBranch: {
        [branchA]: [PERMISSION_KEYS.ATTENDANCE_OWN_READ],
      },
      userGrants: [
        {
          permissionKey: PERMISSION_KEYS.STUDENTS_SENSITIVE_VIEW,
          branchId: branchA,
          granted: true,
          expiresAt: '2030-01-01T00:00:00Z',
        },
        {
          permissionKey: PERMISSION_KEYS.EXAMS_PAPER_PROCESS,
          branchId: branchB,
          granted: true,
          expiresAt: '2020-01-01T00:00:00Z', // expired
        },
      ],
      now: new Date('2026-12-15T00:00:00Z'),
    };

    expect(hasEffectivePermission(teacherCtx, PERMISSION_KEYS.ATTENDANCE_OWN_READ, branchA)).toBe(
      true,
    );
    expect(hasEffectivePermission(teacherCtx, PERMISSION_KEYS.ATTENDANCE_OWN_READ, branchB)).toBe(
      false,
    );
    expect(
      hasEffectivePermission(teacherCtx, PERMISSION_KEYS.STUDENTS_SENSITIVE_VIEW, branchA),
    ).toBe(true);
    expect(
      hasEffectivePermission(teacherCtx, PERMISSION_KEYS.STUDENTS_SENSITIVE_VIEW, branchB),
    ).toBe(false);
    expect(hasEffectivePermission(teacherCtx, PERMISSION_KEYS.EXAMS_PAPER_PROCESS, branchB)).toBe(
      false,
    );
  });

  it('lets a chairman use read permissions across all branches', () => {
    const chairmanCtx = {
      isSuperAdmin: false,
      isChairman: true,
      rolePermissionsByBranch: {
        'branch-a': [PERMISSION_KEYS.ATTENDANCE_BRANCH_READ, PERMISSION_KEYS.CORE_STAFF_READ],
      },
      userGrants: [],
    };

    expect(
      hasEffectivePermission(chairmanCtx, PERMISSION_KEYS.ATTENDANCE_BRANCH_READ, 'branch-b'),
    ).toBe(true);
    expect(
      hasEffectivePermission(chairmanCtx, PERMISSION_KEYS.CORE_STAFF_WRITE, 'branch-b'),
    ).toBe(false);
  });

  it('computes storage alerts and signed URL TTL bounds', () => {
    expect(getStorageAlertLevel(100, 1000).level).toBe('ok');
    expect(getStorageAlertLevel(700, 1000).level).toBe('warning');
    expect(getStorageAlertLevel(850, 1000).level).toBe('critical');
    expect(clampSignedUrlTtl(15)).toBe(60);
    expect(clampSignedUrlTtl(90)).toBe(90);
    expect(clampSignedUrlTtl(600)).toBe(120);
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
  });
});
