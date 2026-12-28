<#
.SYNOPSIS
  Called by the SecureAssess Student uninstaller. Stops the Lab Agent.
  The enrollment record is kept so a reinstall can reconnect; the teacher
  can revoke this computer any time in Admin > Lab Computers.
#>
$ErrorActionPreference = "Continue"
Stop-ScheduledTask -TaskName "SecureAssessLabAgent" -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName "SecureAssessLabAgent" -Confirm:$false -ErrorAction SilentlyContinue
Write-Host "SecureAssess Lab Agent stopped and removed from auto-start."
Write-Host "Safe Exam Browser was left installed (remove it from Windows Settings if not needed)."
