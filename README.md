# SecureAssess — Lab Examination System

SecureAssess is a proctored, adaptive-difficulty exam system for college
computer labs. One lab server PC runs the whole system on the lab LAN
(about 70 student PCs, no internet needed). Security is the main design
goal: lab-only access, one student = one assigned PC = one window,
anti-proxy seating, and backup/recovery if a system fails mid-exam.

## How an exam runs

1. Admin imports the student list once (registered number, name,
   class/year, section). Exams select section(s) from that registry.
2. Teacher creates an exam, assigns seats automatically (Shuffle or
   roll-number order) and presses **Launch**. Every assigned student PC
   opens the exam window full-screen, even if the browser was closed
   (Lab Agent). Students never see a URL or other portals.
3. The student sits at the assigned PC. There is **no student login or
   password**: the lobby shows that student's details and the exam
   details automatically, with Start OFF ("Waiting for teacher to
   start"). The invigilator checks identity and approves; the teacher
   presses **Start**; only then can the student begin.
4. During the exam the server controls questions, time and scoring.
   Tab/window/key exit attempts warn the student and alert the teacher
   live. A PC failure is handled by teacher-approved transfer to a spare
   PC with the same answers and deadline.
5. Teacher generates and publishes results: class results PDF, student
   marksheet PDF, designed certificates, and a per-exam certificates
   ZIP download.

## Security layers

- Lab-network check and enrolled-device proof on every exam request;
  outside the lab, on a phone, or on a personal laptop the exam does
  not open.
- Console PC (server) is admin/teacher only; student PCs are exam only.
  Admin sign-in works only from the console PC.
- Optional strong lock: Safe Exam Browser launched by the Lab Agent,
  verified by the server. Lock applies only during the exam; lab PCs
  stay normal for class work.
- Automatic backup every 2 minutes during an exam, one-click restore,
  spare-server takeover steps.
- Correct answers are never sent to the student screen; results and
  certificates stay hidden until the teacher publishes.

See [SECURITY.md](SECURITY.md) for the full model and honest limits.

## Setup

Requirements: Node.js 20+, one server PC on the lab LAN. The database
is SQLite, created automatically; no database server is needed.

For a real lab, follow [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)
(server install, 70-PC setup, exam-day checklist) and
[docs/LAB-SETUP.md](docs/LAB-SETUP.md). Lab Agent install:
[docs/LAB-AGENT.md](docs/LAB-AGENT.md). Safe Exam Browser:
[docs/STRONG-LOCK-SEB.md](docs/STRONG-LOCK-SEB.md). Backup/recovery:
[docs/BACKUP-RECOVERY.md](docs/BACKUP-RECOVERY.md). Results and
certificates: [docs/RESULTS-CERTIFICATES.md](docs/RESULTS-CERTIFICATES.md).

For local development:

```bash
npm ci
cp backend/.env.example backend/.env   # set JWT_SECRET and ALLOWED_ORIGINS
npm run dev                            # backend + frontend
```

First administrator (no default password):

```bash
cd backend && npm run create-admin
```

## Tests and code health

```bash
npm run test:all    # typecheck + backend + frontend + agent tests + build
npm run test:e2e    # Playwright end-to-end (builds first)
npm run lint        # ESLint (errors fail; legacy warnings tracked)
npm run format:check
```

See [docs/CODE-HEALTH.md](docs/CODE-HEALTH.md) for dependency, lint and
formatting policy.

## Layout

```
backend/    Node.js + Express + Socket.IO + SQLite (API, exam engine)
frontend/   React + TypeScript (student lobby/exam, teacher, admin)
agent/      SecureAssess Lab Agent (per student PC, zero dependencies)
shared/     Shared TypeScript types
e2e/        Playwright end-to-end tests
docs/       Deployment, lab setup, security and operations guides
scripts/    Lab install/update, SEB install, backup/restore helpers
```

## Scoring

Adaptive difficulty: correct answers move the student up
(Easy 10 / Medium 20 / Hard 30 points), wrong answers move down, with
configurable negative marking and violation penalties. The server is
the source of truth for served questions, deadlines and scores.
