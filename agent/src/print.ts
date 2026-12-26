import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  buildSumatraSettings,
  normalizePrintOptions,
  resolvePdfPageCount,
  type PrintOptions,
} from '@nkps/shared';
import type { ApiClient } from './api.js';
import { JobError } from './jobError.js';
import type { Logger } from './logger.js';
import { runProcess } from './process.js';
import {
  discoverTools,
  getWindowsPrinterStatus,
  printAndVerifyWindowsJob,
  type PrintVerificationResult,
  type WindowsPrintInput,
} from './tools.js';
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
  completionTimeoutSeconds?: number;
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
  const completionTimeoutSeconds =
    typeof root.completionTimeoutSeconds === 'number' &&
    Number.isFinite(root.completionTimeoutSeconds) &&
    root.completionTimeoutSeconds > 0
      ? Math.min(600, Math.max(5, Math.floor(root.completionTimeoutSeconds)))
      : undefined;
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
    completionTimeoutSeconds,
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

/** Plain-language message when the Windows spooler did not confirm printing. */
export function spoolPrintFailure(
  result: PrintVerificationResult,
  label: string,
): string {
  const status = (result.lastStatus ?? '').trim();
  const detail = (result.detail ?? result.reason ?? '').trim();
  if (result.outcome === 'no_job') {
    return `Windows did not accept a print job for printer "${label}". Check that the printer is switched on and connected, then retry the job.`;
  }
  if (result.outcome === 'spawn_error') {
    return `Could not start printing on "${label}": ${
      detail || 'SumatraPDF could not be started.'
    }`;
  }
  if (result.outcome === 'timeout') {
    const reason = printerUnavailableReason(status);
    if (reason) {
      return `Printer "${label}" is ${reason}. The print job was cancelled before it printed. Fix the printer and retry the job.`;
    }
    return `Printer "${label}" did not finish printing in time. The print job was cancelled in the Windows print queue. Check the printer and retry the job.`;
  }
  if (result.outcome === 'failed') {
    const reason = printerUnavailableReason(status);
    if (reason) {
      return `Printer "${label}" is ${reason}. The print job was cancelled and nothing was printed. Fix the printer and retry the job.`;
    }
    if (result.sumatraExitCode !== null && result.sumatraExitCode !== 0) {
      return plainPrintFailure(detail || `SumatraPDF exit code ${result.sumatraExitCode}`, label);
    }
    return `Windows could not print on "${label}". The print job was cancelled and nothing was printed. ${
      detail ? plainPrintFailure(detail, label) : 'Check the printer and retry the job.'
    }`.trim();
  }
  return `Printing on "${label}" could not be confirmed. Check the printer and retry the job.`;
}

export interface PrintAuthorization {
  allowed?: boolean;
  reason?: string;
  message?: string;
  page_count?: number;
  effective_pages?: number;
}

export type PrintJobExecutor = (
  input: WindowsPrintInput,
) => Promise<PrintVerificationResult>;

export interface PrintHandlerDeps {
  config?: AgentConfig;
  api?: ApiClient;
  logger?: Logger;
  /** Optional override for tests. */
  tools?: ToolPaths;
  /** Optional override for tests. */
  getPrinterStatus?: (windowsName: string) => Promise<string>;
  /** Optional override for tests. */
  runProcess?: typeof runProcess;
  /** Optional override for tests. Sends the document to the spooler and verifies completion. */
  runPrintJob?: PrintJobExecutor;
  /** Optional override for tests. */
  fetchImpl?: typeof fetch;
}

/** Removes leftover `tmp/job-*` folders from an interrupted previous run. */
export function cleanupStalePrintTempDirs(
  config: Pick<AgentConfig, 'dataDir'>,
): number {
  const tmpRoot = path.join(config.dataDir ?? '.', 'tmp');
  let removed = 0;
  try {
    for (const entry of fs.readdirSync(tmpRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('job-')) continue;
      try {
        fs.rmSync(path.join(tmpRoot, entry.name), { recursive: true, force: true });
        removed += 1;
      } catch {
        // Best effort cleanup; the current job will use a fresh folder.
      }
    }
  } catch {
    // Folder does not exist yet.
  }
  return removed;
}

async function downloadToFile(
  api: ApiClient,
  fileId: string,
  dest: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<void> {
  let signed: { url: string; expiresIn: number };
  try {
    signed = await api.getFileDownloadUrl(fileId);
  } catch (err) {
    throw new JobError(`Could not get a download link for the file: ${errorMessage(err)}`, false);
  }

  let res: Response;
  try {
    res = await fetchImpl(signed.url, {
      signal: AbortSignal.timeout(Math.max(1_000, Math.min(120_000, timeoutMs))),
    });
  } catch (err) {
    throw new JobError(`Could not download the file from storage: ${errorMessage(err)}`, false);
  }
  if (!res.ok) {
    throw new JobError(`Could not download the file from storage (HTTP ${res.status}).`, false);
  }
  let bytes: Buffer;
  try {
    bytes = Buffer.from(await res.arrayBuffer());
  } catch (err) {
    throw new JobError(`Could not read the downloaded file: ${errorMessage(err)}`, false);
  }
  if (bytes.length === 0) {
    throw new JobError('The file downloaded from storage is empty.', false);
  }
  fs.writeFileSync(dest, bytes);
}

async function convertToPdf(
  spawnProcess: typeof runProcess,
  libreofficePath: string,
  inputPath: string,
  outDir: string,
  profileDir: string,
  timeoutMs: number,
): Promise<string> {
  const profileUrl = pathToFileURL(profileDir).href;
  const res = await spawnProcess(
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

/** Plain-language message when the portal refuses to authorize printing. */
export function printAuthorizationFailure(
  authorization: PrintAuthorization | null | undefined,
): string {
  const message =
    authorization && typeof authorization.message === 'string'
      ? authorization.message.trim()
      : '';
  if (message) return message;
  switch (authorization?.reason) {
    case 'approval_required':
      return 'This job needs approval before it can print. Ask the Principal or IT Admin to approve it in the Print Queue.';
    case 'daily_limit':
      return 'Daily print page limit reached. Try again tomorrow or ask IT Admin to raise the limit.';
    case 'printer_unavailable':
      return 'The selected printer is no longer available. Choose another printer and submit the job again.';
    case 'not_assigned':
      return 'This print job is no longer assigned to this agent or was cancelled.';
    default:
      return 'The portal did not authorize printing this job.';
  }
}

function positivePageCount(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return null;
  const whole = Math.floor(n);
  return whole >= 1 && whole <= 1_000_000 ? whole : null;
}

/** Creates the `print` job handler: download, convert if needed, authorize, then print via SumatraPDF. */
export function createPrintHandler(deps: PrintHandlerDeps = {}) {
  return async function handlePrint(
    job: AgentJob,
    ctx?: {
      config: AgentConfig;
      api: ApiClient;
      logger: Logger;
      tools?: ToolPaths;
    },
  ): Promise<Record<string, unknown>> {
    const config = deps.config ?? ctx?.config;
    const api = deps.api ?? ctx?.api;
    const logger = deps.logger ?? ctx?.logger;
    if (!config || !api || !logger) {
      throw new JobError('The print handler is not configured.', false);
    }
    const startedAt = Date.now();
    const totalBudgetMs = Math.max(5, job.timeout_seconds || 120) * 1000;
    // Stop a little before the runner's timeout race so a handler never keeps
    // running (and possibly printing) after the job was reported as failed.
    const budgetLeftMs = () => totalBudgetMs - (Date.now() - startedAt) - 1_500;
    const ensureBudget = (neededMs: number, stage: string): void => {
      if (budgetLeftMs() < neededMs) {
        throw new JobError(
          `There was not enough time left to ${stage}. Check the printer and retry the job.`,
          false,
        );
      }
    };

    const removedStale = cleanupStalePrintTempDirs(config);
    if (removedStale > 0) {
      logger.info('Removed leftover print temporary folders.', { removed: removedStale });
    }

    const payload = parsePrintPayload(job.payload);
    const label = payload.printer.label || payload.printer.windowsName;
    const tools = deps.tools ?? ctx?.tools ?? discoverTools(config);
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
    let status: string;
    try {
      status = await getStatus(payload.printer.windowsName);
    } catch (err) {
      throw new JobError(
        `Could not check printer "${label}" on this computer: ${errorMessage(err)}`,
        false,
      );
    }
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

    ensureBudget(2_000, 'download the file');
    const workDir = path.join(config.dataDir ?? '.', 'tmp', `job-${safeId(job.id)}`);
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.mkdirSync(path.join(workDir, 'out'), { recursive: true });
    fs.mkdirSync(path.join(workDir, 'lo-profile'), { recursive: true });

    try {
      const inputPath = path.join(workDir, `input.${ext}`);
      await downloadToFile(
        api,
        payload.fileId,
        inputPath,
        Math.min(budgetLeftMs(), 120_000),
        deps.fetchImpl ?? fetch,
      );

      let pdfPath = inputPath;
      if (!pdf) {
        ensureBudget(2_000, 'convert the document');
        logger.info('Converting document to PDF with LibreOffice.', {
          jobId: job.id,
          extension: ext,
        });
        pdfPath = await convertToPdf(
          deps.runProcess ?? runProcess,
          tools.libreoffice!,
          inputPath,
          path.join(workDir, 'out'),
          path.join(workDir, 'lo-profile'),
          Math.min(budgetLeftMs(), 150_000),
        );
      }

      let pdfBytes: Buffer;
      try {
        pdfBytes = fs.readFileSync(pdfPath);
      } catch (err) {
        throw new JobError(`The document could not be read after conversion: ${errorMessage(err)}`, false);
      }
      let pageCount = await resolvePdfPageCount(pdfBytes);
      if (pageCount === null) {
        pageCount =
          positivePageCount(payload.pageCount) ??
          positivePageCount(payload.options.pageCount) ??
          positivePageCount(payload.rawOptions.pageCount) ??
          1;
      }

      // The server is the source of truth for daily limits and approvals,
      // using the real page count discovered on this branch computer.
      ensureBudget(1_000, 'authorize printing with the portal');
      let authorization: PrintAuthorization;
      try {
        authorization = await api.callRpc<PrintAuthorization>(
          'print',
          'authorize_print_execution',
          {
            p_agent_job_id: job.id,
            p_page_count: pageCount,
          },
        );
      } catch (err) {
        throw new JobError(
          `Could not authorize printing with the portal: ${errorMessage(err)}`,
          false,
        );
      }
      if (!authorization || authorization.allowed !== true) {
        throw new JobError(printAuthorizationFailure(authorization), false);
      }

      ensureBudget(20_000, 'send the document to the printer and confirm it printed');
      const settings = buildSumatraSettings(payload.options);
      const token = safeId(job.id);
      const spoolPdfPath = path.join(workDir, `nkps-${token}.pdf`);
      try {
        if (path.resolve(pdfPath) !== path.resolve(spoolPdfPath)) {
          fs.renameSync(pdfPath, spoolPdfPath);
        }
      } catch (err) {
        throw new JobError(
          `The print file could not be prepared for printing: ${errorMessage(err)}`,
          false,
        );
      }

      const timeoutSeconds = payload.completionTimeoutSeconds ?? 120;
      const printTimeoutMs = Math.max(
        5_000,
        Math.min(budgetLeftMs() - 10_000, (timeoutSeconds + 5) * 1000),
      );
      logger.info('Sending document to printer with SumatraPDF.', {
        jobId: job.id,
        printer: payload.printer.windowsName,
        settings,
        pageCount,
        timeoutMs: printTimeoutMs,
      });

      const executePrint: PrintJobExecutor =
        deps.runPrintJob ??
        ((input) => printAndVerifyWindowsJob(input));
      let res: PrintVerificationResult;
      try {
        res = await executePrint({
          sumatraPath: tools.sumatraPdf,
          args: buildSumatraArgs(payload.printer.windowsName, settings, spoolPdfPath),
          printerName: payload.printer.windowsName,
          timeoutMs: printTimeoutMs,
          token: `nkps-${token}`,
        });
      } catch (err) {
        throw new JobError(
          `Could not monitor printing on "${label}": ${errorMessage(err)}`,
          false,
        );
      }
      if (!res || res.outcome !== 'printed') {
        logger.warn('Printing was not confirmed by the Windows print spooler.', {
          jobId: job.id,
          printer: payload.printer.windowsName,
          outcome: res?.outcome,
          status: res?.lastStatus,
          exitCode: res?.sumatraExitCode,
          reason: res?.reason,
        });
        throw new JobError(spoolPrintFailure(res ?? { outcome: 'no_job', sumatraExitCode: null }, label), false);
      }
      logger.info('Windows print spooler confirmed the job printed.', {
        jobId: job.id,
        printer: payload.printer.windowsName,
        jobIds: res.jobIds,
        status: res.lastStatus,
      });

      return {
        printJobId: payload.printJobId ?? null,
        printed: true,
        printer: payload.printer.windowsName,
        pageCount,
        copies: payload.options.copies,
        settings,
        spoolJobIds: res.jobIds ?? [],
        verified: 'spooler_completed',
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
