/**
 * movement.js — WASD movement commands → GPIO motor driver signals.
 *
 * Uses libgpiod CLI (gpioset) instead of the deprecated sysfs/onoff approach.
 * Falls back to simulation mode if gpiod is not installed.
 *
 * Motor driver wiring: L298N / TB6612FNG (configure pins in .env)
 */

const { execSync } = require('child_process');
const config = require('../config');

let libgpiodAvailable = false;
let gpiodChip = 'gpiochip0';

try {
  execSync('which gpioset', { stdio: 'ignore' });
  libgpiodAvailable = true;
  // Reuse chip detection from gpio module if already resolved
  const chips = execSync('gpiodetect 2>/dev/null || echo ""').toString().trim();
  if (chips.includes('tegra')) {
    const match = chips.match(/(gpiochip\d+)\s+\[.*tegra/i);
    if (match) gpiodChip = match[1];
  }
  if (config.GPIOD_CHIP) gpiodChip = config.GPIOD_CHIP;
  console.log(`[movement] libgpiod ready — chip: ${gpiodChip}`);
} catch (e) {
  console.warn('[movement] libgpiod not found — simulation mode');
}

const pins = {
  leftFwd:   config.MOTOR_LEFT_FORWARD,
  leftBwd:   config.MOTOR_LEFT_BACKWARD,
  rightFwd:  config.MOTOR_RIGHT_FORWARD,
  rightBwd:  config.MOTOR_RIGHT_BACKWARD,
  enLeft:    config.MOTOR_ENABLE_LEFT,
  enRight:   config.MOTOR_ENABLE_RIGHT,
};

function setPins(values) {
  // values: { pin: 0|1, ... }
  if (!libgpiodAvailable) return;
  const args = Object.entries(values).map(([p, v]) => `${p}=${v}`).join(' ');
  try {
    execSync(`gpioset ${gpiodChip} ${args}`, { timeout: 500 });
  } catch (e) {
    console.error('[movement] gpioset failed:', e.message);
  }
}

function enableMotors() {
  setPins({ [pins.enLeft]: 1, [pins.enRight]: 1 });
}

function allStop() {
  setPins({
    [pins.leftFwd]: 0, [pins.leftBwd]: 0,
    [pins.rightFwd]: 0, [pins.rightBwd]: 0,
  });
}

const COMMANDS = {
  forward:  () => { allStop(); setPins({ [pins.leftFwd]: 1, [pins.rightFwd]: 1 }); },
  backward: () => { allStop(); setPins({ [pins.leftBwd]: 1, [pins.rightBwd]: 1 }); },
  left:     () => { allStop(); setPins({ [pins.leftBwd]: 1, [pins.rightFwd]: 1 }); },
  right:    () => { allStop(); setPins({ [pins.leftFwd]: 1, [pins.rightBwd]: 1 }); },
  stop:     () => { allStop(); },
};

const KEY_MAP = {
  'w': 'forward',  'ArrowUp': 'forward',
  's': 'backward', 'ArrowDown': 'backward',
  'a': 'left',     'ArrowLeft': 'left',
  'd': 'right',    'ArrowRight': 'right',
  ' ': 'stop',
};

// Enable motors on module load
if (libgpiodAvailable) {
  try { enableMotors(); } catch (_) {}
}

function handleMovementMessage(ws, msg) {
  if (msg.type !== 'movement:command') return;

  const cmdName = KEY_MAP[msg.key] || msg.command;
  const fn = COMMANDS[cmdName];

  if (!fn) {
    send(ws, { type: 'movement:ack', status: 'unknown_command', command: cmdName });
    return;
  }

  fn();
  console.log(`[movement] ${cmdName}${libgpiodAvailable ? '' : ' (simulated)'}`);
  send(ws, {
    type: 'movement:ack',
    status: 'ok',
    command: cmdName,
    simulated: !libgpiodAvailable,
  });
}

function cleanup() {
  allStop();
  // Also zero enable pins
  if (libgpiodAvailable) {
    try {
      setPins({ [pins.enLeft]: 0, [pins.enRight]: 0 });
    } catch (_) {}
  }
  console.log('[movement] motors stopped on shutdown');
}

// Export allStop so server.js can call it on client disconnect
function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

module.exports = { handleMovementMessage, cleanup, allStop };
