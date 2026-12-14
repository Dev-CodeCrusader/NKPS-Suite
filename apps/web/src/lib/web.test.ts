import { describe, expect, it } from 'vitest';
import { formatRoleName, PERMISSION_KEYS } from '@nkps/shared';
import { computeSha256Hex, uploadFile } from './fileService';
import { getVisibleModules } from '../modules/registry';

describe('web core helpers', () => {
  it('filters visible modules by branch enablement and user permissions', () => {
    const enabled = (key: string) => key === 'attendance' || key === 'print';
    const can = (perm: string) => perm === PERMISSION_KEYS.ATTENDANCE_OWN_READ;

    const visible = getVisibleModules(enabled, can);
    expect(visible.map((m) => m.key)).toEqual(['attendance']);
  });

  it('always renders super_admin as IT Admin', () => {
    expect(formatRoleName('super_admin')).toBe('IT Admin');
  });

  it('computes SHA-256 hex digest deterministically', async () => {
    const bytes = new TextEncoder().encode('NKPS Suite').buffer;
    const hash1 = await computeSha256Hex(bytes);
    const hash2 = await computeSha256Hex(bytes);
    expect(hash1).toHaveLength(64);
    expect(hash1).toBe(hash2);
  });

  it('rejects files exceeding maxUploadSizeMb before contacting Worker or Supabase', async () => {
    const bigBytes = new Uint8Array(6 * 1024 * 1024);
    const bigFile = new File([bigBytes], 'big.pdf', { type: 'application/pdf' });

    await expect(
      uploadFile(bigFile, {
        bucket: 'nkps-private',
        kind: 'document',
        branchId: null,
        maxUploadSizeMb: 5,
      }),
    ).rejects.toThrow(/5 MB upload limit/i);
  });
});
