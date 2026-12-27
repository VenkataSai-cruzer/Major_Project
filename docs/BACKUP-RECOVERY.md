# Backup & Recovery — easy guide

Goal: **system damage, power cut, or server failure must not lose answers
or stop the exam.**

## How backup works (automatic)

- While an exam is running, the server backs up the database **every
  2 minutes** (you can set 1–5 minutes).
- Backup also runs **before exam launch/start**, **when the exam finishes**,
  and **every time the server starts**.
- Backup uses SQLite online backup, so answers still in memory (WAL) are
  included. Never copy only the `.db` file by hand — recent answers live in
  the `-wal` file and would be lost.
- Every backup is checked (integrity). Every attempt — success or failure —
  is recorded in **Admin → Backup & Recovery**.
- If a backup fails, admin and teacher see a loud alert, and the server
  retries by itself (30s, 1min, 2min…). Nothing fails silently.
- Old backups are deleted automatically; the newest **100** are kept
  (changeable).

**Honest limit:** the backup interval is the most you can lose if the
server disk itself dies. Every 2 minutes = at most ~2 minutes of answers.
Answers are always safe on the server itself between backups.

## One-time setup (important)

1. Open **Admin → Backup & Recovery** on the server PC.
2. Set **Backup folder** to a **second disk, NAS, or shared folder** —
   not the same disk as the database. The panel warns you if it is the
   same disk. Same disk = disk dies, backup also dies.
3. Press **Save Settings**. The server checks the folder is writable.
4. Press **Backup Now** and confirm it succeeds.
5. Keep a **spare PC** ready (Node 18+, this project copied) and a **UPS**
   for the server. UPS gives time to pause the exam safely.

Settings can also come from `backend/.env`: `BACKUP_DIR`,
`BACKUP_INTERVAL_MINUTES`, `BACKUP_RETENTION`, `BACKUP_ENABLED`.

## Exam day

- Before launch: check the panel says **Last backup … min ago**, green.
- During exam: teacher gets an alert only if backup fails. Fix the folder
  (disk full? NAS offline?) — retries happen automatically.
- After exam: an exam-finish backup runs by itself. Download one backup
  from the panel to a pen drive for records if your college asks.

## Power cut / server restart

1. Server PC boots → app auto-starts (see DEPLOYMENT.md) → startup backup
   runs → students reconnect and **resume the same session, answers and
   deadline**. No extra time, no lost answers.
2. If the cut was long, teacher presses **Pause** first, lets students
   settle, then **Resume** — pause time is given back.

## Student PC damage

Answers are on the server, not the student PC. Teacher approves
**PC transfer** to a spare lab PC; the student continues the same exam,
same answers, same deadline (Phase 3).

## Server PC dead — spare server takeover

1. On the spare PC, get the **newest** `secureassess-*.db` from the backup
   folder / NAS / pen drive.
2. Run:
   `bash scripts/spare-server-takeover.sh /path/to/secureassess-....db`
   It verifies the backup, keeps any current DB aside, and installs it.
3. Start the server, open `/api/health` — check `status: ok` and backup age.
4. Give the spare PC the **old server IP** if possible. Student PCs and
   Lab Agents then reconnect by themselves.
5. Teacher checks the exam, **Pause** if students need time, then **Resume**.

## Restore from the panel (wrong data / damaged data)

Admin → Backup & Recovery → **Restore** on a backup row → confirm.
The current data is safety-backed-up first, the chosen backup is verified,
then data is swapped in one step. Sessions, answers and deadlines come
back exactly as in that backup. If anything fails, live data is untouched
and you see the exact error.

## Monthly restore drill (5 minutes)

A backup you never tested is not a backup.

```
bash scripts/restore-drill.sh
```

It restores the newest backup into a temp copy and checks integrity +
counts. Live database is not touched. Do this monthly and before big exams.
