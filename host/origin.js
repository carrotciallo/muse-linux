#!/usr/bin/env node
// Local https://muse.ai origin for the Linux Muse Embed host (P2).
// Static Embed assets come from the Windows package; every other path is
// reverse-proxied to the real muse.ai so /api/* and telemetry keep working.
// Bind 443 (run via sudo -n or CAP_NET_BIND_SERVICE).
'use strict';
const https = require('https');
const fs = require('fs');
const path = require('path');

const path = require('path');
const EMBED = process.env.MUSE_EMBED_DIR || path.join(__dirname, '..', 'embed', 'hatch');
const PORT = parseInt(process.env.PORT || '443', 10);
const CA = path.join(__dirname, '..', 'certs');
const MIME = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml' };

function isStatic(p) {
  return p === '/' || p === '/index.html' || p === '/metaconfig.json' || p.startsWith('/i18n/');
}

const server = https.createServer(
  { key: fs.readFileSync(path.join(CA, 'muse.ai-key.pem')), cert: fs.readFileSync(path.join(CA, 'muse.ai.pem')) },
  (req, res) => {
    const u = new URL(req.url, 'https://muse.ai');
    if (isStatic(u.pathname)) {
      const rel = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
      const file = path.join(EMBED, rel);
      if (!file.startsWith(EMBED) || !fs.existsSync(file)) { res.writeHead(404); return res.end('not local'); }
      if (rel === 'index.html') {
        const st = fs.statSync(file);
        res.writeHead(200, { 'content-type': MIME['.html'], 'content-length': st.size });
        return fs.createReadStream(file).pipe(res);
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      return fs.createReadStream(file).pipe(res);
    }
    const up = https.request(
      { host: 'muse.ai', port: 443, path: req.url, method: req.method, headers: { ...req.headers, host: 'muse.ai' } },
      (ur) => { res.writeHead(ur.statusCode, ur.headers); ur.pipe(res); }
    );
    up.on('error', (e) => { res.writeHead(502); res.end('proxy error'); });
    req.pipe(up);
  }
);
server.listen(PORT, '127.0.0.1', () => {
  try { fs.writeFileSync(process.env.PID_FILE || '/tmp/muse-origin.pid', String(process.pid), { mode: 0o600 }); } catch { /* best effort */ }
  console.log('listening ' + PORT + ' embed=' + EMBED);
});
