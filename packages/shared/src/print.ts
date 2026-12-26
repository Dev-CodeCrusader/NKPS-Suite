import { PDFDocument } from 'pdf-lib';

/**
 * Print service shared types and pure rules.
 *
 * The SQL RPC `print.create_print_job` is the source of truth for permissions,
 * capabilities and limits. These helpers mirror the same rules so the web UI
 * and Android client can give fast, consistent feedback before calling the RPC.
 */

export const PRINT_JOB_STATUSES = [
  'pending_approval',
  'queued',
  'claimed',
  'printing',
  'completed',
  'failed',
  'cancelled',
  'rejected',
] as const;
export type PrintJobStatus = (typeof PRINT_JOB_STATUSES)[number];

export const PRINT_COLOUR_MODES = ['monochrome', 'colour'] as const;
export type PrintColourMode = (typeof PRINT_COLOUR_MODES)[number];

export const PRINT_DUPLEX_MODES = ['simplex', 'duplexlong', 'duplexshort'] as const;
export type PrintDuplexMode = (typeof PRINT_DUPLEX_MODES)[number];

export const PRINT_ORIENTATIONS = ['auto', 'portrait', 'landscape'] as const;
export type PrintOrientation = (typeof PRINT_ORIENTATIONS)[number];

export const PRINT_FIT_MODES = ['fit', 'shrink', 'noscale'] as const;
export type PrintFitMode = (typeof PRINT_FIT_MODES)[number];

export const PRINT_PAPER_SIZES = ['A4', 'A3', 'A5', 'Letter', 'Legal', 'B5'] as const;
export type PrintPaperSize = (typeof PRINT_PAPER_SIZES)[number] | string;

export const PRINT_DEFAULTS = {
  copies: 1,
  colourMode: 'monochrome' as PrintColourMode,
  duplexMode: 'simplex' as PrintDuplexMode,
  paperSize: 'A4',
  orientation: 'auto' as PrintOrientation,
  fit: 'fit' as PrintFitMode,
  pageRange: '',
  maxCopies: 20,
} as const;

export interface PrintOptions {
  copies: number;
  colourMode: PrintColourMode;
  duplexMode: PrintDuplexMode;
  paperSize: PrintPaperSize;
  orientation: PrintOrientation;
  fit: PrintFitMode;
  pageRange: string;
  /** Estimated page count from the originating app, when it can be known. */
  pageCount?: number | null;
}

export interface PrinterCapabilities {
  colour: boolean;
  duplex: boolean;
  paperSizes: string[];
}

export const DEFAULT_PRINTER_CAPABILITIES: PrinterCapabilities = {
  colour: false,
  duplex: false,
  paperSizes: ['A4'],
};

export interface PrinterRecord {
  id: string;
  branch_id: string;
  agent_id: string | null;
  windows_name: string;
  label: string;
  connection: 'usb' | 'network';
  capabilities: PrinterCapabilities;
  windows_status: string | null;
  last_seen_at: string | null;
  is_present: boolean;
  is_default: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface PrintJobRecord {
  id: string;
  branch_id: string;
  agent_job_id: string | null;
  file_id: string;
  printer_id: string;
  requested_by: string;
  requested_by_name: string | null;
  file_name: string;
  file_mime: string | null;
  copies: number;
  colour_mode: PrintColourMode;
  duplex_mode: PrintDuplexMode;
  paper_size: string;
  orientation: PrintOrientation;
  page_range: string | null;
  page_count: number | null;
  options: Record<string, unknown>;
  status: PrintJobStatus;
  needs_approval: boolean;
  approved_by: string | null;
  approved_at: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
  cancelled_at: string | null;
  source_module: string;
  source_id: string | null;
  created_at: string;
  updated_at: string;
}

export const AGENT_JOB_STATUSES = [
  'queued',
  'claimed',
  'running',
  'done',
  'failed',
  'cancelled',
] as const;
export type AgentJobStatus = (typeof AGENT_JOB_STATUSES)[number];

export const AGENT_KINDS = ['print', 'whatsapp'] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

export interface AgentRecord {
  id: string;
  branch_id: string;
  name: string;
  kind: AgentKind;
  hostname: string | null;
  version: string | null;
  capabilities: Record<string, unknown>;
  free_disk_bytes: number | null;
  last_heartbeat_at: string | null;
  registered_at: string | null;
  revoked_at: string | null;
  is_active: boolean;
  created_at: string;
}

export interface AgentJobRecord {
  id: string;
  branch_id: string;
  agent_id: string | null;
  type: string;
  payload: Record<string, unknown>;
  status: AgentJobStatus;
  attempts: number;
  max_attempts: number;
  result: Record<string, unknown> | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface PrintValidationContext {
  capabilities?: Partial<PrinterCapabilities> | null;
  canUseColour?: boolean;
  maxCopies?: number;
}

export interface PrintValidationResult {
  ok: boolean;
  errors: string[];
  options: PrintOptions;
}

export const PRINT_MAX_PAGE_COUNT = 1_000_000;

const PAGE_RANGE_RE =
  /^\d{1,7}(?:-\d{0,7})?(?:,\d{1,7}(?:-\d{0,7})?)*$/;

export function normalizePageRange(input: string | null | undefined): string {
  return (input ?? '').replace(/\s+/g, '').replace(/,+/g, ',').replace(/^,|,$/g, '');
}

export function isValidPageRange(input: string | null | undefined): boolean {
  const value = normalizePageRange(input);
  if (!value) return true;
  if (!PAGE_RANGE_RE.test(value)) return false;
  for (const part of value.split(',')) {
    const [startRaw, endRaw] = part.split('-');
    const start = Number(startRaw);
    if (!Number.isInteger(start) || start < 1 || start > PRINT_MAX_PAGE_COUNT) return false;
    if (endRaw !== undefined && endRaw !== '') {
      const end = Number(endRaw);
      if (!Number.isInteger(end) || end < start || end > PRINT_MAX_PAGE_COUNT) return false;
    }
  }
  return true;
}

/**
 * Counts the pages selected by a page range, bounded by the document's page
 * count, without double-counting overlapping ranges. Mirrors
 * `print.page_range_count` in SQL.
 */
export function countSelectedPages(
  pageRange: string | null | undefined,
  pageCount: number | null | undefined,
): number {
  const pages = Math.min(
    Math.max(Number.isFinite(pageCount ?? 0) ? Math.floor(pageCount ?? 0) : 1, 1),
    PRINT_MAX_PAGE_COUNT,
  );
  const range = normalizePageRange(pageRange);
  if (!range || !isValidPageRange(range)) return pages;

  const intervals = range
    .split(',')
    .map((part) => {
      const [startRaw, endRaw] = part.split('-');
      const start = Number(startRaw);
      const end =
        endRaw === undefined
          ? start
          : endRaw === ''
            ? pages
            : Number(endRaw);
      return { start, end: Math.min(end, pages) };
    })
    .filter(({ start, end }) => start <= pages && end >= start)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  let total = 0;
  let curStart: number | null = null;
  let curEnd = 0;
  for (const { start, end } of intervals) {
    if (curStart === null) {
      curStart = start;
      curEnd = end;
    } else if (start <= curEnd + 1) {
      curEnd = Math.max(curEnd, end);
    } else {
      total += curEnd - curStart + 1;
      curStart = start;
      curEnd = end;
    }
  }
  if (curStart !== null) total += curEnd - curStart + 1;
  return Math.max(total, 1);
}

export function effectivePages(options: PrintOptions): number {
  return countSelectedPages(options.pageRange, options.pageCount ?? 1) * options.copies;
}

export function normalizePrintOptions(input: Partial<PrintOptions> | null | undefined): PrintOptions {
  const raw = input ?? {};
  const copies = Number(raw.copies ?? PRINT_DEFAULTS.copies);
  const colourMode: PrintColourMode =
    raw.colourMode === 'colour' ? 'colour' : 'monochrome';
  const duplexMode: PrintDuplexMode = PRINT_DUPLEX_MODES.includes(
    raw.duplexMode as PrintDuplexMode,
  )
    ? (raw.duplexMode as PrintDuplexMode)
    : PRINT_DEFAULTS.duplexMode;
  const orientation: PrintOrientation = PRINT_ORIENTATIONS.includes(
    raw.orientation as PrintOrientation,
  )
    ? (raw.orientation as PrintOrientation)
    : PRINT_DEFAULTS.orientation;
  const fit: PrintFitMode = PRINT_FIT_MODES.includes(raw.fit as PrintFitMode)
    ? (raw.fit as PrintFitMode)
    : PRINT_DEFAULTS.fit;
  const pageCount =
    typeof raw.pageCount === 'number' && Number.isFinite(raw.pageCount) && raw.pageCount > 0
      ? Math.floor(raw.pageCount)
      : null;

  return {
    copies: Number.isFinite(copies) ? Math.floor(copies) : PRINT_DEFAULTS.copies,
    colourMode,
    duplexMode,
    paperSize: String(raw.paperSize ?? PRINT_DEFAULTS.paperSize).trim().toUpperCase() || 'A4',
    orientation,
    fit,
    pageRange: normalizePageRange(raw.pageRange),
    pageCount,
  };
}

/**
 * Validates options against printer capabilities, permission and copy limit.
 * Mirrors `print.create_print_job` in the database.
 */
export function validatePrintOptions(
  input: Partial<PrintOptions> | null | undefined,
  context: PrintValidationContext = {},
): PrintValidationResult {
  const options = normalizePrintOptions(input);
  const errors: string[] = [];
  const caps = { ...DEFAULT_PRINTER_CAPABILITIES, ...(context.capabilities ?? {}) };
  const maxCopies = context.maxCopies ?? PRINT_DEFAULTS.maxCopies;

  if (!Number.isInteger(options.copies) || options.copies < 1) {
    errors.push('Copies must be at least 1.');
  } else if (options.copies > maxCopies) {
    errors.push(`Copies cannot exceed ${maxCopies}.`);
  }

  if (options.colourMode === 'colour') {
    if (!caps.colour) {
      errors.push('This printer does not support colour printing.');
    }
    if (context.canUseColour !== true) {
      errors.push('You do not have permission to print in colour.');
    }
  }

  if (options.duplexMode !== 'simplex' && !caps.duplex) {
    errors.push('This printer does not support double-sided printing.');
  }

  const sizes = (caps.paperSizes ?? ['A4']).map((s) => s.trim().toUpperCase());
  if (!sizes.includes(options.paperSize.toUpperCase())) {
    errors.push(`This printer does not support ${options.paperSize} paper.`);
  }

  if (!isValidPageRange(options.pageRange)) {
    errors.push('Page range is not valid. Use examples like 1-3,5.');
  }

  return { ok: errors.length === 0, errors, options };
}

/**
 * Maps print options to SumatraPDF `-print-settings` tokens.
 * Reference: https://www.sumatrapdfreader.org/docs/Command-line-arguments
 */
export function buildSumatraSettings(options: Partial<PrintOptions> | null | undefined): string {
  const o = normalizePrintOptions(options);
  const tokens: string[] = [];

  if (o.copies > 1) tokens.push(`${o.copies}x`);
  tokens.push(o.colourMode === 'colour' ? 'color' : 'monochrome');
  tokens.push(o.duplexMode);
  if (o.orientation !== 'auto') tokens.push(o.orientation);
  tokens.push(`paper=${o.paperSize}`);
  tokens.push(o.fit);
  if (o.pageRange) tokens.push(o.pageRange);

  return tokens.join(',');
}

/**
 * Lightweight PDF page count estimate for simple uncompressed PDFs.
 * Prefer `resolvePdfPageCount()` which parses modern compressed PDFs too.
 */
export function countPdfPagesFromBytes(bytes: Uint8Array | string): number | null {
  const text =
    typeof bytes === 'string'
      ? bytes
      : new TextDecoder('latin1').decode(bytes);
  const matches = text.match(/\/Type\s*\/Page\b(?!s)/g);
  if (!matches || matches.length === 0) return null;
  return matches.length;
}

/**
 * Accurate PDF page count using pdf-lib (handles compressed object streams),
 * with the regex estimate as a fallback for damaged files.
 */
export async function resolvePdfPageCount(
  bytes: Uint8Array | ArrayBuffer,
): Promise<number | null> {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    const doc = await PDFDocument.load(data, {
      ignoreEncryption: true,
      updateMetadata: false,
    });
    const count = doc.getPageCount();
    if (Number.isInteger(count) && count > 0) return count;
  } catch {
    // fall through to the simple estimate
  }
  return countPdfPagesFromBytes(data);
}

export interface PrintRpcClient {
  schema: (schema: string) => {
    rpc: (
      fn: string,
      args: Record<string, unknown>,
    ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
  };
}

export interface CreatePrintJobInput {
  fileId: string;
  printerId: string;
  options: Partial<PrintOptions>;
  sourceModule?: string;
  sourceId?: string | null;
}

export interface CreatePrintJobResult {
  id: string;
  status: PrintJobStatus;
  needs_approval: boolean;
  page_count: number | null;
  agent_job_id: string | null;
  [key: string]: unknown;
}

/**
 * Shared helper every module uses to request a print.
 * Calls the SECURITY DEFINER RPC that validates permissions/capabilities/limits.
 */
export async function createPrintJob(
  client: PrintRpcClient,
  input: CreatePrintJobInput,
): Promise<CreatePrintJobResult> {
  const options = normalizePrintOptions(input.options);
  const { data, error } = await client.schema('print').rpc('create_print_job', {
    p_file_id: input.fileId,
    p_printer_id: input.printerId,
    p_options: options,
    p_source_module: input.sourceModule ?? 'print',
    p_source_id: input.sourceId ?? null,
  });
  if (error) throw new Error(error.message);
  if (!data || typeof data !== 'object') {
    throw new Error('The print job could not be created.');
  }
  const row = (data as { job?: unknown }).job ?? data;
  return row as CreatePrintJobResult;
}
