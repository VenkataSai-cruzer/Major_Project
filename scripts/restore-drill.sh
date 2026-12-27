#!/usr/bin/env bash
# Restore drill: prove the newest backup really restores, without touching
# the live database. Run monthly and before every big exam.
#   bash scripts/restore-drill.sh [backup-folder]
set -euo pipefail
cd "$(dirname "$0")/.."

BACKUP_DIR="${1:-${BACKUP_DIR:-backend/data/backups}}"
LATEST=$(ls -t "$BACKUP_DIR"/secureassess-*.db 2>/dev/null | head -1 || true)
if [ -z "$LATEST" ]; then
  echo "❌ No backup found in $BACKUP_DIR — press Backup Now in Admin > Backup & Recovery first."
  exit 1
fi
echo "==> Drilling restore of $LATEST"
node -e "
const Database = require('./backend/node_modules/better-sqlite3');
const fs = require('fs'); const os = require('os'); const path = require('path');
const src = process.argv[1];
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'drill-')), 'restored.db');
fs.copyFileSync(src, tmp);
const db = new Database(tmp, { readonly: true });
const integrity = db.pragma('integrity_check').map(r => r.integrity_check).join('; ');
console.log('integrity:', integrity);
for (const t of ['users','exams','exam_sessions','questions']) {
  try { console.log(t + ':', db.prepare('SELECT COUNT(*) c FROM ' + t).get().c); }
  catch { console.log(t + ': (table missing)'); }
}
db.close();
if (integrity !== 'ok') { console.error('❌ DRILL FAILED — backup is damaged'); process.exit(1); }
console.log('✅ DRILL PASSED — this backup restores cleanly. Live DB untouched.');
" "$LATEST"
