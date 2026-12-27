<#
.SYNOPSIS
  Install SecureAssess Lab Agent on one student lab PC (run once, as Admin).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File install.ps1 -ServerUrl http://192.168.1.10:4000 -Code LAB1-001.XXXXXXXXXXXX

  Admin creates the PCs in bulk (Admin > Infrastructure) and gives one
  one-time code per PC. After this install, updates come automatically
  from the lab server - nobody visits this PC again for updates.
#>
param(
  [Parameter(Mandatory = $true)][string]$ServerUrl,
  [Parameter(Mandatory = $true)][string]$Code,
  [string]$InstallDir = "$env:ProgramFiles\SecureAssessLabAgent",
  [string]$NodePath = ""
)
$ErrorActionPreference = "Stop"

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw "Run this installer as Administrator (right-click PowerShell > Run as administrator)."
}

if (-not $NodePath) {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if ($nodeCmd) { $NodePath = $nodeCmd.Source }
}
if (-not $NodePath -or -not (Test-Path $NodePath)) {
  throw "Node.js 18+ was not found. Install Node.js LTS first (https://nodejs.org), then run this installer again."
}

$sourceDir = Resolve-Path (Join-Path $PSScriptRoot "..\..")
Write-Host "Installing SecureAssess Lab Agent to $InstallDir ..."
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
Copy-Item -Recurse -Force (Join-Path $sourceDir "package.json") $InstallDir
Copy-Item -Recurse -Force (Join-Path $sourceDir "src") $InstallDir
Copy-Item -Recurse -Force (Join-Path $sourceDir "install") $InstallDir

$configDir = Join-Path $env:ProgramData "SecureAssessLabAgent"
New-Item -ItemType Directory -Force -Path $configDir | Out-Null

Write-Host "Enrolling this PC with the lab server..."
& $NodePath (Join-Path $InstallDir "src\cli.js") enroll --server $ServerUrl --code $Code --config-dir $configDir
if ($LASTEXITCODE -ne 0) { throw "Enrollment failed. Check the server URL and code, then try again." }

# Credential file: only SYSTEM + Administrators can read it. The agent task
# runs as SYSTEM, so students cannot copy the device credential.
$configFile = Join-Path $configDir "config.json"
icacls $configDir /inheritance:r /grant "SYSTEM:(OI)(CI)F" /grant "Administrators:(OI)(CI)F" | Out-Null
icacls $configFile /inheritance:r /grant "SYSTEM:F" /grant "Administrators:F" | Out-Null

# Auto-start at boot + restart on failure (exit 42 = staged update applies).
$taskName = "SecureAssessLabAgent"
$action = New-ScheduledTaskAction -Execute $NodePath `
  -Argument "`"$(Join-Path $InstallDir 'src\cli.js')`" run --config-dir `"$configDir`""
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit (New-TimeSpan -Hours 0) -StartWhenAvailable
$taskPrincipal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
  -Settings $settings -Principal $taskPrincipal -Force | Out-Null
Start-ScheduledTask -TaskName $taskName

Write-Host ""
Write-Host "Done. This PC is enrolled and the Lab Agent is running."
Write-Host "Teacher Launch will now open the exam window here, even if the browser is closed."
Write-Host "Check status any time:  node `"$InstallDir\src\cli.js`" status --config-dir `"$configDir`""
