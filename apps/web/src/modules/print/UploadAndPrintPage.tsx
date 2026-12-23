import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FileText, Printer, Upload } from 'lucide-react';
import {
  ALL_BRANCHES_ID,
  PRINT_COLOUR_MODES,
  PRINT_DEFAULTS,
  PRINT_FIT_MODES,
  PRINT_ORIENTATIONS,
  PERMISSION_KEYS,
  countPdfPagesFromBytes,
  createPrintJob,
  formatBytes,
  validatePrintOptions,
  type PrintJobRecord,
  type PrintOptions,
  type PrinterCapabilities,
  type PrinterRecord,
} from '@nkps/shared';
import { useAuth } from '../../lib/authContext';
import { uploadFile } from '../../lib/fileService';
import { coreDb, requireSupabase } from '../../lib/supabase';

const ACCEPTED_FILES =
  '.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.odt,.ods,.odp,.rtf,.txt,.csv,image/*';

function printDb() {
  return requireSupabase().schema('print');
}

function defaultOptions(caps: PrinterCapabilities): PrintOptions {
  const paperSizes = caps.paperSizes.length > 0 ? caps.paperSizes : ['A4'];
  return {
    copies: 1,
    colourMode: 'monochrome',
    duplexMode: 'simplex',
    paperSize: paperSizes[0] ?? 'A4',
    orientation: 'auto',
    fit: 'fit',
    pageRange: '',
    pageCount: null,
  };
}

function isPdf(file: File | null | undefined): boolean {
  if (!file) return false;
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
}

export function UploadAndPrintPage() {
  const { activeBranchId, branches, can, staff } = useAuth();
  const qc = useQueryClient();

  const canCreate = can(PERMISSION_KEYS.PRINT_JOB_CREATE);
  const canColourDefault = can(PERMISSION_KEYS.PRINT_COLOUR_USE);

  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [pdfPageCount, setPdfPageCount] = useState<number | null>(null);
  const [selectedPrinterId, setSelectedPrinterId] = useState('');
  const [options, setOptions] = useState<PrintOptions>({
    ...PRINT_DEFAULTS,
    pageCount: null,
  });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [createdJob, setCreatedJob] = useState<PrintJobRecord | null>(null);
  const previewRef = useRef<string | null>(null);

  const { data: settings } = useQuery({
    queryKey: ['print-settings'],
    queryFn: async () => {
      const { data, error } = await coreDb()
        .from('settings')
        .select('key, value')
        .in('key', ['print_max_copies'])
        .is('branch_id', null)
        .is('deleted_at', null);
      if (error) throw new Error(error.message);
      const maxCopiesRaw = data?.find((row) => row.key === 'print_max_copies')?.value;
      const maxCopies = Number(maxCopiesRaw);
      return {
        maxCopies: Number.isInteger(maxCopies) && maxCopies >= 1 ? maxCopies : PRINT_DEFAULTS.maxCopies,
      };
    },
  });
  const maxCopies = settings?.maxCopies ?? PRINT_DEFAULTS.maxCopies;

  const { data: printers, isLoading: printersLoading, error: printersError } = useQuery({
    queryKey: ['print-printers', 'available', activeBranchId],
    queryFn: async () => {
      let query = printDb()
        .from('printers')
        .select('*')
        .is('deleted_at', null)
        .eq('is_active', true)
        .eq('is_present', true)
        .order('label');
      if (activeBranchId && activeBranchId !== ALL_BRANCHES_ID) {
        query = query.eq('branch_id', activeBranchId);
      }
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown as PrinterRecord[];
    },
    refetchInterval: 15_000,
  });

  const selectedPrinter = useMemo(
    () => (printers ?? []).find((p) => p.id === selectedPrinterId) ?? null,
    [printers, selectedPrinterId],
  );

  // Keep the selected printer valid when the printer list/branch changes.
  useEffect(() => {
    if (!printers) return;
    if (printers.length === 0) {
      if (selectedPrinterId) setSelectedPrinterId('');
      return;
    }
    if (!printers.some((p) => p.id === selectedPrinterId)) {
      setSelectedPrinterId(printers[0]!.id);
    }
  }, [printers, selectedPrinterId]);

  // Reset options to compatible defaults when the printer changes.
  useEffect(() => {
    if (!selectedPrinter) return;
    const caps = selectedPrinter.capabilities;
    setOptions((prev) => {
      const paperSizes = caps.paperSizes.length > 0 ? caps.paperSizes : ['A4'];
      const fallback = defaultOptions(caps);
      return {
        ...prev,
        paperSize: paperSizes.includes(prev.paperSize.toUpperCase())
          ? prev.paperSize.toUpperCase()
          : (paperSizes[0] ?? 'A4'),
        colourMode: caps.colour ? prev.colourMode : 'monochrome',
        duplexMode: caps.duplex ? prev.duplexMode : 'simplex',
        orientation: fallback.orientation,
      };
    });
  }, [selectedPrinter]);

  // Compute PDF page count and preview URL.
  useEffect(() => {
    if (previewRef.current) {
      URL.revokeObjectURL(previewRef.current);
      previewRef.current = null;
    }
    setPreviewUrl(null);
    setPdfPageCount(null);
    if (!file || !isPdf(file)) return;
    const url = URL.createObjectURL(file);
    previewRef.current = url;
    setPreviewUrl(url);
    let cancelled = false;
    void file
      .arrayBuffer()
      .then((buf) => {
        if (cancelled) return;
        setPdfPageCount(countPdfPagesFromBytes(new Uint8Array(buf)));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [file]);

  useEffect(
    () => () => {
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    },
    [],
  );

  const canUseColour = selectedPrinter
    ? can(PERMISSION_KEYS.PRINT_COLOUR_USE, selectedPrinter.branch_id)
    : canColourDefault;

  const validation = useMemo(
    () =>
      validatePrintOptions(options, {
        capabilities: selectedPrinter?.capabilities,
        canUseColour,
        maxCopies,
      }),
    [options, selectedPrinter, canUseColour, maxCopies],
  );

  const submitMutation = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Choose a file to print.');
      if (!selectedPrinter) throw new Error('Choose an active printer.');
      if (!validation.ok) throw new Error(validation.errors[0] ?? 'Check the print options.');
      if (!canCreate) throw new Error('You do not have permission to create print jobs.');

      const upload = await uploadFile(file, {
        bucket: 'nkps-private',
        kind: 'document',
        moduleKey: 'print',
        branchId: selectedPrinter.branch_id,
      });

      const job = await createPrintJob(requireSupabase(), {
        fileId: upload.fileId,
        printerId: selectedPrinter.id,
        options: {
          ...validation.options,
          pageCount: isPdf(file) ? (pdfPageCount ?? 1) : 1,
        },
        sourceModule: 'print',
        sourceId: null,
      });
      return job as unknown as PrintJobRecord;
    },
    onSuccess: async (job) => {
      setErrorMsg(null);
      setCreatedJob(job);
      setFile(null);
      await qc.invalidateQueries({ queryKey: ['print-jobs'] });
    },
    onError: (err) => {
      setCreatedJob(null);
      setErrorMsg(err instanceof Error ? err.message : 'Could not create the print job.');
    },
  });

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0] ?? null;
    setCreatedJob(null);
    setErrorMsg(null);
    if (selected && selected.size > 5 * 1024 * 1024) {
      setFile(null);
      setErrorMsg('File exceeds the 5 MB upload limit. Compress it or ask IT Admin to raise the limit.');
      return;
    }
    setFile(selected);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setCreatedJob(null);
    setErrorMsg(null);
    submitMutation.mutate();
  };

  if (!canCreate) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600 shadow-sm">
        You need the <code>print.job.create</code> permission to upload and print files.
      </div>
    );
  }

  const caps = selectedPrinter?.capabilities ?? {
    colour: false,
    duplex: false,
    paperSizes: ['A4'],
  };
  const paperSizes = caps.paperSizes.length > 0 ? caps.paperSizes : ['A4'];
  const estimatedPages = isPdf(file) ? (pdfPageCount ?? 1) : 1;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Upload & Print</h1>
          <p className="text-xs text-slate-500">
            Upload a PDF, Word, Excel, PowerPoint, image or text file and print it on a branch
            printer. Jobs continue even if you close the browser.
          </p>
        </div>
        <Link
          to="/modules/print/queue"
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          Open print queue
        </Link>
      </div>

      {createdJob && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4" />
            Job created — {createdJob.status === 'pending_approval' ? 'waiting for approval' : 'queued for the agent'}.
          </span>
          <Link to="/modules/print/queue" className="font-semibold underline">
            Track it in the Print Queue
          </Link>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {errorMsg}
        </div>
      )}

      {printersLoading ? (
        <p className="text-sm text-slate-500">Loading printers…</p>
      ) : printersError ? (
        <p className="text-sm text-rose-600">
          Could not load printers: {printersError instanceof Error ? printersError.message : 'error'}
        </p>
      ) : (printers ?? []).length === 0 ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
          No active printer is available in this branch yet. Ask IT Admin to open{' '}
          <strong>Print Service → Agents</strong>, sync printers from the branch computer, and
          enable the printer in <strong>Printers</strong>.
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="grid gap-6 lg:grid-cols-3">
          <div className="space-y-5 lg:col-span-2">
            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-sm font-semibold text-slate-900">1. Choose the file</h2>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-indigo-900 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-800">
                  <Upload className="h-4 w-4" />
                  {file ? 'Change file' : 'Choose file'}
                  <input
                    type="file"
                    accept={ACCEPTED_FILES}
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </label>
                {file && (
                  <div className="flex items-center gap-2 text-xs text-slate-700">
                    <FileText className="h-4 w-4 text-slate-400" />
                    <span className="font-medium">{file.name}</span>
                    <span className="text-slate-500">{formatBytes(file.size)}</span>
                    {isPdf(file) && pdfPageCount !== null && (
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-600">
                        {pdfPageCount} pages
                      </span>
                    )}
                  </div>
                )}
              </div>
              <p className="mt-2 text-[11px] text-slate-500">
                Upload limit 5 MB (adjustable in Settings). PDFs print directly; other formats are
                converted to PDF by the branch agent with LibreOffice.
              </p>

              {previewUrl && (
                <div className="mt-4 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                  <iframe
                    title="PDF preview"
                    src={`${previewUrl}#toolbar=1&navpanes=0`}
                    className="h-80 w-full bg-white"
                  />
                </div>
              )}
              {file && !isPdf(file) && (
                <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                  Preview is available for PDF files. This file will be converted to PDF on the
                  branch computer before printing.
                </p>
              )}
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-sm font-semibold text-slate-900">2. Printer & options</h2>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700" htmlFor="print-printer">
                    Printer
                  </label>
                  <select
                    id="print-printer"
                    value={selectedPrinterId}
                    onChange={(e) => setSelectedPrinterId(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {(printers ?? []).map((p) => {
                      const branch = branches.find((b) => b.id === p.branch_id);
                      return (
                        <option key={p.id} value={p.id}>
                          {p.label} · {branch?.code ?? 'Branch'} · {p.connection === 'network' ? 'Network' : 'USB'}
                          {p.capabilities.colour ? ' · Colour' : ' · Mono'}
                          {p.capabilities.duplex ? ' · Duplex' : ''}
                        </option>
                      );
                    })}
                  </select>
                  {selectedPrinter && (
                    <p className="mt-1 text-[11px] text-slate-500">
                      Windows printer: <code>{selectedPrinter.windows_name}</code> · status{' '}
                      {selectedPrinter.windows_status ?? 'Unknown'}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700" htmlFor="print-copies">
                    Copies
                  </label>
                  <input
                    id="print-copies"
                    type="number"
                    min={1}
                    max={maxCopies}
                    value={options.copies}
                    onChange={(e) =>
                      setOptions({ ...options, copies: Number.parseInt(e.target.value || '1', 10) })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <p className="mt-1 text-[11px] text-slate-500">Maximum {maxCopies} per job.</p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700" htmlFor="print-paper">
                    Paper size
                  </label>
                  <select
                    id="print-paper"
                    value={options.paperSize.toUpperCase()}
                    onChange={(e) => setOptions({ ...options, paperSize: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {paperSizes.map((size) => (
                      <option key={size} value={size.toUpperCase()}>
                        {size.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <span className="block text-xs font-medium text-slate-700">Colour</span>
                  <div className="mt-1 flex gap-2">
                    {PRINT_COLOUR_MODES.map((mode) => {
                      const disabled =
                        mode === 'colour' && (!caps.colour || !canUseColour);
                      return (
                        <label
                          key={mode}
                          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-2 text-xs ${
                            options.colourMode === mode
                              ? 'border-indigo-500 bg-indigo-50 font-semibold text-indigo-800'
                              : 'border-slate-300 text-slate-700'
                          } ${disabled ? 'cursor-not-allowed opacity-50' : ''}`}
                        >
                          <input
                            type="radio"
                            name="colourMode"
                            value={mode}
                            checked={options.colourMode === mode}
                            disabled={disabled}
                            onChange={() => setOptions({ ...options, colourMode: mode })}
                            className="hidden"
                          />
                          {mode === 'colour' ? 'Colour' : 'Monochrome'}
                        </label>
                      );
                    })}
                  </div>
                  {!caps.colour && (
                    <p className="mt-1 text-[11px] text-slate-500">This printer is monochrome.</p>
                  )}
                  {caps.colour && !canUseColour && (
                    <p className="mt-1 text-[11px] text-amber-700">
                      You do not have the <code>print.colour.use</code> permission.
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700" htmlFor="print-duplex">
                    Sides
                  </label>
                  <select
                    id="print-duplex"
                    value={options.duplexMode}
                    onChange={(e) =>
                      setOptions({ ...options, duplexMode: e.target.value as PrintOptions['duplexMode'] })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="simplex">Single-sided</option>
                    <option value="duplexlong" disabled={!caps.duplex}>
                      Double-sided (long edge)
                    </option>
                    <option value="duplexshort" disabled={!caps.duplex}>
                      Double-sided (short edge)
                    </option>
                  </select>
                  {!caps.duplex && (
                    <p className="mt-1 text-[11px] text-slate-500">Duplex is not enabled for this printer.</p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700" htmlFor="print-orientation">
                    Orientation
                  </label>
                  <select
                    id="print-orientation"
                    value={options.orientation}
                    onChange={(e) =>
                      setOptions({ ...options, orientation: e.target.value as PrintOptions['orientation'] })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {PRINT_ORIENTATIONS.map((o) => (
                      <option key={o} value={o}>
                        {o === 'auto' ? 'Auto (as in document)' : o === 'portrait' ? 'Portrait' : 'Landscape'}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700" htmlFor="print-fit">
                    Scaling
                  </label>
                  <select
                    id="print-fit"
                    value={options.fit}
                    onChange={(e) => setOptions({ ...options, fit: e.target.value as PrintOptions['fit'] })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {PRINT_FIT_MODES.map((f) => (
                      <option key={f} value={f}>
                        {f === 'fit' ? 'Fit to page' : f === 'shrink' ? 'Shrink oversized pages' : 'Actual size'}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700" htmlFor="print-range">
                    Page range (optional)
                  </label>
                  <input
                    id="print-range"
                    type="text"
                    placeholder="e.g. 1-3,5 (leave blank for all pages)"
                    value={options.pageRange}
                    onChange={(e) => setOptions({ ...options, pageRange: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  {!validation.ok && (
                    <ul className="mt-2 space-y-1 text-[11px] text-rose-700">
                      {validation.errors.map((msg) => (
                        <li key={msg}>{msg}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </section>
          </div>

          <aside className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-sm font-semibold text-slate-900">3. Review & submit</h2>
              <dl className="mt-3 space-y-2 text-xs">
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-500">File</dt>
                  <dd className="max-w-[60%] truncate text-right font-medium text-slate-800">
                    {file?.name ?? 'No file chosen'}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-500">Printer</dt>
                  <dd className="text-right font-medium text-slate-800">
                    {selectedPrinter?.label ?? '—'}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-500">Options</dt>
                  <dd className="text-right font-medium text-slate-800">
                    {options.copies}× · {options.colourMode === 'colour' ? 'Colour' : 'Mono'} ·{' '}
                    {options.duplexMode === 'simplex' ? 'Single-sided' : 'Double-sided'} ·{' '}
                    {options.paperSize}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-500">Estimated pages</dt>
                  <dd className="text-right font-medium text-slate-800">
                    {estimatedPages} {isPdf(file) ? '' : '(office/image; final count is set by agent)'}
                  </dd>
                </div>
              </dl>

              <button
                type="submit"
                disabled={submitMutation.isPending || !file || !selectedPrinter || !validation.ok}
                className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Printer className="h-4 w-4" />
                {submitMutation.isPending ? 'Uploading & queuing…' : 'Upload & Print'}
              </button>
              <p className="mt-2 text-[11px] text-slate-500">
                Signed in as {staff?.full_name ?? 'staff'}. Large jobs may need Principal approval
                based on branch settings.
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-[11px] text-slate-600">
              <p className="font-semibold text-slate-800">How it works</p>
              <ol className="mt-2 list-decimal space-y-1 pl-4">
                <li>The file is uploaded to private storage and a queued job is created.</li>
                <li>The branch computer&apos;s Local Agent picks it up, converts if needed, and prints.</li>
                <li>The Print Queue shows live status and any plain-language error for retry.</li>
              </ol>
            </div>
          </aside>
        </form>
      )}
    </div>
  );
}
