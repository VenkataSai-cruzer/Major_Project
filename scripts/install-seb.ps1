<#
.SYNOPSIS
  Install Safe Exam Browser (SEB) silently on one student lab PC (Phase 5).

.DESCRIPTION
  Run once per PC as Administrator, or push with Group Policy / imaging.
  Download the SEB Windows installer from safeexambrowser.org first and pin
  ONE version for the whole lab. After install, the Lab Agent heartbeat
  reports "SEB ready" on the teacher launch panel. SEB config itself is
  fetched fresh from the lab server at every teacher Launch, so config
  updates never need a PC revisit.

.EXAMPLE
  .\scripts\install-seb.ps1 -InstallerPath C:\Install\SEB_Setup.exe -Version 3.7.0
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$InstallerPath,
  [string]$Version = ""
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $InstallerPath)) {
  Write-Error "SEB installer not found: $InstallerPath. Download it from safeexambrowser.org and retry."
  exit 1
}

Write-Host "Installing Safe Exam Browser silently..."
# SEB Windows installer is an MSI-wrapped setup; /quiet /norestart is the
# documented silent path. If your pinned version uses different switches,
# check its release notes and adjust here (pilot PC first).
$process = Start-Process -FilePath $InstallerPath -ArgumentList "/quiet", "/norestart" -Wait -PassThru
if ($process.ExitCode -ne 0) {
  Write-Error "SEB installer exited with code $($process.ExitCode). Install manually on this PC and check the teacher panel."
  exit $process.ExitCode
}

$candidates = @(
  "$env:ProgramFiles\SafeExamBrowser\Application\SafeExamBrowser.exe",
  "${env:ProgramFiles(x86)}\SafeExamBrowser\Application\SafeExamBrowser.exe",
  "$env:LOCALAPPDATA\SafeExamBrowser\Application\SafeExamBrowser.exe"
)
$installed = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $installed) {
  Write-Error "SEB installed but SafeExamBrowser.exe was not found in the expected folders. Set SECUREASSESS_SEB to its full path for the Lab Agent service."
  exit 1
}

Write-Host "SEB found: $installed"

if ($Version) {
  # Recorded for the Lab Agent heartbeat (teacher panel shows SEB version).
  [Environment]::SetEnvironmentVariable("SECUREASSESS_SEB_VERSION", $Version, "Machine")
  Write-Host "Recorded SECUREASSESS_SEB_VERSION=$Version (restart the Lab Agent service to report it)."
}

Write-Host "Done. Check the teacher launch panel: this PC should show 'SEB ready'."
Write-Host "Pilot check: teacher Launch must open SEB full-window; Chrome must show 'This exam needs Safe Exam Browser'."
