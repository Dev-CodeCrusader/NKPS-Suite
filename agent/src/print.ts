import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  buildSumatraSettings,
  countPdfPagesFromBytes,
  normalizePrintOptions,
  type PrintOptions,
} from '@nkps/shared';
import type { ApiClient } from './api.js';
import { JobError } from './jobError.js';
import type { Logger } from './logger.js';
import { runProcess } from './process.js';
import { discoverTools, getWindowsPrinterStatus } from './tools.js';
import type { AgentConfig, AgentJob, ToolPaths } from './types.js';

export interface PrintPayloadPrinter {
  id?: string;
  windowsName: string;
  label?: string;
  capabilities?: Record<string, unknown>;
}

export interface PrintPayload {
  printJobId?: string;
  fileId: string;
  fileName?: string;
  fileMime?: string | null;
  pageCount?: number | null;
  printer: PrintPayloadPrinter;
  rawOptions: Partial<PrintOptions>;
  options: PrintOptions;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function parsePrintPayload(payload: unknown): PrintPayload {
  const root = asRecord(payload);
  if (!root) {
    throw new JobError('The print job payload is missing.', false);
  }
  const fileId = typeof root.fileId === 'string' ? root.fileId.trim() : '';
  if (!fileId) {
    throw new JobError('The print job does not include a file.', false);
  }
  const printer = asRecord(root.printer);
  const windowsName =
    typeof printer?.windowsName === 'string' ? printer.windowsName.trim() : '';
  if (!windowsName) {
    throw new JobError('The print job does not include a Windows printer name.', false);
  }
  const rawOptions = asRecord(root.options) ?? {};
  const options = normalizePrintOptions(rawOptions as Partial<PrintOptions>);
  return {
    printJobId: typeof root.printJobId === 'string' ? root.printJobId : undefined,
    fileId,
    fileName: typeof root.fileName === 'string' ? root.fileName : undefined,
    fileMime: typeof root.fileMime === 'string' ? root.fileMime : null,
    pageCount: typeof root.pageCount === 'number' ? root.pageCount : null,
    printer: {
      id: typeof printer?.id === 'string' ? printer.id : undefined,
      windowsName,
      label: typeof printer?.label === 'string' ? printer.label : undefined,
      capabilities: asRecord(printer?.capabilities) ?? undefined,
    },
    rawOptions: rawOptions as Partial<PrintOptions>,
    options,
  };
}

function normalizedStatus(status: string): string {
  return status.trim().toUpperCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
}

/** Returns a plain-language reason when Get-Printer reports a blocking state. */
export function printerUnavailableReason(status: string): string | null {
  const s = normalizedStatus(status);
  if (!s || s === 'NORMAL' || s === 'UNKNOWN' || s === 'WARMING UP' || s === 'PRINTING') {
    return null;
  }
  if (s.includes('OFFLINE')) return 'offline';
  if (s.includes('NOT AVAILABLE') || s.includes('NOT CONNECTED')) return 'not available';
  if (s.includes('JAM')) return 'paper jam';
  if (s.includes('PAPER OUT') || s.includes('NO PAPER') || s.includes('OUT OF PAPER')) {
    return 'out of paper';
  }
  if (s.includes('PAUSED')) return 'paused';
  if (s.includes('DOOR OPEN') || s.includes('COVER OPEN')) return 'cover/door open';
  if (s.includes('USER INTERVENTION')) return 'needs attention at the printer';
  if (s.includes('NO TONER') || s.includes('TONER OUT') || s.includes('NO INK')) return 'out of toner/ink';
  if (s.includes('ERROR')) return 'reporting an error';
  return null;
}

export function plainPrintFailure(raw: string, label: string): string {
  const detail = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ')
    .slice(0, 300);
  const lower = detail.toLowerCase();
  if (/not found|couldn't find|could not find|no printer/.test(lower)) {
    return `Printer "${label}" was not found on this computer.`;
  }
  if (/offline|not available|not responding|unreachable/.test(lower)) {
    return `Printer "${label}" is offline or not responding. Check that it is switched on and connected, then retry the job.`;
  }
  if (/paper|jam/.test(lower)) {
    return `Printer "${label}" reported a paper problem. Check the paper tray or remove the jam, then retry the job.`;
  }
  if (/access|permission|denied|denied access/.test(lower)) {
    return `Windows denied access to printer "${label}". Check the agent service account's printer permissions.`;
  }
  if (/timed out|timeout/.test(lower)) {
    return `Printer "${label}" did not respond in time. Check the printer and retry the job.`;
  }
  return detail
    ? `Printing failed on "${label}": ${detail}`
    : `Printing failed on "${label}". Check that the printer is online and try again.`;
}

export function buildSumatraArgs(
  windowsPrinterName: string,
  settings: string,
  pdfPath: string,
): string[] {
  return ['-print-to', windowsPrinterName, '-silent', '-print-settings', settings, pdfPath];
}

const MIME_EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods',
  'application/vnd.oasis.opendocument.presentation': 'odp',
  'application/rtf': 'rtf',
  'text/rtf': 'rtf',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
};

export function detectExtension(fileName: string | undefined, mime: string | null | undefined): string {
  const dot = fileName?.lastIndexOf('.') ?? -1;
  const fromName =
    dot > 0 ? (fileName!.slice(dot + 1).trim().toLowerCase()) : '';
  if (/^[a-z0-9]{1,8}$/.test(fromName)) return fromName === 'jpeg' ? 'jpg' : fromName;
  if (mime && MIME_EXTENSIONS[mime.toLowerCase()]) return MIME_EXTENSIONS[mime.toLowerCase()]!;
  return 'bin';
}

export function isPdfFile(ext: string, mime: string | null | undefined): boolean {
  return ext === 'pdf' || (mime ?? '').toLowerCase() === 'application/pdf';
}

function safeId(value: string): string {
  return value.replace(/[^A-Za-z0-9-]/g, '').slice(0, 64) || 'job';
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface PrintHandlerDeps {
  config?: AgentConfig;
  api?: ApiClient;
  logger?: Logger;
  /** Optional override for tests. */
  tools?: ToolPaths;
  /** Optional override for tests. */
  getPrinterStatus?: (windowsName: string) => Promise<string>;
}

async function downloadToFile(
  api: ApiClient,
  fileId: string,
  dest: string,
): Promise<void> {
  let signed: { url: string; expiresIn: number };
  try {
    signed = await api.getFileDownloadUrl(fileId);
  } catch (err) {
    throw new JobError(`Could not get a download link for the file: ${errorMessage(err)}`, true);
  }

  let res: Response;
  try {
    res = await fetch(signed.url, { signal: AbortSignal.timeout(120_000) });
  } catch (err) {
    throw new JobError(`Could not download the file from storage: ${errorMessage(err)}`, true);
  }
  if (!res.ok) {
    throw new JobError(`Could not download the file from storage (HTTP ${res.status}).`, res.status >= 500);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length === 0) {
    throw new JobError('The file downloaded from storage is empty.', false);
  }
  fs.writeFileSync(dest, bytes);
}

async function convertToPdf(
  libreofficePath: string,
  inputPath: string,
  outDir: string,
  profileDir: string,
  timeoutMs: number,
): Promise<string> {
  const profileUrl = pathToFileURL(profileDir).href;
  const res = await runProcess(
    libreofficePath,
    [
      '--headless',
      '--norestore',
      '--nolockcheck',
      '--nodefault',
      '--nofirststartwizard',
      `-env:UserInstallation=${profileUrl}`,
      '--convert-to',
      'pdf',
      '--outdir',
      outDir,
      inputPath,
    ],
    { timeoutMs, maxOutputBytes: 64 * 1024 },
  );
  if (res.spawnError) {
    throw new JobError(`LibreOffice could not start: ${res.spawnError}`, false);
  }
  if (res.timedOut) {
    throw new JobError('LibreOffice took too long to convert the document to PDF.', false);
  }

  const stem = path.basename(inputPath, path.extname(inputPath));
  const expected = path.join(outDir, `${stem}.pdf`);
  if (fs.existsSync(expected)) return expected;
  const pdf = fs
    .readdirSync(outDir)
    .find((name) => name.toLowerCase().endsWith('.pdf'));
  if (pdf) return path.join(outDir, pdf);

  const detail = (res.stderr || res.stdout).trim().slice(0, 250);
  throw new JobError(
    `LibreOffice could not convert "${path.basename(inputPath)}" to PDF.${
      detail ? ` ${detail}` : ' The file may be damaged or in an unsupported format.'
    }`,
    false,
  );
}

/** Creates the `print` job handler: download, convert if needed, then print via SumatraPDF. */
export function createPrintHandler(deps: PrintHandlerDeps = {}) {
  return async function handlePrint(
    job: AgentJob,
    ctx?: { config: AgentConfig; api: ApiClient; logger: Logger },
  ): Promise<Record<string, unknown>> {
    const config = deps.config ?? ctx?.config;
    const api = deps.api ?? ctx?.api;
    const logger = deps.logger ?? ctx?.logger;
    if (!config || !api || !logger) {
      throw new JobError('The print handler is not configured.', false);
    }
    const startedAt = Date.now();
    const payload = parsePrintPayload(job.payload);
    const label = payload.printer.label || payload.printer.windowsName;
    const tools = deps.tools ?? discoverTools(config);
    const ext = detectExtension(payload.fileName, payload.fileMime);
    const pdf = isPdfFile(ext, payload.fileMime);

    if (!tools.sumatraPdf) {
      throw new JobError(
        'SumatraPDF is not installed on this branch computer. Install SumatraPDF or set NKPS_SUMATRA_PATH, then restart the agent.',
        false,
      );
    }
    if (!pdf && !tools.libreoffice) {
      throw new JobError(
        'LibreOffice is not installed on this branch computer. DOCX, PPTX, XLSX, image and text printing need it. Install LibreOffice or set NKPS_LIBREOFFICE_PATH, then restart the agent.',
        false,
      );
    }

    const getStatus = deps.getPrinterStatus ?? getWindowsPrinterStatus;
    const status = await getStatus(payload.printer.windowsName);
    if (normalizedStatus(status) === 'NOT FOUND') {
      throw new JobError(
        `Printer "${label}" was not found on this computer. Check that it is installed and connected, then retry.`,
        false,
      );
    }
    const unavailable = printerUnavailableReason(status);
    if (unavailable) {
      throw new JobError(
        `Printer "${label}" is ${unavailable}. Fix the printer and retry the job.`,
        false,
      );
    }

    const workDir = path.join(config.dataDir ?? '.', 'tmp', `job-${safeId(job.id)}`);
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.mkdirSync(path.join(workDir, 'out'), { recursive: true });
    fs.mkdirSync(path.join(workDir, 'lo-profile'), { recursive: true });

    try {
      const inputPath = path.join(workDir, `input.${ext}`);
      await downloadToFile(api, payload.fileId, inputPath);

      const remainingBudgetMs = () =>
        Math.max(10_000, Math.min(300_000, job.timeout_seconds * 1000 - (Date.now() - startedAt)));

      let pdfPath = inputPath;
      if (!pdf) {
        logger.info('Converting document to PDF with LibreOffice.', {
          jobId: job.id,
          extension: ext,
        });
        pdfPath = await convertToPdf(
          tools.libreoffice!,
          inputPath,
          path.join(workDir, 'out'),
          path.join(workDir, 'lo-profile'),
          Math.min(remainingBudgetMs(), 150_000),
        );
      }

      let pageCount: number | null = null;
      try {
        pageCount = countPdfPagesFromBytes(fs.readFileSync(pdfPath));
      } catch {
        pageCount = null;
      }
      if (pageCount === null) {
        pageCount =
          (typeof payload.rawOptions.pageCount === 'number' && payload.rawOptions.pageCount > 0
            ? payload.rawOptions.pageCount
            : null) ?? payload.options.pageCount ?? payload.pageCount ?? null;
      }

      const settings = buildSumatraSettings(payload.options);
      logger.info('Sending document to printer with SumatraPDF.', {
        jobId: job.id,
        printer: payload.printer.windowsName,
        settings,
        pageCount,
      });

      const res = await runProcess(
        tools.sumatraPdf,
        buildSumatraArgs(payload.printer.windowsName, settings, pdfPath),
        { timeoutMs: remainingBudgetMs(), maxOutputBytes: 64 * 1024 },
      );
      if (res.spawnError) {
        throw new JobError(`SumatraPDF could not start: ${res.spawnError}`, false);
      }
      if (res.timedOut) {
        throw new JobError(
          `Printing to "${label}" did not finish in time. Check the printer, then retry the job.`,
          false,
        );
      }
      if (res.code !== 0) {
        throw new JobError(plainPrintFailure(res.stderr || res.stdout, label), false);
      }

      return {
        printJobId: payload.printJobId ?? null,
        printed: true,
        printer: payload.printer.windowsName,
        pageCount,
        copies: payload.options.copies,
        settings,
        completedAt: new Date().toISOString(),
      };
    } finally {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch (err) {
        logger.warn('Could not remove print temporary files.', {
          jobId: job.id,
          error: errorMessage(err),
        });
      }
    }
  };
}
