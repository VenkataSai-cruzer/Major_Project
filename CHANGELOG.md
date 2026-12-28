# Changelog

## Unreleased — feat/beta-release-site

### Added
- **Public beta website** in `website/` (static, no build step): features,
  screenshots, install order, Server/Student beta downloads, system
  requirements, honest pilot/SmartScreen warning, privacy and support.
- **Beta release kit**: `docs/RELEASE-BETA.md` owner steps and ready
  `docs/release-notes-v0.1.0-beta.md`; product version is now
  `0.1.0-beta` (Windows numeric file version stays `0.1.0.0`).

## Unreleased — feat/installers

### Added
- **One-click Windows installers** (NSIS): `SecureAssess-Server-Setup.exe`
  (app + bundled Node runtime, auto-start, firewall, Teacher/Admin
  shortcuts, health check, data in ProgramData kept on update/uninstall)
  and `SecureAssess-Student-Setup.exe` (Lab Agent auto-start, one-time code
  connection with retry, optional silent Safe Exam Browser install).
  Build: `scripts/build-installers.ps1`; guide: docs/INSTALLERS.md
  (includes GitHub Actions snippet for the owner to add manually).
- **First-run setup wizard**: fresh install has no admin and no default
  password; wizard creates the college + administrator once, then locks.
- **Update manifest**: `GET /api/version` + release-manifest.json with
  SHA-256 checksums (installer/update-manifest.schema.json).

## Unreleased — feat/load-edge-ux

### Added
- **Batched launch**: student PCs released 10 at a time (~1s gap,
  configurable); double Launch idempotent; Retry only failed/offline PCs.
- **Load test** `npm run test:load`: 70 and 120 students answering at
  once, latency p50/p95/max, zero lost answers (docs/LOAD-TEST.md).
- **Plain-words health** on teacher/admin home: computers online,
  students writing, last backup, answers saving fast/okay/slow.

### Changed
- **Real-app page order**: teacher/admin restructured from stacked
  dashboards into ordered multi-page apps with a shared sidebar.
  Teacher: Home, Exams, Question Bank, Students, Settings; exam steps
  1 Prepare, 2 Launch, 3 Monitor, 4 Results as separate pages with a
  step bar and Back/Next. Admin: Home, People, Students, Lab Computers,
  Backup, Certificates, Activity, Settings. Old URLs redirect.
- Device/agent token verification SHA-256 instead of bcrypt per request
  (legacy hashes auto-upgrade); throttled lastSeen/lease writes;
  SQLite WAL tuning. Migration 027 (launch batching, additive).
- **One neat application UX**: teacher flow 1 Prepare, 2 Launch,
  3 Monitor, 4 Results; plain labels; duplicate cards/buttons removed;
  admin plain tabs + setup order; advanced settings grouped.

## Unreleased — chore/package-health

### Changed
- **Dependencies**: multer 1.4.5-lts.1 -> 2.5.0 (upload security),
  `@types/multer` 2.3.0; removed unused mongoose, connect-mongo,
  mongodb-memory-server, express-session (+types), uuid (+types,
  replaced by Node `crypto.randomUUID`), and frontend tailwind-merge
  (grep-proven unused); `@types/better-sqlite3` moved to
  devDependencies; safe patch/minor updates applied via `npm update`.
  No behaviour change intended.
- **Code clean**: ESLint 9 flat config + Prettier added
  (`npm run lint`, `npm run format:check`); real lint errors fixed
  (prefer-const, useless escapes, agent `crypto` shadowing, unused
  imports); legacy `any`/unused warnings tracked in
  docs/CODE-HEALTH.md. Dead PortalSelectPage/StudentLoginPage removed.
- **README** synced with the current product (SecureAssess,
  passwordless lobby, Lab Agent, SEB strong lock, backup,
  results/certificates, Node 20, test/lint commands).

## Unreleased — feat/ui-ux-polish

### Changed
- **No student login/password, no portal chooser**: student address opens
  the lobby — enrolled PC + seat assignment show the student's and exam
  details automatically, Start OFF ("Waiting for teacher to start") until
  teacher Start + invigilator identity approval (`GET/POST /api/lobby`,
  device credential required; other/no device gets nothing). Teacher/admin
  sign-ins unchanged at their own addresses. Light institutional theme
  (white cards, navy top bar) across student/teacher/admin.
- Interface name is SecureAssess everywhere; removed gradient-blob AI look,
  emoji and AI copy; flat institutional surfaces, solid buttons.
- 180ms page transitions with scroll reset in student/teacher/admin apps.
- Scroll fixes: no sideways page scroll, sticky-header table wraps,
  modals scroll on short screens, exam question area scrolls, responsive
  teacher grids/header. See docs/UI-UX-POLISH.md for the pending list.

## Unreleased — feat/strong-lock-phase5

### Added
- **Phase 5 strong lock: Safe Exam Browser (SEB) + Lab Agent launch**
  (migration 026). Teacher selects lock mode per exam: Browser window
  (Chrome kiosk, default) or Safe Exam Browser (strong). No permanent
  kiosk — lock only during the exam; students never see a URL.
- **SEB config generation**: per-exam and lab-wide `.seb` configs generated
  by the server (start URL = lab launch page, hashed teacher quit password,
  no toolbar/taskbar/reload/back-forward, URL filter to lab server only,
  `sendBrowserExamKey`). Admin download + teacher per-exam download; Lab
  Agent fetches a fresh config at every Launch (config updates reach all
  70 PCs automatically). Fixed the pre-existing seb-config route being
  shadowed by `/:id`.
- **Server Config Key check** (SEB spec): session start, question fetch,
  answer submit and socket join refuse Chrome/direct API for SEB exams
  (`SEB_REQUIRED`, clear student screen) unless valid
  `X-SafeExamBrowser-ConfigKeyHash` / SEB JS-API proof is presented.
  Optional pinned Browser Exam Key (`SEB_BROWSER_EXAM_KEY`). Quit-password
  rotation invalidates old configs. Keys never sent to student frontend.
- **Agent SEB launch** (agent v1.1.0, auto-update bundle file list kept
  compatible): launch command carries lock mode; missing SEB is a clear
  acked error naming the PC; browser fallback only when the teacher
  explicitly allowed it, and the ack/panel names fallback PCs. Heartbeat
  reports SEB installed/version; teacher launch panel shows SEB
  ready/missing per PC. Close command quits SEB back to desktop.
- UI: lock-mode selector in exam creation + Exam Setup, SEB config
  download, student SEB-required screen, admin SEB panel (quit password,
  status, lab config download).
- Docs/scripts: `docs/STRONG-LOCK-SEB.md` (why SEB vs extension vs kiosk,
  70-PC install, quit password, pilot checklist, honest limits),
  `scripts/install-seb.ps1` silent install. Own Chrome extension NOT built
  (weak alone, documented).
- Tests: backend +10 SEB (config maths, header/JS-API proof, REST+socket
  gates, fallback, settings/download/rotation), agent +4 (detection, mode
  validation, SEB launch, missing/fallback), frontend +6, E2E SEB Chrome
  block spec.

## Unreleased — feat/results-certificates-pdf (stacked on Phase 4)

### Added
- **Results generation** (migration 025): teacher Generate button with
  configurable pass % (default 40), recomputed from stored sessions so
  regenerating is safe/idempotent, audit-logged. Per student: score, full
  exam max marks, percentage, grade (A+..F), pass/fail/absent/in-progress,
  competition rank with ties (1,2,2,4), correct/wrong/skipped, violation
  penalty, section/class, difficulty + topic breakdown. Summary: appeared,
  passed/failed, pass %, average, topper.
- **Results PDF**: class results sheet (multi-page, repeating header, page
  numbers, summary stats) and individual marksheet PDF. Student downloads
  own marksheet only after publish; other student/teacher blocked.
- **Designed certificate PDF**: landscape A4, cream/navy/gold frame with
  corner ornaments, institution name/tagline, prominent student name,
  score/percentage/grade/rank pills, vector gold seal with ribbons,
  teacher + principal signature lines, certificate ID + QR verification.
  Institution/principal configured in Admin → Certificate Settings
  (env `INSTITUTION_NAME` fallback).
- **Per-exam ZIP downloads**: Certificates ZIP and Results ZIP contain
  **only that exam's** students (`roll_name.pdf` each), filename carries
  exam name + date, published results required, skipped students named
  with reasons in `_skipped.txt` + counts in UI toast, clear 422 when
  nobody is eligible. Store-method ZIP writer, no new dependency.
- UI: teacher results page (generate, pass %, PDF/ZIP buttons, rank/grade/
  result columns, per-student downloads), student Download Result PDF,
  admin Certificate Settings tab. All buttons pending/disabled/toast/error.
- **Four certificate designs**, admin-selectable in Certificate Settings
  (stored in lab settings, default Classic): A Classic Navy/Gold,
  B Modern Minimal (white/teal geometric), C Royal Maroon/Gold (ornate),
  D Emerald Academic (mint/green). Same fields on all; selected design is
  used for single certificate download and the per-exam certificates ZIP;
  invalid design refused, teacher/student cannot change it.
- Small **"Generated by SecureAssess system"** footer on certificate,
  class results PDF and student marksheet PDF.
- Docs: `docs/RESULTS-CERTIFICATES.md` (easy English).
- Tests: backend +14 (maths/ties/absent/penalty, PDF auth+publish gates,
  four designs + footer + selected-design single/ZIP,
  ZIP contents, per-exam isolation, empty-ZIP 422, settings), frontend +5,
  E2E publish → Results PDF + Certificates ZIP + student marksheet.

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
