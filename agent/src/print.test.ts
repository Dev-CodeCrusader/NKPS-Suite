import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from './api.js';
import { JobError } from './jobError.js';
import type { Logger } from './logger.js';
import {
  buildSumatraArgs,
  createPrintHandler,
  detectExtension,
  isPdfFile,
  parsePrintPayload,
  plainPrintFailure,
  printAuthorizationFailure,
  printerUnavailableReason,
} from './print.js';
import type { AgentConfig, AgentJob } from './types.js';

const MINIMAL_PDF = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj
4 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj
trailer << /Root 1 0 R >>
%%EOF`;

const THREE_PAGE_PDF = MINIMAL_PDF.replace('[3 0 R 4 0 R] /Count 2', '[3 0 R 4 0 R 5 0 R] /Count 3').replace(
  '4 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj',
  '4 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\n5 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj',
);

const tempDirs: string[] = [];

function makeDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nkps-print-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function fakeLogger(): Logger {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn(),
  } as unknown as Logger;
}

interface ApiOverrides {
  getFileDownloadUrl?: (fileId: string) => Promise<{ url: string; expiresIn: number }>;
  callRpc?: (schema: string, fn: string, args: Record<string, unknown>) => Promise<unknown>;
}

function fakeApi(overrides: ApiOverrides = {}) {
  const getFileDownloadUrl = vi.fn(
    overrides.getFileDownloadUrl ??
      (async () => ({ url: 'https://files.example.test/signed', expiresIn: 90 })),
  );
  const callRpc = vi.fn(
    overrides.callRpc ?? (async () => ({ allowed: true, page_count: 2, effective_pages: 2 })),
  );
  return {
    api: { getFileDownloadUrl, callRpc } as unknown as ApiClient,
    getFileDownloadUrl,
    callRpc,
  };
}

function makeJob(payload: Record<string, unknown>, overrides: Partial<AgentJob> = {}): AgentJob {
  return {
    id: '11111111-2222-4333-8444-555555555555',
    branch_id: 'branch-1',
    agent_id: 'agent-1',
    type: 'print',
    payload,
    status: 'running',
    attempts: 1,
    max_attempts: 1,
    timeout_seconds: 60,
    result: null,
    error: null,
    created_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
    finished_at: null,
    ...overrides,
  };
}

function pdfPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    printJobId: 'print-1',
    fileId: 'file-1',
    fileName: 'notice.pdf',
    fileMime: 'application/pdf',
    pageCount: 2,
    printer: { windowsName: 'Lab Printer', label: 'Lab Printer' },
    options: { copies: 2, pageMode: 'monochrome', pageRange: '', pageCount: 2 },
    ...overrides,
  };
}

function fakeConfig(dataDir: string): AgentConfig {
  return {
    supabaseUrl: 'https://example.supabase.co',
    supabaseAnonKey: 'anon',
    workerUrl: 'https://files.example.test',
    dataDir,
  };
}

function fakeFetch(bytes: string | Uint8Array = MINIMAL_PDF, status = 200) {
  return vi.fn(async () => new Response(bytes, { status })) as unknown as typeof fetch;
}

function okProcess() {
  return vi.fn(async () => ({
    code: 0,
    stdout: '',
    stderr: '',
    timedOut: false,
  }));
}

describe('agent print helpers', () => {
  it('maps printer status strings to blocking plain-language reasons', () => {
    expect(printerUnavailableReason('Normal')).toBeNull();
    expect(printerUnavailableReason('Unknown')).toBeNull();
    expect(printerUnavailableReason('Offline')).toBe('offline');
    expect(printerUnavailableReason('PaperJam')).toBe('paper jam');
    expect(printerUnavailableReason('Not Available')).toBe('not available');
    expect(printerUnavailableReason('Paused')).toBe('paused');
    expect(printerUnavailableReason('Error')).toBe('reporting an error');
  });

  it('builds a plain-language failure message', () => {
    expect(plainPrintFailure('Could not find printer', 'Lab Printer')).toContain('was not found');
    expect(plainPrintFailure('Printer is offline', 'Lab Printer')).toContain('offline');
    expect(plainPrintFailure('Paper jam in tray 1', 'Lab Printer')).toContain('paper');
    expect(plainPrintFailure('Access is denied', 'Lab Printer')).toContain('denied access');
    expect(plainPrintFailure('', 'Lab Printer')).toContain('Printing failed');
  });

  it('builds SumatraPDF arguments', () => {
    expect(buildSumatraArgs('Lab Printer', '2x,color,simplex,paper=A4,fit', 'C:\\tmp\\in.pdf')).toEqual([
      '-print-to',
      'Lab Printer',
      '-silent',
      '-print-settings',
      '2x,color,simplex,paper=A4,fit',
      'C:\\tmp\\in.pdf',
    ]);
  });

  it('normalizes the print job payload and options', () => {
    const payload = parsePrintPayload({
      printJobId: 'pj-1',
      fileId: 'file-1',
      fileName: 'question.docx',
      fileMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      printer: { windowsName: 'Lab Printer', label: 'Lab', capabilities: { colour: true } },
      options: { copies: 2, pageRange: ' 1 - 3 , 5 ', paperSize: 'a4' },
    });
    expect(payload.fileId).toBe('file-1');
    expect(payload.printer.windowsName).toBe('Lab Printer');
    expect(payload.options.copies).toBe(2);
    expect(payload.options.pageRange).toBe('1-3,5');
    expect(payload.options.paperSize).toBe('A4');
    expect(payload.options.colourMode).toBe('monochrome');
    expect(() => parsePrintPayload({ fileId: 'x' })).toThrow(/Windows printer/);
  });

  it('detects file extensions and PDFs', () => {
    expect(detectExtension('letter.PDF', null)).toBe('pdf');
    expect(detectExtension('photo.jpeg', null)).toBe('jpg');
    expect(detectExtension('file', 'image/png')).toBe('png');
    expect(detectExtension('file', null)).toBe('bin');
    expect(isPdfFile('pdf', null)).toBe(true);
    expect(isPdfFile('docx', 'application/pdf')).toBe(true);
    expect(isPdfFile('docx', null)).toBe(false);
  });

  it('maps authorization denials to plain-language messages', () => {
    expect(printAuthorizationFailure({ reason: 'daily_limit', message: 'Limit reached.' })).toBe(
      'Limit reached.',
    );
    expect(printAuthorizationFailure({ reason: 'approval_required' })).toContain('needs approval');
    expect(printAuthorizationFailure({ reason: 'printer_unavailable' })).toContain('no longer available');
    expect(printAuthorizationFailure({ reason: 'not_assigned' })).toContain('no longer assigned');
    expect(printAuthorizationFailure(null)).toContain('did not authorize');
  });
});

describe('agent print handler', () => {
  it('downloads, authorizes with the real page count, prints, and cleans up temp files', async () => {
    const dataDir = makeDataDir();
    const staleDir = path.join(dataDir, 'tmp', 'job-stale');
    fs.mkdirSync(staleDir, { recursive: true });
    const { api, getFileDownloadUrl, callRpc } = fakeApi();
    const runProcess = okProcess();
    const getPrinterStatus = vi.fn(async () => 'Normal');
    const logger = fakeLogger();
    const handler = createPrintHandler({
      config: fakeConfig(dataDir),
      api,
      logger,
      tools: { sumatraPdf: 'C:\\Tools\\SumatraPDF.exe', libreoffice: 'C:\\Tools\\soffice.exe' },
      getPrinterStatus,
      runProcess,
      fetchImpl: fakeFetch(),
    });

    const result = await handler(makeJob(pdfPayload()));

    expect(result.printed).toBe(true);
    expect(result.pageCount).toBe(2);
    expect(result.printer).toBe('Lab Printer');
    expect(getFileDownloadUrl).toHaveBeenCalledWith('file-1');
    expect(runProcess).toHaveBeenCalledTimes(1);
    const [cmd, args, options] = runProcess.mock.calls[0] as unknown as [
      string,
      string[],
      { timeoutMs: number },
    ];
    expect(cmd).toBe('C:\\Tools\\SumatraPDF.exe');
    expect(args.slice(0, 4)).toEqual(['-print-to', 'Lab Printer', '-silent', '-print-settings']);
    expect(args[4]).toBe('2x,monochrome,simplex,paper=A4,fit');
    expect(options.timeoutMs).toBeGreaterThan(0);
    expect(callRpc).toHaveBeenCalledWith('print', 'authorize_print_execution', {
      p_agent_job_id: '11111111-2222-4333-8444-555555555555',
      p_page_count: 2,
    });
    expect(fs.existsSync(staleDir)).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'tmp', 'job-11111111222243338444555555555555'))).toBe(false);
    const tmpLeft = fs.existsSync(path.join(dataDir, 'tmp'))
      ? fs.readdirSync(path.join(dataDir, 'tmp'))
      : [];
    expect(tmpLeft).toEqual([]);
  });

  it('reports missing SumatraPDF without downloading anything', async () => {
    const { api, getFileDownloadUrl, callRpc } = fakeApi();
    const runProcess = okProcess();
    const handler = createPrintHandler({
      config: fakeConfig(makeDataDir()),
      api,
      logger: fakeLogger(),
      tools: { sumatraPdf: null, libreoffice: null },
      getPrinterStatus: vi.fn(async () => 'Normal'),
      runProcess,
      fetchImpl: fakeFetch(),
    });

    await expect(handler(makeJob(pdfPayload()))).rejects.toMatchObject({
      message: expect.stringContaining('SumatraPDF is not installed'),
      retryable: false,
    });
    expect(getFileDownloadUrl).not.toHaveBeenCalled();
    expect(callRpc).not.toHaveBeenCalled();
    expect(runProcess).not.toHaveBeenCalled();
  });

  it('reports an offline or missing printer before downloading the file', async () => {
    const { api, getFileDownloadUrl } = fakeApi();
    const handler = createPrintHandler({
      config: fakeConfig(makeDataDir()),
      api,
      logger: fakeLogger(),
      tools: { sumatraPdf: 'C:\\Tools\\SumatraPDF.exe', libreoffice: null },
      getPrinterStatus: vi.fn(async () => 'Offline'),
      runProcess: okProcess(),
      fetchImpl: fakeFetch(),
    });

    await expect(handler(makeJob(pdfPayload()))).rejects.toMatchObject({
      message: expect.stringContaining('is offline'),
      retryable: false,
    });
    expect(getFileDownloadUrl).not.toHaveBeenCalled();

    const missing = createPrintHandler({
      config: fakeConfig(makeDataDir()),
      api,
      logger: fakeLogger(),
      tools: { sumatraPdf: 'C:\\Tools\\SumatraPDF.exe', libreoffice: null },
      getPrinterStatus: vi.fn(async () => 'NOT_FOUND'),
      runProcess: okProcess(),
      fetchImpl: fakeFetch(),
    });
    await expect(missing(makeJob(pdfPayload()))).rejects.toMatchObject({
      message: expect.stringContaining('was not found on this computer'),
      retryable: false,
    });
  });

  it('fails plainly and cleans up when the download fails', async () => {
    const dataDir = makeDataDir();
    const { api, callRpc } = fakeApi();
    const runProcess = okProcess();
    const handler = createPrintHandler({
      config: fakeConfig(dataDir),
      api,
      logger: fakeLogger(),
      tools: { sumatraPdf: 'C:\\Tools\\SumatraPDF.exe', libreoffice: null },
      getPrinterStatus: vi.fn(async () => 'Normal'),
      runProcess,
      fetchImpl: fakeFetch('not found', 404),
    });

    await expect(handler(makeJob(pdfPayload()))).rejects.toMatchObject({
      message: expect.stringContaining('HTTP 404'),
      retryable: false,
    });
    expect(callRpc).not.toHaveBeenCalled();
    expect(runProcess).not.toHaveBeenCalled();
    const tmpDir = path.join(dataDir, 'tmp');
    expect(fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir) : []).toEqual([]);
  });

  it('does not print when the portal denies authorization', async () => {
    const { api, callRpc } = fakeApi({
      callRpc: async () => ({
        allowed: false,
        reason: 'daily_limit',
        message: 'Daily print page limit reached (10 pages per day, 9 already used today).',
      }),
    });
    const runProcess = okProcess();
    const handler = createPrintHandler({
      config: fakeConfig(makeDataDir()),
      api,
      logger: fakeLogger(),
      tools: { sumatraPdf: 'C:\\Tools\\SumatraPDF.exe', libreoffice: null },
      getPrinterStatus: vi.fn(async () => 'Normal'),
      runProcess,
      fetchImpl: fakeFetch(),
    });

    await expect(handler(makeJob(pdfPayload()))).rejects.toMatchObject({
      message: 'Daily print page limit reached (10 pages per day, 9 already used today).',
      retryable: false,
    });
    expect(callRpc).toHaveBeenCalledTimes(1);
    expect(runProcess).not.toHaveBeenCalled();
  });

  it('does not print when the authorization RPC fails', async () => {
    const { api } = fakeApi({
      callRpc: async () => {
        throw new Error('network down');
      },
    });
    const runProcess = okProcess();
    const handler = createPrintHandler({
      config: fakeConfig(makeDataDir()),
      api,
      logger: fakeLogger(),
      tools: { sumatraPdf: 'C:\\Tools\\SumatraPDF.exe', libreoffice: null },
      getPrinterStatus: vi.fn(async () => 'Normal'),
      runProcess,
      fetchImpl: fakeFetch(),
    });

    await expect(handler(makeJob(pdfPayload()))).rejects.toMatchObject({
      message: expect.stringContaining('Could not authorize printing'),
      retryable: false,
    });
    expect(runProcess).not.toHaveBeenCalled();
  });

  it('converts office files with LibreOffice and authorizes the converted page count', async () => {
    const dataDir = makeDataDir();
    const { api, callRpc } = fakeApi({
      callRpc: async () => ({ allowed: true, page_count: 3, effective_pages: 3 }),
    });
    const runProcess = vi.fn(
      async (command: string, args: string[], _options?: { timeoutMs?: number }) => {
        if (args.includes('--convert-to')) {
          const outIndex = args.indexOf('--outdir');
          const outDir = args[outIndex + 1]!;
          const inputPath = args[args.length - 1]!;
          const stem = path.basename(inputPath, path.extname(inputPath));
          fs.writeFileSync(path.join(outDir, `${stem}.pdf`), THREE_PAGE_PDF);
          return { code: 0, stdout: '', stderr: '', timedOut: false };
        }
        if (command !== 'C:\\Tools\\SumatraPDF.exe') {
          return { code: 1, stdout: '', stderr: 'unexpected command', timedOut: false };
        }
        return { code: 0, stdout: '', stderr: '', timedOut: false };
      },
    );
    const handler = createPrintHandler({
      config: fakeConfig(dataDir),
      api,
      logger: fakeLogger(),
      tools: { sumatraPdf: 'C:\\Tools\\SumatraPDF.exe', libreoffice: 'C:\\Tools\\soffice.exe' },
      getPrinterStatus: vi.fn(async () => 'Normal'),
      runProcess,
      fetchImpl: fakeFetch('docx-bytes'),
    });

    const result = await handler(
      makeJob(
        pdfPayload({
          fileName: 'question.docx',
          fileMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          pageCount: 1,
          options: { copies: 1, colourMode: 'colour', duplexMode: 'duplexlong', paperRange: '' },
        }),
        { timeout_seconds: 90 },
      ),
    );

    expect(result.pageCount).toBe(3);
    expect(runProcess).toHaveBeenCalledTimes(2);
    const convertArgs = runProcess.mock.calls[0]![1] as string[];
    expect(convertArgs).toContain('--headless');
    expect(convertArgs).toContain('--convert-to');
    expect(convertArgs).toContain('pdf');
    const convertOptions = runProcess.mock.calls[0]![2] as { timeoutMs: number };
    expect(convertOptions.timeoutMs).toBeLessThanOrEqual(90_000);
    expect(callRpc).toHaveBeenCalledWith('print', 'authorize_print_execution', {
      p_agent_job_id: '11111111-2222-4333-8444-555555555555',
      p_page_count: 3,
    });
    const printArgs = runProcess.mock.calls[1]![1] as string[];
    expect(printArgs[4]).toBe('color,duplexlong,paper=A4,fit');
  });

  it('reports a conversion failure without authorizing or printing', async () => {
    const { api, callRpc } = fakeApi();
    const runProcess = vi.fn(async () => ({
      code: 1,
      stdout: '',
      stderr: 'source file could not be loaded',
      timedOut: false,
    }));
    const handler = createPrintHandler({
      config: fakeConfig(makeDataDir()),
      api,
      logger: fakeLogger(),
      tools: { sumatraPdf: 'C:\\Tools\\SumatraPDF.exe', libreoffice: 'C:\\Tools\\soffice.exe' },
      getPrinterStatus: vi.fn(async () => 'Normal'),
      runProcess,
      fetchImpl: fakeFetch('docx-bytes'),
    });

    await expect(
      handler(makeJob(pdfPayload({ fileName: 'broken.docx', fileMime: null }))),
    ).rejects.toMatchObject({
      message: expect.stringContaining('LibreOffice could not convert'),
      retryable: false,
    });
    expect(callRpc).not.toHaveBeenCalled();
    expect(runProcess).toHaveBeenCalledTimes(1);
  });

  it('fails cleanly when SumatraPDF times out after authorization', async () => {
    const dataDir = makeDataDir();
    const { api } = fakeApi();
    const runProcess = vi.fn(async () => ({
      code: null,
      stdout: '',
      stderr: '',
      timedOut: true,
    }));
    const handler = createPrintHandler({
      config: fakeConfig(dataDir),
      api,
      logger: fakeLogger(),
      tools: { sumatraPdf: 'C:\\Tools\\SumatraPDF.exe', libreoffice: null },
      getPrinterStatus: vi.fn(async () => 'Normal'),
      runProcess,
      fetchImpl: fakeFetch(),
    });

    const error = await handler(makeJob(pdfPayload())).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(JobError);
    expect((error as JobError).retryable).toBe(false);
    expect((error as JobError).message).toContain('did not finish in time');
    expect(fs.existsSync(path.join(dataDir, 'tmp', 'job-11111111222243338444555555555555'))).toBe(false);
  });
});
