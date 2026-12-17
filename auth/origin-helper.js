#!/usr/bin/env node
// Privileged helper for auth/provision.js: binds 443 and serves the synthetic
// auto-submit form at https://muse.ai/ that native Muse uses to bootstrap an
// auth.meta.com session. Proxies every other path to the real muse.ai.
// Reads the FRL token from stdin; never logs it.
'use strict';
const https = require('https');
const fs = require('fs');
const path = require('path');
const token = fs.readFileSync(0, 'utf8').trim();
const dir = path.join(__dirname, '..', 'certs');
const html = '<!DOCTYPE html><html><body><form id="f" method="POST" action="https://auth.meta.com/hatch/session/bootstrap/">' +
  '<input type="hidden" name="frl_access_token" value="' + token + '"></form>' +
  '<script>document.getElementById("f").submit();</script></body></html>';
let formServed = false;
const server = https.createServer({
  key: fs.readFileSync(path.join(dir, 'muse.ai-key.pem')),
  cert: fs.readFileSync(path.join(dir, 'muse.ai.pem')),
}, (req, res) => {
  if (!formServed && req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
    formServed = true;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(html);
    return;
  }
  const up = https.request({ host: 'muse.ai', port: 443, path: req.url, method: req.method, headers: { ...req.headers, host: 'muse.ai' } }, (ur) => {
    res.writeHead(ur.statusCode, ur.headers);
    ur.pipe(res);
  });
  up.on('error', (e) => { res.writeHead(502); res.end('proxy error'); });
  req.pipe(up);
});
server.on('error', (e) => { console.error('helper error: ' + e.message); process.exit(1); });
server.listen(443, '127.0.0.1', () => console.log('listening'));
