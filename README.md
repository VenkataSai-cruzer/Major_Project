# SecureAssess — Anti-Cheat Adaptive Assignment Portal

A proctored, adaptive-difficulty exam platform for lab environments (1 teacher + 7 students on LAN).

## Quick Start

### Prerequisites
- Node.js 18+
- No external database server; the backend uses SQLite (created automatically)
- (Optional) OpenAI API key for AI question generation

### Setup

1. **Install dependencies**
   ```bash
   cd backend && npm install
   cd ../frontend && npm install
   ```

2. **Configure backend**
   ```bash
   cd backend
   cp .env.example .env
   # Set a 32+ character JWT_SECRET, ALLOWED_ORIGINS and optional OpenAI key.
   # Production refuses to start without JWT_SECRET and ALLOWED_ORIGINS.
   ```

3. **Run backend**
   ```bash
   cd backend
   npm run dev
   # Runs on http://localhost:4000
   ```

4. **Run frontend**
   ```bash
   cd frontend
   npm run dev
   # Runs on http://localhost:5173 (accessible on LAN via your IP)
   ```

5. **Access from student machines**
   - Find your teacher laptop's IP: `ipconfig` (Windows)
   - Students visit: `http://192.168.x.x:5173`

## Architecture

```
secureassess/
├── backend/              # Node.js + Express + Socket.IO
│   └── src/
│       ├── db/           # SQLite schema, migrations, connection
│       ├── routes/       # REST API endpoints
│       ├── socket/       # WebSocket handlers
│       └── services/     # Adaptive engine, PDF parser, cert generator
├── frontend/             # React + TypeScript + Tailwind CSS
│   └── src/
│       ├── pages/
│       │   ├── teacher/  # Dashboard, Projector Mode, Exam Setup
│       │   └── student/  # Waiting Room, Exam Portal, Completion
│       ├── components/   # Reusable UI components
│       ├── hooks/        # useAuth
│       └── lib/          # API client, Socket.IO client
└── shared/               # Shared TypeScript types
```

## Accounts & Access

There are no default passwords and no auto-registration.

1. Bootstrap the first administrator once (hidden prompt; no default password):
   ```bash
   cd backend
   npm run create-admin
   ```
2. Sign in as that administrator and approve teacher/student accounts.
3. Students may self-register, but remain `pending` until an administrator approves
   them. CSV bulk import and one-time activation/reset links are available in the
   admin dashboard.

See [SECURITY.md](SECURITY.md) for the permission matrix, deployment requirements
and known limitations.

## Key Features

- **Real-time violation detection** (Tab switch, copy/paste, DevTools, fullscreen exit, etc.)
- **Adaptive difficulty** (Easy → Medium → Hard based on answers)
- **Live teacher dashboard** with per-student monitoring
- **Projector Mode** — class-wide violation feed
- **PDF upload** → AI question generation (OpenAI) or rule-based fallback
- **Certificate generation** with QR code for verified students

## Violation Types Detected

| Type | Method |
|------|--------|
| Tab switch | `visibilitychange` event |
| Window blur | `blur` event |
| Copy/Cut/Paste | Event blocking + logging |
| Right-click | `contextmenu` blocking |
| DevTools | Window size delta + F12/Ctrl+Shift+I |
| Screenshot | PrintScreen key detection |
| Multiple tabs | `localStorage` event |
| Fullscreen exit | Fullscreen API |
| Keyboard shortcuts | `keydown` filtering |

> **Note**: OS-level screenshots cannot be fully prevented by a browser. The system detects and logs the attempt as a deterrent.

## Scoring

| Difficulty | Points (Correct) | Points Deducted (Violation) |
|------------|------------------|-----------------------------|
| Easy       | 10               | Configurable (default: 5)   |
| Medium     | 20               | Configurable                |
| Hard       | 30               | Configurable                |
