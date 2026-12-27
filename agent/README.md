# SecureAssess Lab Agent

Small program for student lab PCs. Teacher presses **Launch exam** on the
server PC; the agent opens the exam window full-screen on this PC, even if
the browser was closed. Normal class time: invisible, no blocking.

Full guide: [`../docs/LAB-AGENT.md`](../docs/LAB-AGENT.md)

## Quick install

Windows (PowerShell as Admin, Node.js 18+ installed):

```powershell
powershell -ExecutionPolicy Bypass -File install\windows\install.ps1 `
  -ServerUrl http://192.168.1.10:4000 -Code LAB1-001.XXXXXXXXXXXX
```

Linux:

```bash
sudo ./install/linux/install.sh http://192.168.1.10:4000 LAB1-001.XXXXXXXXXXXX
```

The code comes from Admin → Infrastructure (bulk-create PCs, one code each).

## Commands

```bash
node src/cli.js enroll --server <url> --code <code>   # one-time enrollment
node src/cli.js run                                   # run agent (service does this)
node src/cli.js status                                # show enrollment
npm test                                              # unit + integration tests
```

## Design

- Plain JavaScript, zero dependencies, Node 18+ (built-in fetch).
  No unsigned `.exe`, so no SmartScreen/antivirus packaging fight; the
  tradeoff is a one-time Node.js install per PC. A single-exe build
  (Node SEA/pkg) can be added later without changing the protocol.
- Credential stored outside the browser (OS-protected), separate from the
  browser device credential.
- Fixed command set only: `launch`, `close`, `ping`, `update` — nonce +
  expiry, replay refused, launch URL built from the enrolled server origin.
- Auto-update from the lab server only, hash-verified, staged, applied on
  restart, never during an exam.
