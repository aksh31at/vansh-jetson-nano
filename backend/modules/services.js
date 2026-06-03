/**
 * services.js — Start, stop, restart, and get status of systemd services.
 *
 * Improvements:
 *  - Uses execFile instead of exec to prevent shell injection
 *  - Validates both service name and action against strict allowlists
 *  - Returns structured status with timestamps
 */

const { execFile } = require('child_process');
const config = require('../config');

const VALID_ACTIONS = new Set(['start', 'stop', 'restart', 'status']);

// execFile returns a promise — no shell, no injection possible
function runSystemctl(args) {
  return new Promise((resolve) => {
    execFile('sudo', ['systemctl', ...args], { timeout: 10000 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        code: err ? (err.code || 1) : 0,
      });
    });
  });
}

async function getServiceStatus(serviceName) {
  const r = await runSystemctl(['is-active', serviceName]);
  return r.stdout.trim() || 'unknown';
}

async function getAllStatuses() {
  const statuses = {};
  await Promise.all(
    config.ROBOT_SERVICES.map(async (name) => {
      statuses[name] = await getServiceStatus(name);
    })
  );
  return statuses;
}

async function handleServicesMessage(ws, msg) {
  if (msg.type === 'services:get_all') {
    const statuses = await getAllStatuses();
    send(ws, {
      type: 'services:all_statuses',
      statuses,
      services: config.ROBOT_SERVICES,
      timestamp: Date.now(),
    });
    return;
  }

  if (msg.type === 'services:action') {
    const { service, action } = msg;

    // Strict allowlist validation — no shell injection possible
    if (!config.ROBOT_SERVICES.includes(service)) {
      send(ws, { type: 'services:result', service, ok: false, message: 'Service not in allowed list' });
      return;
    }
    if (!VALID_ACTIONS.has(action)) {
      send(ws, { type: 'services:result', service, ok: false, message: 'Invalid action' });
      return;
    }

    console.log(`[services] ${action} → ${service}`);
    const r = await runSystemctl([action, service]);

    // Wait a moment then read back actual status
    await new Promise(res => setTimeout(res, 600));
    const newStatus = await getServiceStatus(service);

    send(ws, {
      type: 'services:result',
      service,
      action,
      ok: r.ok,
      status: newStatus,
      message: r.stderr || r.stdout || 'ok',
      timestamp: Date.now(),
    });
  }
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

module.exports = { handleServicesMessage };
