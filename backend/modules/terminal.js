/**
 * terminal.js — Execute shell commands on the Jetson, stream output via WebSocket.
 *
 * Security hardening:
 *  - Blocklist for destructive commands (rm -rf, dd, mkfs, etc.)
 *  - Rate limiting: max 1 spawn per second per client
 *  - Command length cap
 *  - Timeout cap per command
 */

const { spawn } = require('child_process');
const config = require('../config');

// ─── Blocklist — patterns that are always refused ─────────────────────────
const BLOCKED_PATTERNS = [
  /rm\s+-[a-z]*r[a-z]*f/i,           // rm -rf, rm -fr, rm -Rf etc.
  /rm\s+--no-preserve-root/i,
  /:\s*\(\s*\)\s*\{.*\}/,             // fork bomb :(){ :|:& };:
  /\bdd\b.*of=\//i,                   // dd to block device
  /\bmkfs\b/i,                        // format filesystem
  /\bshred\b/i,
  /\bfdisk\b/i,
  /\bwipefs\b/i,
  />\s*\/dev\/(s|h|nvm)d/i,           // redirect to block device
  /\bchmod\s+(777|a\+rwx)\s+\//i,     // chmod 777 /
  /\bchown\b.*\s+\//i,                // chown on root
  /\bcurl\b.*\|\s*(ba)?sh/i,          // curl | bash pipe
  /\bwget\b.*-O\s*-.*\|\s*(ba)?sh/i,  // wget | bash pipe
];

const MAX_CMD_LENGTH = 2000;

// Per-client rate limit: track last spawn timestamp
const lastSpawn = new Map();
const SPAWN_COOLDOWN_MS = 400; // max ~2.5 commands/sec

// Per-client active process map
const activeProcesses = new Map();

function isBlocked(cmd) {
  return BLOCKED_PATTERNS.some(re => re.test(cmd));
}

function isRateLimited(clientId) {
  const last = lastSpawn.get(clientId) || 0;
  return (Date.now() - last) < SPAWN_COOLDOWN_MS;
}

function handleTerminalMessage(ws, clientId, msg) {
  if (msg.type === 'terminal:run') {
    const cmd = (msg.payload || '').trim();
    if (!cmd) return;

    // Length check
    if (cmd.length > MAX_CMD_LENGTH) {
      send(ws, { type: 'terminal:error', message: `Command too long (max ${MAX_CMD_LENGTH} chars)` });
      return;
    }

    // Blocklist check
    if (isBlocked(cmd)) {
      send(ws, {
        type: 'terminal:error',
        message: `Command blocked: matches a destructive pattern. If you need this, run it directly on the Jetson.`,
      });
      return;
    }

    // Rate limit
    if (isRateLimited(clientId)) {
      send(ws, { type: 'terminal:error', message: 'Rate limit: wait a moment before running another command.' });
      return;
    }

    // Kill any existing process for this client
    killProcess(clientId);
    lastSpawn.set(clientId, Date.now());

    const proc = spawn('bash', ['-c', cmd], {
      cwd: config.SHELL_CWD,
      env: { ...process.env, TERM: 'xterm-256color', FORCE_COLOR: '0' },
    });

    activeProcesses.set(clientId, proc);

    // Per-command timeout
    const timer = setTimeout(() => {
      if (activeProcesses.has(clientId)) {
        killProcess(clientId);
        send(ws, {
          type: 'terminal:output',
          stream: 'stderr',
          data: `\r\n[timed out after ${config.SHELL_TIMEOUT_MS / 1000}s]\r\n`,
        });
      }
    }, config.SHELL_TIMEOUT_MS);

    proc.stdout.on('data', (data) => {
      send(ws, { type: 'terminal:output', stream: 'stdout', data: data.toString() });
    });

    proc.stderr.on('data', (data) => {
      send(ws, { type: 'terminal:output', stream: 'stderr', data: data.toString() });
    });

    proc.on('close', (code, signal) => {
      clearTimeout(timer);
      activeProcesses.delete(clientId);
      send(ws, { type: 'terminal:done', code, signal });
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      activeProcesses.delete(clientId);
      send(ws, { type: 'terminal:error', message: err.message });
    });
  }

  if (msg.type === 'terminal:kill') {
    killProcess(clientId);
    send(ws, { type: 'terminal:output', stream: 'stderr', data: '\r\n[process killed by user]\r\n' });
    send(ws, { type: 'terminal:done', code: null, signal: 'SIGTERM' });
  }
}

function killProcess(clientId) {
  const proc = activeProcesses.get(clientId);
  if (proc) {
    try { proc.kill('SIGTERM'); } catch (_) {}
    activeProcesses.delete(clientId);
  }
}

function cleanupClient(clientId) {
  killProcess(clientId);
  lastSpawn.delete(clientId);
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

module.exports = { handleTerminalMessage, cleanupClient };
