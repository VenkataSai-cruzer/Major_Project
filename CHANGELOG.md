# Changelog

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
