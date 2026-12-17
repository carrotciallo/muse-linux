#!/usr/bin/node
// Chrome Native Messaging host for com.meta.muse.endo (Linux).
// Reads the bridge config next to this file, authenticates to the Muse app
// over its Unix socket, then relays framed JSON between Chrome and the app.
'use strict';
const fs = require('fs');
const net = require('net');
const path = require('path');

let cfg;
try {
  cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
} catch (e) {
  process.exit(1);
}
const origin = process.argv[2] || '';
if (!cfg || !Array.isArray(cfg.origins) || !cfg.origins.includes(origin) || typeof cfg.socketPath !== 'string' || typeof cfg.secret !== 'string') {
  process.exit(1);
}
const sock = net.createConnection(cfg.socketPath);
let connected = false;
const queued = [];

function frame(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

sock.on('connect', () => {
  connected = true;
  sock.write(frame({ type: 'endo.auth', secret: cfg.secret }));
  for (const chunk of queued.splice(0)) sock.write(chunk);
});
sock.on('error', () => process.exit(1));
sock.on('close', () => process.exit(0));

process.stdin.on('data', (chunk) => {
  if (connected) sock.write(chunk);
  else queued.push(chunk);
});
process.stdin.on('end', () => sock.end());
process.stdin.on('error', () => process.exit(0));
sock.on('data', (chunk) => {
  try { process.stdout.write(chunk); } catch (e) { process.exit(0); }
});
sock.on('drain', () => {});
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
