# E2E Coverage — Button / Feature Inventory

Inventory of every user-facing button and feature in the three apps
(student/portal, teacher, admin), what feedback the user gets, and where it
is covered. `E2E` rows in the main flow are exercised by
`e2e/exam-flow.spec.ts` (admin creates teacher, student registers, admin
approves, teacher password change, exam + questions, assign, waiting,
Start, answer, tab-switch warning, second tab blocked, refresh resume,
pause/resume, finish, publish gate, publish, certificate download, plus
wrong-login error). Rows outside that flow keep their backend/component/
manual coverage until more specs land — nothing is silently untested.

Rule for every row (Venky's requirement): a click must end in a visible
result — loading/disabled state, then a success toast or a clear error toast
with the server's message and a way to retry. Nothing stops silently.

Coverage key:

- `E2E` — Playwright end-to-end (real browser + backend)
- `component` — Vitest/Testing Library component test
- `backend` — backend test suite already covers the server behaviour
- `manual` — needs a real lab device/network; verify by hand in the lab pilot

Cross-cutting feedback (all three apps):

| Feature | Where | Feedback behaviour | Coverage |
|---|---|---|---|
| Render crash | every route | ErrorBoundary fallback screen ("Something went wrong") + **Reload page** button; never a blank page | component |
| Unhandled promise / script error | every route | Error toast "Something went wrong. Please try again…" (deduped) | manual |
| Socket disconnect | student exam, waiting room, teacher dashboard | Red "Connection lost" banner + **Reconnect** button; auto-reconnect never gives up; re-joins session/teacher room on reconnect | E2E |
| Session expired (401 after refresh fails) | every protected route | Redirect to that portal's login with "Your session expired" toast | E2E |
| Server unreachable on load (`/auth/me` network/5xx) | every route | Error toast "Cannot reach the server…" (401 still means simply signed out) | E2E |
| Wrong-role / cross-app route | all | Full navigation to the correct app's home | E2E |
| Unknown route | all | Redirect to portal/login (student), `/teacher`, or `/admin` | E2E |

## Student / portal app (`frontend/src/main.tsx`)

| Feature / button | Route | Feedback behaviour | Coverage |
|---|---|---|---|
| Admin / Teacher / Student portal cards | `/login` | Navigate to that portal's login | E2E |
| **Enter student portal** (sign in) | `/student/login` | Disabled + "Signing in…" → success toast + waiting room; error toast with server message (inactive account, rate limit, wrong password, server down) | E2E |
| **Other portals** | `/student/login` | Back to `/login` | E2E |
| **Request student account** | `/student/login` | Goes to `/register` | E2E |
| **Submit Registration** | `/register` | Disabled + "Submitting…" → "Registration Submitted" screen; validation + server error toasts | E2E |
| **Back to Sign In / Already registered? Sign in** | `/register` | Navigate to login | E2E |
| **Activate Account** | `/account/activate?token=…` | Disabled + "Saving…" → success screen/toast; missing-token, short-password, mismatch, server error toasts | E2E |
| **Reset Password** | `/account/reset?token=…` | Same as activate | E2E |
| **Go to Sign In / Back to sign in** | account token pages | Navigate to login | E2E |
| Waiting room (no button; auto-start) | `/student` | Connected/Offline chip + connection banner; "Exam is starting!" toast → exam; start failure = server-message toast and stays waiting (poll retries every 5 s); repeated server-unreachable polls toast once | E2E |
| Published results list | `/student` | Shows published scores; load failure toasts (not silently empty) | E2E |
| **Logout** (waiting room) | `/student` | Signs out locally even if server unreachable → `/login` | E2E |
| Lab workstation gate | `/student`, `/student/exam/:id` | Phone/tablet/narrow screen → "Laboratory computers only" screen, no exam rendered | E2E + backend |
| Instructions **Dismiss** | `/student/exam/:sessionId` | Hides instructions card; instructions load failure toasts | E2E |
| Answer option select | `/student/exam/:sessionId` | Selected state; disabled after answering | E2E |
| **Save & Next** (submit answer) | `/student/exam/:sessionId` | Disabled until option chosen and while saving; "Saving…/Saved n s ago" indicator; success = next question (+ result if reveal mode); `answer:error` (paused/stopped/expired/already answered/not served) = specific error toast, saving cleared for retry; offline click = error toast, nothing sent; no server reply in 10 s = error toast + retry allowed | E2E + backend |
| Exam paused overlay | `/student/exam/:sessionId` | Full-screen "Exam paused" until teacher resumes (also re-shown after refresh/reconnect while paused) | E2E |
| Violation warning | `/student/exam/:sessionId` | Warning overlay with server count/threshold; under-review warning toast | E2E + component |
| Level-up overlay | `/student/exam/:sessionId` | Shown on difficulty increase | manual |
| Session join failure | `/student/exam/:sessionId` | Error card with reason (already open elsewhere / under review / forbidden) + **Reload page**, not an endless spinner | E2E |
| Timer expiry / force submit | `/student/exam/:sessionId` | Toast ("Time is up!"/"Exam submitted") → complete page | E2E + backend |
| **Download Certificate** | `/student/complete/:sessionId` | Disabled + "Generating…" → PDF download + success toast; failure = server's real message parsed from blob error (e.g. violation threshold), error toast | E2E + backend |
| Result load failure | `/student/complete/:sessionId` | Error card + **Retry** + **Return to Portal**, not an endless spinner | E2E |
| **Return to Portal** | `/student/complete/:sessionId` | Back to `/student` waiting room | E2E |
| Unpublished results state | `/student/complete/:sessionId` | "Results are not published yet" card; no score/certificate shown | E2E |
| **Update Password** | `/account/settings` | Disabled + "Updating…" → success toast; validation + server error toasts | E2E |
| **Back / Sign Out** | `/account/settings` | Navigate home / sign out → login | E2E |

## Teacher app (`frontend/src/apps/teacherMain.tsx`)

| Feature / button | Route | Feedback behaviour | Coverage |
|---|---|---|---|
| **Sign in to Teacher Portal** | `/teacher/login` | Disabled + "Signing in..." → welcome toast + dashboard; server-message error toasts (rate limit, server down) | E2E |
| **Choose a different portal** | `/teacher/login` | Back to portal select | E2E |
| Exam list load | `/teacher` | Failure = error toast + inline banner with **Retry** (not a silently empty list) | E2E |
| **New Exam** → **Create Exam** / Cancel / ✕ | `/teacher` modal | Disabled + "Creating..." → success toast, list reloads; failure = server-message toast, modal stays open | E2E |
| Exam selector dropdown | `/teacher` | Selects exam for controls/candidates/results/upload | E2E |
| **Start Exam** | `/teacher` | Disabled while pending/offline; success toast only on server `teacher:control_ack`; rejection (`control:error`: too few questions incl. missing levels, not assigned teacher, not found) = specific error toast; no ack in 8 s = error toast + retry | E2E + backend |
| **Pause** | `/teacher` | Same ack/error behaviour; controls then show **Resume** (derived from `controlState`, survives reload) | E2E |
| **Resume** | `/teacher` | Same ack/error behaviour | E2E |
| **Stop** (confirm dialog) | `/teacher` | Confirm → ack-based toast, exam list reloads | E2E |
| **Upload PDF** (no exam selected) | `/teacher` | Error toast "Select an exam first" | E2E |
| **Generate Questions** / Remove file / Cancel / **Done** | `/teacher` modal | Disabled without file / while "Generating..."; success toast with count + result screen; non-PDF and server errors toast | E2E |
| **Candidates / Results / View** | `/teacher` | Navigate to exam sub-pages | E2E |
| **Projector Mode** | `/teacher` → `/projector` | Live student grid + violations; Live/Disconnected chip; re-joins on reconnect (no silent freeze) | E2E |
| **Account / Logout** | `/teacher` | Navigate / sign out → teacher login | E2E |
| Student joined / violation / security alert | `/teacher` | Toasts + student cards + violation feed update live | E2E |
| Student card **Release** (under review) | `/teacher` | Disabled while releasing → success toast + card back to active; failure = server-message toast | E2E + component |
| Student card **Submit** (force submit) | `/teacher` | Ack-based toast; `control:error`/timeout/offline = error toast (no fake success) | E2E + component |
| Empty student grid | `/teacher` | "Waiting for students to connect..." empty state | E2E |
| **Back to Dashboard / Results / Candidates / Add Question** | `/teacher/exam/:examId` | Navigate / open add-question form | E2E |
| Exam/questions load failure | `/teacher/exam/:examId` | Error toast + inline banner with **Retry** (not "Loading..." + 0 questions forever) | E2E |
| **Save settings** (schedule/instructions/negative marking/reveal) | `/teacher/exam/:examId` | Disabled + "Saving..." → success toast; end-before-start and server errors toast | E2E |
| **Add Question** (form submit) / **Correct** option toggle / Cancel / ✕ | `/teacher/exam/:examId` modal | Disabled + "Adding..." → success toast, question appears; failure = server-message toast, form stays | E2E |
| Delete question (trash icon) | `/teacher/exam/:examId` | Disabled while deleting → success toast, row removed; failure = server-message toast, row stays | E2E |
| Empty difficulty sections | `/teacher/exam/:examId` | "No easy/medium/hard questions yet" empty states | E2E |
| **Refresh / Questions / Dashboard** | `/teacher/exam/:examId/candidates` | Reload (spinner) / navigate; load failure toasts, empty states shown | E2E |
| Candidate search + select checkboxes | candidates page | Filters list; "No students match this search." empty state | E2E |
| **Select all shown / Clear** | candidates page | Selection updates; Clear disabled when nothing selected | E2E |
| **Assign N** (selected) | candidates page | Disabled when none selected/while "Assigning..." → success toast with count, list reloads; server error toast | E2E |
| **Assign department** | candidates page | Disabled without department/while assigning → success toast with count; server error toast | E2E |
| Remove candidate | candidates page | Confirm dialog → disabled while removing → success toast; server error toast | E2E |
| **Publish results / Hide from students** | `/teacher/exam/:examId/results` | Confirm → disabled while publishing → success toast, state flips; server error toast | E2E |
| **Results CSV / Attendance / Violations** downloads | results page | Disabled while exporting ("Exporting...") → file download + success toast; failure = server message parsed from blob error | E2E + backend |
| **Refresh / Questions** | results page | Reload (spinner) / navigate; load failure toasts; "No candidates assigned…"/"No lifecycle events…" empty states | E2E |
| **Update Password / Back / Sign Out** | `/teacher/account` | Same as student account settings | E2E |

## Admin app (`frontend/src/apps/adminMain.tsx`)

| Feature / button | Route | Feedback behaviour | Coverage |
|---|---|---|---|
| **Sign in to Admin Portal** | `/admin/login` | Disabled + "Signing in..." → welcome toast + dashboard; server-message error toasts | E2E |
| **Choose a different portal** | `/admin/login` | Back to portal select | E2E |
| **Infrastructure / Account / Logout** | `/admin` | Navigate / sign out → admin login | E2E |
| **Candidates / Audit Log** tabs | `/admin` | Switch lists; each load failure toasts (401/403 handled by session redirect) | E2E |
| Candidate search + status/role filters | `/admin` | Debounced reload; empty state when no matches | E2E |
| **Refresh** (candidates / audit) | `/admin` | Reload list | E2E |
| **New Account** → **Create Account** / Cancel / ✕ | `/admin` modal | Disabled + "Creating..." → success toast; validation + server error toasts | E2E |
| **Approve / Reject** (pending) | `/admin` | Disabled while busy → success toast naming the candidate, list reloads; server error toast | E2E + backend |
| **Suspend / Restore** | `/admin` | Same busy/success/error behaviour | E2E |
| **Invite / Reset link** | `/admin` | Disabled while busy → link dialog; server error toast | E2E |
| **Copy / Copy Link / Close** (token dialog) | `/admin` | "Link copied" toast, or "Copy failed. Select the link manually." | E2E |
| **Import CSV** | `/admin` | No file = error toast; disabled + "Importing..." → success toast with created count + import summary; server error toast | E2E |
| **Open** (section cards) / **Refresh** / **Server** / **Admin** | `/admin/infrastructure/overview` | Navigate; refresh disabled/spinner while loading; load failure toasts | E2E |
| **Overview / Equipment / CCTV / Server / Refresh / Admin** | `/admin/infrastructure` | Navigate / reload (spinner); load failure toasts | E2E |
| **Create profile / Save changes** / Cancel (network profile) | `/admin/infrastructure` | Disabled + "Saving..." → success toast; validation + server error toasts | E2E |
| **Activate** (network profile) | `/admin/infrastructure` | Disabled when active/while "Activating..." → success toast; server error toast | E2E + backend |
| **Roll back to previous** | `/admin/infrastructure` | Confirm → success toast; disabled when no previous profile; server error toast | E2E |
| **Register and issue credential** | `/admin/infrastructure` | Disabled + "Registering..." → success toast + issued-credential panel; validation/server errors toast | E2E |
| **Copy / Dismiss** (issued credential) | `/admin/infrastructure` | Copied toast or manual-copy error toast / hides panel | E2E |
| **Approve / Revoke / Rotate credential** (lab device) | `/admin/infrastructure` | Disabled while busy → success toast; server error toast | E2E + backend |
| **Check all / Refresh / Infrastructure** | `/admin/cctv` | Check-all disabled when empty/while polling → summary toast (checked/reachable/unreachable); load failure toasts | E2E + manual (real NVR) |
| **Check now / Edit / Enable / Disable** (CCTV device) | `/admin/cctv` | Busy/disabled states → success toasts; server error toasts | E2E + manual |
| **Register device / Save changes** / Cancel | `/admin/cctv` | Disabled + "Saving..." → success toast; validation/server errors toast | E2E |
| **Poll all / Refresh / Infrastructure** | `/admin/equipment` | Same pattern as CCTV | E2E + manual (real equipment) |
| **Poll now / Edit / Enable / Disable** (equipment) | `/admin/equipment` | Busy/disabled states → success toasts; server error toasts | E2E + manual |
| **Register equipment / Save changes** / Cancel | `/admin/equipment` | Disabled + "Saving..." → success toast; validation/server errors toast | E2E |
| **Refresh / Overview** | `/admin/server` | Reload disabled/spinner; load failure toasts; health sections show empty/error states | E2E |
| **Update Password / Back / Sign Out** | `/admin/account` | Same as student account settings | E2E |

## Intentionally quiet paths (reviewed, not silent failures)

- **Logout** when the server is unreachable: local sign-out still completes
  and navigates to login — the user sees the result either way.
- **Fullscreen request** rejected by the browser (no user gesture yet):
  exam continues; leaving fullscreen is still detected and warned.
- **Token refresh** failure: caller redirects to login with the
  "session expired" toast.
- **Waiting-room poll** single failures: retried every 5 s; only repeated
  failures toast, so "exam not started yet" is not an error.


## Running E2E

```bash
npm run test:e2e        # build + Playwright (seed admin, temp SQLite DB)
npm run test:e2e:only   # Playwright only, app already built
npx playwright install chromium   # one-time browser download
```

The config uses the full Chromium build (`channel: 'chromium'`) because the
headless-shell download is blocked in some environments. Screenshots, video
and trace are kept on failure under `test-results/`.

## CI job (add manually — Muse lacks Workflows permission)

Add this step to `.github/workflows/ci.yml` after the build step:

```yaml
      - name: Install Playwright Chromium
        run: npx playwright install --with-deps chromium
      - name: End-to-end tests
        run: npm run test:e2e:only
      - name: Upload E2E failure artifacts
        if: failure()
        uses: actions/upload-artifact@v4
        with:
          name: playwright-results
          path: test-results/
```

## Phase 3 additions
| Feature | Coverage |
|---|---|
| Bulk create lab PCs + enrollment links | E2E lab-phase3 (click) |
| Enroll student PC + spare PC via link | E2E lab-phase3 (click) |
| Registry import once, section exam | E2E lab-phase3 (API) + backend tests |
| Seating assign + approve identity | E2E lab-phase3 (click) |
| Shuffle/roll seating, proxy blocks | Backend antiProxySeating tests |
| Console/student PC, admin console-only | Backend labOnlyPhase3 tests |
| Teacher PC transfer | Backend tests + frontend StudentCard tests |
