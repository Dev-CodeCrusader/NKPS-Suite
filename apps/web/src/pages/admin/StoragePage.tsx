import { useState, type ChangeEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Upload } from 'lucide-react';
import {
  ALL_BRANCHES_ID,
  FILE_BUCKETS,
  FILE_UPLOAD_KINDS,
  formatBytes,
  PERMISSION_KEYS,
  type FileBucket,
  type FileUploadKind,
} from '@nkps/shared';
import { StorageUsageCard } from '../../components/StorageUsageCard';
import { useAuth } from '../../lib/authContext';
import { getDownloadUrl, uploadFile } from '../../lib/fileService';
import { coreDb } from '../../lib/supabase';
import type { StorageUsageRow } from '../../lib/types';

interface FileRow {
  id: string;
  original_filename: string | null;
  bucket: string;
  file_kind: string;
  mime: string;
  size_bytes: number;
  original_size_bytes: number;
  storage_tier: string;
  branch_id: string | null;
  created_at: string;
}

export function StoragePage() {
  const { activeBranchId, branches, can } = useAuth();
  const qc = useQueryClient();

  const canWrite = can(PERMISSION_KEYS.CORE_FILES_WRITE);
  const canSensitive = can(PERMISSION_KEYS.STUDENTS_SENSITIVE_VIEW);
  const availableBuckets = FILE_BUCKETS.filter(
    (b) => b !== 'nkps-sensitive' || canSensitive,
  );

  const [bucket, setBucket] = useState<FileBucket>('nkps-private');
  const [kind, setKind] = useState<FileUploadKind>('photo');
  const [uploading, setUploading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['admin-storage-files', activeBranchId],
    queryFn: async () => {
      let usageQ = coreDb().from('storage_usage').select('*');
      let filesQ = coreDb()
        .from('files')
        .select('*')
        .eq('upload_confirmed', true)
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(50);

      if (activeBranchId && activeBranchId !== ALL_BRANCHES_ID) {
        usageQ = usageQ.eq('branch_id', activeBranchId);
        filesQ = filesQ.eq('branch_id', activeBranchId);
      }

      const [usageRes, filesRes] = await Promise.all([usageQ, filesQ]);
      if (usageRes.error) throw new Error(usageRes.error.message);
      if (filesRes.error) throw new Error(filesRes.error.message);

      return {
        usage: (usageRes.data ?? []) as StorageUsageRow[],
        files: (filesRes.data ?? []) as FileRow[],
      };
    },
  });

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const targetBranch =
      activeBranchId && activeBranchId !== ALL_BRANCHES_ID
        ? activeBranchId
        : (branches[0]?.id ?? null);

    setUploading(true);
    setStatusMsg(null);
    setErrorMsg(null);

    try {
      const res = await uploadFile(file, {
        bucket,
        kind,
        moduleKey: 'core',
        branchId: targetBranch,
      });
      setStatusMsg(
        res.reused
          ? `Identical file detected (SHA-256 deduplicated). Reused existing record ${res.fileId}.`
          : `Uploaded ${formatBytes(res.sizeBytes)} (from ${formatBytes(res.originalSizeBytes)} original).`,
      );
      await qc.invalidateQueries({ queryKey: ['admin-storage-files'] });
      await qc.invalidateQueries({ queryKey: ['storage-usage'] });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleDownload = async (fileId: string) => {
    setErrorMsg(null);
    try {
      const { url } = await getDownloadUrl(fileId);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Download denied.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Storage Usage & File Service</h1>
        <p className="text-xs text-slate-500">
          Private R2 buckets (<code>nkps-private</code> and <code>nkps-sensitive</code>) with
          client-side compression, SHA-256 deduplication, and 60–120 s signed links.
        </p>
      </div>

      <StorageUsageCard />

      {canWrite && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-900">
            Upload file (compression & dedup)
          </h2>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <select
              value={bucket}
              onChange={(e) => setBucket(e.target.value as FileBucket)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
            >
              {availableBuckets.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>

            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as FileUploadKind)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
            >
              {FILE_UPLOAD_KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>

            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-900 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-800">
              <Upload className="h-4 w-4" />
              <span>{uploading ? 'Uploading…' : 'Choose file'}</span>
              <input
                type="file"
                disabled={uploading}
                onChange={(e) => void handleFileChange(e)}
                className="hidden"
              />
            </label>
          </div>

          {statusMsg && (
            <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              {statusMsg}
            </p>
          )}
          {errorMsg && (
            <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {errorMsg}
            </p>
          )}
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-900">Usage breakdown</h2>
        </div>
        {isLoading ? (
          <p className="p-4 text-xs text-slate-500">Loading breakdown…</p>
        ) : (data?.usage ?? []).length === 0 ? (
          <p className="p-4 text-xs text-slate-500">No confirmed files stored yet.</p>
        ) : (
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Branch</th>
                <th className="px-4 py-2.5 font-semibold">Module</th>
                <th className="px-4 py-2.5 font-semibold">Kind</th>
                <th className="px-4 py-2.5 font-semibold">Tier</th>
                <th className="px-4 py-2.5 font-semibold">Files</th>
                <th className="px-4 py-2.5 font-semibold">Stored Size</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(data?.usage ?? []).map((row, idx) => (
                <tr key={idx}>
                  <td className="px-4 py-2.5">
                    {branches.find((b) => b.id === row.branch_id)?.code ?? 'Global'}
                  </td>
                  <td className="px-4 py-2.5">{row.module_key}</td>
                  <td className="px-4 py-2.5">{row.file_kind}</td>
                  <td className="px-4 py-2.5 uppercase">{row.storage_tier}</td>
                  <td className="px-4 py-2.5">{row.file_count}</td>
                  <td className="px-4 py-2.5">{formatBytes(row.total_size_bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-900">Recent files</h2>
        </div>
        {(data?.files ?? []).length === 0 ? (
          <p className="p-4 text-xs text-slate-500">No uploaded files yet.</p>
        ) : (
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Filename</th>
                <th className="px-4 py-2.5 font-semibold">Bucket</th>
                <th className="px-4 py-2.5 font-semibold">Type</th>
                <th className="px-4 py-2.5 font-semibold">Compressed / Original</th>
                <th className="px-4 py-2.5 text-right font-semibold">Download</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(data?.files ?? []).map((f) => (
                <tr key={f.id}>
                  <td className="px-4 py-2.5 font-medium text-slate-900">
                    {f.original_filename ?? f.id}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[11px]">{f.bucket}</td>
                  <td className="px-4 py-2.5">{f.mime}</td>
                  <td className="px-4 py-2.5">
                    {formatBytes(f.size_bytes)} / {formatBytes(f.original_size_bytes)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => void handleDownload(f.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-medium text-indigo-700 hover:bg-indigo-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Signed link
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
