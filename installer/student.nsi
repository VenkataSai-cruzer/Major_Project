; SecureAssess Student installer (Windows, NSIS 3).
; Build: scripts/build-installers.ps1
;
; Installs the Lab Agent (auto-start, invisible in normal class time) and
; connects this computer to the lab server with a one-time code. Safe Exam
; Browser: if SEB-Setup.exe sits next to this installer it is installed
; silently; otherwise setup finishes with a clear message (never a silent
; downgrade). SEB is free from safeexambrowser.org and is NOT redistributed
; inside this installer.
; Program files:  %ProgramFiles%\SecureAssessStudent
; Agent identity: %ProgramData%\SecureAssessLabAgent (kept on reinstall)

Unicode True
RequestExecutionLevel admin
SetCompressor /SOLID lzma

!ifndef VERSION
  !define VERSION "0.1.0-beta"
!endif
!ifndef NUMERIC_VERSION
  !define NUMERIC_VERSION "0.1.0.0"
!endif
!ifndef PAYLOAD
  !define PAYLOAD "..\build\payload-student"
!endif
!ifndef ICON
  !define ICON "..\build\secureassess.ico"
!endif

Name "SecureAssess Student"
OutFile "..\build\SecureAssess-Student-Setup-${VERSION}.exe"
InstallDir "$PROGRAMFILES64\SecureAssessStudent"
InstallDirRegKey HKLM "Software\SecureAssess\Student" "InstallDir"
Icon "${ICON}"
UninstallIcon "${ICON}"
VIProductVersion "${NUMERIC_VERSION}"
VIAddVersionKey "ProductName" "SecureAssess Student"
VIAddVersionKey "CompanyName" "SecureAssess"
VIAddVersionKey "FileDescription" "SecureAssess student lab agent"
VIAddVersionKey "FileVersion" "${VERSION}"

!include "MUI2.nsh"
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "SecureAssess Student" SecMain
  SetOutPath "$INSTDIR"
  File /r "${PAYLOAD}\*.*"

  WriteRegStr HKLM "Software\SecureAssess\Student" "InstallDir" "$INSTDIR"
  WriteRegStr HKLM "Software\SecureAssess\Student" "Version" "${VERSION}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\SecureAssessStudent" \
    "DisplayName" "SecureAssess Student"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\SecureAssessStudent" \
    "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\SecureAssessStudent" \
    "UninstallString" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\SecureAssessStudent" \
    "DisplayIcon" "$INSTDIR\Uninstall.exe"

  ; Re-run connection any time (wrong code, server moved) without reinstall.
  CreateShortcut "$DESKTOP\SecureAssess Student Setup.lnk" \
    "powershell.exe" '-NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\installer\enroll-student.ps1" -InstallDir "$INSTDIR"'

  ; Optional Safe Exam Browser: only if its installer is placed next to this
  ; setup file by the lab admin (we do not redistribute SEB).
  IfFileExists "$EXEDIR\SEB-Setup.exe" 0 sebDone
    DetailPrint "Installing Safe Exam Browser (strong exam lock)..."
    nsExec::ExecToLog '"$EXEDIR\SEB-Setup.exe" /quiet /norestart'
    Pop $0
    ${If} $0 != 0
      MessageBox MB_ICONEXCLAMATION "Safe Exam Browser did not install (code $0).$\r$\nBrowser-window exams will still work. Install Safe Exam Browser from safeexambrowser.org for strong-lock exams."
    ${EndIf}
  sebDone:

  DetailPrint "Connecting this computer to the lab server..."
  ; Interactive: server address + one-time code, with retry and clear errors.
  ExecWait 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\installer\enroll-student.ps1" -InstallDir "$INSTDIR"' $0
  ${If} $0 != 0
    MessageBox MB_ICONEXCLAMATION "This computer is not connected yet.$\r$\n$\r$\nCheck the server address and code with your teacher, then double-click 'SecureAssess Student Setup' on the desktop to try again. No reinstall is needed."
  ${EndIf}
SectionEnd

Section "Uninstall"
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\installer\uninstall-student.ps1"'
  Delete "$DESKTOP\SecureAssess Student Setup.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\SecureAssessStudent"
  DeleteRegKey HKLM "Software\SecureAssess\Student"
  MessageBox MB_ICONINFORMATION "SecureAssess Student was removed. Safe Exam Browser was left installed; remove it from Windows Settings if it is not needed."
SectionEnd
