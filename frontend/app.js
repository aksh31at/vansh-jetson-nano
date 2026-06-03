/**
 * app.js — Jetson Robot Control mobile frontend.
 * All WebSocket logic preserved from v2. UI adapted for mobile tabs.
 */

// ─── State ───────────────────────────────────────────────────────────────────
let ws = null;
let connected = false;
let connecting = false;
let cmdHistory = [];
let histIdx = -1;
let pingInterval = null;
let sysInterval = null;
let cameraWatchdog = null;
let cameraOnline = false;
let hostname = 'Robot';
let gpioPinStates = {};
let lastPingTs = 0;
let currentTab = 'drive';

// ─── Tab switching ────────────────────────────────────────────────────────────

function switchTab(name) {
  currentTab = name;
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
  // Focus terminal input when switching to terminal
  if (name === 'terminal' && connected) {
    setTimeout(() => document.getElementById('term-input').focus(), 100);
  }
}

// ─── Connection ───────────────────────────────────────────────────────────────

function getWsUrl() {
  const host = document.getElementById('cfg-host').value.trim() || '192.168.1.100';
  const port = document.getElementById('cfg-port').value.trim() || '3000';
  return `ws://${host}:${port}/ws`;
}

function getHttpBase() {
  const host = document.getElementById('cfg-host').value.trim() || '192.168.1.100';
  const port = document.getElementById('cfg-port').value.trim() || '3000';
  return `http://${host}:${port}`;
}

function toggleConnection() {
  if (connecting) return;
  if (connected || ws) { disconnect(); } else { connect(); }
}

function connect() {
  if (connecting) return;
  connecting = true;
  setTimeout(() => { connecting = false; }, 2000);

  const url = getWsUrl();
  setStatus('connecting');
  termLog(`Connecting to ${url} …`, 'system');

  try { ws = new WebSocket(url); } catch (e) {
    termLog(`Error: ${e.message}`, 'stderr');
    setStatus('disconnected');
    connecting = false;
    return;
  }

  ws.onopen = () => { connecting = false; };

  ws.onmessage = (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    routeMessage(msg);
  };

  ws.onclose = (e) => {
    connecting = false;
    if (connected) { setConnected(false); setStatus('disconnected'); termLog(`Connection closed.`, 'system'); }
    stopCamera();
  };

  ws.onerror = () => {
    connecting = false;
    setConnected(false);
    setStatus('disconnected');
    termLog('✗ Could not connect. Is the server running?', 'stderr');
    stopCamera();
  };
}

function disconnect() {
  stopCamera();
  clearInterval(pingInterval);
  clearInterval(sysInterval);
  if (ws) { try { ws.close(1000); } catch (_) {} ws = null; }
  setConnected(false);
  setStatus('disconnected');
  termLog('Disconnected.', 'system');
}

// ─── Message router ───────────────────────────────────────────────────────────

function routeMessage(msg) {
  switch (msg.type) {
    case 'connected':
      hostname = msg.hostname || 'Robot';
      setConnected(true);
      setStatus('connected');
      document.getElementById('sys-hostname').textContent = hostname;
      document.getElementById('term-prompt-prefix').textContent = `${hostname}:~$`;
      termLog(`✓ Connected  ${hostname}  ${msg.platform}/${msg.arch}`, 'success');
      termLog('', 'system');
      startPing();
      fetchSystemInfo();
      refreshServices();
      loadGpioPins(msg.config?.gpioPins || []);
      if (msg.config?.cameraUrl) {
        startCamera(msg.config.cameraUrl, msg.config.snapshotUrl);
        document.getElementById('cam-info-host').textContent = document.getElementById('cfg-host').value + ':' + document.getElementById('cfg-port').value;
      } else {
        updateCamBadge(false, 'NOT CONFIGURED');
      }
      break;

    case 'pong':
      const ms = Date.now() - lastPingTs;
      document.getElementById('inf-ping').textContent = ms + 'ms';
      break;

    case 'terminal:output': termOutput(msg.data, msg.stream); break;
    case 'terminal:done':   termLog(`[exit ${msg.code ?? msg.signal ?? '?'}]`, 'done'); break;
    case 'terminal:error':  termLog(`[error] ${msg.message}`, 'stderr'); break;

    case 'movement:ack':    updateMoveStatus(msg.command, msg.simulated); break;

    case 'gpio:state':      updateGpioPin(msg.pin, msg.value); break;
    case 'gpio:all_states':
      loadGpioPins(msg.pins);
      Object.entries(msg.states).forEach(([p, v]) => updateGpioPin(Number(p), v));
      if (msg.chip) document.getElementById('inf-gpio-chip').textContent = msg.chip;
      break;
    case 'gpio:error': termLog(`[gpio] ${msg.message}`, 'stderr'); break;

    case 'services:all_statuses':
      renderServices(msg.services, msg.statuses);
      renderQuickbar(msg.services, msg.statuses);
      break;
    case 'services:result':
      updateServiceRow(msg.service, msg.status);
      updateQuickbarRow(msg.service, msg.status);
      termLog(`[svc] ${msg.service} ${msg.action} → ${msg.status}`, msg.ok ? 'success' : 'stderr');
      break;

    case 'error': termLog(`[server] ${msg.message}`, 'stderr'); break;
  }
}

function send(obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

// ─── Terminal ─────────────────────────────────────────────────────────────────

function termLog(text, cls = 'system') {
  const out = document.getElementById('term-output');
  const line = document.createElement('div');
  line.className = 'term-line ' + cls;
  if (cls === 'prompt') {
    line.innerHTML = `<span class="term-prompt-sym">${hostname}:~$</span> ${escHtml(text)}`;
  } else {
    line.textContent = text;
  }
  out.appendChild(line);
  out.scrollTop = out.scrollHeight;
}

function termOutput(data, stream) {
  const out = document.getElementById('term-output');
  data.split('\n').forEach((line, i, arr) => {
    if (i === arr.length - 1 && line === '') return;
    const div = document.createElement('div');
    div.className = 'term-line ' + (stream === 'stderr' ? 'stderr' : 'stdout');
    div.textContent = line;
    out.appendChild(div);
  });
  out.scrollTop = out.scrollHeight;
}

function submitTerminal() {
  const input = document.getElementById('term-input');
  const cmd = input.value.trim();
  if (!cmd || !connected) return;
  termLog(cmd, 'prompt');
  cmdHistory.unshift(cmd);
  if (cmdHistory.length > 100) cmdHistory.pop();
  histIdx = -1;
  input.value = '';
  send({ type: 'terminal:run', payload: cmd });
}

function killProcess()    { send({ type: 'terminal:kill' }); }
function clearTerminal()  { document.getElementById('term-output').innerHTML = ''; }
function quickCmd(cmd)    { document.getElementById('term-input').value = cmd; submitTerminal(); }

function onTermKey(e) {
  if (e.key === 'Enter') {
    submitTerminal();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    const input = document.getElementById('term-input');
    if (histIdx < cmdHistory.length - 1) { histIdx++; input.value = cmdHistory[histIdx]; }
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    const input = document.getElementById('term-input');
    if (histIdx > 0) { histIdx--; input.value = cmdHistory[histIdx]; }
    else { histIdx = -1; document.getElementById('term-input').value = ''; }
  }
}

function escHtml(t) {
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ─── Movement ─────────────────────────────────────────────────────────────────

function sendMovement(command) {
  if (!connected) return;
  send({ type: 'movement:command', command });
}

function startMove(command) {
  if (!connected) return;
  sendMovement(command);
  document.querySelectorAll('.dpad-btn').forEach(b => b.classList.remove('active'));
  const btn = document.querySelector(`[data-cmd="${command}"]`);
  if (btn) btn.classList.add('active');
}

function stopMove() {
  sendMovement('stop');
  document.querySelectorAll('.dpad-btn').forEach(b => b.classList.remove('active'));
}

function updateMoveStatus(cmd, simulated) {
  const labels = { forward:'▲ Forward', backward:'▼ Backward', left:'◀ Left', right:'▶ Right', stop:'Stopped' };
  document.getElementById('move-status').textContent = (labels[cmd] || cmd) + (simulated ? ' (sim)' : '');
  const dot = document.getElementById('move-dot');
  const moving = cmd !== 'stop';
  dot.className = 'move-status-dot' + (moving ? ' moving' : '');
}

// WASD keyboard (desktop fallback)
document.addEventListener('keydown', (e) => {
  if (e.repeat || !connected) return;
  if (document.activeElement === document.getElementById('term-input')) return;
  const map = { w:'forward', s:'backward', a:'left', d:'right', ' ':'stop', ArrowUp:'forward', ArrowDown:'backward', ArrowLeft:'left', ArrowRight:'right' };
  const cmd = map[e.key];
  if (!cmd) return;
  e.preventDefault();
  if (cmd === 'stop') stopMove(); else startMove(cmd);
});
document.addEventListener('keyup', (e) => {
  const moveKeys = new Set(['w','s','a','d','ArrowUp','ArrowDown','ArrowLeft','ArrowRight']);
  if (moveKeys.has(e.key) && connected) stopMove();
});

// ─── Services ─────────────────────────────────────────────────────────────────

function refreshServices() { send({ type: 'services:get_all' }); }

function renderServices(services, statuses) {
  const list = document.getElementById('services-list');
  if (!services || !services.length) { list.innerHTML = '<div class="empty-state">No services configured</div>'; return; }
  list.innerHTML = '';
  services.forEach(name => {
    const status = statuses[name] || 'unknown';
    const dotClass = status === 'active' ? 'active' : status === 'failed' ? 'failed' : status === 'activating' ? 'activating' : '';
    const row = document.createElement('div');
    row.className = 'service-row';
    row.id = `svc-row-${name}`;
    row.innerHTML = `
      <div class="service-dot ${dotClass}"></div>
      <span class="service-name">${name}</span>
      <span class="service-status" id="svc-status-${name}">${status}</span>
      <button class="svc-btn start"   onclick="serviceAction('${name}','start')">start</button>
      <button class="svc-btn stop"    onclick="serviceAction('${name}','stop')">stop</button>
      <button class="svc-btn restart" onclick="serviceAction('${name}','restart')">↺</button>`;
    list.appendChild(row);
  });
}

// Quick service bar on Drive tab
function renderQuickbar(services, statuses) {
  const bar = document.getElementById('service-quickbar');
  if (!services || !services.length) { bar.innerHTML = '<div class="empty-state">No services configured</div>'; return; }
  bar.innerHTML = '';
  services.forEach(name => {
    const status = statuses[name] || 'unknown';
    const dotClass = status === 'active' ? 'active' : status === 'failed' ? 'failed' : status === 'activating' ? 'activating' : '';
    const row = document.createElement('div');
    row.className = 'svc-quick-row';
    row.id = `svcq-row-${name}`;
    row.innerHTML = `
      <div class="svc-quick-dot ${dotClass}" id="svcq-dot-${name}"></div>
      <span class="svc-quick-name">${name}</span>
      <span class="svc-quick-status" id="svcq-status-${name}">${status}</span>
      <button class="svc-q-btn start" onclick="serviceAction('${name}','start')">start</button>
      <button class="svc-q-btn stop"  onclick="serviceAction('${name}','stop')">stop</button>`;
    bar.appendChild(row);
  });
}

function serviceAction(service, action) { send({ type: 'services:action', service, action }); }

function updateServiceRow(service, status) {
  const el = document.getElementById(`svc-status-${service}`);
  if (el) el.textContent = status;
  const row = document.getElementById(`svc-row-${service}`);
  if (row) {
    const dot = row.querySelector('.service-dot');
    if (dot) dot.className = 'service-dot ' + (status === 'active' ? 'active' : status === 'failed' ? 'failed' : status === 'activating' ? 'activating' : '');
  }
}

function updateQuickbarRow(service, status) {
  const el  = document.getElementById(`svcq-status-${service}`);
  const dot = document.getElementById(`svcq-dot-${service}`);
  if (el)  el.textContent = status;
  if (dot) dot.className = 'svc-quick-dot ' + (status === 'active' ? 'active' : status === 'failed' ? 'failed' : status === 'activating' ? 'activating' : '');
}

// ─── GPIO ─────────────────────────────────────────────────────────────────────

function loadGpioPins(pins) {
  const grid = document.getElementById('gpio-grid');
  if (!pins || !pins.length) { grid.innerHTML = '<div class="empty-state" style="grid-column:span 2">No GPIO pins configured</div>'; return; }
  grid.innerHTML = '';
  pins.forEach(pin => {
    const val = gpioPinStates[pin] || 0;
    const row = document.createElement('div');
    row.className = 'gpio-pin' + (val ? ' high' : '');
    row.id = `gpio-pin-${pin}`;
    row.innerHTML = `
      <span class="gpio-num">${pin}</span>
      <span class="gpio-label">GPIO${pin}</span>
      <div class="gpio-toggle${val ? ' on' : ''}" id="gpio-toggle-${pin}" onclick="toggleGpio(${pin})"></div>`;
    grid.appendChild(row);
  });
}

function toggleGpio(pin) {
  const newVal = (gpioPinStates[pin] || 0) ? 0 : 1;
  send({ type: 'gpio:write', pin, value: newVal });
  updateGpioPin(pin, newVal);
}

function updateGpioPin(pin, value) {
  gpioPinStates[pin] = value;
  const row    = document.getElementById(`gpio-pin-${pin}`);
  const toggle = document.getElementById(`gpio-toggle-${pin}`);
  if (row)    row.className    = 'gpio-pin'    + (value ? ' high' : '');
  if (toggle) toggle.className = 'gpio-toggle' + (value ? ' on'   : '');
}

function readAllGpio() { send({ type: 'gpio:read_all' }); }

// ─── Camera ───────────────────────────────────────────────────────────────────

let currentStreamUrl = null;

function startCamera(streamPath) {
  currentStreamUrl = streamPath;
  loadCameraStream();
  clearInterval(cameraWatchdog);
  cameraWatchdog = setInterval(checkCameraStatus, 6000);
}

function loadCameraStream() {
  const img = document.getElementById('camera-img');
  const url = getHttpBase() + currentStreamUrl + '?t=' + Date.now();
  img.onload = () => {
    document.getElementById('camera-placeholder').style.display = 'none';
    img.style.display = 'block';
    cameraOnline = true;
    updateCamBadge(true, 'LIVE');
  };
  img.onerror = () => {
    img.style.display = 'none';
    document.getElementById('camera-placeholder').style.display = 'flex';
    cameraOnline = false;
    updateCamBadge(false, 'NO STREAM');
    setTimeout(() => { if (connected && currentStreamUrl) loadCameraStream(); }, 5000);
  };
  img.src = url;
}

async function checkCameraStatus() {
  if (!connected || !currentStreamUrl) return;
  try {
    const r = await fetch(getHttpBase() + '/camera/status', { cache: 'no-store' });
    const d = await r.json();
    if (!d.ok && cameraOnline) {
      cameraOnline = false;
      updateCamBadge(false, 'RECONNECTING');
      setTimeout(() => { if (connected) loadCameraStream(); }, 2000);
    }
  } catch (_) {}
}

function reloadCamera() {
  if (currentStreamUrl) loadCameraStream();
}

function stopCamera() {
  clearInterval(cameraWatchdog);
  cameraOnline = false;
  const img = document.getElementById('camera-img');
  img.src = '';
  img.style.display = 'none';
  document.getElementById('camera-placeholder').style.display = 'flex';
  updateCamBadge(false, 'OFFLINE');
}

function updateCamBadge(live, text) {
  const badge = document.getElementById('cam-badge');
  badge.textContent = text;
  badge.className = 'cam-overlay-badge' + (live ? ' live' : '');
}

// ─── System info ──────────────────────────────────────────────────────────────

async function fetchSystemInfo() {
  clearInterval(sysInterval);
  try {
    const res = await fetch(getHttpBase() + '/api/system', { cache: 'no-store' });
    if (!res.ok) return;
    const d = await res.json();
    document.getElementById('sys-hostname').textContent = d.hostname;
    const grid = document.getElementById('sysinfo-grid');
    grid.className = 'sysinfo-list';
    grid.innerHTML = [
      ['hostname',  d.hostname],
      ['platform',  `${d.platform} ${d.arch}`],
      ['memory',    `${d.freemem}MB / ${d.totalmem}MB`],
      ['load (1m)', d.loadavg[0]],
      ['uptime',    `${Math.floor(d.uptime/3600)}h ${Math.floor((d.uptime%3600)/60)}m`],
      ['node',      d.nodeVersion],
    ].map(([k, v]) => `<div class="sysinfo-row"><span class="sysinfo-key">${k}</span><span class="sysinfo-val">${v}</span></div>`).join('');
  } catch (_) {}
  if (connected) sysInterval = setTimeout(fetchSystemInfo, 10000);
}

// ─── Ping ─────────────────────────────────────────────────────────────────────

function startPing() {
  clearInterval(pingInterval);
  const start = Date.now();
  pingInterval = setInterval(() => {
    if (!connected) return;
    lastPingTs = Date.now();
    send({ type: 'ping' });
    const el = document.getElementById('inf-session');
    if (el) {
      const s = Math.floor((Date.now() - start) / 1000);
      el.textContent = `${Math.floor(s/60)}m ${s%60}s`;
    }
  }, 3000);
}

// ─── UI state ─────────────────────────────────────────────────────────────────

function setConnected(val) {
  connected = val;
  document.getElementById('term-input').disabled   = !val;
  document.getElementById('term-send-btn').disabled = !val;
  document.getElementById('term-input').placeholder = val ? 'type command…' : 'connect first…';
  document.getElementById('connect-btn').textContent = val ? 'Disconnect' : 'Connect';
  document.getElementById('connect-btn').className = 'connect-btn' + (val ? ' active' : '');
  document.getElementById('connect-sheet').className = 'connect-sheet' + (val ? ' hidden' : '');
  document.querySelectorAll('.dpad-btn').forEach(b => b.disabled = !val);
  if (!val) {
    clearInterval(pingInterval);
    clearInterval(sysInterval);
    document.getElementById('inf-ping').textContent = '—';
    document.getElementById('sys-hostname').textContent = 'Robot';
    updateMoveStatus('stop', false);
  }
}

function setStatus(s) {
  const pill  = document.getElementById('conn-pill');
  const label = document.getElementById('conn-label');
  pill.className = 'conn-pill ' + s;
  label.textContent = { disconnected: 'offline', connecting: 'connecting…', connected: 'online' }[s] || s;
}

// ─── Boot ─────────────────────────────────────────────────────────────────────

window.addEventListener('load', () => {
  termLog('Jetson Robot Control  v2.0', 'system');
  termLog('Enter Jetson IP and tap Connect.', 'system');

  // Auto-fill if served from Jetson
  const h = window.location.hostname;
  if (h && h !== 'localhost' && h !== '127.0.0.1') {
    document.getElementById('cfg-host').value = h;
    document.getElementById('cfg-port').value = window.location.port || '3000';
  }
});
