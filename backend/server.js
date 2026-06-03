/**
 * server.js — Main entry point for the Jetson Robot Control backend.
 *
 * Start: node server.js   or   npm start
 *
 * Serves frontend at   http://HOST:PORT
 * WebSocket at         ws://HOST:PORT/ws
 * Camera proxy at      http://HOST:PORT/camera/stream
 */

const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');
const os = require('os');
const { v4: uuidv4 } = require('uuid');

const config = require('./config');
const { handleTerminalMessage, cleanupClient } = require('./modules/terminal');
const { handleMovementMessage, cleanup: cleanupMovement, allStop } = require('./modules/movement');
const { handleGpioMessage, cleanup: cleanupGpio } = require('./modules/gpio');
const { handleServicesMessage } = require('./modules/services');
const { setupCameraRoute } = require('./modules/camera');

// ─── Express app ─────────────────────────────────────────────────────────────
const app = express();
app.use(express.json());

// Serve frontend static files
app.use(express.static(path.join(__dirname, '../frontend')));

// Camera stream proxy
setupCameraRoute(app);

// System info endpoint
app.get('/api/system', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    hostname: os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
    uptime: Math.floor(process.uptime()),
    loadavg: os.loadavg().map(v => parseFloat(v.toFixed(2))),
    freemem: Math.round(os.freemem() / 1024 / 1024),
    totalmem: Math.round(os.totalmem() / 1024 / 1024),
    cpus: os.cpus().length,
    nodeVersion: process.version,
    configuredServices: config.ROBOT_SERVICES,
    configuredGpioPins: config.GPIO_PINS,
  });
});

// Health check
app.get('/api/health', (req, res) => {
  res.json({ ok: true, ts: Date.now() });
});

// ─── HTTP server ──────────────────────────────────────────────────────────────
const server = http.createServer(app);

// ─── WebSocket server ─────────────────────────────────────────────────────────
const wss = new WebSocketServer({ server, path: '/ws' });

// Track connected clients for broadcast/management
const clients = new Map(); // clientId → ws

wss.on('connection', (ws, req) => {
  const clientId = uuidv4();
  const clientIP = req.socket.remoteAddress;
  clients.set(clientId, ws);
  console.log(`[ws] Client connected  id=${clientId}  ip=${clientIP}  total=${clients.size}`);

  // Send initial handshake with full config
  ws.send(JSON.stringify({
    type: 'connected',
    clientId,
    hostname: os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
    timestamp: Date.now(),
    config: {
      services: config.ROBOT_SERVICES,
      gpioPins: config.GPIO_PINS,
      cameraConfigured: !!config.CAMERA_STREAM_URL,
      cameraUrl: config.CAMERA_STREAM_URL ? '/camera/stream' : null,
      snapshotUrl: config.CAMERA_STREAM_URL ? '/camera/snapshot' : null,
      shellTimeout: config.SHELL_TIMEOUT_MS,
    },
  }));

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      ws.send(JSON.stringify({ type: 'error', message: 'Invalid JSON' }));
      return;
    }

    const prefix = (msg.type || '').split(':')[0];

    switch (prefix) {
      case 'terminal':
        handleTerminalMessage(ws, clientId, msg);
        break;
      case 'movement':
        handleMovementMessage(ws, msg);
        break;
      case 'gpio':
        handleGpioMessage(ws, msg);
        break;
      case 'services':
        await handleServicesMessage(ws, msg);
        break;
      case 'ping':
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now(), clientId }));
        break;
      default:
        ws.send(JSON.stringify({ type: 'error', message: `Unknown type: ${msg.type}` }));
    }
  });

  ws.on('close', (code, reason) => {
    console.log(`[ws] Client disconnected  id=${clientId}  code=${code}`);
    clients.delete(clientId);

    // ── CRITICAL FIX: stop motors immediately when any client disconnects ──
    // Prevents robot from continuing to drive if browser tab closes mid-movement
    allStop();

    // Clean up terminal processes for this client
    cleanupClient(clientId);
  });

  ws.on('error', (err) => {
    console.error(`[ws] Error  id=${clientId}:`, err.message);
    clients.delete(clientId);
    allStop(); // safety stop on error too
    cleanupClient(clientId);
  });
});

// ─── Periodic dead connection pruning ─────────────────────────────────────────
const HEARTBEAT_INTERVAL = 30000;
setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.readyState !== ws.OPEN) return;
    ws.ping(); // browser WebSocket spec: pong comes back automatically
  });
}, HEARTBEAT_INTERVAL);

// ─── Start ────────────────────────────────────────────────────────────────────
server.listen(config.PORT, config.HOST, () => {
  const ifaces = os.networkInterfaces();
  let localIP = 'localhost';
  Object.values(ifaces).flat().forEach(addr => {
    if (addr && addr.family === 'IPv4' && !addr.internal) localIP = addr.address;
  });

  console.log('\n╔══════════════════════════════════════════╗');
  console.log('║   🤖  Jetson Robot Control Server  v2.0  ║');
  console.log('╠══════════════════════════════════════════╣');
  console.log(`║  Local:    http://localhost:${config.PORT}         ║`);
  console.log(`║  Network:  http://${localIP}:${config.PORT}    ║`);
  console.log(`║  WS:       ws://${localIP}:${config.PORT}/ws  ║`);
  console.log('╠══════════════════════════════════════════╣');
  console.log(`║  Camera:   ${config.CAMERA_STREAM_URL ? '✓ configured' : '✗ not configured — set CAMERA_STREAM_URL'}  ║`);
  console.log(`║  GPIO:     ${config.GPIO_PINS.length} pins  (chip: configured in .env)       ║`);
  console.log(`║  Services: ${config.ROBOT_SERVICES.length} services                          ║`);
  console.log('╚══════════════════════════════════════════╝\n');
});

// ─── Graceful shutdown ────────────────────────────────────────────────────────
function shutdown(signal) {
  console.log(`\n[server] ${signal} received — shutting down gracefully...`);
  allStop();
  cleanupMovement();
  cleanupGpio();
  wss.close(() => {
    server.close(() => {
      console.log('[server] closed.');
      process.exit(0);
    });
  });
  setTimeout(() => process.exit(1), 5000); // force-exit if stuck
}

process.on('SIGINT',  () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (err) => {
  console.error('[server] uncaughtException:', err);
  allStop(); // safety stop on crash
});
