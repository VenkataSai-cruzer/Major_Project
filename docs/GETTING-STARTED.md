# SecureAssess — Getting Started, Deployment and Daily Use

This is the practical guide: how to get the application onto a machine, how to run it in a college lab, what you must configure by hand, and who is allowed to do what.

---

## 1. What you are installing

Two separate applications plus the candidate portal, all served by one process and one database:

| Application | URL | Who |
|---|---|---|
| Admin app | `/admin` | Institution administrator (only role that can approve accounts and see infrastructure) |
| Teacher app | `/teacher` | Teacher / invigilator (exam authoring, candidates, live supervision, results) |
| Candidate portal | `/login`, `/student` | Student sitting the examination |

Admin and teacher are separate frontend builds (`admin.html`, `teacher.html`) with their own sign-in pages. They share the same Express API, the same Socket.IO server and the same **SQLite database file** — a teacher creates an exam in the teacher app and candidates immediately see it from the candidate portal. There is no separate database server, no message broker, no cloud dependency.

---

## 2. Requirements

| Requirement | Notes |
|---|---|
| Node.js 20 or newer | Includes npm |
| One computer for the lab | Any lab PC can host; no server rack needed |
| A laboratory LAN / Wi-Fi subnet | Students and teachers must be on it (see §6) |
| Internet | **Not required** once installed. Fonts and assets are bundled locally |

Nothing else. No PostgreSQL, no Redis, no Docker, no cloud account.

---

## 3. Getting the code

**Option A — from Git (if you keep it in a repository):**

```bash
git clone <repository-url> SecureAssess
cd SecureAssess
```

**Option B — without Git:** copy the project folder (USB drive is fine) to the machine that will host the exam. Exclude `node_modules` if it exists; it is rebuilt in the next step.

---

## 4. Install

From the project root:

```bash
npm run install:all
```

This installs the root, backend and frontend dependencies. It does **not** download fonts or assets at runtime.

---

## 5. Run it

### 5.1 Development (for building / testing the app itself)

```bash
npm run dev
```

* Frontend: <http://localhost:5173> (hot reload)
* API: <http://localhost:4000>

### 5.2 Laboratory deployment (the real mode)

```bash
npm run start:lab
```

That builds the backend and the frontend, then starts a single process which serves **both** the API and the web application from the same address. Every lab machine opens:

```
http://<ip-of-the-hosting-machine>:4000
```

e.g. `http://192.168.1.50:4000`. No web server, no reverse proxy and no internet connection are required.

The teacher installs and runs this on the laboratory server, then signs in at `http://<ip-of-the-hosting-machine>:4000/teacher` to create the exam. Every lab machine opens the same address, signs in at `/login`, and sits the examination in the single-window candidate app. There is nothing else to install per machine.

To keep it running after you log out of the machine, run it as a service (Windows: Task Scheduler "at startup"; Linux: `systemd` unit with `WorkingDirectory` set to the project and `ExecStart=/usr/bin/npm run start:lab`).

### 5.3 First administrator (required, once)

Administrator accounts are **never** created through the web interface:

```bash
npm run create-admin --workspace=backend
```

It asks for name, roll number/employee ID, e-mail and password (or accepts `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_PASSWORD`). Do this on the hosting machine.

---

## 6. Configuration you must do by hand

All backend settings live in **`backend/.env`** (copy `backend/.env` from the repository's example if one is provided, otherwise create it). Nothing here is downloaded or auto-provisioned.

| Variable | Required? | What it does |
|---|---|---|
| `JWT_SECRET` | **Yes in production** | 32+ random characters. The server refuses to start in production without it. |
| `ALLOWED_ORIGINS` | **Yes in production** | Browser origin(s) of the frontend, comma-separated, e.g. `http://192.168.1.50:4000`. |
| `LAB_SUBNET_CIDRS` | **Yes in production** | The lab network, e.g. `192.168.1.0/24`. This is the hard boundary: students **and teachers** must come from inside it. |
| `PORT` | No | Defaults to `4000`. `0` is treated as unset. |
| `DATABASE_FILE` | No | Path to the SQLite file. Defaults to `backend/data/secureassess.db`. |
| `COOKIE_SECURE` | No | `true` behind HTTPS. Forced `true` in production. |
| `TRUSTED_PROXIES` | Only behind a proxy | Comma-separated proxy IPs. Without it, `X-Forwarded-For` is ignored (deliberate). |
| `OPENAI_API_KEY` | **Optional** | Only enables AI question generation from an uploaded PDF. Without it the built-in rule-based generator is used. |
| `EQUIPMENT_*` / `CCTV_*` / `SERVER_HEALTH_CACHE_SECONDS` | No | Monitoring poll intervals and adapters. `mock` adapters are refused in production. |

### Databases

There is exactly one: a SQLite file, created and migrated automatically on first start (migrations `001`–`014`). **You do not create tables or link a database.** Back up by copying that file while the server is stopped.

### External keys / accounts

**None are required.** No e-mail provider, no SMS, no payment, no cloud storage, no analytics. The only optional third-party key is `OPENAI_API_KEY` for AI question generation. Password resets and account invitations are issued as one-time tokens by an administrator and handed over in person — which is why no mail service is needed.

### TLS

For a real exam, put the host behind HTTPS. With plain HTTP in a lab this is acceptable only because the network is closed, and login cookies are then not `Secure`.

---

## 7. Who is allowed to do what (enforced in the backend)

| Action | Admin | Teacher | Student |
|---|---|---|---|
| Approve / reject / suspend accounts | ✅ | ❌ | ❌ |
| Create teacher accounts | ✅ (only way) | ❌ | ❌ |
| See infrastructure, devices, CCTV, server health | ✅ | ❌ | ❌ |
| Create / edit exams, assign candidates | ✅ | ✅ (own or assigned exams only) | ❌ |
| Start / pause / stop an exam, publish results | ✅ | ✅ | ❌ |
| Sit an exam | ❌ | ❌ | ✅ |
| Connect from outside the lab network | ✅ (remote admin allowed) | ❌ **blocked** | ❌ **blocked** |

### Account approval flow (this is the gate you asked for)

1. **Students** may self-register at `/register`. They are created as `pending` and **cannot sign in** — the API returns `ACCOUNT_INACTIVE` until an administrator approves them.
2. **Teachers cannot self-register at all.** An administrator creates the teacher account. It is active from creation, and the administrator hands over the one-time activation token.
3. Every request re-reads the account status from the database, so a suspension takes effect immediately — a signed-in teacher or student loses access on their next request.

### Network rule

* Students: lab network **and** a desktop browser **and**, once the device inventory is populated, an approved computer credential.
* Teachers: lab network (a lab workstation or the hosting machine). Their dashboard is refused with `EXAM_UNAUTHORIZED_NETWORK` from anywhere else, and their socket connection is refused too.
* Admins: not network-restricted, so remote infrastructure management still works.

---

## 8. Running an examination — the actual sequence

1. **Admin** — sign in at `/admin`; create teacher accounts and approve student registrations (or bulk-import a roster by CSV).
2. **Teacher** — open the teacher application at `/teacher` from a lab machine (or on the hosting machine itself) and sign in.
3. **Teacher** — create the exam: duration, total marks, schedule, instructions, negative marking, and pick questions (manual or PDF → generated).
4. **Teacher** — assign candidates (whole department, or a system-number range, or individually) and set the assigned teacher. An exam without eligibility rows grants nobody access.
5. **Students** — arrive in the lab, open the portal URL, sign in, and wait. Phones/tablets are refused; a second window is reported.
6. **Teacher** — Start. Keep the dashboard or Projector Mode open. Violations appear live; the student sees `Warning n of 3`.
7. **Teacher** — results, then **Publish**. Until publication, students see a completion screen without score or certificate.
8. **Exports** — attendance register and violation-incident CSVs from the results page.

---

## 9. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `Refusing to start: JWT_SECRET must be set…` | Production without `JWT_SECRET`. Set 32+ characters. |
| `Refusing to start: LAB_SUBNET_CIDRS…` | Production without a lab subnet. Set it, e.g. `192.168.1.0/24`. |
| Students get `EXAM_UNAUTHORIZED_NETWORK` | They are not inside `LAB_SUBNET_CIDRS`, or a network profile has narrowed it. Check `/admin/infrastructure`. |
| `EXAM_WORKSTATION_REQUIRED` | A phone/tablet, or a window narrower than 1024px. Use a lab desktop. |
| `EXAM_DEVICE_UNAUTHORIZED` | The lab computer inventory is non-empty but this PC has no credential. Either register it or empty the inventory before a first pilot (there is no automatic agent yet). |
| `ACCOUNT_INACTIVE` | The account is pending approval or suspended. Admin must approve. |
| API not answering / page shows offline | Check the process is running and `PORT` is what you expect; the API logs the URL it bound to on start. |
| Port already in use | Change `PORT`, or stop the old process. |

---

## 10. Known limits (state these to the college, not hide them)

* No Lab Agent: no machine lockdown, no USB blocking, no automatic device provisioning.
* CCTV and network equipment pages are TCP reachability only — no video, no remote control.
* Browser proctoring is deterrent-level: OS screenshots and a second device are outside what a page can see.
* SQLite + single process: sized for one lab; concurrent capacity has never been load-tested.
* No MFA, no encryption at rest, no e-mail delivery.
* Phase 2I pilot (`docs/PHASE-2I-LAB-PILOT-READINESS.md`) is still "not started" — run those 17 scenarios on one bench before a graded cohort.
