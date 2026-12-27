#!/usr/bin/env bash
# Spare-server takeover: the lab server PC died. Run this on the spare PC
# (same repo checkout + Node 18+) with the newest backup file from the
# backup folder / NAS / pen drive. Then start the server; students
# reconnect and resume the same session, answers and deadline.
#   bash scripts/spare-server-takeover.sh /path/to/secureassess-....db
set -euo pipefail
cd "$(dirname "$0")/.."

BACKUP_FILE="${1:-}"
if [ -z "$BACKUP_FILE" ] || [ ! -f "$BACKUP_FILE" ]; then
  echo "❌ Usage: bash scripts/spare-server-takeover.sh <backup-file.db>"
  echo "   Pick the newest secureassess-*.db from the backup folder."
  exit 1
fi
DB_FILE="${DATABASE_FILE:-backend/data/secureassess.db}"
mkdir -p "$(dirname "$DB_FILE")"
if [ -f "$DB_FILE" ]; then
  STAMP=$(date +%Y%m%d-%H%M%S)
  echo "==> Keeping current DB as $DB_FILE.before-takeover-$STAMP"
  cp "$DB_FILE" "$DB_FILE.before-takeover-$STAMP"
fi
echo "==> Verifying backup integrity"
node -e "
const Database = require('./backend/node_modules/better-sqlite3');
const db = new Database(process.argv[1], { readonly: true, fileMustExist: true });
const integrity = db.pragma('integrity_check').map(r => r.integrity_check).join('; ');
console.log('integrity:', integrity);
db.close();
if (integrity !== 'ok') { console.error('❌ Backup damaged — try the previous backup file.'); process.exit(1); }
" "$BACKUP_FILE"
cp "$BACKUP_FILE" "$DB_FILE"
rm -f "$DB_FILE-wal" "$DB_FILE-shm"
echo "✅ Database restored to $DB_FILE"
echo "Next:"
echo "  1. npm run build && npm start --workspace=backend   (or start the service)"
echo "  2. Open http://<this-pc-ip>:4000/api/health — check status ok + backup age"
echo "  3. Give this PC the old server IP if possible, so student PCs/agents reconnect by themselves"
echo "  4. Teacher: check exam, Pause if students need time, then Resume"
