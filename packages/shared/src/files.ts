export const FILE_BUCKETS = ['nkps-private', 'nkps-sensitive'] as const;
export type FileBucket = (typeof FILE_BUCKETS)[number];

export const STORAGE_TIERS = ['hot', 'archive'] as const;
export type StorageTier = (typeof STORAGE_TIERS)[number];

export const FILE_UPLOAD_KINDS = ['photo', 'scan', 'document', 'paper', 'report', 'letter'] as const;
export type FileUploadKind = (typeof FILE_UPLOAD_KINDS)[number];

export const STORAGE_DEFAULTS = {
  MAX_UPLOAD_SIZE_MB: 5,
  SIGNED_URL_TTL_SECONDS: 90,
  MIN_SIGNED_URL_TTL_SECONDS: 60,
  MAX_SIGNED_URL_TTL_SECONDS: 120,
  R2_FREE_QUOTA_BYTES: 10 * 1024 * 1024 * 1024, // 10 GiB
  WARN_THRESHOLD_PCT: 70,
  CRITICAL_THRESHOLD_PCT: 85,
  PHOTO_MAX_SIDE_PX: 512,
  PHOTO_THUMB_SIDE_PX: 96,
  SCAN_MAX_SIDE_PX: 1800,
} as const;

export type StorageAlertLevel = 'ok' | 'warning' | 'critical';

export function getStorageAlertLevel(
  usedBytes: number,
  quotaBytes: number = STORAGE_DEFAULTS.R2_FREE_QUOTA_BYTES,
  warnPct: number = STORAGE_DEFAULTS.WARN_THRESHOLD_PCT,
  criticalPct: number = STORAGE_DEFAULTS.CRITICAL_THRESHOLD_PCT,
): { level: StorageAlertLevel; percent: number } {
  if (quotaBytes <= 0) return { level: 'critical', percent: 100 };
  const percent = Math.min(100, Math.round((usedBytes / quotaBytes) * 1000) / 10);
  if (percent >= criticalPct) return { level: 'critical', percent };
  if (percent >= warnPct) return { level: 'warning', percent };
  return { level: 'ok', percent };
}

export function clampSignedUrlTtl(seconds: number | null | undefined): number {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) {
    return STORAGE_DEFAULTS.SIGNED_URL_TTL_SECONDS;
  }
  return Math.min(
    STORAGE_DEFAULTS.MAX_SIGNED_URL_TTL_SECONDS,
    Math.max(STORAGE_DEFAULTS.MIN_SIGNED_URL_TTL_SECONDS, Math.round(seconds)),
  );
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}
