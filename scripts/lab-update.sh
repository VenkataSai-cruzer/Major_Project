#!/usr/bin/env bash
# Safe update: backup DB -> pull code -> install -> build -> health check.
# Run from repo root on the lab server. Restart the service after (see docs).
set -euo pipefail
cd "$(dirname "$0")/.."

DB_FILE="${DATABASE_FILE:-backend/data/secureassess.db}"
if [ -f "$DB_FILE" ]; then
  mkdir -p backups
  STAMP=$(date +%Y%m%d-%H%M%S)
  echo "==> Backing up database to backups/db-$STAMP.db"
  # Online SQLite backup (safe with WAL); falls back to file copy.
  node -e "
    const db = require('./backend/node_modules/better-sqlite3')('$DB_FILE', { readonly: true });
    db.backup('backups/db-$STAMP.db').then(() => { console.log('backup ok'); db.close(); });
  " 2>/dev/null || cp "$DB_FILE" "backups/db-$STAMP.db"
else
  echo "==> No database file found at $DB_FILE (skipping backup)"
fi

echo "==> Pulling latest code"
git pull --ff-only

echo "==> Installing + building"
npm ci
npm run build

export GIT_COMMIT=$(git rev-parse --short HEAD)
echo "==> Built commit $GIT_COMMIT"
echo "    Restart the server, then open /api/health and check commit = $GIT_COMMIT"
echo "    All 70 PCs get the update on next refresh. Nothing to install per PC."
