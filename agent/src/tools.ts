import fs from 'node:fs';
import path from 'node:path';
import { runProcess } from './process.js';
import type { AgentConfig, ToolPaths, WindowsPrinterInfo } from './types.js';

function powershellPath(): string {
  return process.env.NKPS_POWERSHELL_PATH || 'powershell.exe';
}

/** Runs a trusted, static PowerShell script (never concatenates user input). */
export async function runPowerShell(
  script: string,
  options: { timeoutMs?: number; env?: Record<string, string> } = {},
): Promise<string> {
  const prefixed =
    '$ErrorActionPreference = "Stop"; ' +
    '$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
    script;
  const encoded = Buffer.from(prefixed, 'utf16le').toString('base64');
  const res = await runProcess(
    powershellPath(),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    {
      timeoutMs: options.timeoutMs ?? 30_000,
      env: { ...process.env, ...(options.env ?? {}) },
    },
  );
  if (res.spawnError) {
    throw new Error(`Windows PowerShell could not start: ${res.spawnError}`);
  }
  if (res.timedOut) {
    throw new Error('Windows PowerShell command timed out.');
  }
  if (res.code !== 0) {
    const detail = res.stderr.trim() || res.stdout.trim() || `exit code ${res.code}`;
    throw new Error(`Windows PowerShell failed: ${detail}`);
  }
  return res.stdout.trim();
}

const LIST_PRINTERS_SCRIPT = `
$def = @(Get-CimInstance Win32_Printer | Where-Object { $_.Default -eq $true } | Select-Object -ExpandProperty Name)
$list = @(Get-Printer | ForEach-Object {
  $status = if ($null -ne $_.PrinterStatus) { [string]$_.PrinterStatus } else { $null }
  [pscustomobject]@{
    name = [string]$_.Name
    driverName = if ($_.DriverName) { [string]$_.DriverName } else { $null }
    portName = if ($_.PortName) { [string]$_.PortName } else { $null }
    printerStatus = $status
    isDefault = ($def -contains [string]$_.Name)
  }
})
if ($list.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject $list -Compress -Depth 4 }
`;

export async function listWindowsPrinters(): Promise<WindowsPrinterInfo[]> {
  if (process.platform !== 'win32') {
    throw new Error('Printer discovery is only supported on Windows.');
  }
  const output = await runPowerShell(LIST_PRINTERS_SCRIPT, { timeoutMs: 30_000 });
  if (!output) return [];
  const parsed = JSON.parse(output) as
    | WindowsPrinterInfo
    | WindowsPrinterInfo[]
    | null;
  const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  return rows
    .filter((row) => row && typeof row.name === 'string' && row.name.trim() !== '')
    .map((row) => ({
      name: row.name.trim(),
      driverName: row.driverName?.trim() || null,
      portName: row.portName?.trim() || null,
      printerStatus: row.printerStatus?.trim() || null,
      isDefault: row.isDefault === true,
    }));
}

const PRINTER_STATUS_SCRIPT = `
$p = Get-Printer -Name $env:NKPS_PS_PRINTER -ErrorAction SilentlyContinue
if ($null -eq $p) { 'NOT_FOUND' } else {
  $status = if ($null -ne $p.PrinterStatus) { [string]$p.PrinterStatus } else { '' }
  $status
}
`;

export async function getWindowsPrinterStatus(windowsName: string): Promise<string> {
  if (process.platform !== 'win32') {
    throw new Error('Printing is only supported on Windows.');
  }
  const output = await runPowerShell(PRINTER_STATUS_SCRIPT, {
    timeoutMs: 20_000,
    env: { NKPS_PS_PRINTER: windowsName },
  });
  return output.trim();
}

function cleanHint(value: string | undefined): string | null {
  const trimmed = value?.trim().replace(/^"+|"+$/g, '');
  return trimmed || null;
}

function findInPath(executable: string): string | null {
  const pathEnv = process.env.PATH ?? process.env.Path ?? '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, executable);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

function firstExisting(candidates: Array<string | null | undefined>): string | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

export function discoverTools(config?: Pick<AgentConfig, 'tools'>): ToolPaths {
  const env = process.env;
  const programFiles = env.ProgramFiles ?? env.PROGRAMFILES ?? 'C:\\Program Files';
  const programFilesX86 =
    env['ProgramFiles(x86)'] ?? env.PROGRAMFILES_X86 ?? 'C:\\Program Files (x86)';
  const localAppData = env.LOCALAPPDATA ?? '';

  const sumatraHint = cleanHint(env.NKPS_SUMATRA_PATH) ?? cleanHint(config?.tools?.sumatraPdfPath);
  const sumatraCandidates = [
    sumatraHint,
    path.join(programFiles, 'SumatraPDF', 'SumatraPDF.exe'),
    path.join(programFilesX86, 'SumatraPDF', 'SumatraPDF.exe'),
    localAppData ? path.join(localAppData, 'SumatraPDF', 'SumatraPDF.exe') : null,
    localAppData ? path.join(localAppData, 'Programs', 'SumatraPDF', 'SumatraPDF.exe') : null,
  ];
  const sumatraPdf =
    firstExisting(sumatraCandidates) ?? (process.platform === 'win32' ? findInPath('SumatraPDF.exe') : null);

  const loHint = cleanHint(env.NKPS_LIBREOFFICE_PATH) ?? cleanHint(config?.tools?.libreofficePath);
  const loCandidates = [
    loHint,
    loHint ? path.join(loHint, 'soffice.exe') : null,
    path.join(programFiles, 'LibreOffice', 'program', 'soffice.exe'),
    path.join(programFilesX86, 'LibreOffice', 'program', 'soffice.exe'),
  ];
  const libreoffice =
    firstExisting(loCandidates) ?? (process.platform === 'win32' ? findInPath('soffice.exe') : null);

  return { sumatraPdf, libreoffice };
}

export function getFreeDiskBytes(dir: string): number | null {
  try {
    const stats = fs.statfsSync(dir);
    const bytes = Number(stats.bavail) * Number(stats.bsize);
    if (!Number.isFinite(bytes) || bytes < 0) return null;
    return Math.round(bytes);
  } catch {
    return null;
  }
}
