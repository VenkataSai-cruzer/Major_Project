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
  DevTools repeats deduped; warning count comes from the server.
- Waiting room waits for teacher Start (`startedAt`) or the scheduled
  window; no session/timer is created early.
- `mustChangePassword` enforced on API and socket.
- Correct-answer reveal during the exam is a teacher setting, default off.
- Certificate maximum counts the full exam, not only answered questions.

### Tests
- Backend: 189 -> 200 (11 new Phase 2 regression tests). Frontend: 4.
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
