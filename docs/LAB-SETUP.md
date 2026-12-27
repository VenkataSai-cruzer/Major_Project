# Lab Setup — 70 PCs, one server, easy words

For Venky / lab admin. One lab = one server computer + about 70 student PCs,
all on the same LAN. Students use only the browser. No install on student PCs.

## How security works (simple)

Exam opens only when ALL are true:

1. Student is on the **lab network** (server checks the IP range).
2. Student is on a **lab computer** (not phone, not personal laptop).
3. That computer is **enrolled** — it has a secret key only that PC's browser holds.
4. **One student = one computer = one window.** Second login/tab/PC is blocked.
5. Teacher pressed **Start**.

If a PC fails mid-exam: teacher clicks **Approve PC transfer**, student logs
in on a spare lab PC, same answers, same remaining time. Nothing is lost.

## One-time setup (admin, about 30 minutes for 70 PCs)

### 1. Server
- Put the server PC on the lab LAN. Give it a fixed IP if possible
  (example `192.168.10.10`). Students open `http://192.168.10.10:<port>`.
- Set `LAB_SUBNET_CIDRS` in the server `.env` to the lab IP range.
  **Don't know the range?** Log in as admin from a lab PC and open
  Infrastructure → the device/network panel shows your detected IP and a
  suggested subnet like `192.168.10.0/24`. Use that value.
- Production server refuses to start without `LAB_SUBNET_CIDRS` — that error
  is intentional, it stops an unsafe open setup.

### 2. Create the 70 computers (one click)
Admin app → Infrastructure → Lab computers → **Bulk create**:
lab room name, prefix (example `LAB1`), count `70`, start `1`.
You get `LAB1-001` … `LAB1-070`, each with a one-time enrollment link.
Copy all links into a text file / print them. Links expire in 7 days and
work only once. Creating PCs does **not** block students yet — enforcement
starts when the first PC enrolls (or when admin forces it on).

### 3. Enroll each PC (once per PC, ~20 seconds each)
On PC number 1, open link number 1 in the browser. It says
"This computer is now LAB1-001". Done. Repeat per PC, matching numbers.
Tip: put a sticker with the PC number on each machine first.

If a link is lost/expired/used: admin clicks **New enrollment code** for that
PC and opens the new link on it. Re-enrolling kills the old secret key.

### 4. Check before the exam
- Waiting room shows the enrolled computer name (example `LAB1-023`).
- A phone on lab Wi-Fi gets a clear blocked screen.
- A personal laptop on the lab LAN gets "not enrolled" — blocked.
- Admin can **revoke** a PC any time; it is blocked immediately.

## Updates reach all 70 PCs automatically

Student/teacher/admin screens are served by the lab server. There is nothing
installed on student PCs to update:

1. Update the server (pull code, `npm run build`, restart).
2. Every PC gets the new version on next page load/refresh.
   HTML is sent `no-cache`, so an old screen never sticks; hashed asset
   files cache safely because their names change every build.

## Honest limits (read this)

- The secret key lives in the PC browser's storage. A determined student
  with devtools could copy it to another machine. Containment: the copy
  cannot run a second live session at the same time, the session is bound
  to one computer, every block is audit-logged and shown to the teacher,
  and re-enrolling rotates the key. Invigilation still matters.
- **Stronger end state — lab agent (built):** SecureAssess Lab Agent is a
  small program installed once per PC (admin rights) that holds its own key
  outside the browser, launches the exam window even when the browser is
  closed, and self-updates from the lab server. At every launch the browser
  gets a fresh one-time key, so a copied browser key dies. See
  docs/LAB-AGENT.md. Safe Exam Browser (Phase 5) can combine with it.
- IP range check alone is not identity: that is why enrollment exists.
  DHCP IP changes are fine — identity is the key, not the IP.

## If something goes wrong

| Screen says | Meaning | Do this |
|---|---|---|
| Not enrolled | PC never enrolled / browser data cleared | Admin issues new code, open link on that PC |
| Computer revoked / not approved | Admin revoked it | Use another PC, or admin re-approves via new code |
| Bound to another lab computer | Student started on a different PC | Teacher: Approve PC transfer, student resumes on spare PC |
| Not on lab network | Wrong Wi-Fi / home / VPN | Connect to lab LAN, retry |
| Phones not permitted | Phone/tablet detected | Use a lab PC |

## Console PC vs student PCs (server system rule)

- One lab system is the **server/console**. Admin and teacher use only that system.
- **No student writes the exam on the server system.**
- All other systems are **student PCs**.
- In Admin → Infrastructure, use **Make console PC** on the server computer.
  - Console PC: admin + teacher login allowed. Student exam blocked (`EXAM_CONSOLE_DEVICE_BLOCKED`).
  - Student PC: student exam allowed. Teacher/admin login blocked (`STAFF_ON_STUDENT_PC`).
  - Seating assignment never gives a seat on the console PC.
- If the server is one of the 70 systems, you have 69 student seats. If the server is extra, you have 70 student seats.

## URLs: students must not need to know any address

- Student PC: `http://<server-IP>:5000/` (student login only)
- Teacher (console PC default): `http://<server-IP>:5000/teacher`
- Admin (console PC, setup only): `http://<server-IP>:5000/admin`
- Teacher screen has no link to admin. Student screen has no link to teacher or admin.
- **Hiding the URL is not security.** A student can guess `/admin`. Real security is: strong password + console-device check + login lockout after repeated failures + audit log. Admin login and admin APIs work only from the console PC (or localhost on the server), even with the correct password from a student PC. Teacher/student accounts are rejected on the admin login.

## Student PC exam launch (on demand only — NO permanent kiosk)

Lab PCs are used for normal class work too. Do **not** lock PCs outside exam time.

- Normal class: normal desktop, normal browser, no lock.
- Exam time: student clicks the **Exam** desktop shortcut (or teacher Start, then student clicks Exam). One locked fullscreen window opens, no address bar, student cannot type another address.
- Submit / exit: window closes, PC returns to normal desktop for classes.
- One-time setup below; app updates automatic from lab server.

### Option A — Chrome kiosk shortcut (easy, free)

On each student PC, create a desktop shortcut:

```
"C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk --no-first-run --disable-extensions http://<server-IP>:5000/
```

- `--kiosk` = full screen, no address bar, no tabs UI.
- Name the shortcut **Exam**. Do NOT put it in the Startup folder and do NOT auto-open on boot: classes need the normal desktop.
- Enroll the PC first (open its enrollment link once), then students click Exam only during exams.
- App updates come from the lab server: restart Chrome / refresh = new version. No per-PC update visits.

### Option B — Chrome managed policy (stronger, college IT)

Use Chrome policy (Group Policy / registry) on student PCs:

- `URLBlocklist`: `*`
- `URLAllowlist`: `http://<server-IP>:5000/*`
- `BrowserGuestModeEnabled`: false
- `IncognitoModeAvailability`: 1 (disabled)
- Force-install only approved extensions; block developer tools if IT allows.

### Option C — Safe Exam Browser (strongest, Phase 5)

Full guide: `docs/STRONG-LOCK-SEB.md`. Short version:

- Install SEB once per student PC (`scripts/install-seb.ps1`, silent).
- Admin sets the teacher quit password (Infrastructure → Safe Exam Browser).
- Teacher selects **Safe Exam Browser (strong)** for the exam and presses
  **Launch**: the Lab Agent fetches a fresh config from the server and opens
  SEB full-window (no address bar/taskbar, quit needs teacher password).
- The server verifies the SEB Config Key on start/question/answer/socket;
  Chrome gets a clear "This exam needs Safe Exam Browser" screen.
- Missing SEB on a PC is named on the teacher panel; browser fallback only
  if the teacher explicitly allowed it. Normal class work is unaffected
  outside exam time.

### Teacher Launch command (room launch, NPTEL-style)

1. Students sign in on their assigned PCs and stay on the waiting page
   (Exam shortcut open). That page is the listener.
2. Teacher presses **Launch exam** on the console. Every PC with the waiting
   page open goes full-window and shows the student's name, registered
   number, photo/initials, seat/PC, and exam details (subject, duration,
   total marks, instructions). **There is no Start button yet.**
3. Teacher dashboard shows per-PC truth: `62/70 launched`, plus which PCs
   are *waiting page open* and which are *not open / offline* by seat and
   student name. **Retry launch** re-sends the command.
4. Invigilator checks ID/photo and approves identity.
5. Teacher presses **Start Exam**. Only then does the Start button appear on
   student PCs. The server creates no session and serves no question before
   Start — direct API/socket attempts are refused (`EXAM_NOT_STARTED`).

Honest browser limit: **a server cannot launch a closed browser.** If the
waiting page is not open, that PC is listed as not open/offline — never
silently assumed launched. Ask the student to open the Exam page, then
Retry launch. Fullscreen can also be refused by the browser without a click;
the student then sees a clear **Click to enter exam window** button, and the
teacher status shows "launched (not full-window)" until they click it.

Lab Agent PCs do not need the waiting page open: the agent (docs/LAB-AGENT.md)
receives the launch command, opens Chrome/Edge full-window itself, and acks
ok/error per PC in the teacher panel (agent online/offline + version shown).
PCs without the agent still need the waiting page open, as above.

### Exit / key alerts during the exam

Detected in the browser, sent to the teacher live (who, what, when, warning
count), saved in the audit log, and shown to the student as a warning.
One physical exit = one warning (incident dedupe).

| Attempt | Detected |
|---|---|
| Tab switch / window blur / Alt+Tab | Yes |
| Fullscreen exit (Esc) | Yes |
| Windows/Meta key | Key press yes (OS may still open Start menu) |
| Ctrl+W / Alt+F4 (close) | Key press yes (browser/OS may still close) |
| Ctrl+T / Ctrl+N (new tab/window) | Yes |
| Ctrl+P (print) | Yes |
| F12 / Ctrl+Shift+I/J/C / DevTools size | Yes |
| Right-click, copy, cut, paste, text selection | Yes, blocked |
| PrintScreen / Ctrl+Shift+S | Key press where the browser reports it |
| Multiple monitors | Where Chrome reports an extended display |
| Phone photo of screen | **No — browser cannot detect** |
| OS screenshot tool that never sends a key to the page | **May not fire** |
| Another device / person helping | No — invigilator + lab rules |

### Honest limits

- Kiosk shortcut alone cannot stop: Alt+Tab to another app, Task Manager kill, another browser, phone. It hides the address and gives single window; it is not a lock.
- Managed policy blocks other sites in Chrome and is harder to bypass.
- SEB + server key check (Phase 5) is the strong lock. Server-side rules already block: wrong PC, wrong seat, console PC, unenrolled PC, outside network, phone.
