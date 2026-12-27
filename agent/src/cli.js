#!/usr/bin/env node
'use strict';
/**
 * SecureAssess Lab Agent CLI.
 *   node src/cli.js enroll --server http://192.168.1.10:4000 --code LAB1-001.XXXX
 *   node src/cli.js run
 *   node src/cli.js status
 * Exit code 42 = staged update ready; the service wrapper restarts the
 * agent and this bootstrap applies the staged files before loading it.
 */
const fs = require('fs');
const path = require('path');

const installDir = path.join(__dirname, '..');
const currentVersion = require('../package.json').version;

// Bootstrap: apply a staged auto-update before loading agent code.
try {
  const { applyStagedUpdate } = require('./update');
  const applied = applyStagedUpdate(installDir, currentVersion);
  if (applied) console.log(`[lab-agent] updated to ${applied}`);
} catch (error) {
  console.error(`[lab-agent] staged update could not apply, old version keeps running: ${error.message}`);
}

const { defaultConfigDir, loadConfig, saveConfig, normalizeServerUrl } = require('./config');
const { BrowserLauncher } = require('./launcher');
const { LabAgent, enroll } = require('./agent');

function argValue(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const configDir = argValue(args, '--config-dir') || defaultConfigDir();

  if (command === 'enroll') {
    const serverUrl = normalizeServerUrl(argValue(args, '--server'));
    const code = argValue(args, '--code');
    if (!code) throw new Error('Missing --code. Admin gives one code per PC (bulk create in Admin > Infrastructure).');
    const config = await enroll({ serverUrl, code });
    const file = saveConfig(config, configDir);
    console.log(`Enrolled as ${config.deviceId} (${config.name}). Config saved to ${file}`);
    console.log('Now start the agent service, or run: node src/cli.js run');
    return;
  }

  if (command === 'status') {
    const config = loadConfig(configDir);
    if (!config) {
      console.log('Not enrolled on this PC. Run the installer or: node src/cli.js enroll --server <url> --code <code>');
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify({
      deviceId: config.deviceId,
      name: config.name,
      labRoom: config.labRoom,
      serverUrl: config.serverUrl,
      agentVersion: currentVersion,
      configDir,
    }, null, 2));
    return;
  }

  if (command === 'run' || command === undefined) {
    const config = loadConfig(configDir);
    if (!config) {
      console.error('Lab Agent is not enrolled on this PC. Run the installer first (docs/LAB-AGENT.md).');
      process.exit(1);
    }
    const profileDir = path.join(configDir, 'browser-profile');
    fs.mkdirSync(profileDir, { recursive: true });
    const agent = new LabAgent({
      config,
      installDir,
      launcher: new BrowserLauncher({
        profileDir,
        dryRun: process.env.SECUREASSESS_AGENT_DRY_RUN === '1',
      }),
    });
    console.log(`[lab-agent] ${config.deviceId} v${currentVersion} -> ${config.serverUrl} (polling for teacher commands)`);
    agent.start();
    const shutdown = () => { agent.stop(); process.exit(0); };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  console.error(`Unknown command "${command}". Use: enroll | run | status`);
  process.exit(2);
}

main().catch((error) => {
  console.error(`[lab-agent] ${error.message}`);
  process.exit(1);
});
