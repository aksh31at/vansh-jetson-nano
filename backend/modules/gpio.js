/**
 * gpio.js — Individual GPIO pin control via libgpiod CLI.
 *
 * Uses gpioset/gpioget from libgpiod — the correct, kernel-supported
 * interface for Jetson Nano (sysfs /sys/class/gpio is deprecated since 4.8).
 *
 * Install on Jetson: sudo apt install gpiod
 *
 * Falls back to simulation mode automatically if gpiod is not installed.
 */

const { execSync, exec } = require('child_process');
const config = require('../config');

let libgpiodAvailable = false;
let gpiodChip = 'gpiochip0'; // default; override via GPIOD_CHIP in .env

// Detect libgpiod availability and find the correct chip
try {
  execSync('which gpioset', { stdio: 'ignore' });
  execSync('which gpioget', { stdio: 'ignore' });
  libgpiodAvailable = true;
  // Try to auto-detect the Jetson GPIO chip
  const chips = execSync('gpiodetect 2>/dev/null || echo ""').toString().trim();
  if (chips.includes('tegra')) {
    const match = chips.match(/(gpiochip\d+)\s+\[.*tegra/i);
    if (match) gpiodChip = match[1];
  }
  console.log(`[gpio] libgpiod ready — chip: ${gpiodChip}`);
} catch (e) {
  console.warn('[gpio] libgpiod not found — simulation mode. Install: sudo apt install gpiod');
}

// Override chip from config if set
if (config.GPIOD_CHIP) gpiodChip = config.GPIOD_CHIP;

const pinStates = new Map(); // track current state in memory

function writePin(pin, value) {
  if (!libgpiodAvailable) {
    pinStates.set(pin, value);
    return true;
  }
  try {
    execSync(`gpioset ${gpiodChip} ${pin}=${value ? 1 : 0}`, { timeout: 2000 });
    pinStates.set(pin, value ? 1 : 0);
    return true;
  } catch (e) {
    console.error(`[gpio] write failed pin ${pin}:`, e.message);
    return false;
  }
}

function readPin(pin) {
  if (!libgpiodAvailable) return pinStates.get(pin) || 0;
  try {
    const out = execSync(`gpioget ${gpiodChip} ${pin}`, { timeout: 2000 }).toString().trim();
    const val = parseInt(out, 10) || 0;
    pinStates.set(pin, val);
    return val;
  } catch (e) {
    console.error(`[gpio] read failed pin ${pin}:`, e.message);
    return pinStates.get(pin) || 0;
  }
}

function handleGpioMessage(ws, msg) {
  if (msg.type === 'gpio:write') {
    const { pin, value } = msg;
    if (!config.GPIO_PINS.includes(Number(pin))) {
      send(ws, { type: 'gpio:error', message: `Pin ${pin} not in allowed list` });
      return;
    }
    const ok = writePin(Number(pin), value ? 1 : 0);
    console.log(`[gpio] pin ${pin} → ${value} ${libgpiodAvailable ? '' : '(simulated)'}`);
    send(ws, {
      type: 'gpio:state',
      pin: Number(pin),
      value: value ? 1 : 0,
      ok,
      simulated: !libgpiodAvailable,
    });
  }

  if (msg.type === 'gpio:read') {
    const { pin } = msg;
    if (!config.GPIO_PINS.includes(Number(pin))) {
      send(ws, { type: 'gpio:error', message: `Pin ${pin} not in allowed list` });
      return;
    }
    const value = readPin(Number(pin));
    send(ws, { type: 'gpio:state', pin: Number(pin), value, simulated: !libgpiodAvailable });
  }

  if (msg.type === 'gpio:read_all') {
    const states = {};
    config.GPIO_PINS.forEach(pin => {
      states[pin] = readPin(pin);
    });
    send(ws, {
      type: 'gpio:all_states',
      states,
      pins: config.GPIO_PINS,
      chip: gpiodChip,
      simulated: !libgpiodAvailable,
    });
  }
}

function cleanup() {
  // Zero all configured pins on shutdown
  config.GPIO_PINS.forEach(pin => {
    try { writePin(pin, 0); } catch (_) {}
  });
  console.log('[gpio] all pins zeroed on shutdown');
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

module.exports = { handleGpioMessage, cleanup, writePin, readPin };
