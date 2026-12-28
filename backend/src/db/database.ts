import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { runMigrations } from './migrations';

// DATABASE_FILE is required for isolated test runs. Never point tests at the real DB.
export const DB_FILE = process.env.DATABASE_FILE
  ? path.resolve(process.env.DATABASE_FILE)
  : path.join(__dirname, '../../data/secureassess.db');

const dbDir = path.dirname(DB_FILE);
if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

const db: Database.Database = new Database(DB_FILE);

db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');
// Load tuning for 70-120 students answering at once (WAL-safe):
// NORMAL sync still survives app crash; only an OS/power loss can drop the
// last transaction, and auto-backup + server-side answers cover recovery.
db.pragma('synchronous = NORMAL');
db.pragma('cache_size = -64000'); // ~64 MB page cache
db.pragma('temp_store = MEMORY');
db.pragma('foreign_keys = ON');

runMigrations(db);

export default db;
