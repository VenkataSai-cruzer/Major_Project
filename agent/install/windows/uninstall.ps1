<# Uninstall SecureAssess Lab Agent from one lab PC (run as Admin).
   Also revoke the computer in Admin > Infrastructure so its credential dies. #>
param(
  [string]$InstallDir = "$env:ProgramFiles\SecureAssessLabAgent",
  [switch]$KeepConfig
)
$ErrorActionPreference = "Stop"
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw "Run this as Administrator."
}
Stop-ScheduledTask -TaskName "SecureAssessLabAgent" -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName "SecureAssessLabAgent" -Confirm:$false -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force $InstallDir -ErrorAction SilentlyContinue
if (-not $KeepConfig) {
  Remove-Item -Recurse -Force (Join-Path $env:ProgramData "SecureAssessLabAgent") -ErrorAction SilentlyContinue
}
Write-Host "Lab Agent removed. Revoke this computer in Admin > Infrastructure to kill its credential."
