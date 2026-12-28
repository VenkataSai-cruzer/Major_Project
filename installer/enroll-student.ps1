<#
.SYNOPSIS
  Connect this student computer to the lab server (one time).
  Called by SecureAssess-Student-Setup.exe; can be run again from the
  "SecureAssess Student Setup" desktop shortcut if the first try failed.

  Plain words, one code, clear success/failure with retry. The code comes
  from the teacher screen (Admin > Lab Computers, one code per computer).
#>
param(
  [string]$ServerUrl = "",
  [string]$Code = "",
  [string]$InstallDir = "$env:ProgramFiles\SecureAssessStudent",
  [int]$Attempts = 3
)
$ErrorActionPreference = "Stop"
$node = Join-Path $InstallDir "runtime\node.exe"
if (-not (Test-Path $node)) { $node = (Get-Command node -ErrorAction SilentlyContinue).Source }
if (-not $node) { throw "SecureAssess runtime not found. Run SecureAssess-Student-Setup.exe again." }

$configDir = Join-Path $env:ProgramData "SecureAssessLabAgent"
New-Item -ItemType Directory -Force -Path $configDir | Out-Null

function Test-Server([string]$Url) {
  try {
    $health = Invoke-RestMethod -Uri "$($Url.TrimEnd('/'))/api/health" -TimeoutSec 5
    return $health.status -eq "ok"
  } catch { return $false }
}

for ($attempt = 1; $attempt -le $Attempts; $attempt++) {
  if (-not $ServerUrl) {
    Write-Host ""
    Write-Host "Ask your teacher for the server address shown on the teacher screen."
    Write-Host "Example: http://192.168.1.10:4000"
    $ServerUrl = Read-Host "Server address"
  }
  if ($ServerUrl -notmatch '^https?://') { $ServerUrl = "http://$ServerUrl" }

  Write-Host "Checking the server at $ServerUrl ..."
  if (-not (Test-Server $ServerUrl)) {
    Write-Host "Could not reach the SecureAssess server." -ForegroundColor Red
    Write-Host "Check: server computer is ON, this computer is on the lab network, address is correct."
    if ($attempt -lt $Attempts) { $ServerUrl = ""; continue }
    throw "Server not reachable after $Attempts tries. Fix the address/network and run SecureAssess Student Setup again."
  }
  Write-Host "Server found." -ForegroundColor Green

  if (-not $Code) {
    Write-Host "Enter the one-time code for THIS computer (from Admin > Lab Computers)."
    $Code = Read-Host "Computer code"
  }

  & $node (Join-Path $InstallDir "agent\src\cli.js") enroll --server $ServerUrl --code $Code --config-dir $configDir
  if ($LASTEXITCODE -eq 0) { break }
  Write-Host "That code did not work. It may be used already or for another computer." -ForegroundColor Red
  if ($attempt -lt $Attempts) { $Code = ""; continue }
  throw "Enrollment failed after $Attempts tries. Ask the teacher for a fresh code for this computer, then run SecureAssess Student Setup again."
}

# Credential file: only SYSTEM + Administrators. Students cannot copy it.
icacls $configDir /inheritance:r /grant "SYSTEM:(OI)(CI)F" /grant "Administrators:(OI)(CI)F" | Out-Null

# Auto-start at boot + restart on failure (exit 42 = staged update applies).
$taskName = "SecureAssessLabAgent"
$action = New-ScheduledTaskAction -Execute $node `
  -Argument "`"$(Join-Path $InstallDir 'agent\src\cli.js')`" run --config-dir `"$configDir`""
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit (New-TimeSpan -Hours 0) -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
  -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName $taskName

# Safe Exam Browser check: clear message, never a silent downgrade.
$sebCandidates = @(
  "$env:ProgramFiles\SafeExamBrowser\Application\SafeExamBrowser.exe",
  "${env:ProgramFiles(x86)}\SafeExamBrowser\Application\SafeExamBrowser.exe"
)
$seb = $sebCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
Write-Host ""
Write-Host "Done. This computer is connected to SecureAssess." -ForegroundColor Green
if ($seb) {
  Write-Host "Safe Exam Browser: installed. Strong-lock exams are ready."
} else {
  Write-Host "Safe Exam Browser: NOT installed yet." -ForegroundColor Yellow
  Write-Host "Browser-window exams will work. For strong-lock exams, install Safe Exam Browser"
  Write-Host "from safeexambrowser.org (free), or place its installer next to this setup and run setup again."
}
Write-Host "Normal class work is not affected. The exam window opens only when the teacher presses Launch."
