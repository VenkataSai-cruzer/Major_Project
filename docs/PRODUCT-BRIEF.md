# SecureAssess — Product Brief

**Scope of this document:** what was originally envisioned, what physically exists in the repository today, and where the two still differ. Written from the actual code (14 migrations, 59 backend modules, 34 frontend components/pages), not from the pitch.

---

## 1. The initial idea (as recorded in the project)

The starting concept was an **anti-cheat adaptive assignment portal** for a computer laboratory:

- One teacher, a handful of students (the original README said 1 + 7) on a **local LAN**.
- An **adaptive examination**: question difficulty moves easy → medium → hard depending on how the student answers.
- **Cheating deterrence** through browser-level monitoring — tab switches, copy/paste, DevTools, fullscreen exit — streamed live to the teacher.
- A **live teacher dashboard** plus a **Projector Mode** so the whole class's integrity state is visible at the front of the room.
- **PDF upload → AI question generation**, with a rule-based fallback when no AI key exists.
- **Certificates with a QR code** for students who pass.
- The whole thing running from a teacher's laptop with **no external database server**.

That is the idea. Everything below is what it grew into once security, eligibility, network identity and administration were taken seriously.

---

## 2. What the product actually is now

SecureAssess is a **three-portal, server-authoritative examination platform** with a security plane, an infrastructure plane and an examination plane. It is no longer "a proctored quiz app with a nice dashboard"; it is closer to a small exam management system with an audit trail.

### 2.1 Identity and access control (built, tested)

| Capability | State |
|---|---|
| Access token | JWT HS256, 15 min, `HttpOnly` cookie, role re-read from DB every request |
| Refresh token | Opaque 256-bit, stored as SHA-256 hash, 7 days, rotated on every use, reuse rejected |
| Revocation | Session rows revoked on logout, password change/reset, suspension, rejection |
| Password hashing | bcrypt cost 12, rehash-on-login when cost rises, dummy-hash compare against account enumeration |
| Password policy | Server-side: 10+ chars, letter + digit, no roll number / e-mail local part / name part, common-password blocklist |
| Login throttling | Per-IP and per-identifier in-memory limiter with `Retry-After` |
| CSRF | SameSite=Lax cookies + production Origin allowlist + credentialed CORS (no synchronizer token) |
| Account lifecycle | Self-registration → `pending`; admin approve / reject / suspend / activate; CSV bulk import |
| One-time tokens | Hashed, 24 h, single-use; inspected before consumption so a weak password doesn't burn the token |
| Admin bootstrap | CLI only (`npm run create-admin`); no HTTP route creates or elevates an admin |
| Production safety | Refuses to start without 32+ char `JWT_SECRET` and non-empty `ALLOWED_ORIGINS` |

### 2.2 Examination authoring and eligibility

- Exams with duration, total marks, schedule, student instructions and **negative marking** (0 / 0.25 / 0.33 / 0.5 / 1 of a question's points).
- Question bank with three difficulties; manual entry and **PDF upload → AI generation** (OpenAI) with a deterministic rule-based fallback.
- **Explicit eligibility**: an exam needs an assigned teacher *and* a roster row. No implicit access when the teacher field is empty.
- **Batch assignment** by department, with an optional system-number range, capped at 500 per call and audited.
- **Server-authoritative deadline** (migration `012`): the client clock is irrelevant.
- Ownership model: admins manage everything; a teacher only what they created or were assigned. Enforced in SQL/middleware, not by hiding buttons.

### 2.3 The examination runtime

- Adaptive engine: correct answer escalates difficulty, wrong answer de-escalates, stopping at the ends of the scale.
- Answers persist server-side; a student who closes the browser and signs back in resumes with saved answers intact.
- **One shared scoring module** used by both the REST answer path and the Socket.IO answer path, so the two cannot diverge.
- Negative marking clamps the cumulative score at 0, and the negative `pointsEarned` is shown to the student honestly rather than silently zeroed.
- Submission on question exhaustion, deadline expiry, or teacher stop.

### 2.4 Proctoring

Browser-signal monitoring for: tab switch, window blur, copy/cut/paste, right-click, DevTools (size delta + shortcuts), PrintScreen, multiple tabs, fullscreen exit, filtered keyboard shortcuts.

Each violation is timestamped, attributed to the **authenticated** socket's session (never a client-supplied identity), stored, audited and broadcast to staff. Students see a warning overlay; the teacher sees a live feed; Projector Mode shows a class-wide feed readable at projection distance.

### 2.5 Network and device gating

- `LAB_SUBNET_CIDRS` is the hard environment boundary.
- Admin-managed **network profiles** may select or *narrow* that boundary, never widen it. An invalid or widening profile fails closed to the environment boundary rather than being applied.
- **Laboratory computer inventory** with per-device credentials, approve / revoke / rotate, and a heartbeat endpoint.
- Student exam routes pass through **LAN gate → device gate**. Staff and admins are exempt. Denials are audited (`EXAM_NETWORK_DENIED`, `DEVICE_AUTH_FAILED`).
- Device enforcement activates as soon as any computer exists in the inventory.

### 2.6 Infrastructure monitoring (admin plane)

Five admin surfaces: Infrastructure overview, Network profiles, Laboratory computers, Network equipment, CCTV devices, plus Server health.

- Router/switch and camera checks are **TCP reachability polling** with configurable adapters.
- Server health: CPU, memory, disk, database state.
- `mock` adapters are **refused in production** on purpose.
- Monitoring failures cannot affect start / save / submit — the planes are separated.

### 2.7 Results, reporting, certificates

- Results page with per-student score, accuracy, violations, penalty and session state.
- **Publication gate**: until results are published, the student completion screen withholds score, accuracy, certificate and confetti (violations and time are still shown).
- **Two CSV reports**: attendance register and violation incidents, aggregated per student, with BOM + CRLF for Excel.
- Certificates with a verification QR code.
- **Append-only audit log** (SQLite triggers reject UPDATE/DELETE) with recursive secret redaction at every nesting depth.

### 2.8 Frontend surfaces actually present

Portal selector; separate admin / staff / student logins; registration; account settings; one-time token page; admin dashboard + 5 infrastructure pages; teacher dashboard, exam setup, candidates, results, projector mode; student waiting room, exam portal, completion.

### 2.9 Verification status

- Backend: **175 tests / 25 suites, 0 failures**; `tsc --noEmit` clean; production build clean.
- Frontend: production build clean (one pre-existing chunk-size warning).
- Migrations `001`–`014`, all additive.
- Committed as a single Phase 2C–2I commit; the brief itself is documentation only.

---

## 3. Idea vs reality — the honest gap list

These are properties of the current build, not bugs to be discovered later.

| Original promise | Reality |
|---|---|
| "Device gating" | Server side is complete, but **there is no Lab Agent**. Nothing on the student PC supplies device credentials, so registering real computers would block every student. The pilot doc explicitly says not to register PCs yet. |
| "CCTV monitoring" | TCP reachability only. No video, no ONVIF session, no recording access, no movement or eye-tracking analytics. |
| "Equipment monitoring" | TCP reachability only. No SNMP health, no configuration control. |
| "Anti-cheat" | Deterrent-level browser signals. A second device, a VM, or an OS-level screenshot is outside what a browser can stop or prove. |
| "LAN restriction" | An IP inside the subnet does not prove physical connection to lab Ethernet. |
| "Adaptive" | Rule-based difficulty ladder, not IRT or calibrated item response. |
| "Certificates" | Generated locally with a QR code; no external verification service. |
| "Scales to the lab" | SQLite, single process, in-memory throttling. **Capacity has never been measured** — the 50-machine target is a target, not a result. |
| "Secure" | No MFA, no encryption at rest, no e-mail delivery (reset tokens are issued out of band), audit is tamper-resistant at the app/trigger level but not cryptographically tamper-evident. |

Additional known limits: no partial credit within a question, batch assignment covers one department per call, per-question feedback is live rather than end-of-exam, and the Phase 2I pilot checklist (site inventory, 17-scenario test matrix, latency percentiles, sign-off) is **not started**.

---

## 4. Where the product stands in one paragraph

The **idea** was an anti-cheat adaptive lab exam with a live teacher view. The **product** is that idea plus a real identity and authorization system, explicit exam eligibility and server-authoritative timing, a network/device security plane, an admin infrastructure plane, publication-gated results with CSV reporting, and a complete append-only audit trail — all verified by 175 backend tests.

What it is *not yet* is a deployed, measured, pilot-proven system: no Lab Agent, no real CCTV integration, no capacity numbers, and no laboratory values recorded. The remaining work is validation in a real lab, not more features.

---

## 5. How NPTEL actually runs exams across locations

NPTEL is not one lab with one invigilator. It is a **federated, multi-city public certification** operation run by IIT Madras with an outsourced exam partner and a centre network, and its trust model is built for scale rather than for a single room.

### 5.1 The model

| Stage | How NPTEL does it |
|---|---|
| Learning | Open enrolment, no prerequisites, no age limit; weekly online assignments (25% of the final score) |
| Exam registration | Separate from course enrolment, with a fee (₹1,000; ₹500 for SC/ST/PwD); candidate picks up to three exam cities |
| Allotment | NPTEL allots the **city, date and session**, all printed on the hall ticket. No change requests are entertained, and a city other than the chosen ones can be assigned |
| Geography | 200+ Indian cities (242 city options in one recent semester) plus select international cities; remote proctoring where there is no centre |
| Scheduling | Two shifts per exam day, 09:00–12:00 and 14:00–17:00, typically across consecutive Sundays; maximum two exams per candidate per day |
| Capacity planning | A city is opened when roughly **200 candidates per session** commit; Local Chapters request cities and must estimate numbers within about 10% |
| Venue | Partner test centres and college computer labs used on weekends, not NPTEL-owned infrastructure |
| Delivery | Centre computer, latest Chrome in incognito, single active window enforced after login; every click stored on NPTEL's server; tab switches and window resizes recorded |
| Paper release | An **exam code is announced aloud in the hall at start time**, so the paper cannot be opened early |
| Identity | Government photo ID with name, DOB, photo and signature; hall ticket collected; invigilator re-verifies and the candidate signs a **physical attendance sheet** |
| Invigilation | College faculty plus the NPTEL/IIT Madras team; malpractice leads to results being discarded |
| Abroad | In-person in a few cities (candidate brings their own laptop and runs a System Compatibility Test / exam launcher first); AI-plus-human **remote proctoring** elsewhere |
| Credential | Registered e-mail plus the password `nptel` + date of birth — deliberately simple, because physical presence and the hall code do the real gating |
| Outcome | E-certificates only, verifiable; certification needs ≥40/100 in assignments **and** ≥40/100 in the exam |

### 5.2 What that trust model rests on

1. **Physical presence** in a supervised hall, checked by a human against a government ID.
2. **An institutional partner** that owns the venue, the machines and the invigilators.
3. **A time-boxed, synchronised event** — one paper, one code, one clock for everyone in the room.
4. **Scale economics**, not per-seat security engineering: 200 candidates per session justifies opening a city.

Nothing in that list is a software guarantee. NPTEL's integrity comes from people and logistics; the software is a delivery channel plus a click log.

---

## 6. NPTEL vs SecureAssess — direct comparison

| Dimension | NPTEL | SecureAssess (as built) |
|---|---|---|
| Unit of deployment | National multi-city network, hundreds of centres | **One laboratory**, one server |
| Who owns the machines | Partner centres / colleges (and the candidate's own laptop abroad) | The institution; devices enrolled with credentials and approved by an admin |
| Trust anchor | Physical presence + government ID + human invigilator | Authenticated identity + LAN subnet + device credential + audit trail |
| Question paper | Common paper for all candidates, released by a spoken exam code | Per-candidate adaptive sequence, answers never sent to the client |
| Exam timing | Fixed global windows (two shifts), human-paced start | Server-authoritative deadline per session; client clock irrelevant |
| Proctoring | Faculty in the hall; click and tab-switch logging | Real-time browser-event stream to a live teacher dashboard + Projector Mode |
| Cheating response | Human judgement; results discarded after the fact | Timestamped violations, warning overlay, audit rows, score deduction option |
| Identity check | Photo ID and signature on paper | HttpOnly JWT sessions, rotating refresh tokens, revocation, one-time activation tokens |
| Candidate↔exam mapping | Registration + fee + city/session allotment | Explicit roster (assigned teacher + eligibility row), department batch assignment |
| Scale target | ~344,000 candidates in a single shift (partner claim); ~200 per session per city to open a centre | **Unmeasured**; designed around one lab, tested to 175 automated tests, never load-tested at 50 seats |
| Remote mode | Remote proctoring with webcam/AI for candidates with no centre | None — a student must be on the authorised subnet with an enrolled device |
| Result control | Central evaluation, e-certificates, published pass criteria | Publication gate: score, accuracy and certificate withheld until staff publish |
| Reporting | Central result processing and certificate verification | Attendance and violation CSVs, per-student score/accuracy/penalty |
| Failure mode | A city cannot open; candidate is re-allotted | Server down = exam down; SQLite, single process |

### 6.1 Where SecureAssess is genuinely stronger

- **Adaptive difficulty per candidate.** NPTEL cannot do this without breaking score comparability across centres.
- **Live supervision.** A teacher sees violations as they happen, not in a post-hoc report.
- **Server-side authorization depth.** Role, ownership, eligibility, subnet and device are all enforced in the API, not in the UI.
- **Auditability.** Append-only log with recursive secret redaction, plus explicit denial events for network and device failures.
- **Timing integrity.** Deadline and scoring live on the server and are shared by the REST and socket paths.
- **Structured reporting.** Attendance and violation registers come out of the same session data the exam used.

### 6.2 Where NPTEL is in a different league

- **Logistics at scale.** Centre onboarding, city planning, seat allotment, hall tickets, shift scheduling, cross-country remote proctoring — SecureAssess has no concept of a centre at all.
- **Identity assurance.** A human checks a government photo ID against a face. SecureAssess checks a password and an IP range.
- **Paper control.** NPTEL's code-at-start release and encrypted just-in-time paper handling are a stronger secrecy model than an adaptive per-candidate stream (which is strong for a different reason).
- **Operational redundancy.** Partner data centres, multiple shifts, thousands of machines. SecureAssess is one SQLite file and one process.
- **Fairness and equating.** A common paper is comparable across 200 cities; an adaptive ladder with no item calibration is not comparable across even two labs.
- **Proven volumes.** NPTEL reports hundreds of thousands of candidates per shift. SecureAssess has never run a real cohort.

### 6.3 The blunt conclusion

SecureAssess is **not** a smaller NPTEL — it is a different product solving a different problem.

NPTEL's problem is *"certify hundreds of thousands of strangers fairly, in a fixed window, at hundreds of physical locations, with humans doing the identity and integrity work."* Its architecture is a logistics and invigilation business with software attached.

SecureAssess's problem is *"run one supervised lab exam where the teacher can see the room in real time and every action is attributable after the fact."* Its architecture is defence-in-depth on a single trusted network.

So the comparison is honest in only one direction: **SecureAssess cannot host an NPTEL-style multi-city exam today** (no centre model, no allotment, no hall-ticket/ID flow, no invigilator role, no remote proctoring, no measured scale). NPTEL, conversely, does not attempt adaptive per-candidate papers, live per-teacher feeds, device-credential binding or a publication gate for a single class.

If the goal is a campus or lab-level proctored exam with real attribution, SecureAssess is the more rigorous system per seat. If the goal is public certification across cities, NPTEL's model — or an exam partner like TCS iON — is the correct shape, and SecureAssess would need a centre/allotment/invigilator layer plus load-proofed infrastructure before it could be considered.

---

## 7. Our version of the same idea: one college, one lab, no cities and no shifts

NPTEL's distributed model exists because it has to certify hundreds of thousands of candidates who are not in the same building. It needs city allotment, session shifts, exam codes announced in the hall and a national identity check, because it cannot see the room.

In a college lab examination we *can* see the room. That removes most of NPTEL's coordination machinery and moves the weight onto the two things NPTEL cannot do locally: **who is allowed to reach the paper, and from which machine.**

### 7.1 What maps, and what we simply do not need

| NPTEL element | Why NPTEL needs it | SecureAssess equivalent |
|---|---|---|
| City choice + NPTEL allotting city/date/session | Candidates are spread across India | **Not needed.** The lab and the timetable are already decided by the department. |
| 200 candidates to open a city, ~10% deviation tolerance | Cost of renting and staffing a centre | **Not needed.** No minimum centre size; the exam runs on the college's own LAN. |
| Two fixed shifts (09:00–12:00, 14:00–17:00) | Throughput across shared centres | **Not needed as a national rule.** One exam = one server-authoritative window. If the lab is too small for the whole class, sequential candidate batches reuse the same room instead of different cities. |
| Exam code announced in the hall | Prevents advance access to the paper | **Stronger already:** the paper is fetched by the server after login, inside a time window, from an approved machine. There is no code to leak to the hall. |
| Chrome incognito, single window, click logging | Cheapest possible browser-level control | Same class of control, plus fullscreen enforcement, tab/blur detection, copy/paste and PrintScreen logging, multi-tab detection, live teacher feed. |
| Government photo ID + signed attendance sheet | Identity at an unfamiliar centre | **Physical invigilation by college staff** + roll number login. Identity proof is a room-level, human control; the system does not verify ID documents. |
| Remote proctoring (AI + human) for overseas candidates | No local room to supervise | **Not needed**, and not built. Our supervision is a teacher watching the live dashboard / projector mode in the same room. |
| TCS iON-scale infrastructure (~344,000 candidates per shift) | National scale | **Deliberately out of scope.** We are sized for one lab, and that size is still unmeasured (see §7.4). |

Short version: NPTEL solves *distance*. We solve *the room*. The controls that matter — time window, network boundary, approved machine, live violations — are the same or tighter, because we own the LAN.

### 7.2 What "control over the lab" actually means in the current build

This is the part worth being blunt about. Control today is in four layers, and only the first two are hard gates.

1. **Network gate (hard).** `LAB_SUBNET_CIDRS` defines the maximum permitted boundary; an administrator profile may narrow it but never widen it, and a rejected profile fails closed to the boundary. Student examination requests and sockets are refused outside it. This is what keeps the paper inside the lab.
2. **Machine gate (hard, but opt-in).** Approved-computer inventory with issued device credentials. A student exam request must arrive with a valid device id and credential or it is refused with `EXAM_DEVICE_NOT_APPROVED` / `EXAM_DEVICE_UNAUTHORIZED`, and every failure is audited. **Important:** enforcement switches on as soon as *one* device exists in inventory. With no Lab Agent built, the credential has to be delivered to the browser by hand, so turning this on before the lab is prepared will lock every student out. For a first exam, leave inventory empty.
3. **Browser controls (deterrent, not a lock).** Fullscreen request and exit detection, tab switch, window blur, copy/paste, PrintScreen, DevTools, multiple tabs → timestamped violations, attributed to the right session, streamed to the teacher and to projector mode, written to audit, and optionally counted by negative marking. These detect and record; they do not stop a determined student.
4. **Human supervision.** Teacher dashboard, live violation feed, projector view, results and CSV export. CCTV and network equipment pages are **TCP reachability checks only** — they tell you whether a camera or switch answers, not what it sees, and nothing is remote-controlled from the dashboard.

**What we cannot do to a lab PC:** lock Windows, block USB or a second browser, kill or inspect processes, prevent OS-level screenshots, install software, or remote-control the machine. All of that needs either OS imaging/Group Policy on the lab, or a real Lab Agent — which does not exist. So "control over the lab" is accurate if it means *control over who can open the paper and from where, plus visibility into what they do in the browser*. It is not accurate if it means *the college can manage the machines from SecureAssess*.

### 7.3 Running an actual lab examination — the operating recipe

1. One machine on the lab LAN is the host: with a built frontend (`npm run build` in `frontend`) the backend serves the whole application from the same origin, so no separate web server and no internet access are needed. Set `LAB_SUBNET_CIDRS` to the lab subnet (this is the boundary — get it right first).
2. Leave the device inventory empty for the first exam; enforcement is all-or-nothing per lab, and there is no agent to deploy yet.
3. Student surfaces are desktop-only. Phones and tablets are refused by the server (`EXAM_WORKSTATION_REQUIRED`) and by the client gate, on both the REST and socket channels; staff dashboards stay reachable from any device.
4. Create the exam, set the schedule, deadline and instructions, attach questions, assign candidates (batches if the room must be reused).
5. Seat students, have them log in on lab machines, keep the teacher dashboard or projector mode open.
6. Watch violations live; negative marking applies only if it was configured before the exam.
7. Publish results and export the report.

Run the 17 scenarios in `docs/PHASE-2I-LAB-PILOT-READINESS.md` on one bench before trusting it with a graded cohort.

### 7.4 Honest gaps for a college deployment

- **Capacity is unmeasured.** No load test tells you how many concurrent students one SQLite-backed server process serves. Measure it in *your* lab before scheduling a full batch.
- **Single process, SQLite.** Fine for one lab, not for several departments at once.
- **No Lab Agent**, so no machine lockdown and no automatic device provisioning.
- **No MFA, no encryption at rest, no e-mail delivery** — invitations and resets are handled in person.
- **Browser proctoring is deterrent-level.** A student with local admin and a second device is outside what a web page can see.

### 7.5 The one-line answer

Yes — the system does NPTEL's job for a single college lab, and drops cities, shifts, exam codes and remote proctoring because the room is already ours. What it replaces them with is a network boundary, an optional approved-machine gate and live browser-level violation reporting. Treat it as strong control over *access to the paper*, plus honest detection inside the browser — not as control over the PCs themselves.
