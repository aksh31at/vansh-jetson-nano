/**
 * camera.js — Proxies the MJPEG camera stream to the browser.
 *
 * Improvements over v1:
 *  - /camera/snapshot endpoint for single-frame fallback
 *  - Heartbeat detection: if upstream stalls for >5s, destroys and signals client
 *  - Proper connection cleanup to prevent Node.js handle leaks
 *  - Cache-busting on status endpoint
 */

const http = require('http');
const https = require('https');
const config = require('../config');

const STALL_TIMEOUT_MS = 8000; // kill proxy if no bytes received for 8s

function setupCameraRoute(app) {

  // Status endpoint — frontend polls this every 5s
  app.get('/camera/status', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!config.CAMERA_STREAM_URL) {
      return res.json({ ok: false, reason: 'No CAMERA_STREAM_URL configured in .env' });
    }
    try {
      await pingStream(config.CAMERA_STREAM_URL);
      res.json({ ok: true, url: '/camera/stream' });
    } catch (e) {
      res.json({ ok: false, reason: e.message });
    }
  });

  // Single-frame snapshot — used as fallback when full stream stalls
  app.get('/camera/snapshot', (req, res) => {
    const streamUrl = config.CAMERA_STREAM_URL
      ? config.CAMERA_STREAM_URL.replace('?action=stream', '?action=snapshot')
      : null;

    if (!streamUrl) {
      res.status(503).send('No camera configured');
      return;
    }

    const lib = streamUrl.startsWith('https') ? https : http;
    lib.get(streamUrl, (upstream) => {
      res.setHeader('Content-Type', upstream.headers['content-type'] || 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store');
      upstream.pipe(res);
      req.on('close', () => upstream.destroy());
    }).on('error', (e) => {
      if (!res.headersSent) res.status(502).send(e.message);
    });
  });

  // Full MJPEG proxy stream with stall detection
  app.get('/camera/stream', (req, res) => {
    const streamUrl = config.CAMERA_STREAM_URL;

    if (!streamUrl) {
      res.status(503).send('No CAMERA_STREAM_URL configured in .env');
      return;
    }

    const lib = streamUrl.startsWith('https') ? https : http;
    let stallTimer = null;

    const upstream = lib.get(streamUrl, (upstreamRes) => {
      res.setHeader('Content-Type',
        upstreamRes.headers['content-type'] || 'multipart/x-mixed-replace; boundary=frame');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no'); // prevent nginx buffering

      function resetStallTimer() {
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => {
          console.warn('[camera] stream stalled — destroying upstream');
          upstreamRes.destroy();
          if (!res.headersSent) res.status(504).end();
          else res.end();
        }, STALL_TIMEOUT_MS);
      }

      resetStallTimer();

      upstreamRes.on('data', () => resetStallTimer()); // reset on every chunk
      upstreamRes.pipe(res);

      upstreamRes.on('end', () => {
        clearTimeout(stallTimer);
        res.end();
      });

      upstreamRes.on('error', (e) => {
        clearTimeout(stallTimer);
        console.error('[camera] upstream error:', e.message);
        if (!res.headersSent) res.status(502).send(e.message);
        else res.end();
      });
    });

    upstream.on('error', (e) => {
      clearTimeout(stallTimer);
      console.error('[camera] connection error:', e.message);
      if (!res.headersSent) res.status(502).send('Camera stream unavailable: ' + e.message);
    });

    req.on('close', () => {
      clearTimeout(stallTimer);
      upstream.destroy();
    });
  });

  console.log('[camera] Routes: /camera/stream  /camera/snapshot  /camera/status');
}

function pingStream(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, (res) => {
      res.destroy();
      if (res.statusCode < 500) resolve(res.statusCode);
      else reject(new Error(`HTTP ${res.statusCode}`));
    });
    req.on('error', reject);
    req.setTimeout(3000, () => { req.destroy(); reject(new Error('timeout')); });
  });
}

module.exports = { setupCameraRoute };
