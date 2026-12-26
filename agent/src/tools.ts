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
$name = $env:NKPS_PS_PRINTER
$p = Get-Printer -Name $name -ErrorAction SilentlyContinue
if ($null -eq $p) { 'NOT_FOUND'; exit 0 }
$reasons = New-Object System.Collections.Generic.List[string]
$primary = if ($null -ne $p.PrinterStatus) { ([string]$p.PrinterStatus).Trim() } else { '' }
if ($primary -and $primary -notmatch '^(Normal|Unknown|Warming Up|Printing)$') {
  $reasons.Add($primary)
}
try {
  $wmi = @(Get-CimInstance Win32_Printer -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq $name } | Select-Object -First 1)
  if ($wmi.Count -gt 0) {
    $w = $wmi[0]
    if ($w.WorkOffline -eq $true) { $reasons.Add('Offline') }
    $ext = 0; try { $ext = [int]$w.ExtendedPrinterStatus } catch {}
    $det = 0; try { $det = [int]$w.DetectedErrorState } catch {}
    $extDet = 0; try { $extDet = [int]$w.ExtendedDetectedErrorState } catch {}
    $wmiStatus = 0; try { $wmiStatus = [int]$w.PrinterStatus } catch {}
    if ($ext -eq 7 -or $extDet -eq 7 -or $wmiStatus -eq 7) { $reasons.Add('Offline') }
    if ($ext -eq 6) { $reasons.Add('Stopped') }
    $errors = @($det, $extDet)
    foreach ($code in $errors) {
      switch ($code) {
        2 { $reasons.Add('Low Paper'); break }
        3 { $reasons.Add('Paper Out'); break }
        5 { $reasons.Add('No Toner'); break }
        6 { $reasons.Add('Cover Open'); break }
        7 { $reasons.Add('Paper Jam'); break }
        8 { $reasons.Add('Offline'); break }
        9 { $reasons.Add('Error'); break }
        14 { $reasons.Add('Paper Problem'); break }
        16 { $reasons.Add('User Intervention'); break }
        26 { $reasons.Add('Paused'); break }
      }
    }
  }
} catch {}
$seen = @{}
$out = @()
foreach ($r in $reasons) {
  $k = $r.ToLowerInvariant()
  if (-not $seen.ContainsKey($k)) { $seen[$k] = $true; $out += $r }
}
if ($out.Count -gt 0) { $out -join ', ' } elseif ($primary) { $primary } else { 'Normal' }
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

export interface PrintVerificationResult {
  outcome: 'printed' | 'failed' | 'timeout' | 'no_job' | 'spawn_error';
  sumatraExitCode: number | null;
  jobIds?: string[];
  lastStatus?: string | null;
  reason?: string | null;
  detail?: string | null;
}

export interface WindowsPrintInput {
  sumatraPath: string;
  args: string[];
  printerName: string;
  timeoutMs: number;
  token: string;
}

/**
 * Runs SumatraPDF and watches the Windows print spooler until the job has
 * actually left the queue without a printer error. SumatraPDF exiting with 0
 * only proves the spooler accepted the job, not that paper was printed.
 */
const PRINT_AND_VERIFY_SCRIPT = `
$ErrorActionPreference = 'Stop'
$printer = $env:NKPS_PS_PRINTER
$token = $env:NKPS_PS_TOKEN
$sumatra = $env:NKPS_PS_SUMATRA
$timeoutMs = [int]$env:NKPS_PS_TIMEOUT_MS
if ($timeoutMs -lt 3000) { $timeoutMs = 3000 }
$parsedArgs = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:NKPS_PS_ARGS_B64)))
$argList = @($parsedArgs | ForEach-Object { [string]$_ })

try {
  $oplog = Get-WinEvent -ListLog 'Microsoft-Windows-PrintService/Operational' -ErrorAction SilentlyContinue
  if ($null -ne $oplog -and -not $oplog.IsEnabled) {
    $oplog.IsEnabled = $true
    try { $oplog.SaveChanges() } catch {}
  }
} catch {}

function Get-CurrentJobs {
  try { return @(Get-PrintJob -PrinterName $printer -ErrorAction SilentlyContinue) } catch { return @() }
}
function Get-PrinterEvents {
  $result = @{ success = $null; failure = $null }
  try {
    $since = $script:launchLocal
    $op = @(Get-WinEvent -FilterHashtable @{ LogName = 'Microsoft-Windows-PrintService/Operational'; StartTime = $since } -ErrorAction SilentlyContinue)
    foreach ($e in $op) {
      if ($e.Id -eq 307 -and $e.Message) {
        $m = $e.Message
        $hasPrinter = $m.IndexOf($printer, [StringComparison]::OrdinalIgnoreCase) -ge 0
        $hasToken = (-not $token) -or ($m.IndexOf($token, [StringComparison]::OrdinalIgnoreCase) -ge 0)
        if ($hasPrinter -and $hasToken) { $result.success = $m; break }
      }
    }
    $admin = @(Get-WinEvent -FilterHashtable @{ LogName = 'Microsoft-Windows-PrintService/Admin'; StartTime = $since } -ErrorAction SilentlyContinue)
    foreach ($e in $admin) {
      if (($e.Id -eq 372 -or $e.Id -eq 350 -or $e.Id -eq 805) -and $e.Message) {
        $m = $e.Message
        $hasPrinter = $m.IndexOf($printer, [StringComparison]::OrdinalIgnoreCase) -ge 0
        $hasToken = (-not $token) -or ($m.IndexOf($token, [StringComparison]::OrdinalIgnoreCase) -ge 0)
        if ($hasPrinter -and ($hasToken -or $token -eq '')) { $result.failure = $m; break }
      }
    }
  } catch {}
  return $result
}
function Remove-NewJobs {
  param($Present)
  foreach ($item in $Present) {
    try { Remove-PrintJob -PrinterName $printer -ID ([int]$item.id) -ErrorAction SilentlyContinue | Out-Null } catch {}
  }
}
function New-Result {
  param([string]$Outcome, $ExitCode, [string[]]$JobIds, $LastStatus, $Reason, $Detail)
  return [pscustomobject]@{
    outcome = $Outcome
    sumatraExitCode = $ExitCode
    jobIds = @($JobIds)
    lastStatus = $LastStatus
    reason = $Reason
    detail = $Detail
  }
}

$before = @{}
foreach ($j in (Get-CurrentJobs)) { $before[[string]$j.ID] = $true }

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $sumatra
$psi.Arguments = (($argList | ForEach-Object { '"' + (($_ -replace '"', '\\"')) + '"' }) -join ' ')
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true

$proc = $null
try { $proc = [System.Diagnostics.Process]::Start($psi) } catch {
  (New-Result 'spawn_error' $null @() $null $_.Exception.Message $null) | ConvertTo-Json -Compress -Depth 5
  exit 0
}
$outTask = $proc.StandardOutput.ReadToEndAsync()
$errTask = $proc.StandardError.ReadToEndAsync()
$script:launchLocal = [DateTime]::Now.AddSeconds(-1)
$deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)
$seen = @{}
$seenOrder = New-Object System.Collections.ArrayList
$sumatraExitCode = $null
$stdout = $null
$stderr = $null
$lastEventCheck = [DateTime]::MinValue

while ($true) {
  $nowUtc = [DateTime]::UtcNow
  if ($null -eq $sumatraExitCode -and $proc.HasExited) {
    $sumatraExitCode = $proc.ExitCode
    try { $stdout = $outTask.Result } catch {}
    try { $stderr = $errTask.Result } catch {}
  }
  $jobs = Get-CurrentJobs
  $newIds = @{}
  foreach ($j in $jobs) {
    $id = [string]$j.ID
    if ($before.ContainsKey($id)) { continue }
    $newIds[$id] = $true
    $status = [string]$j.JobStatus
    $pages = 0; try { $pages = [int]$j.PagesPrinted } catch {}
    $total = 0; try { $total = [int]$j.TotalPages } catch {}
    if (-not $seen.ContainsKey($id)) {
      $seen[$id] = [pscustomobject]@{ id = $id; firstSeen = $nowUtc; lastStatus = $status; lastPages = $pages; lastTotal = $total; maxPages = $pages; badSince = $null; sawActive = $false }
      [void]$seenOrder.Add($id)
    }
    $item = $seen[$id]
    $item.lastStatus = $status
    $item.lastPages = $pages
    $item.lastTotal = $total
    if ($pages -gt $item.maxPages) { $item.maxPages = $pages }
    if ($status -match 'Print|Spool|Normal|Complete') { $item.sawActive = $true }
    if ($status -match 'Error|Offline|Paused|Blocked|Paper|Jam|Door|Toner|Intervention|Not Available|User') {
      if ($null -eq $item.badSince) { $item.badSince = $nowUtc }
    } else { $item.badSince = $null }
  }
  $present = @()
  foreach ($id in $seenOrder) { if ($newIds.ContainsKey($id)) { $present += $seen[$id] } }
  $ids = @()
  foreach ($id in $seenOrder) { $ids += $id }
  $lastStatus = $null
  if ($present.Count -gt 0) {
    $lastStatus = (($present | ForEach-Object { $_.lastStatus }) | Select-Object -Unique) -join ', '
  } elseif ($seenOrder.Count -gt 0) {
    $lastItem = $seen[[string]$seenOrder[$seenOrder.Count - 1]]
    $lastStatus = $lastItem.lastStatus
  }
  $detail = $null
  if ($stderr) { $detail = $stderr.Trim() }
  elseif ($stdout) { $detail = $stdout.Trim() }

  if ($null -ne $sumatraExitCode -and $sumatraExitCode -ne 0) {
    Remove-NewJobs $present
    (New-Result 'failed' $sumatraExitCode $ids $lastStatus "SumatraPDF exit code $sumatraExitCode" $detail) | ConvertTo-Json -Compress -Depth 5
    exit 0
  }

  $badPersist = $false
  foreach ($item in $present) {
    if ($null -ne $item.badSince -and ($nowUtc - $item.badSince).TotalMilliseconds -ge 2000) { $badPersist = $true }
  }
  if ($badPersist) {
    Remove-NewJobs $present
    (New-Result 'failed' $sumatraExitCode $ids $lastStatus "Printer reported $lastStatus" $detail) | ConvertTo-Json -Compress -Depth 5
    exit 0
  }

  $needEvents = ($seenOrder.Count -gt 0 -and $present.Count -eq 0 -and $null -ne $sumatraExitCode) -or
                ($seenOrder.Count -eq 0 -and $null -ne $sumatraExitCode -and ($nowUtc - $deadline).TotalMilliseconds -lt -2000) -or
                (($nowUtc - $lastEventCheck).TotalMilliseconds -ge 900)
  if ($needEvents) {
    $lastEventCheck = $nowUtc
    $events = Get-PrinterEvents
    if ($events.failure) {
      Remove-NewJobs $present
      (New-Result 'failed' $sumatraExitCode $ids $lastStatus 'Windows reported a print job failure' ([string]$events.failure)) | ConvertTo-Json -Compress -Depth 5
      exit 0
    }
    if ($events.success) {
      (New-Result 'printed' $sumatraExitCode $ids $lastStatus 'Windows spooler reported the document printed' ([string]$events.success)) | ConvertTo-Json -Compress -Depth 5
      exit 0
    }
  }

  if ($seenOrder.Count -gt 0 -and $present.Count -eq 0 -and $null -ne $sumatraExitCode) {
    $hadBad = $false
    foreach ($id in $seenOrder) {
      $it = $seen[[string]$id]
      if ($null -ne $it.badSince) { $hadBad = $true }
      if (-not $it.sawActive) { $hadBad = $true }
    }
    if ($hadBad) {
      (New-Result 'failed' $sumatraExitCode $ids $lastStatus 'The print job left the spooler without completing' $detail) | ConvertTo-Json -Compress -Depth 5
      exit 0
    }
    (New-Result 'printed' $sumatraExitCode $ids $lastStatus 'The spooler job completed' $null) | ConvertTo-Json -Compress -Depth 5
    exit 0
  }

  if ($nowUtc -ge $deadline) {
    if (-not $proc.HasExited) { try { $proc.Kill() } catch {} }
    Remove-NewJobs $present
    if ($seenOrder.Count -eq 0) {
      (New-Result 'no_job' $sumatraExitCode $ids $lastStatus 'No Windows print job appeared in the spooler' $detail) | ConvertTo-Json -Compress -Depth 5
    } else {
      (New-Result 'timeout' $sumatraExitCode $ids $lastStatus "Print job did not finish in the spooler ($lastStatus)" $detail) | ConvertTo-Json -Compress -Depth 5
    }
    exit 0
  }
  Start-Sleep -Milliseconds 160
}
`;

export async function printAndVerifyWindowsJob(
  input: WindowsPrintInput,
): Promise<PrintVerificationResult> {
  if (process.platform !== 'win32') {
    throw new Error('Printing is only supported on Windows.');
  }
  const argsB64 = Buffer.from(JSON.stringify(input.args), 'utf8').toString('base64');
  const output = await runPowerShell(PRINT_AND_VERIFY_SCRIPT, {
    timeoutMs: Math.max(10_000, input.timeoutMs + 6_000),
    env: {
      NKPS_PS_PRINTER: input.printerName,
      NKPS_PS_TOKEN: input.token,
      NKPS_PS_SUMATRA: input.sumatraPath,
      NKPS_PS_ARGS_B64: argsB64,
      NKPS_PS_TIMEOUT_MS: String(Math.max(3_000, Math.floor(input.timeoutMs))),
    },
  });
  if (!output) {
    return {
      outcome: 'no_job',
      sumatraExitCode: null,
      lastStatus: null,
      reason: 'The Windows print monitor returned no result.',
    };
  }
  try {
    const lastLine = output.split(/\r?\n/).filter((line) => line.trim()).pop() ?? output;
    const parsed = JSON.parse(lastLine) as PrintVerificationResult;
    if (!parsed || typeof parsed.outcome !== 'string') {
      throw new Error('Invalid print monitor result');
    }
    return parsed;
  } catch (err) {
    return {
      outcome: 'no_job',
      sumatraExitCode: null,
      lastStatus: null,
      reason: `Could not read the Windows print monitor result: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }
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
