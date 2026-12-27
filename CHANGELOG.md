# Changelog

## Unreleased — feat/backup-recovery-phase4

### Added
- **Auto backup** (migration 024): WAL-safe online SQLite backup every
  2 min during an active exam (configurable 1–5), before launch/start,
  on exam finish, and on server start. Configurable folder (second
  disk/NAS), retention pruning, integrity check per backup, full history.
  Failure = recorded + audit + live teacher/admin alert + retry backoff;
  never silent. Same-disk backup folder shows a loud warning.
- **Restore**: admin one-click restore with confirmation, safety backup
  of current data first, integrity verification, single-transaction swap;
  sessions/answers/deadlines return exactly. Download backup from panel.
- **Admin Backup & Recovery panel**: last backup age/size, next backup,
  health, settings, history with Download/Restore; teacher status API +
  failure toast; `/api/health` carries backup age.
- **Recovery scripts/docs**: `scripts/restore-drill.sh` (monthly drill),
  `scripts/spare-server-takeover.sh` (server dead → spare PC),
  `docs/BACKUP-RECOVERY.md` (easy English: setup, power cut, takeover).
- Tests: backend +7 backup/recovery (WAL answers in backup, restore drill
  resume same session/deadline, corrupt refusal, failure alert path,
  rotation, API roles), frontend +5 panel, E2E +1 backup click-through.

## Unreleased — feat/lab-only-lock-phase3

### Added
- **SecureAssess Lab Agent** (`agent/`, migration 023): small program
  installed once per student PC (Windows Scheduled Task / Linux systemd,
  Node 18+, no extra deps). Teacher Launch now opens the exam window
  full-screen even when the browser is closed; Stop closes it. Agent holds
  its own credential outside the browser, heartbeats online/version to the
  teacher launch panel, executes only launch/close/ping/update commands
  (nonce + expiry, replay refused, per-PC ack with clear errors), and
  self-updates from the lab server when idle (hash-verified, staged).
  Each launch hands the browser a fresh rotated device credential via a
  one-time fragment code. Installers + docs/LAB-AGENT.md (70-PC rollout,
  uninstall, troubleshooting, honest limits).
- Teacher **Launch exam** command: student PCs with the waiting page open go
  full-window with student identity + exam details and **no Start button**
  until teacher Start (server gates session/questions, migration 022).
  Teacher sees per-PC launched / waiting / offline counts with retry;
  closed browsers are reported, never assumed launched.
- Exit/key alerts completed: Windows key, Alt+Tab, Ctrl+W, Alt+F4, Ctrl+T/N,
  Ctrl+P, PrintScreen keyup, multi-monitor (where detectable), text
  selection — live teacher alert with warning count, audit, incident dedupe.

### Security
- Lab-only lock: bulk-create up to 200 lab PCs with one-time enrollment
  links; opening a link on a PC enrolls its browser once (code hashed,
  expiring, single-use, rate-limited). Pending PCs never block students;
  enforcement starts at first approved PC (admin can force on/off).
- Student app sends device proof on every exam API + socket connect;
  clear error screens for not-enrolled / revoked / wrong network / phone /
  bound-to-another-PC, with retry — never a silent block.
- Session binds to one lab computer; teacher-approved PC transfer moves the
  same session/answers/deadline to a spare PC and kills the old lease.
  Copied credential cannot host a second live session.
- Device-status helper shows detected IP + suggested subnet for setup.
- HTML shells served no-cache so all 70 PCs auto-update on refresh.
- docs/LAB-SETUP.md: 70-PC rollout in easy words + honest threat model
  (browser key copyable; lab agent / SEB is the stronger end state).

## Unreleased — fix/exam-security-phase2

### Security
- Result/certificate publish gate in APIs: students see no score, breakdown
  or certificate before the teacher publishes results.
- Final-state guard: violation/complete after submit changes nothing;
  under-review cannot self-complete.
- REST and socket share next-question/level logic (empty difficulty pool
  falls back instead of completing early).
- Empty/too-few-question exams cannot activate (minimum 1 per difficulty)
  or start a student session.
- Violation dedupe: one tab-switch incident = one violation/penalty;
  DevTools repeats deduped; warning count comes from the server. Focus-loss
  events carry one client incidentId, so a slow network spacing them out
  cannot recount the same incident.
- Waiting room waits for teacher Start (`startedAt`) or the scheduled
  window; no session/timer is created early.
- `mustChangePassword` enforced on API and socket.
- Correct-answer reveal during the exam is a teacher setting, default off.
- Certificate maximum counts the full exam, not only answered questions.

### No silent failure / end-to-end
- Teacher exam control now waits for the server ack: rejected Start/Pause/
  Resume/Stop shows the real error instead of a false success toast, and
  Resume is reachable again after Pause (controlState-aware controls).
- Socket reconnect re-joins exam/teacher rooms and never gives up; student
  exam, waiting room and teacher dashboard show a connection banner with
  Reconnect. Answer submit has offline guard, timeout and retry.
- Error boundary fallback + Reload in all three apps; unhandled errors
  toast instead of dying silently; endless-spinner loads (exam setup,
  result page) now show error + Retry.
- Fixed admin Create Account modal never unmounting after the activation
  dialog (unkeyed AnimatePresence children), found by E2E.
- Playwright E2E (`npm run test:e2e`): full admin/teacher/student exam
  flow clicking real buttons, plus wrong-login error. Button/feature
  inventory in docs/E2E-COVERAGE.md.
- Flaky Phase 2 socket tests: fixed sleeps replaced with event barriers
  and polling (CI failed once on a slow runner).

### Tests
- Backend: 189 -> 200 (11 new Phase 2 regression tests). Frontend: 4 -> 6.
- E2E: 2 Playwright tests.
- Migrations 016 (`exams.startedAt`) and 017 (`exams.revealAnswers`),
  additive only.

## Unreleased — fix/exam-security-phase1

### Security
- Only the question served by the server can be answered (REST + socket).
- Students never receive the question bank; eligibility is checked on every
  exam read, and teachers only manage their own examinations.
- Single-window lease: second login/tab blocked with a teacher alert;
  refresh and spare-system recovery still resume the same session.
- Under-review sessions can only be released by the assigned teacher/admin.
- Teacher pause/stop is persisted and enforced on the server; pause freezes
  the clock and resume gives the pause time back.

### Developer workflow
- Root commands: `npm test`, `npm run typecheck`, `npm run test:all`.
- GitHub Actions CI: install, typecheck, backend tests, build.
- Backend tests: 183 -> 189 (6 new exam-security regression tests).
