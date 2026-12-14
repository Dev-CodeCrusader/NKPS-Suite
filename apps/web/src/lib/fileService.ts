import {
  STORAGE_DEFAULTS,
  type FileBucket,
  type FileUploadKind,
} from '@nkps/shared';
import { coreDb, getFileWorkerUrl, requireSupabase } from './supabase';

export interface UploadFileOptions {
  bucket: FileBucket;
  kind: FileUploadKind;
  moduleKey?: string;
  branchId: string | null;
  retentionRule?: string;
  maxUploadSizeMb?: number;
}

export interface UploadFileResult {
  fileId: string;
  thumbnailFileId?: string;
  reused: boolean;
  sizeBytes: number;
  originalSizeBytes: number;
  mime: string;
  sha256: string;
}

export async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read the selected image.'));
    };
    img.src = url;
  });
}

async function resizeImageToBlob(
  img: HTMLImageElement,
  maxSidePx: number,
  mimeType: 'image/webp' | 'image/jpeg',
  quality: number,
): Promise<Blob> {
  const longest = Math.max(img.naturalWidth, img.naturalHeight, 1);
  const scale = longest > maxSidePx ? maxSidePx / longest : 1;
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser canvas is unavailable for image compression.');
  }
  ctx.drawImage(img, 0, 0, width, height);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Image compression failed.'));
          return;
        }
        resolve(blob);
      },
      mimeType,
      quality,
    );
  });
}

export async function prepareFileForUpload(
  file: File,
  kind: FileUploadKind,
): Promise<{ mainBlob: Blob; mime: string; ext: string; thumbnailBlob?: Blob }> {
  const isImage = file.type.startsWith('image/');

  if (kind === 'photo' && isImage && typeof document !== 'undefined') {
    const img = await loadImageFromFile(file);
    const mainBlob = await resizeImageToBlob(
      img,
      STORAGE_DEFAULTS.PHOTO_MAX_SIDE_PX,
      'image/webp',
      0.85,
    );
    const thumbnailBlob = await resizeImageToBlob(
      img,
      STORAGE_DEFAULTS.PHOTO_THUMB_SIDE_PX,
      'image/webp',
      0.8,
    );
    return { mainBlob, mime: 'image/webp', ext: 'webp', thumbnailBlob };
  }

  if (kind === 'scan' && isImage && typeof document !== 'undefined') {
    const img = await loadImageFromFile(file);
    const mainBlob = await resizeImageToBlob(
      img,
      STORAGE_DEFAULTS.SCAN_MAX_SIDE_PX,
      'image/jpeg',
      0.82,
    );
    return { mainBlob, mime: 'image/jpeg', ext: 'jpg' };
  }

  const parts = file.name.split('.');
  const ext = parts.length > 1 ? parts[parts.length - 1]!.toLowerCase() : 'bin';
  return {
    mainBlob: file,
    mime: file.type || 'application/octet-stream',
    ext,
  };
}

async function getAccessToken(): Promise<string> {
  const { data, error } = await requireSupabase().auth.getSession();
  if (error || !data.session?.access_token) {
    throw new Error('Please sign in again.');
  }
  return data.session.access_token;
}

/**
 * Resolves the upload limit from the `max_upload_size_mb` setting so IT Admin
 * can change it without a redeploy. Falls back to the documented 5 MB default.
 */
async function resolveMaxUploadSizeMb(explicit?: number): Promise<number> {
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit > 0) {
    return explicit;
  }

  const { data } = await coreDb()
    .from('settings')
    .select('value')
    .eq('key', 'max_upload_size_mb')
    .is('branch_id', null)
    .is('deleted_at', null)
    .maybeSingle();

  const configured = Number(data?.value);
  return Number.isFinite(configured) && configured > 0
    ? configured
    : STORAGE_DEFAULTS.MAX_UPLOAD_SIZE_MB;
}

async function uploadSingleBlob(params: {
  blob: Blob;
  mime: string;
  ext: string;
  originalSizeBytes: number;
  originalFilename: string;
  bucket: FileBucket;
  kind: string;
  moduleKey: string;
  branchId: string | null;
  retentionRule: string;
  ownerId: string;
  token: string;
  workerUrl: string;
}): Promise<{ fileId: string; reused: boolean; sha256: string; sizeBytes: number }> {
  const buffer = await params.blob.arrayBuffer();
  const sha256 = await computeSha256Hex(buffer);

  // Deduplicate identical uploads within same bucket & branch
  const { data: existingId } = await coreDb().rpc('find_existing_file', {
    p_sha256: sha256,
    p_bucket: params.bucket,
    p_branch_id: params.branchId,
  });

  if (typeof existingId === 'string' && existingId.length > 0) {
    return {
      fileId: existingId,
      reused: true,
      sha256,
      sizeBytes: params.blob.size,
    };
  }

  const branchFolder = params.branchId ?? 'global';
  const r2Key = `${params.moduleKey}/${branchFolder}/${crypto.randomUUID()}.${params.ext}`;

  const { data: fileRow, error: insertErr } = await coreDb()
    .from('files')
    .insert({
      r2_key: r2Key,
      bucket: params.bucket,
      storage_tier: 'hot',
      size_bytes: params.blob.size,
      original_size_bytes: params.originalSizeBytes,
      sha256,
      mime: params.mime,
      original_filename: params.originalFilename,
      module_key: params.moduleKey,
      file_kind: params.kind,
      owner_id: params.ownerId,
      branch_id: params.branchId,
      retention_rule: params.retentionRule,
      upload_confirmed: false,
    })
    .select('id')
    .single();

  if (insertErr || !fileRow) {
    throw new Error(insertErr?.message ?? 'Could not create file record.');
  }

  const uploadUrlRes = await fetch(`${params.workerUrl}/upload-url`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fileId: fileRow.id }),
  });

  if (!uploadUrlRes.ok) {
    const errBody = (await uploadUrlRes.json().catch(() => null)) as { error?: string } | null;
    throw new Error(errBody?.error ?? 'Could not obtain upload link.');
  }

  const { url, headers } = (await uploadUrlRes.json()) as {
    url: string;
    headers: Record<string, string>;
  };

  const putRes = await fetch(url, {
    method: 'PUT',
    headers,
    body: params.blob,
  });
  if (!putRes.ok) {
    throw new Error('File upload to storage failed.');
  }

  const confirmRes = await fetch(`${params.workerUrl}/confirm-upload`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fileId: fileRow.id }),
  });

  if (!confirmRes.ok) {
    const errBody = (await confirmRes.json().catch(() => null)) as { error?: string } | null;
    throw new Error(errBody?.error ?? 'Could not verify uploaded file.');
  }

  return {
    fileId: fileRow.id as string,
    reused: false,
    sha256,
    sizeBytes: params.blob.size,
  };
}

export async function uploadFile(
  file: File,
  options: UploadFileOptions,
): Promise<UploadFileResult> {
  const maxMb = await resolveMaxUploadSizeMb(options.maxUploadSizeMb);
  const maxBytes = maxMb * 1024 * 1024;

  const prepared = await prepareFileForUpload(file, options.kind);

  if (prepared.mainBlob.size > maxBytes) {
    throw new Error(`File exceeds the ${maxMb} MB upload limit after compression.`);
  }

  const token = await getAccessToken();
  const workerUrl = getFileWorkerUrl();

  const { data: staffId, error: staffErr } = await coreDb().rpc('current_staff_id');
  if (staffErr || typeof staffId !== 'string') {
    throw new Error('Active staff profile is required to upload files.');
  }

  const moduleKey = options.moduleKey ?? 'core';
  const retentionRule = options.retentionRule ?? 'standard';

  const mainRes = await uploadSingleBlob({
    blob: prepared.mainBlob,
    mime: prepared.mime,
    ext: prepared.ext,
    originalSizeBytes: file.size,
    originalFilename: file.name,
    bucket: options.bucket,
    kind: options.kind,
    moduleKey,
    branchId: options.branchId,
    retentionRule,
    ownerId: staffId,
    token,
    workerUrl,
  });

  let thumbnailFileId: string | undefined;
  if (prepared.thumbnailBlob) {
    const thumbRes = await uploadSingleBlob({
      blob: prepared.thumbnailBlob,
      mime: 'image/webp',
      ext: 'webp',
      originalSizeBytes: file.size,
      originalFilename: `thumb_${file.name}`,
      bucket: options.bucket,
      kind: `${options.kind}_thumb`,
      moduleKey,
      branchId: options.branchId,
      retentionRule,
      ownerId: staffId,
      token,
      workerUrl,
    });
    thumbnailFileId = thumbRes.fileId;
  }

  return {
    fileId: mainRes.fileId,
    thumbnailFileId,
    reused: mainRes.reused,
    sizeBytes: mainRes.sizeBytes,
    originalSizeBytes: file.size,
    mime: prepared.mime,
    sha256: mainRes.sha256,
  };
}

export async function getDownloadUrl(fileId: string): Promise<{ url: string; expiresIn: number }> {
  const token = await getAccessToken();
  const workerUrl = getFileWorkerUrl();

  const res = await fetch(`${workerUrl}/download-url/${encodeURIComponent(fileId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = (await res.json().catch(() => null)) as
    | { url?: string; expiresIn?: number; error?: string }
    | null;

  if (!res.ok || !body?.url) {
    throw new Error(body?.error ?? 'You are not allowed to open this file.');
  }

  return { url: body.url, expiresIn: body.expiresIn ?? 90 };
}
