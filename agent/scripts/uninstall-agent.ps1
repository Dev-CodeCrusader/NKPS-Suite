#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Stops and removes the NKPS Local Print Agent Windows service.
.DESCRIPTION
  Removes the NSSM service and the installed app bundle. Pairing data,
  credentials, config and logs remain in C:\ProgramData\NKPS\Agent unless
  -RemoveData is passed.
#>
[CmdletBinding()]
param(
  [string]$ServiceName = "NKPSLocalAgent",
  [string]$DataDir = "$env:ProgramData\NKPS\Agent",
  [string]$NssmExe = "",
  [switch]$RemoveData
)

$ErrorActionPreference = "Stop"

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw "Run this script from an elevated PowerShell window (Run as Administrator)."
}

if (-not $NssmExe) {
  $cmd = Get-Command nssm.exe -ErrorAction SilentlyContinue
  if ($cmd) { $NssmExe = $cmd.Source }
  elseif (Test-Path (Join-Path $DataDir "tools\nssm.exe")) { $NssmExe = Join-Path $DataDir "tools\nssm.exe" }
}

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($svc) {
  if ($NssmExe -and (Test-Path $NssmExe)) {
    & $NssmExe stop $ServiceName | Out-Null
    Start-Sleep -Seconds 2
    & $NssmExe remove $ServiceName confirm | Out-Null
  } else {
    Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
    & sc.exe delete $ServiceName | Out-Null
  }
  Write-Host "Removed service '$ServiceName'."
} else {
  Write-Host "Service '$ServiceName' was not installed."
}

$appDir = Join-Path $DataDir "app"
if (Test-Path $appDir) {
  Remove-Item -Recurse -Force $appDir
  Write-Host "Removed installed app bundle: $appDir"
}

if ($RemoveData) {
  if (Test-Path $DataDir) {
    Remove-Item -Recurse -Force $DataDir
    Write-Host "Removed agent data, config, logs and credential: $DataDir"
  }
} else {
  Write-Host "Kept config, logs and DPAPI credential in $DataDir. Use -RemoveData to delete them too."
  Write-Host "Remember to revoke the agent in Portal -> Print Service -> Agents if this computer will no longer run it."
}
