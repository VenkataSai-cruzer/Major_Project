import { defineConfig } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';

// One isolated SQLite DB per E2E run: seed + server share it, real DB untouched.
const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-e2e-'));
const PORT = 4173;

export default defineConfig({
  testDir: './e2e',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  retries: 0, // flaky = bug; fix root cause, never mask with retries
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    // Full Chromium build (channel) instead of headless-shell: the shell
    // download is blocked in some environments, full build is cached/CI-ok.
    channel: 'chromium',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npx tsx e2e/seed.ts && node backend/dist/index.js',
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      NODE_ENV: 'test',
      PORT: String(PORT),
      DATABASE_FILE: path.join(dbDir, 'e2e.db'),
      JWT_SECRET: 'e2e-test-secret-at-least-32-characters-long',
      BCRYPT_ROUNDS: '4',
      COOKIE_SECURE: 'false',
      LAB_SUBNET_CIDRS: '127.0.0.0/8',
      EQUIPMENT_MONITOR_ADAPTER: 'mock',
      CCTV_MONITOR_ADAPTER: 'mock',
    },
  },
});
