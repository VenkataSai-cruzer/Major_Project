'use strict';
/**
 * Fixed command set + validation. The agent NEVER executes arbitrary
 * commands, shell strings, or URLs from the network:
 * - type must be launch | close | ping | update
 * - launch carries only examId + a one-time handoff code; the agent builds
 *   the URL itself from the enrolled server origin (allowlist of one)
 * - every command has a unique nonce + expiry; replays and expired
 *   commands are refused (and acked as errors so the teacher sees truth)
 */
const COMMAND_TYPES = new Set(['launch', 'close', 'ping', 'update']);
const EXAM_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HANDOFF_PATTERN = /^[a-f0-9]{32,96}$/i;

class CommandError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function validateCommand(command, seenNonces, now = Date.now()) {
  if (!command || typeof command !== 'object') {
    throw new CommandError('COMMAND_INVALID', 'Command is not an object.');
  }
  if (!COMMAND_TYPES.has(command.type)) {
    throw new CommandError('COMMAND_TYPE_NOT_ALLOWED', `Command type "${command.type}" is not allowed.`);
  }
  if (typeof command.id !== 'string' || !command.id) {
    throw new CommandError('COMMAND_INVALID', 'Command has no id.');
  }
  if (typeof command.nonce !== 'string' || command.nonce.length < 16) {
    throw new CommandError('COMMAND_INVALID', 'Command nonce is missing.');
  }
  if (seenNonces && seenNonces.has(command.nonce)) {
    throw new CommandError('COMMAND_REPLAYED', 'This command was already executed (replay refused).');
  }
  if (!Number.isFinite(command.expiresAt) || command.expiresAt < now) {
    throw new CommandError('COMMAND_EXPIRED', 'This command expired before it reached the PC.');
  }
  const payload = command.payload && typeof command.payload === 'object' ? command.payload : {};
  if (command.type === 'launch') {
    if (!EXAM_ID_PATTERN.test(String(payload.examId || ''))) {
      throw new CommandError('COMMAND_INVALID', 'Launch command has no valid examId.');
    }
    if (!HANDOFF_PATTERN.test(String(payload.handoffCode || ''))) {
      throw new CommandError('COMMAND_INVALID', 'Launch command has no valid handoff code.');
    }
    // Phase 5 lock mode: only the two fixed modes, nothing else.
    if (payload.mode !== undefined && payload.mode !== 'browser' && payload.mode !== 'seb') {
      throw new CommandError('COMMAND_INVALID', 'Launch command lock mode is not allowed.');
    }
    if (
      payload.sebFallbackAllowed !== undefined &&
      typeof payload.sebFallbackAllowed !== 'boolean'
    ) {
      throw new CommandError('COMMAND_INVALID', 'Launch command fallback flag is not valid.');
    }
    // Any URL in the payload is ignored on purpose: origin allowlist wins.
  }
  return { ...command, payload };
}

/**
 * Build the exam launch URL from the enrolled server origin ONLY.
 * The handoff code rides in the fragment (never sent to servers/logs);
 * the page exchanges it once for a fresh device credential and strips it.
 */
function buildLaunchUrl(serverUrl, payload) {
  const origin = new URL(serverUrl).origin;
  const url = new URL('/student', origin);
  url.searchParams.set('examId', String(payload.examId));
  url.hash = `agent-handoff=${encodeURIComponent(String(payload.handoffCode))}`;
  return url.toString();
}

module.exports = { COMMAND_TYPES, CommandError, validateCommand, buildLaunchUrl };
