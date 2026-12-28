<#
.SYNOPSIS
  Called by SecureAssess-Server-Setup.exe. Not run by faculty directly.
  Creates settings (first install only), firewall rule, auto-start task,
  then waits until the server answers its health check.
#>
param(
  [Parameter(Mandatory = $true)][string]$InstallDir,
  [string]$DataDir = "$env:ProgramData\SecureAssess",
  [int]$Port = 4000
)
$ErrorActionPreference = "Stop"
$node = Join-Path $InstallDir "runtime\node.exe"
if (-not (Test-Path $node)) { throw "Bundled Node runtime missing: $node" }

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $DataDir "backups") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $DataDir "logs") | Out-Null

# Settings + fresh secret on first install; kept untouched on update.
& $node (Join-Path $InstallDir "installer\generate-env.mjs") --data-dir $DataDir --port $Port
if ($LASTEXITCODE -ne 0) { throw "Could not create server settings in $DataDir." }
icacls $DataDir /inheritance:r /grant "SYSTEM:(OI)(CI)F" /grant "Administrators:(OI)(CI)F" | Out-Null

# Firewall: student computers reach the server on this one port.
$ruleName = "SecureAssess Lab Server"
if (-not (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -LocalPort $Port `
    -Protocol TCP -Action Allow -Profile Private,Domain | Out-Null
}

# Auto-start at boot as SYSTEM, restart on failure. Working directory is the
# data folder so the server reads ProgramData\.env; the program folder can
# be replaced by an update without touching exam data.
$taskName = "SecureAssessServer"
$serverJs = Join-Path $InstallDir "backend\dist\index.js"
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$serverJs`"" -WorkingDirectory $DataDir
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit (New-TimeSpan -Hours 0) -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
  -Settings $settings -Principal $principal -Force | Out-Null

Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
Start-ScheduledTask -TaskName $taskName

# Health check: do not tell faculty "done" until the server really answers.
$deadline = (Get-Date).AddSeconds(60)
$healthy = $false
while ((Get-Date) -lt $deadline) {
  try {
    $health = Invoke-RestMethod -Uri "http://localhost:$Port/api/health" -TimeoutSec 3
    if ($health.status -eq "ok") { $healthy = $true; break }
  } catch { Start-Sleep -Seconds 2 }
}
if (-not $healthy) {
  throw "SecureAssess installed but the server did not start within 60 seconds. Restart this computer; if it still fails, check Task Scheduler > SecureAssessServer and the data folder $DataDir."
}
Write-Host "SecureAssess server is running on port $Port (version $($health.version))."
