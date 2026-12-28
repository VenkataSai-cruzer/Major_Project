; SecureAssess Server installer (Windows, NSIS 3).
; Build: scripts/build-installers.ps1  (assembles payload + runtime, then
;        makensis /DVERSION=x.y.z /DPAYLOAD=..\build\payload-server server.nsi)
;
; Faculty flow: double-click, Next, Finish. The teacher page opens; first
; run shows the setup wizard (college name + admin account). No CMD, no
; Node install, no default password.
; Program files:  %ProgramFiles%\SecureAssess
; Exam data:      %ProgramData%\SecureAssess  (kept on update + uninstall)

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
  !define PAYLOAD "..\build\payload-server"
!endif
!ifndef ICON
  !define ICON "..\build\secureassess.ico"
!endif

Name "SecureAssess Server"
OutFile "..\build\SecureAssess-Server-Setup-${VERSION}.exe"
InstallDir "$PROGRAMFILES64\SecureAssess"
InstallDirRegKey HKLM "Software\SecureAssess\Server" "InstallDir"
Icon "${ICON}"
UninstallIcon "${ICON}"
VIProductVersion "${NUMERIC_VERSION}"
VIAddVersionKey "ProductName" "SecureAssess Server"
VIAddVersionKey "CompanyName" "SecureAssess"
VIAddVersionKey "FileDescription" "SecureAssess lab exam server"
VIAddVersionKey "FileVersion" "${VERSION}"

!include "MUI2.nsh"
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open SecureAssess (teacher page)"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenTeacherPage
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function OpenTeacherPage
  ExecShell "open" "http://localhost:4000/teacher"
FunctionEnd

Section "SecureAssess Server" SecMain
  SetOutPath "$INSTDIR"
  ; Update-in-place: program files are replaced; ProgramData (database,
  ; backups, settings) is never touched by this installer.
  File /r "${PAYLOAD}\*.*"

  WriteRegStr HKLM "Software\SecureAssess\Server" "InstallDir" "$INSTDIR"
  WriteRegStr HKLM "Software\SecureAssess\Server" "Version" "${VERSION}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\SecureAssessServer" \
    "DisplayName" "SecureAssess Server"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\SecureAssessServer" \
    "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\SecureAssessServer" \
    "UninstallString" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\SecureAssessServer" \
    "DisplayIcon" "$INSTDIR\Uninstall.exe"

  ; Shortcuts open the app pages. Teachers never need a terminal.
  CreateDirectory "$SMPROGRAMS\SecureAssess"
  WriteINIStr "$SMPROGRAMS\SecureAssess\SecureAssess Teacher.url" "InternetShortcut" "URL" "http://localhost:4000/teacher"
  WriteINIStr "$SMPROGRAMS\SecureAssess\SecureAssess Admin.url" "InternetShortcut" "URL" "http://localhost:4000/admin"
  WriteINIStr "$DESKTOP\SecureAssess Teacher.url" "InternetShortcut" "URL" "http://localhost:4000/teacher"

  DetailPrint "Setting up the SecureAssess server (settings, firewall, auto-start)..."
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\installer\install-server-service.ps1" -InstallDir "$INSTDIR"'
  Pop $0
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "SecureAssess files are installed, but the server did not start.$\r$\n$\r$\nRestart this computer and open SecureAssess Teacher from the desktop. If it still does not open, run this setup again as Administrator."
    Abort
  ${EndIf}
SectionEnd

Section "Uninstall"
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\installer\uninstall-server-service.ps1"'
  Delete "$SMPROGRAMS\SecureAssess\SecureAssess Teacher.url"
  Delete "$SMPROGRAMS\SecureAssess\SecureAssess Admin.url"
  Delete "$DESKTOP\SecureAssess Teacher.url"
  RMDir "$SMPROGRAMS\SecureAssess"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\SecureAssessServer"
  DeleteRegKey HKLM "Software\SecureAssess\Server"
  MessageBox MB_ICONINFORMATION "SecureAssess Server was removed.$\r$\n$\r$\nExam data was KEPT in C:\ProgramData\SecureAssess (database, backups, settings). Reinstalling will reconnect to the same data. Delete that folder manually only if the college no longer needs the exam records."
SectionEnd
