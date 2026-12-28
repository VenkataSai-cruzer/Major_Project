<#
.SYNOPSIS
  Called by the SecureAssess Server uninstaller. Stops auto-start and the
  firewall rule. Exam data in ProgramData is deliberately KEPT.
#>
param([string]$DataDir = "$env:ProgramData\SecureAssess")
$ErrorActionPreference = "Continue"
Stop-ScheduledTask -TaskName "SecureAssessServer" -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName "SecureAssessServer" -Confirm:$false -ErrorAction SilentlyContinue
Remove-NetFirewallRule -DisplayName "SecureAssess Lab Server" -ErrorAction SilentlyContinue
Write-Host "SecureAssess server stopped. Exam data was kept in $DataDir (database, backups, settings)."
Write-Host "Delete that folder manually only if the college no longer needs the exam records."
