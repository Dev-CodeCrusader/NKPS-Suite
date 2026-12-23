#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Installs the NKPS Local Print Agent as a Windows service using NSSM.
.DESCRIPTION
  Creates/updates C:\ProgramData\NKPS\Agent\config.json, copies the bundled
  agent to ProgramData, installs NSSM if needed, registers an auto-start
  service that restarts after crashes, and starts it. The agent registers with
  the portal using the one-time pairing code (valid 15 minutes).
.EXAMPLE
  .\install-agent.ps1 -PairingCode "ABC123DEF0" `
    -SupabaseUrl "https://<project>.supabase.co" `
    -SupabaseAnonKey "<publishable-or-anon-key>" `
    -WorkerUrl "https://nkps-files.nkps-suite.workers.dev" `
    -ReleasePublicKey "<Ed25519 SPKI PEM>"
#>
[CmdletBinding()]
param(
  [string]$PairingCode = "",
  [string]$ConfigPath = "$env:ProgramData\NKPS\Agent\config.json",
  [string]$SupabaseUrl = "",
  [string]$SupabaseAnonKey = "",
  [string]$WorkerUrl = "",
  [string]$ReleasePublicKey = "",
  [string]$SumatraPath = "",
  [string]$LibreOfficePath = "",
  [string]$BundlePath = "",
  [string]$NssmExe = "",
  [string]$ServiceName = "NKPSLocalAgent",
  [string]$ServiceAccount = "",
  [string]$ServicePassword = "",
  [int]$WaitSeconds = 90
)

$ErrorActionPreference = "Stop"

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw "Run this script from an elevated PowerShell window (Run as Administrator)."
}

$dataDir = Split-Path -Parent $ConfigPath
$appDir = Join-Path $dataDir "app"
$logsDir = Join-Path $dataDir "logs"
$appBundle = Join-Path $appDir "index.cjs"

if (-not $BundlePath) {
  $BundlePath = Join-Path $PSScriptRoot "..\dist\index.cjs"
}
if (-not (Test-Path $BundlePath)) {
  throw "Agent bundle not found at $BundlePath. Run 'pnpm --filter @nkps/agent build' first or pass -BundlePath."
}

$node = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $node) {
  throw "Node.js 20 LTS or newer is required. Install it system-wide (for all users) so the service account can run node.exe."
}
$nodeExe = $node.Source

New-Item -ItemType Directory -Force -Path $dataDir, $appDir, $logsDir | Out-Null

# --- Merge config (keeps existing settings on reinstall) ---------------------
$config = @{}
if (Test-Path $ConfigPath) {
  $existing = Get-Content -Raw -Path $ConfigPath | ConvertFrom-Json
  foreach ($prop in $existing.PSObject.Properties) {
    $config[$prop.Name] = $prop.Value
  }
}

if ($SupabaseUrl) { $config["supabaseUrl"] = $SupabaseUrl.TrimEnd('/') }
if ($SupabaseAnonKey) { $config["supabaseAnonKey"] = $SupabaseAnonKey }
if ($WorkerUrl) { $config["workerUrl"] = $WorkerUrl.TrimEnd('/') }
if ($ReleasePublicKey) { $config["releasePublicKey"] = $ReleasePublicKey }
if ($PairingCode) { $config["pairingCode"] = $PairingCode.Trim().ToUpperInvariant() }

if ($SumatraPath -or $LibreOfficePath) {
  $tools = @{}
  if ($config.ContainsKey("tools") -and $config["tools"]) {
    foreach ($prop in $config["tools"].PSObject.Properties) { $tools[$prop.Name] = $prop.Value }
  }
  if ($SumatraPath) { $tools["sumatraPdfPath"] = $SumatraPath }
  if ($LibreOfficePath) { $tools["libreofficePath"] = $LibreOfficePath }
  $config["tools"] = $tools
}

foreach ($required in @("supabaseUrl", "supabaseAnonKey", "workerUrl")) {
  if (-not $config.ContainsKey($required) -or [string]::IsNullOrWhiteSpace([string]$config[$required])) {
    throw "Missing required config '$required'. Pass it as a parameter or configure existing $ConfigPath."
  }
}

$hasCredential = Test-Path (Join-Path $dataDir "credential.dpapi")
if (-not $hasCredential -and -not $config.ContainsKey("pairingCode")) {
  throw "A one-time pairing code is required for first-time installation. Create one in Portal -> Print Service -> Agents, then pass -PairingCode."
}

$json = $config | ConvertTo-Json -Depth 8
[System.IO.File]::WriteAllText($ConfigPath, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "Wrote config: $ConfigPath"

# --- Copy bundle -------------------------------------------------------------
Copy-Item -Path $BundlePath -Destination $appBundle -Force
Write-Host "Installed agent bundle: $appBundle"

# --- Resolve NSSM ------------------------------------------------------------
if (-not $NssmExe) {
  $cmd = Get-Command nssm.exe -ErrorAction SilentlyContinue
  if ($cmd) {
    $NssmExe = $cmd.Source
  } elseif (Test-Path (Join-Path $dataDir "tools\nssm.exe")) {
    $NssmExe = Join-Path $dataDir "tools\nssm.exe"
  } else {
    $toolsDir = Join-Path $dataDir "tools"
    New-Item -ItemType Directory -Force -Path $toolsDir | Out-Null
    $zipPath = Join-Path $env:TEMP "nssm-2.24.zip"
    $extractDir = Join-Path $env:TEMP "nssm-2.24-extract"
    try {
      Write-Host "Downloading NSSM 2.24..."
      [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
      Invoke-WebRequest -Uri "https://nssm.cc/release/nssm-2.24.zip" -OutFile $zipPath -UseBasicParsing
      if (Test-Path $extractDir) { Remove-Item -Recurse -Force $extractDir }
      Expand-Archive -Path $zipPath -DestinationPath $extractDir -Force
      $found = Get-ChildItem -Path $extractDir -Recurse -Filter "nssm.exe" |
        Where-Object { $_.FullName -match "\\win64\\" } | Select-Object -First 1
      if (-not $found) { throw "nssm.exe (win64) not found in downloaded archive." }
      $NssmExe = Join-Path $toolsDir "nssm.exe"
      Copy-Item -Path $found.FullName -Destination $NssmExe -Force
    } catch {
      throw "Could not download NSSM automatically ($($_.Exception.Message)). Download NSSM 2.24 from https://nssm.cc/download, extract win64\nssm.exe, and re-run with -NssmExe <path>."
    }
  }
}
if (-not (Test-Path $NssmExe)) { throw "NSSM not found at $NssmExe." }

# --- Reinstall service cleanly ----------------------------------------------
$existingSvc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existingSvc) {
  Write-Host "Removing existing service '$ServiceName' (files and pairing data are kept)..."
  & $NssmExe stop $ServiceName | Out-Null
  Start-Sleep -Seconds 2
  & $NssmExe remove $ServiceName confirm | Out-Null
  Start-Sleep -Seconds 1
}

& $NssmExe install $ServiceName $nodeExe | Out-Null
if ($LASTEXITCODE -ne 0) { throw "NSSM failed to install the service (exit $LASTEXITCODE)." }

& $NssmExe set $ServiceName AppParameters "`"$appBundle`" --config `"$ConfigPath`"" | Out-Null
& $NssmExe set $ServiceName AppDirectory $appDir | Out-Null
& $NssmExe set $ServiceName DisplayName "NKPS Local Print Agent" | Out-Null
& $NssmExe set $ServiceName Description "NKPS Suite local print/WhatsApp agent. Outbound connections only." | Out-Null
& $NssmExe set $ServiceName Start SERVICE_AUTO_START | Out-Null
& $NssmExe set $ServiceName AppExit Default Restart | Out-Null
& $NssmExe set $ServiceName AppRestartDelay 5000 | Out-Null
& $NssmExe set $ServiceName AppThrottle 1500 | Out-Null
& $NssmExe set $ServiceName AppStdout (Join-Path $logsDir "service.out.log") | Out-Null
& $NssmExe set $ServiceName AppStderr (Join-Path $logsDir "service.err.log") | Out-Null
& $NssmExe set $ServiceName AppRotateFiles 1 | Out-Null
& $NssmExe set $ServiceName AppRotateOnline 1 | Out-Null
& $NssmExe set $ServiceName AppRotateBytes 2097152 | Out-Null
& $NssmExe set $ServiceName AppEnvironmentExtra "NKPS_AGENT_SERVICE_MODE=1" | Out-Null

if ($ServiceAccount) {
  if (-not $ServicePassword) { throw "-ServicePassword is required with -ServiceAccount." }
  & $NssmExe set $ServiceName ObjectName $ServiceAccount $ServicePassword | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Could not set service account '$ServiceAccount'." }
  # Give a dedicated low-privilege account access to the agent's data/log folder.
  & icacls $dataDir /grant "${ServiceAccount}:(OI)(CI)M" /T /Q | Out-Null
} else {
  Write-Host "Service account: LocalSystem (default). It can print with installed printers; for least privilege use -ServiceAccount with an account that has printer access."
}

# Restrict config/credential folder to SYSTEM, Administrators and the service account.
& icacls $dataDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" | Out-Null
if ($ServiceAccount) {
  & icacls $dataDir /grant "${ServiceAccount}:(OI)(CI)M" /T /Q | Out-Null
}

Start-Service -Name $ServiceName
Write-Host "Service '$ServiceName' started. Waiting for registration (up to $WaitSeconds seconds)..."

$credentialFile = Join-Path $dataDir "credential.dpapi"
$deadline = (Get-Date).AddSeconds($WaitSeconds)
$registered = $false
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 2
  if (Test-Path $credentialFile) { $registered = $true; break }
  $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
  if (-not $svc -or $svc.Status -eq "Stopped") { break }
}

if ($registered) {
  Write-Host "SUCCESS: The agent registered and stored its Windows DPAPI credential." -ForegroundColor Green
  Write-Host "Check Portal -> Print Service -> Agents; it should show Online within 60 seconds."
  Write-Host "Next: click 'Sync printers' in the portal so printers are discovered automatically."
} else {
  Write-Warning "The agent did not register within $WaitSeconds seconds. Check the logs:"
  $log = Join-Path $logsDir "agent.log"
  $err = Join-Path $logsDir "service.err.log"
  if (Test-Path $log) { Write-Host "--- agent.log (last lines) ---"; Get-Content $log -Tail 15 }
  if (Test-Path $err) { Write-Host "--- service.err.log (last lines) ---"; Get-Content $err -Tail 15 }
  Write-Host "Common causes: expired/used pairing code, wrong Supabase URL/key, or no internet access."
  exit 1
}
