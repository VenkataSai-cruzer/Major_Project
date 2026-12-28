# Deployment — easy English, step by step

You have: **one lab, ~70 PCs, one server PC, all on LAN.**
Student PCs need **only a browser**. Nothing to install on 70 PCs.
The server PC runs everything: website + API + database, **one port**.

```
[Server PC]  <--LAN-->  [70 student PCs with browser]
  app + DB                bookmark to server address
```

## 1. Server PC setup (one time)

Pick one good PC as server. Keep it ON during exams. Give it a **fixed IP**
(ask lab in-charge, example `192.168.10.10`) so the address never changes.

1. Install **Node.js 20+** from https://nodejs.org (one time, needs internet).
2. Copy this project folder to the server PC.
3. Run one command from the project folder:
   - Windows: `powershell -ExecutionPolicy Bypass -File scripts\lab-server-setup.ps1`
   - Linux: `bash scripts/lab-install.sh`
4. Edit `backend/.env`:
   - `LAB_SUBNET_CIDRS` = lab IP range, example `192.168.10.0/24`.
     Don't know it? Start server once, log in as admin from a lab PC,
     Infrastructure page shows detected IP + suggested subnet. Copy that.
   - `ALLOWED_ORIGINS=http://192.168.10.10:4000` (your server IP + port)
   - `PORT=4000` (any free port)
5. Firewall: allow inbound TCP port 4000 on the server PC
   (Windows script tries automatically; else Windows Defender Firewall →
   Inbound Rules → New Rule → Port → 4000 → Allow).
6. Start: `npm start --workspace=backend`
7. Check from any lab PC browser: `http://192.168.10.10:4000/api/health`
   You should see `"status":"ok"` and the version/commit.

### Auto-start when server PC boots
- **Windows:** Task Scheduler → Create Task → Trigger: At startup →
  Action: start a program `cmd` with arguments
  `/c cd /d C:\path\to\project && npm start --workspace=backend`.
  Tick "Run whether user is logged on or not".
- **Linux (systemd):** create `/etc/systemd/system/proctify.service`:
  ```ini
  [Unit]
  Description=SecureAssess lab server
  After=network.target
  [Service]
  WorkingDirectory=/opt/proctify
  ExecStart=/usr/bin/npm start --workspace=backend
  Restart=always
  [Install]
  WantedBy=multi-user.target
  ```
  Then `sudo systemctl enable --now proctify`.

## 2. The 70 student PCs (one time, ~20 seconds each)

1. Open browser → go to `http://192.168.10.10:4000` → bookmark it.
   Optional kiosk: Chrome shortcut with `--kiosk http://192.168.10.10:4000`.
2. Enroll the PC: admin gives one enrollment link per PC
   (Admin → Infrastructure → Create a whole lab → 70 PCs).
   Open link #1 on PC #1, link #2 on PC #2, and so on.
   Screen says "This computer is now LAB1-001". Done forever.
3. **No updates per PC, ever.** The app comes from the server.
   Refresh = latest version.

## 3. First-time admin setup order

1. Create admin account (bootstrap CLI / first-run setup in GETTING-STARTED).
2. **Import students once** (master registry): Admin → Student Registry →
   CSV with `registeredNumber,name,classYear,section,department,photoUrl`.
   Check the import report — created / reused / rejected rows with reasons.
3. Create lab PCs (bulk 70) → enroll each PC (step 2 above).
4. Create teacher account(s).
5. Teacher creates exam → selects **section(s)** + timetable slot →
   students come from registry automatically → **Assign seats**
   (Shuffle or Roll-number order) → print seating list.

## 4. Exam-day checklist

- [ ] Server PC ON, `/api/health` shows ok
- [ ] Seating list printed, PC numbers match stickers
- [ ] Students sit at assigned PC, enter registered number + password
- [ ] Screen shows name/photo/seat → invigilator checks ID card → **Approve**
      (one by one, or Approve all after checking the room)
- [ ] Teacher presses **Start** only after approval
- [ ] PC fails mid-exam? Teacher clicks **Approve PC transfer**,
      student logs in on spare PC — same answers, same time left

## 5. Updating the software

On the server PC only:

```bash
bash scripts/lab-update.sh     # backup DB -> pull -> install -> build
# then restart the server/service
```

Open `/api/health` and confirm the commit changed. All 70 PCs get the new
version on refresh. If anything breaks, restore a backup from
**Admin → Backup & Recovery** (safety backup is taken first) and check out
the previous commit. Auto backup, restore drill and spare-server takeover:
see `docs/BACKUP-RECOVERY.md`.

## 6. Troubleshooting

| Problem | Cause | Fix |
|---|---|---|
| Student: "not enrolled" | PC never enrolled / browser data cleared | Admin → New enrollment code → open link on that PC |
| Student: "wrong computer" | Sitting at wrong seat PC | Go to assigned seat, or teacher approves PC transfer |
| Student: "waiting for approval" | Invigilator has not approved identity | Check ID, click Approve |
| Student: "not on lab network" | Wrong Wi-Fi / VPN / home | Connect to lab LAN |
| Page does not open | Server off / wrong IP / firewall | Check server PC, `/api/health`, firewall port |
| Server will not start | `.env` missing LAB_SUBNET_CIDRS or secret | Read the error — it tells exactly what to set |
| Old screen after update | Browser cache | Hard refresh (Ctrl+F5); HTML is no-cache so this is rare |

## Which address opens where

| Computer | Opens | Who |
|---|---|---|
| Server/console PC (default bookmark) | `http://<server-IP>:5000/teacher` | Teacher |
| Server/console PC (setup only) | `http://<server-IP>:5000/admin` | Admin |
| Student PCs (Exam shortcut, exam time only) | `http://<server-IP>:5000/` | Student |

- Keep admin and teacher separate. Do not merge them.
- Teachers never need to see admin. Students see neither teacher nor admin links.
- Admin login works only on the console PC. Student exam never runs on the console PC.
- No permanent kiosk: lab PCs stay normal for classes; Exam shortcut/SEB opens locked window only during exam, submit returns to desktop. Steps: `docs/LAB-SETUP.md`.


## Exam-day launch (teacher)

Teacher presses **Launch exam** — PCs with the Lab Agent online open the
exam window full-window automatically (even if the browser was closed);
PCs without the agent need the waiting page open. Students see identity +
exam details, no Start button. Check the launch panel (`62/70 launched`,
agent online/offline per PC); press **Retry launch** for PCs that were
off. For **Safe Exam Browser (strong)** exams the panel also shows SEB
ready/missing per PC — install SEB once per PC first
(`scripts/install-seb.ps1`, guide `docs/STRONG-LOCK-SEB.md`), set the
teacher quit password in Admin → Infrastructure, and pilot one PC. Invigilator approves identity, teacher presses **Start Exam**,
students press Start. Install the agent once per PC: docs/LAB-AGENT.md.
