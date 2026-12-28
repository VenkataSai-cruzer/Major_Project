# Installers — one click, no terminal

SecureAssess installs like a normal Windows application. Faculty never use
CMD. There are two installers:

| Installer | Where | What it does |
|---|---|---|
| `SecureAssess-Server-Setup.exe` | One lab server PC | Installs the app + runtime, auto-start, firewall, shortcuts. Opens the teacher page; first run shows the setup wizard. |
| `SecureAssess-Student-Setup.exe` | Every student PC (once) | Installs the Lab Agent, connects the PC with a one-time code, checks Safe Exam Browser. Normal class work is not affected. |

## For faculty (the whole job)

### Server PC, once

1. Double-click **SecureAssess-Server-Setup.exe**. Click Next, then Finish.
   - Windows may show a blue "Windows protected your PC" box because the
     installer is not code-signed yet. Click **More info → Run anyway**.
     (Code signing is a future step; see Honest limits.)
2. The teacher page opens. First time only, the **setup wizard** asks for
   the college name and creates the administrator account. There is no
   default password — you choose it there.
3. Sign in as admin. The home page shows the order: import students once,
   add lab computers, create teacher accounts.
4. Desktop shortcut **SecureAssess Teacher** opens the app any time. The
   server starts by itself when the PC boots.

Exam data lives in `C:\ProgramData\SecureAssess` (database, backups,
settings), separate from the program. Updating or uninstalling the program
never deletes exam data. The uninstaller says this clearly.

### Student PCs, once each

1. In Admin → Lab Computers, create the lab PCs. Each PC gets a one-time code.
2. On the student PC, double-click **SecureAssess-Student-Setup.exe**.
   Next, Finish. A small window asks for:
   - **Server address** — shown on the teacher screen, e.g. `http://192.168.1.10:4000`
   - **Computer code** — the one-time code for this PC.
3. It checks the server first and says clearly if the address or code is
   wrong, with retry. Success says "This computer is connected".
4. **Safe Exam Browser** (strong lock): if `SEB-Setup.exe` is placed next
   to the Student setup file, it installs silently too. Otherwise setup
   finishes with a clear message and a download pointer
   (safeexambrowser.org, free). Browser-window exams work either way;
   strong-lock exams need SEB. We do not redistribute SEB inside our
   installer.
5. Wrong code or server moved later? Double-click the desktop shortcut
   **SecureAssess Student Setup** and enter the new details. No reinstall.

After that: teacher presses **Launch**, exam windows open on student PCs
even if the browser was closed. Submit closes the window; the PC returns
to normal class work.

## Updates

- **Student PCs:** the Lab Agent updates itself from the lab server when
  idle, never during an exam. Nobody revisits PCs.
- **Exam pages:** served by the lab server; refresh = new version.
- **Server:** run the newer `SecureAssess-Server-Setup.exe` on the server
  PC. It replaces program files and keeps database, backups and settings.
  Take a backup first (Admin → Backup → Backup Now). Rollback = run the
  previous installer; data format is additive across versions.
- **Version check:** `GET /api/version` on the server and
  `release-manifest.json` next to the installers use the same shape
  (product, version, agentVersion, SHA-256 per file;
  `installer/update-manifest.schema.json`).

## Building the installers (developer / CI)

On Windows (or a Windows CI runner):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-installers.ps1
```

Needs Node.js 20+, Python 3 + Pillow, NSIS 3 (`makensis`). It builds the
app, assembles payloads (`installer/build-payload.mjs`), downloads the
pinned Node runtime from nodejs.org and verifies its official SHA-256,
draws the icon (`installer/make-icon.py` from
`installer/assets/secureassess.svg`), runs NSIS
(`installer/server.nsi`, `installer/student.nsi`), and writes
`build/release-manifest.json` with checksums.

Production `node_modules` are installed during payload assembly on the
Windows machine because `better-sqlite3` is a native module — the payload
must be built on Windows, not copied from Linux.

### GitHub Actions snippet (owner adds manually)

The Muse GitHub App has no Workflows permission, so this file must be
added by the repo owner: create `.github/workflows/installers.yml` with:

```yaml
name: Build installers
on:
  workflow_dispatch:
  push:
    tags: ["v*"]
jobs:
  installers:
    runs-on: windows-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      - uses: actions/setup-python@v5
        with: { python-version: "3.12" }
      - run: pip install pillow
      - run: choco install nsis -y
      - run: powershell -ExecutionPolicy Bypass -File scripts\build-installers.ps1
      - uses: actions/upload-artifact@v4
        with:
          name: SecureAssess-installers
          path: |
            build/SecureAssess-*-Setup-*.exe
            build/release-manifest.json
```

## Pilot checklist (before the whole lab)

- [ ] One server PC: install, wizard, sign in, reboot → server auto-starts,
      teacher page opens, `/api/health` ok.
- [ ] One student PC: install with code, teacher panel shows it online,
      SEB ready/missing message is correct.
- [ ] Teacher Launch opens the exam window with browser closed; lobby shows
      the right student; Start stays OFF until teacher Start.
- [ ] Run the newer Server installer over the pilot install: data, accounts
      and settings survive.
- [ ] Uninstall both: program gone, `C:\ProgramData\SecureAssess` kept,
      message shown.
- [ ] SmartScreen behaviour noted for faculty (More info → Run anyway).

## Honest limits

- **Unsigned installers:** Windows SmartScreen will warn until the
  installers are code-signed with a certificate. That is a paid, identity-
  verified step for later; the warning text above is the workaround.
- **Windows only** for these installers. Linux labs keep using
  `scripts/lab-install.sh` + agent systemd install for now.
- The `.exe` files are built on Windows/CI. On Linux we verify payload
  assembly, settings generation, icon, manifest and NSIS script content
  with automated tests (`npm run test:installer`); the final NSIS compile
  and the pilot above are the Windows proof.
- SEB silent-install switches follow the pinned SEB version's documented
  path; verify on the pilot PC for your SEB version.
