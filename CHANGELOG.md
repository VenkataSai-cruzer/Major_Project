# Changelog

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
