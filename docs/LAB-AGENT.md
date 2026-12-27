# SecureAssess Lab Agent — easy guide

## What is it?

A small program on every student lab PC. It is invisible in normal class
time: no blocking, no file access, no camera.

It does only these things:

1. Tells the lab server "this PC is online and ready" (heartbeat).
2. When the teacher presses **Launch exam**, it opens the exam window
   full-screen on this PC — **even if the browser was closed**.
3. When the teacher stops the exam, it closes the exam window and the PC
   returns to the normal desktop.
4. It updates itself automatically from the lab server (never during an
   exam). Nobody visits the PC again for updates.
5. It holds the PC secret key outside the browser, where students cannot
   copy it. At every launch the browser gets a fresh one-time key, so an
   old copied key stops working.

It cannot run random commands. The server can only send: launch exam,
close exam, ping, update. Nothing else.

## Before you start

- Lab server is running (see DEPLOYMENT.md) and you know its address,
  for example `http://192.168.1.10:4000`.
- Each student PC has **Chrome or Edge** and **Node.js 18 or newer**
  (free, from nodejs.org). The agent is plain JavaScript with no extra
  downloads, so there is no unsigned `.exe` for antivirus/SmartScreen to
  block; the tradeoff is the one-time Node.js install.
- You need **admin rights once** per PC for the install.
- In **Admin → Infrastructure**, bulk-create the lab PCs (for example
  70 PCs, prefix `LAB1`). You get one one-time code per PC. Each code
  works once and expires in 7 days.

## Install on 70 PCs (Windows)

Do this once on each student PC. It takes about a minute per PC.
Tip: put the `agent` folder and a list of codes on a pen drive, or copy
them from the lab server share.

1. Copy the `agent` folder to the PC (for example `C:\agent`).
2. Right-click PowerShell → **Run as administrator**.
3. Run (use that PC's own code):

   ```powershell
   powershell -ExecutionPolicy Bypass -File C:\agent\install\windows\install.ps1 `
     -ServerUrl http://192.168.1.10:4000 -Code LAB1-001.XXXXXXXXXXXX
   ```

4. You should see "Done. This PC is enrolled and the Lab Agent is running."
5. Check in Admin → Infrastructure / teacher launch panel: the PC shows
   **Agent online**.

The installer copies the agent to `Program Files`, enrolls the PC, locks
the secret key file so only SYSTEM + Administrators can read it, and
creates a Windows Scheduled Task that starts the agent at boot and
restarts it if it ever stops (including after an update).

## Install on Linux PCs

```bash
sudo ./agent/install/linux/install.sh http://192.168.1.10:4000 LAB1-001.XXXXXXXXXXXX
```

This installs to `/opt/secureassess-lab-agent`, keeps the key in
`/etc/secureassess-lab-agent/config.json` (root only, mode 600), and
creates a systemd service that starts at boot and restarts on failure.
Note: opening the exam window needs a graphical session; on distros that
isolate displays per user, run the agent as a user service in the lab
user's session instead.

## Exam day

1. Students sit at their assigned PCs. Browser can be closed.
2. Teacher presses **Launch exam** on the server PC.
3. Every PC with the agent online opens the exam window full-screen:
   student name, registered number, photo, seat, exam details.
   **No Start button** until the teacher presses **Start**.
4. Teacher panel shows per PC: launched / agent online / agent offline /
   agent error with the reason. Nothing fails silently; use **Retry
   launch** for PCs that were off.
5. Teacher presses **Stop** at the end: exam windows close, PCs return
   to the desktop for normal class work.

## Updates (automatic)

When the lab server gets a newer agent version, each agent downloads it
from the lab server only, checks the file hash, and restarts itself to
apply — only when no exam window is open. If the download is corrupted,
the old version keeps running and the error is logged. Admins do not
visit PCs for agent updates.

Honest limit: the hash proves the download was not corrupted; it is not
a code signature. The agent only ever downloads from its enrolled lab
server, with its device credential, over the lab LAN.

## Uninstall

Windows (as Admin):

```powershell
powershell -ExecutionPolicy Bypass -File "C:\Program Files\SecureAssessLabAgent\install\windows\uninstall.ps1"
```

Linux: `sudo ./agent/install/linux/uninstall.sh`

Then **revoke the computer** in Admin → Infrastructure so its credential
dies on the server too. A revoked PC's agent stops by itself.

## Troubleshooting

| Problem | What to do |
|---|---|
| "Node.js was not found" | Install Node.js LTS, run installer again. |
| "Enrollment code is not valid" | Code was already used or mistyped. Admin issues a new code for that PC. |
| "Enrollment code expired" | Codes live 7 days. Admin issues a new code. |
| Teacher panel: Agent offline | PC is off, agent service stopped, or network cable/Wi-Fi down. Turn PC on; agent starts at boot. Check `node src/cli.js status`. |
| Agent error: Chrome or Edge was not found | Install Chrome on that PC, press Retry launch. |
| Exam window opens but student sees device error | Ask teacher to press Retry launch; a fresh one-time key is issued each launch. |
| PC was replaced / re-imaged | Admin reissues a code, run installer again on the new PC. Old credential stops working. |

## Security notes (honest)

- Fixed command set only (launch/close/ping/update), each command has a
  unique nonce + expiry; replays are refused.
- Launch URL is built by the agent from its enrolled server address; the
  server cannot make the agent open any other site or program.
- Revoking the PC in Admin stops the agent and kills its credential.
- The agent does not stop a student using a phone camera. In browser lock
  mode, Windows keys like Alt+Tab are detected and alerted, not physically
  blocked. For the strongest lockdown, use Safe Exam Browser lock mode
  (Phase 5): the agent launches SEB and the server verifies it.
  Guide: `docs/STRONG-LOCK-SEB.md`.
