'use strict';
/**
 * Browser launcher: opens Chrome/Edge in a locked full-window (kiosk app
 * window, no address bar) at the exam URL, and closes it on command.
 * A dedicated browser profile directory keeps the exam window separate
 * from the student's normal class-work browser.
 */
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

function browserCandidates(env = process.env, platform = process.platform) {
  if (env.SECUREASSESS_BROWSER) return [env.SECUREASSESS_BROWSER];
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
    const rels = [
      'Google\\Chrome\\Application\\chrome.exe',
      'Microsoft\\Edge\\Application\\msedge.exe',
    ];
    const out = [];
    for (const root of roots) for (const rel of rels) out.push(path.join(root, rel));
    return out;
  }
  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ];
  }
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ];
}

function findBrowser(env, platform, exists = fs.existsSync) {
  for (const candidate of browserCandidates(env, platform)) {
    if (exists(candidate)) return candidate;
  }
  return null;
}

function browserArgs(url, profileDir) {
  return [
    `--app=${url}`,
    '--kiosk',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-session-crashed-bubble',
    '--disable-infobars',
  ];
}

class BrowserLauncher {
  /**
   * @param {{profileDir: string, browserPath?: string|null,
   *          spawnFn?: Function, dryRun?: boolean}} options
   */
  constructor(options) {
    this.profileDir = options.profileDir;
    this.browserPath = options.browserPath ?? findBrowser();
    this.spawnFn = options.spawnFn || spawn;
    this.dryRun = !!options.dryRun;
    this.child = null;
    this.currentUrl = null;
  }

  get isOpen() {
    return !!this.child && this.child.exitCode === null && !this.child.killed;
  }

  /** Launch (or relaunch) the exam window. Throws with a clear message. */
  launch(url) {
    if (this.dryRun) {
      this.currentUrl = url;
      this.child = { exitCode: null, killed: false, pid: 0 };
      return { pid: 0, dryRun: true, url };
    }
    if (!this.browserPath) {
      throw new Error('Chrome or Edge was not found on this PC. Install Chrome, then ask the teacher to launch again.');
    }
    this.close();
    fs.mkdirSync(this.profileDir, { recursive: true });
    const child = this.spawnFn(this.browserPath, browserArgs(url, this.profileDir), {
      detached: process.platform !== 'win32',
      stdio: 'ignore',
      windowsHide: false,
    });
    if (!child || typeof child.on !== 'function') {
      throw new Error('Browser did not start on this PC.');
    }
    this.child = child;
    this.currentUrl = url;
    child.on('exit', () => {
      if (this.child === child) {
        this.child = null;
        this.currentUrl = null;
      }
    });
    child.on('error', () => {
      if (this.child === child) this.child = null;
    });
    return { pid: child.pid || null, url };
  }

  /** Close the exam window, return to desktop. Safe when already closed. */
  close() {
    const child = this.child;
    this.child = null;
    this.currentUrl = null;
    if (!child || child.exitCode !== null) return false;
    if (this.dryRun) return true;
    try {
      if (process.platform === 'win32' && child.pid) {
        execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {});
      } else if (child.pid) {
        try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }
    return true;
  }
}

module.exports = { BrowserLauncher, browserArgs, browserCandidates, findBrowser };
