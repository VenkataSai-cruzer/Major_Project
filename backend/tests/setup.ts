import fs from 'fs';
import os from 'os';
import path from 'path';

// This module must be imported before any backend module so that the database,
// token keys and cookie settings are fixed for the test process.
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-test-'));

process.env.NODE_ENV = 'test';
process.env.DATABASE_FILE = path.join(testDir, 'test.db');
process.env.JWT_SECRET = 'test-only-jwt-secret-with-sufficient-length-0123456789';
process.env.JWT_ISSUER = 'proctify-test';
process.env.JWT_AUDIENCE = 'proctify-test-web';
process.env.BCRYPT_ROUNDS = '4';
process.env.COOKIE_SECURE = 'false';
process.env.ALLOWED_ORIGINS = 'http://localhost:5173';

process.on('exit', () => {
  // Close the SQLite handle before deleting the file so Windows can release it.
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const databaseModule = require('../src/db/database');
    const handle = databaseModule.db || databaseModule.default;
    if (handle && handle.open) handle.close();
  } catch {
    // The database module may never have been loaded for a test that only uses
    // pure functions; nothing to close in that case.
  }
  try {
    fs.rmSync(testDir, { recursive: true, force: true });
  } catch {
    // Windows may still hold the SQLite handle during shutdown; the OS temp dir
    // cleanup handles leftovers.
  }
});

export const TEST_DB_DIR = testDir;
export const TEST_DB_FILE = process.env.DATABASE_FILE;
