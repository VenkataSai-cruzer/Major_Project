# Proctify Security Model (Phase 1)

Phase 1 delivers secure identity, role-based access control, candidate administration,
authenticated real-time channels, append-only audit logging and versioned database
migrations for Proctify (Secure Adaptive Digital Assessment).

The existing adaptive examination flow, violation detection, teacher dashboard,
projector mode and certificate generation are preserved. Phase 1.2 adds explicit
per-exam candidate eligibility and teacher-to-exam assignment (migration `007`).
Phase 2 work (LAN/network identity binding, exam-integrity hardening) is **not**
included.

## 1. Roles and permission matrix

| Capability | Admin | Teacher | Student |
|---|---|---|---|
| Sign in, view own profile, change own password | Yes | Yes | Yes |
| Register (self-service) | n/a | n/a | Creates `pending` account only |
| Create / import / approve / reject / suspend candidates | Yes | No | No |
| Issue activation or password-reset tokens | Yes | No | No |
| View audit log | Yes | No | No |
| View class roster | Yes | Yes | No |
| View a student profile | Yes | Yes | Own profile only |
| Create / update exams and questions, upload PDFs | Yes | Yes | No |
| Start / pause / resume / stop an exam, control students | Yes | Yes | No |
| Monitor sessions, violations, live progress | Yes | Yes | Own session only |
| Start an exam session, submit answers | No | No | Own session only |
| View results and certificate | Yes | Yes | Own results only |
| Staff socket channel | Yes | Yes | Forbidden |
| Create additional administrators | Bootstrap CLI only | No | No |

Authorization is enforced server-side in middleware and SQL predicates. The client
never chooses its own role, user ID, student ID, session ID, roll number, system
number or account status. Admin-only APIs are gated at router level
(`/api/admin/*`); ownership checks compare the authenticated `req.user.id` with the
stored row owner.

## 2. Authentication architecture

- **Password hashing:** bcrypt (existing `bcryptjs` dependency) with cost 12 by
  default (`BCRYPT_ROUNDS`), including a dummy-hash comparison on unknown accounts to
  reduce timing-based account enumeration. Hashes are re-generated on login when the
  configured cost rises.
- **Password policy (server-side):** minimum 10 characters, at least one letter and
  one digit, must not contain the roll number, e-mail local part or a name part, and
  must not be a known common password.
- **Access token:** JWT, HS256, 15-minute lifetime, issuer `proctify`, audience
  `proctify-web`, carrying `sub`, `role`, session ID (`sid`) and token version
  (`tv`). Delivered in the `proctify_at` **HttpOnly** cookie. The role is re-read from
  the database on every request; the claim is not trusted.
- **Refresh token:** opaque 256-bit random value, stored only as a SHA-256 hash in
  `auth_sessions`, 7-day lifetime, rotated on every refresh. Reuse of a rotated token
  fails. Delivered in the `proctify_rt` HttpOnly cookie scoped to `/api/auth`.
- **Revocation:** logout revokes the session row; password change, password reset,
  suspension, rejection and deactivation bump `users.tokenVersion` and revoke all
  sessions, so existing access and refresh cookies stop working immediately.
- **Cookies:** `HttpOnly`, `SameSite=Lax`, `Path=/` for access, `Path=/api/auth` for
  refresh, `Secure` when `COOKIE_SECURE=true` (always in production). No credential
  is stored in `localStorage` or `sessionStorage`.
- **Production fail-closed:** startup throws if `JWT_SECRET` is missing or shorter
  than 32 characters, or if `ALLOWED_ORIGINS` is empty. There is **no** fallback
  secret. In development only, an ephemeral random secret is generated per process.
- **Login throttling:** in-memory per-IP and per-identifier attempt limiter with a
  lockout window and `Retry-After` response. Failed logins return the same generic
  error for unknown users, wrong passwords and inactive accounts' credential phase.
- **CSRF:** Protection is layered and does not rely on a synchronizer token:
  1. **SameSite=Lax** on both auth cookies means browsers do not attach credentials to
     cross-site `POST`/`PATCH`/`DELETE` requests.
  2. **Origin allowlist** (`createOriginGuard` in `src/app.ts`) rejects any
     state-changing request whose `Origin` header is present but not in
     `ALLOWED_ORIGINS` with `403 ORIGIN_NOT_ALLOWED`, in production.
  3. **Credentialed CORS** only reflects allowed origins, so cross-origin JavaScript
     cannot read responses or send credentialed requests from other sites.
  4. Tokens are HttpOnly and never readable from JavaScript, so a script injected into
     another origin cannot replay them.

  Requests without an `Origin` header (same-origin navigations, non-browser API
  clients) are allowed; the cookie `SameSite` policy is what protects browser
  requests in that case. This is verified by `tests/security.test.ts`.

## 3. Account lifecycle

1. **Self-registration:** name, roll number, e-mail, department, system number and
   password. The account is created with `status = pending`; it cannot sign in or use
   the API until an administrator approves it. Duplicate roll numbers/e-mails are
   rejected (roll numbers are compared case-insensitively).
2. **Administrator-created accounts:** admins can create `student` or `teacher`
   accounts. A one-time activation token can be returned instead of a password.
   API-created administrators are rejected; use the bootstrap CLI.
3. **CSV import:** headers `name,rollNo,email,department,systemNo`. Headers such as
   `role` or `password` are rejected. Invalid rows are reported individually and do
   not abort the import. Imported candidates have no password, `pending` status and a
   one-time activation token.
4. **Approval:** `POST /api/admin/candidates/:id/approve` sets `active`; only then can
   the candidate sign in.
5. **Rejection / suspension:** blocks login, revokes all sessions and disconnects
   active sockets. Suspension is reversible via `activate`.
6. **Activation:** `POST /api/auth/activate` consumes a single-use, hashed,
   24-hour token and sets a password. Activation does **not** imply approval.
7. **Password reset:** public requests return a generic response and are audited only
   (no mail transport is configured). Administrators issue a one-time reset token;
   confirmation sets the new password and revokes all sessions.

One-time tokens are inspected before being consumed, so a rejected weak password does
not burn the token. Tokens are stored hashed and never written to logs or audit rows.

## 4. Administrator bootstrap

```bash
cd backend
npm run create-admin
# or:
ADMIN_PASSWORD='...' npm run create-admin -- --name "Owner" --roll-no ADMIN001 --email owner@example.edu
```

The CLI prompts for a hidden password, enforces the password policy and creates a single
`admin` account. There is no default administrator password and no HTTP endpoint that
creates or elevates administrators. If the account already exists, the CLI refuses to
overwrite it.

## 5. Database migrations, backup and rollback

Migrations are versioned in `backend/src/db/migrations.ts` and recorded in
`schema_migrations`. They run automatically at startup inside transactions (with
foreign-key checks around the users-table rebuild).

- `001` baseline schema
- `002` identity roles, account status, e-mail, token version (backward-compatible
  users rebuild; existing accounts keep their role and are **not** auto-promoted)
- `003` `auth_sessions`
- `004` one-time account tokens
- `005` append-only `audit_logs` + no-update/no-delete triggers
- `006` query indexes

**Backup (Phase 4):** automatic WAL-safe online backup every 2 min during
an exam (1–5 configurable), before launch/start, on finish and on startup,
to a configurable second-disk/NAS folder with retention, integrity checks,
history, and loud failure alerts + retry. Admin restore takes a safety
backup first. See `docs/BACKUP-RECOVERY.md`. Never copy only the `.db`
file — recent answers live in the `-wal` file.

**Before upgrading a real deployment:** stop the server and back up the SQLite
database, including the WAL files:

```bash
cp backend/data/secureassess.db   backup/secureassess.db
cp backend/data/secureassess.db-wal backup/ 2>/dev/null || true
cp backend/data/secureassess.db-shm backup/ 2>/dev/null || true
```

There are no down migrations. Rollback means restoring the pre-upgrade database file
with the previous application version. Migrations are additive and preserve rows;
the users table rebuild is the only structural rewrite, and it is verified with
`PRAGMA foreign_key_check`.

Each test file runs in its own process and `tests/setup.ts` creates a unique OS temp
directory per process (`fs.mkdtempSync`, prefix `proctify-test-`), runs migrations
against it, closes the SQLite handle on exit and deletes the directory. Test suites
therefore share no mutable database state, and running them in any order (or serially)
produces identical results. The real `backend/data/secureassess.db` is never touched.

## 6. Audit logging

`audit_logs` records authentication, registration, approval/rejection, suspension,
activation, password changes/resets and import summaries with actor, target, IP,
user-agent and sanitized metadata. `sanitizeMetadata()` drops any key matching
`/pass|secret|token|hash|cookie|authorization|otp|csrf/i` **at every nesting depth
(up to two levels)**, so plaintext passwords, bcrypt hashes, access/refresh JWTs,
activation and reset tokens, cookie values, `Authorization` headers and secrets nested
inside metadata objects cannot reach a row. `tests/security.test.ts` asserts this with
a nested payload, and `tests/audit.test.ts` asserts that real issued tokens never
appear in stored rows. SQLite triggers reject `UPDATE` and `DELETE` on audit rows.

This is append-oriented application behaviour. It is **not** tamper-proof against an
attacker with database-file or OS-level access. Ship audit rows to an external
immutable store if that threat is in scope.

## 7. Socket.IO

- The handshake authenticates using only the HttpOnly access cookie; client-supplied
  `auth` payloads, tokens, user IDs and roles are ignored.
- The server reloads the user, status, token version and session row before accepting
  a connection; suspended accounts and revoked sessions are refused.
- Student identity (name, roll, system number, user ID) is taken from the
  authenticated socket, never from violation payloads.
- Students may join only their own session (`WHERE id = ? AND studentId = ?`) and may
  not emit staff events; staff-only events return `auth:error` with `FORBIDDEN`.
- Students receive sanitized questions over the socket, without `correctOption` or
  `explanation`.
- Phase 2 will add LAN/network binding and exam assignment; the handshake/role checks
  are structured so a network-identity check can be added without changing clients.

### Exam-session security (Phase 1 fixes, migration 015)

The server is the authority for every examination rule; the student screen is
never trusted:

- **Served question only.** The server stores `currentQuestionId` per session
  and accepts an answer only for that question (`QUESTION_NOT_SERVED`
  otherwise), on both REST and socket paths. Refresh/reconnect returns the
  same question.
- **No question bank for students.** Exam reads require explicit candidate
  eligibility; students receive metadata only, never the bank or answer key.
  `/active/current` only returns an exam the account may sit or manage, and a
  teacher only sees/manages their own examinations.
- **Single-window lease.** One lease per session (login session + socket,
  30-second TTL refreshed by the 1-second heartbeat/answers, 10-second grace
  after a socket drops). A second login or second tab is blocked with
  `EXAM_SESSION_ACTIVE_ELSEWHERE`, audited, and alerted to the teacher.
  Refresh and spare-system recovery resume the same session and question
  after the lease expires.
- **Under-review release.** Start/join/refresh can never reactivate an
  `under_review` or `disqualified` session. Only the assigned teacher or an
  admin can release it (`POST /api/exam/session/:id/release`, audited).
- **Pause/stop on the server.** Teacher control state is persisted
  (`exams.controlState`). Answers are rejected while paused/stopped on both
  channels; pause freezes the server clock and resume shifts deadlines by
  the pause length (never past the scheduled window end); stop finalizes all
  sessions. Every control action requires the assigned/creating teacher or
  an admin.

### Exam-session security (Phase 2 fixes, migrations 016-017)

- **Result publish gate.** After a final state, a student sees no score,
  answer breakdown or certificate until the teacher publishes results
  (`RESULTS_NOT_PUBLISHED`); assigned staff always see the full record.
- **Final-state guard.** Violation/complete events after submit change
  nothing: status, end time, violation count and score are frozen.
  Under-review sessions cannot self-complete.
- **One next-question logic.** REST and socket share the adaptive engine
  (difficulty fallback + level transition), so an empty difficulty pool
  never completes the exam early on one channel only.
- **Minimum questions.** An adaptive exam cannot activate without at least
  one question per difficulty (`EXAM_TOO_FEW_QUESTIONS`), and an empty exam
  cannot create a student session.
- **Violation dedupe.** One tab-switch incident (blur + visibility +
  fullscreen-exit within 5s) counts once; same-type repeats within 10s
  (e.g. the DevTools size check) are deduped. The warning count shown to
  the student is the server count and survives refresh.
- **Waiting room waits.** A new session/timer starts only after the teacher
  presses Start (`exams.startedAt`, migration 016) or the scheduled window
  opens (`EXAM_NOT_STARTED` otherwise). Resuming an existing session is
  always allowed. With several assigned active exams, the earliest
  scheduled one is chosen deterministically.
- **Temporary passwords.** `mustChangePassword` accounts can only view
  themselves, change password, or log out — API and socket alike
  (`PASSWORD_CHANGE_REQUIRED`).
- **Answer reveal setting.** Correct answer/explanation during the exam is
  a teacher setting (`exams.revealAnswers`, migration 017), default OFF for
  graded/NPTEL-style exams; enable only for practice.
- **Certificate maximum.** Certificate and completion screen use the full
  exam maximum (all questions), not only answered questions.

### Teacher launch + exit alerts (migration 022)

- **Launch is not Start.** `exams.launchedAt` opens the room: student PCs
  with the waiting page open show identity + exam details full-window with
  no Start button. The server creates no session and serves no question
  while launched-but-not-started (`EXAM_NOT_STARTED` on session start,
  next-question and socket join, even if the schedule opened).
- **Per-PC launch truth.** Student acks are stored (`exam_launch_acks`);
  teacher status lists launched / waiting-page-open / not-open-offline by
  seat and student, with counts and retry. A closed browser cannot be
  launched by the server alone and is reported, never assumed; PCs with
  the Lab Agent (below) are launched by the agent instead.
- **Exit/key alerts.** Tab/window switch, fullscreen exit, Alt+Tab,
  Windows/Meta key, Ctrl+W, Alt+F4, Ctrl+T/N, Ctrl+P, F12/DevTools,
  right-click, copy/cut/paste, text selection, PrintScreen/Ctrl+Shift+S
  (where the browser reports the key) and extended display (where Chrome
  reports it) are recorded with incident dedupe (one exit = one warning),
  shown live to the teacher with warning count, and audit-logged. A phone
  photo or an OS screenshot that never reaches the page cannot be detected
  by a browser.

### Lab-only lock (Phase 3, migration 018)

- **Enrollment.** Admin bulk-creates the lab's computers (e.g. 70 PCs); each
  gets a one-time enrollment code (SHA-256 hash at rest, 7-day expiry,
  rate-limited redeem). Opening the enroll link on that PC issues the long
  device credential to that browser once; the code dies. Re-issuing +
  re-enrolling rotates the credential and kills copies of the old one.
  Pending PCs do not activate enforcement, so setup cannot lock students out
  mid-rollout; enforcement (auto) starts at the first approved PC, and admin
  can force on/off (`lab_settings.deviceEnforcementMode`).
- **Device proof everywhere.** Student app sends `x-device-id` +
  `x-device-credential` on every exam API call and socket connect (handshake
  auth for WebSocket). Server verifies against the stored hash on REST and
  socket; revocation takes effect on the next event.
- **One student = one computer = one window.** The session binds to the
  first approved PC (`exam_sessions.deviceDbId`). Another PC is blocked
  (`EXAM_DEVICE_MISMATCH`, teacher alert) unless the assigned teacher/admin
  approves a transfer; then the same session/answers/deadline rebind to the
  spare PC and the old lease dies. One PC cannot host two live sessions, so
  a copied credential cannot run a parallel attempt.
- **Network + workstation gates** run before device checks on every exam
  API/socket event: outside lab CIDR, phone/tablet, and unenrolled personal
  laptop each get a distinct clear error code and audit row.
- **Setup helper.** `GET /api/device-status` shows detected client IP,
  lab-network result and a suggested /24 so admin needs no IP knowledge.
- **Auto-update.** Apps are served by the lab server; HTML shells are
  `no-cache`, hashed assets immutable. Refresh on any of the 70 PCs is the
  update; nothing is installed on student PCs.
- **Honest limit.** A browser-stored credential is copyable by a determined
  student with devtools. Binding + one-window + audit + rotation contain it.
  The Lab Agent (below) removes the long-lived key from the browser.
  Do not claim browser enrollment alone is copy-proof.

### Lab Agent (migration 023)

- **Separate agent credential**, issued by redeeming the same one-time
  enrollment code pool, stored outside the browser (Windows
  `%ProgramData%` ACL SYSTEM+Admins; Linux `/etc` mode 600). Revoking the
  PC stops the agent (`DEVICE_NOT_APPROVED`) and kills both credentials.
- **Fixed command set only** (`launch`/`close`/`ping`/`update`) queued per
  PC with unique nonce + 10-minute expiry; the agent refuses replays,
  expired commands and unknown types, builds the launch URL itself from
  its enrolled server origin, and acks ok or a clear error per PC.
  No arbitrary command/URL execution.
- **Browser handoff.** Each launch carries a one-time code in the URL
  fragment; the page exchanges it for a freshly rotated device credential
  and strips it from the address bar, so a credential copied before the
  launch stops working.
- **Heartbeat + status.** Agent version/state/last-seen on the device row;
  teacher launch panel shows agent installed/online/version and the last
  launch command result per PC.
- **Auto-update from the lab server only**, hash-verified bundle, staged
  and applied on restart, never during an exam. The hash detects
  corruption; it is not a code signature — the bundle is fetched only
  from the enrolled server with the device credential over the lab LAN.

## 8. Deployment requirements

- Serve the frontend and API over **HTTPS** in any real deployment. Set
  `COOKIE_SECURE=true`, a strong 32+ character `JWT_SECRET`, and an explicit
  `ALLOWED_ORIGINS` list.
- Keep `NODE_ENV=production`; this enables Secure cookies, the Origin allowlist and
  fail-closed secret validation.
- Terminate TLS at a reverse proxy and forward `X-Forwarded-Proto`; Express trusts one
  proxy hop in production.
- Restrict access to the SQLite file and `backend/uploads/` to the service account.
- Source PDFs under `/uploads` are staff-only (teacher/admin). Student and anonymous
  requests receive 401/403.


### Strong lock: Safe Exam Browser (Phase 5, migration 026)

- Per-exam lock mode: `browser` (Chrome kiosk via agent) or `seb`. SEB exams
  require valid SEB Config Key proof (`SHA256(URL + ConfigKey)`, header or
  SEB JS API) on session start, question fetch, answer submit and socket
  join; Chrome/direct API gets `SEB_REQUIRED` and no question. Optional
  pinned Browser Exam Key adds the RequestHash check.
- Server generates the .seb config (hashed teacher quit password, URL
  filter to lab server, no toolbar/taskbar/reload); Config Keys are stored
  server-side only and cleared on quit-password rotation.
- Agent launches SEB with a fresh server config; missing SEB is a named,
  acked error. Browser fallback only on explicit teacher opt-in, named in
  the launch panel — never a silent downgrade.
- Honest limit: SEB cannot stop phone photos/second devices; invigilation
  still required. Real Windows pilot required before graded use.
  Guide: `docs/STRONG-LOCK-SEB.md`.

### Development exceptions

`NODE_ENV=development` (the default) allows HTTP cookies (`Secure` off) and accepts
any CORS origin so Vite/LAN pilot hosts work without pre-registration. This is
intentional for local development and **must not** be used in production. The server
prints a warning when cookies are not Secure.

## 9. Automated tests

```bash
npm run test:all  # typecheck + backend tests + build, from the repo root
npm test          # backend tests only (189 tests; each file gets its own temp SQLite DB)
npm run typecheck
npm run build
```

GitHub Actions CI (`.github/workflows/ci.yml`) runs install, typecheck,
backend tests and build on every push and pull request. Exam-security
regression tests live in `backend/tests/examSecurityPhase1.test.ts`: one
exploit-blocked plus normal-flow test per Phase 1 fix.

Coverage includes valid/invalid/suspended logins, expired and tampered JWT handling,
logout and refresh rotation, throttling, password policy, session invalidation on
password change, production config fail-closed, approval/rejection/suspension, CSV
validation and privilege rejection, activation/reset token lifecycle, role and
ownership authorization, client-role injection, unauthenticated API access,
socket authentication, spoofed violation identity, cross-session join attempts, staff-
event rejection, answer-key non-disclosure, audit success/failure coverage, nested
secret redaction, append-only enforcement, unauthorized-Origin rejection for
POST/DELETE/PATCH, allowed-Origin acceptance, safe-method exemption, SameSite/HttpOnly
cookie attributes, production Secure-cookie configuration, and credential-free API
responses (no `passwordHash` or `tokenVersion`).

## 10. Known limitations / Phase 2 decisions

- **Argon2id** is preferred in the specification. The project already ships
  `bcryptjs`; Argon2id would add a native dependency/build risk. bcrypt cost 12 is used
  behind a single password service, so the algorithm can be swapped with rehash-on-
  login later.
- **Throttling is in-memory** and per process. It resets on restart and does not span
  replicas. A shared store (Redis) is a Phase 2/deployment decision.
- **No e-mail delivery.** Password reset requests are audited, not e-mailed;
  administrators issue reset tokens out of band.
- **Exam candidate eligibility is explicit.** An exam has an `assignedTeacherId`
  (migration `007`). A student may start an exam only when the exam is assigned to a
  teacher **and** an `exam_candidate_eligibilities` row grants that student access;
  otherwise `POST /api/exams/:id/start` returns `403 EXAM_UNASSIGNED`. There is no
  implicit eligibility when `assignedTeacherId` is `NULL`.
- **Teacher-to-exam assignment exists** for eligibility purposes, but there is still no
  fine-grained ownership model for controlling an exam beyond `createdBy`.
- **System numbers are stored account attributes**, not verified network identity. Phase 2 LAN restriction will bind them to the lab network.
- **Staff sockets are checked at connect time**; a session revoked mid-connection is
  enforced on the next HTTP request or socket handshake. Suspending an account
  disconnects that account's active sockets.
- **Audit rows are append-only at the application/SQLite-trigger level**, not
  cryptographically tamper-evident.
- **No MFA and no database encryption at rest.** CSRF protection is SameSite=Lax plus
  the production Origin allowlist (no synchronizer token); this is sufficient for the
  cookie design but is not defense against an attacker who controls a subdomain of an
  allowed origin.
- **Browser proctoring is deterrent-level**; OS-level screenshots and network-level
  cheating are outside Phase 1.

## 11. Manual verification checklist

1. Start the backend with a fresh `.env` (copy `backend/.env.example`), run
   `npm run create-admin`, then start the frontend.
2. Register a student at `/register`; confirm login is refused with "pending approval".
3. Sign in as admin, approve the candidate, then confirm student login succeeds.
4. Import a CSV with one valid and one duplicate row; confirm one candidate is created,
   the duplicate is reported and no admin/teacher is created.
5. Activate an imported candidate, confirm login remains "pending" until approval.
6. As a student, call `/api/admin/candidates` and `/api/students/<other-id>` in the
   browser console; both must return 403.
7. Suspend the student as admin; confirm their open app is logged out/socket
   disconnected and login is refused.
8. Open two browsers with the same account, change the password in one; the other
   must be signed out on its next request.
9. Start an exam and confirm students still receive adaptive questions and teachers
   still receive violations, progress and completion events.
10. Confirm `/api/admin/audit-logs` shows login, approval and suspension events with no
    passwords or tokens.

## 12. Explicitly out of scope for Phase 1

LAN/network restriction, per-exam assignment/eligibility, OS/browser lockdown,
screenshot prevention, external audit shipping, multi-factor authentication and
e-mail delivery. No Phase 2 implementation has been started; owner approval is
required before it begins.

## Admin URL hardening

Knowing `/admin` gives nothing: admin login and admin APIs require the
console/server device (or localhost), correct admin password, and are
rate-limited with temporary lockout after repeated failures. Admin login
success/failure is audit-logged. Teacher/student accounts are rejected on
the admin portal. Staff login is blocked on enrolled student PCs; student
exam is blocked on the console PC. Seating excludes the console PC.
