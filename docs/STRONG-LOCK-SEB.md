# Strong lock — Safe Exam Browser (Phase 5)

Easy English guide. Goal: **single full window, no address bar, no other
apps, students never see a URL — only during the exam.** Lab PCs stay normal
for class work the rest of the time.

## Why Safe Exam Browser?

| Option | What it does | Weak point |
|---|---|---|
| **Safe Exam Browser (SEB)** ✅ chosen | Free lockdown browser made for exams. Fullscreen, no address bar, blocks task switching/other apps, quit only with teacher password. Server can verify SEB is really running our config. | Must install once per PC. Windows pilot check needed. |
| Chrome kiosk (Lab Agent browser mode) | Full-window Chrome, no address bar. Already built; stays as fallback. | Student may still reach other apps with OS keys; alerts detect, SEB prevents. |
| Own Chrome extension | Can watch tabs and close them. | Weak alone: student can disable it or use another browser; cannot stop other apps; one more thing to maintain on 70 PCs. **Not built.** |

SEB + Lab Agent + device enrollment + assigned seating = layers. No single
layer is trusted alone; the server is the boss.

## How it works on exam day

1. Teacher creates the exam and selects **Safe Exam Browser (strong)** in
   Exam Setup (or at exam creation).
2. Students sit at assigned PCs. Normal desktop until launch.
3. Teacher presses **Launch exam** on the server/console PC.
4. The Lab Agent on each PC fetches a **fresh SEB config from the lab
   server** and opens Safe Exam Browser full-window: student identity +
   exam details, **no Start button** until teacher Start.
5. Invigilator checks ID/photo, approves. Teacher presses **Start**.
6. Student writes the exam inside SEB. Chrome/direct API attempts are
   refused by the server (`SEB_REQUIRED`) — no session, no question.
7. Teacher **Stop** closes SEB on all PCs; desktop returns to normal.
   A student who tries to quit SEB is asked for the **teacher quit
   password**.

If SEB is missing on a PC, the teacher launch panel names that PC
("SEB missing on this PC") and the launch fails loudly for that PC. It does
**not** silently open Chrome — unless the teacher explicitly ticked
"Allow browser fallback" for that exam, in which case the panel/ack names
the fallback PCs.

## One-time setup (70 PCs)

1. **Set the quit password**: Admin (server PC) → Infrastructure →
   Safe Exam Browser → set a password only teachers know. Students must
   never know it. (Or set `SEB_QUIT_PASSWORD` in server `.env`.)
2. **Install SEB on each student PC once.** Download the Windows installer
   from safeexambrowser.org (pin one version for the whole lab, SEB 3.x;
   record it). Silent install per PC, as admin:

   ```powershell
   # scripts/install-seb.ps1 -InstallerPath C:\Install\SEB_Setup.exe
   .\scripts\install-seb.ps1 -InstallerPath .\SEB_Setup.exe -Version 3.7.0
   ```

   The script runs the installer silently, checks the installed exe, and
   records the version for the agent heartbeat. For 70 PCs, college IT can
   push the same command by Group Policy / imaging / a shared folder script.
3. **Check the teacher panel**: launch status shows `SEB ready` per PC
   (agent heartbeat). Fix missing PCs before exam day.
4. **Pilot one real Windows PC first** (see checklist below) before a real
   graded exam.

Updates: SEB config updates come from the lab server at every Launch —
nobody revisits PCs for config. Lab Agent updates itself from the server.
Only a SEB version upgrade needs a new silent install.

## Quit password handling

- Only teachers/invigilators know it. It is stored on the server as a hash;
  the .seb config contains only the hash.
- **Rotate** it in Admin → Infrastructure → Safe Exam Browser if it leaks.
  Rotating invalidates all previously generated configs on the server
  check; the agent fetches a fresh config at next Launch automatically.
- Teacher Stop closes SEB without the password (agent close command).

## Server key check (what proves SEB)

The server generates the .seb config, so it knows the config's **Config
Key** (SEB spec: SHA-256 of the canonical settings). SEB sends
`X-SafeExamBrowser-ConfigKeyHash = SHA256(URL + ConfigKey)` on requests;
the student app also forwards the SEB JavaScript API proof for
websocket/fetch. Session start, question fetch, answer submit and socket
join all verify it for SEB exams. Config Keys stay server-side, never in
the student frontend.

Optional extra: pin the **Browser Exam Key** from a pilot PC
(`SEB_BROWSER_EXAM_KEY` in server `.env`, 64 hex chars). Then the server
also verifies `X-SafeExamBrowser-RequestHash`. Only pin it after the pilot
proves the value for your exact SEB version.

## Pilot PC checklist (real Windows, before first graded exam)

- [ ] SEB installs silently; agent heartbeat shows `SEB ready`.
- [ ] Teacher Launch opens SEB full-window on the pilot PC (browser closed
      before launch), identity screen shows, no address bar/taskbar.
- [ ] Alt+Tab, Windows key, Ctrl+W/T/N, F12 do not leave the exam.
- [ ] Quit asks for the teacher password; wrong password stays in exam.
- [ ] Teacher Start → Start button → question → answer saves.
- [ ] Same exam opened in Chrome shows "This exam needs Safe Exam Browser".
- [ ] Teacher Stop closes SEB; PC back to normal desktop for class work.
- [ ] PC crash/restart mid-exam: relaunch resumes same session/deadline.

## Honest limits

- SEB cannot stop a **phone photo**, smartwatch, earbuds, or a second
  device. Bag/phone rules, invigilator and camera still matter (NPTEL too).
- SEB key proof shows SEB + our config; combined with enrolled PC, agent,
  assigned seat and identity approval it is strong, not magic.
- Real Windows SEB behaviour (install path, kiosk keys, quit flow) must be
  pilot-verified; automated tests cover config, server gate, agent launch
  logic (dry-run) and Chrome blocking, not a physical SEB window.
- Linux lab PCs have no official SEB build; use browser lock mode there or
  point `SECUREASSESS_SEB` at a wrapper your IT supports.
