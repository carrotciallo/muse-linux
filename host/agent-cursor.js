// Agent cursor overlay client.
// Uses a wlr-layer-shell helper (see host/cursor-helper/agent_cursor.c), modeled
// after cjacker/wl-find-cursor and dcaixinha/hyprlaser: an overlay layer,
// click-through via an empty input region, SHM/Cairo rendering and Hyprland IPC
// for cursor tracking. Falls back silently if the helper is unavailable.
'use strict';
const { spawn } = require('child_process');
const net = require('net');
const fs = require('fs');
const path = require('path');

function hyprSocketPath() {
  const uid = process.getuid();
  const runtime = process.env.XDG_RUNTIME_DIR || ('/run/user/' + uid);
  let sig = process.env.HYPRLAND_INSTANCE_SIGNATURE;
  try {
    const dir = path.join(runtime, 'hypr');
    if (!sig) sig = fs.readdirSync(dir).find((x) => fs.existsSync(path.join(dir, x, '.socket.sock')));
    if (sig) return path.join(runtime, 'hypr', sig, '.socket.sock');
  } catch {}
  return null;
}
function waylandEnv() {
  const uid = process.getuid();
  const env = { ...process.env };
  if (!env.XDG_RUNTIME_DIR) env.XDG_RUNTIME_DIR = '/run/user/' + uid;
  if (!env.WAYLAND_DISPLAY) {
    try {
      const wa = fs.readdirSync(env.XDG_RUNTIME_DIR).find((n) => /^wayland-\d+$/.test(n));
      if (wa) env.WAYLAND_DISPLAY = wa;
    } catch {}
  }
  const sock = hyprSocketPath();
  if (sock) env.HYPRLAND_INSTANCE_SIGNATURE = path.basename(path.dirname(sock));
  return env;
}
function hyprRequest(command) {
  return new Promise((resolve) => {
    const sockPath = hyprSocketPath();
    if (!sockPath) { resolve(null); return; }
    let data = '';
    let done = false;
    const finish = (v) => { if (done) return; done = true; resolve(v); };
    let sock;
    try { sock = net.createConnection(sockPath); } catch { finish(null); return; }
    sock.setTimeout(400, () => { sock.destroy(); finish(data || null); });
    sock.on('connect', () => sock.write(command));
    sock.on('data', (c) => { data += c.toString('utf8'); });
    sock.on('end', () => finish(data || null));
    sock.on('error', () => finish(data || null));
  });
}
function parseJson(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function actionLabel(action) {
  switch (String(action || '').toLowerCase()) {
    case 'click': return 'click';
    case 'drag': return 'drag';
    case 'scroll': return 'scroll';
    case 'type': case 'fill': case 'paste': return 'typing';
    case 'key': return 'key press';
    case 'move': return 'moving cursor';
    case 'open_app': return 'opening an app';
    case 'activate': case 'focus': return 'switching window';
    case 'wait': return 'waiting';
    case 'list_windows': case 'list_apps':
    case 'observe': case 'snap': case 'screen.snap': case 'computer.observe':
      return 'looking at the screen';
    default: return action || 'action';
  }
}

class AgentCursor {
  constructor() {
    this.child = null;
    this.timer = null;
    this.hideTimer = null;
    this.label = 'looking at the screen';
    this.sentLabel = null;
    this.lastKey = null;
    this.monitors = null;
    this.monitorsAt = 0;
    this.ticking = false;
    this.cursorHiddenWanted = false;
    this.cursorHidden = false;
    this.cursorOriginal = undefined;
    this.cursorSupported = true;
    this.cursorToggle = Promise.resolve();
  }
  setRealCursorHidden(hidden) {
    this.cursorHiddenWanted = hidden;
    this.cursorToggle = this.cursorToggle.then(async () => {
      if (this.cursorHiddenWanted !== hidden) return;
      if (hidden) {
        if (this.cursorOriginal === undefined) {
          const raw = await hyprRequest('getoption cursor:invisible');
          const m = raw && /bool:\s*(true|false)/.exec(raw);
          if (!m) { this.cursorSupported = false; return; }
          this.cursorOriginal = m[1] === 'true';
        }
        if (!this.cursorSupported || this.cursorOriginal || this.cursorHidden) return;
        await hyprRequest('eval hl.config({ cursor = { invisible = true } })');
        this.cursorHidden = true;
      } else if (this.cursorHidden) {
        await hyprRequest('eval hl.config({ cursor = { invisible = ' + (this.cursorOriginal ? 'true' : 'false') + ' } })');
        this.cursorHidden = false;
      }
    }).catch(() => {});
    return this.cursorToggle;
  }
  helperPath() {
    const candidates = [];
    if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'cursor-helper', 'agent-cursor-overlay'));
    candidates.push(path.join(__dirname, 'cursor-helper', 'agent-cursor-overlay'));
    candidates.push(path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), 'cursor-helper', 'agent-cursor-overlay'));
    for (const p of candidates) {
      try { if (fs.existsSync(p)) return p; } catch {}
    }
    return null;
  }
  ensureChild() {
    if (this.child && !this.child.killed && this.child.exitCode == null) return this.child;
    const bin = this.helperPath();
    if (!bin) return null;
    try {
      const child = spawn(bin, [], { env: waylandEnv(), stdio: ['pipe', 'ignore', 'pipe'] });
      child.stderr.on('data', (c) => {
        const s = c.toString('utf8').trim();
        if (s) console.log('[cursor-helper] ' + s.slice(0, 200));
      });
      child.on('exit', () => { if (this.child === child) this.child = null; });
      child.on('error', () => { if (this.child === child) this.child = null; });
      this.child = child;
      return child;
    } catch (e) {
      console.log('[cursor-helper] spawn failed: ' + String(e.message || e).slice(0, 160));
      return null;
    }
  }
  send(command) {
    const child = this.ensureChild();
    if (!child || !child.stdin || child.stdin.destroyed) return;
    try { child.stdin.write(command + '\n'); } catch {}
  }
  async loadMonitors(now) {
    if (this.monitors && now - this.monitorsAt < 1500) return this.monitors;
    const list = parseJson(await hyprRequest('j/monitors'));
    if (Array.isArray(list)) {
      this.monitors = list.map((m) => {
        let w = Number(m.width) || 0;
        let h = Number(m.height) || 0;
        const tr = Number(m.transform) || 0;
        if (tr === 1 || tr === 3 || tr === 5 || tr === 7) { const t = w; w = h; h = t; }
        const scale = Number(m.scale) || 1;
        return {
          name: m.name,
          x: Number(m.x) || 0,
          y: Number(m.y) || 0,
          w: w / scale,
          h: h / scale,
        };
      });
      this.monitorsAt = now;
    }
    return this.monitors;
  }
  monitorAt(list, x, y) {
    if (!Array.isArray(list)) return null;
    return list.find((m) => x >= m.x && x < m.x + m.w && y >= m.y && y < m.y + m.h) || null;
  }
  async tick() {
    if (this.ticking) return;
    const child = this.child;
    if (!child || child.exitCode != null) return;
    this.ticking = true;
    try {
      const p = parseJson(await hyprRequest('j/cursorpos'));
      if (!p) return;
      const now = Date.now();
      let list = await this.loadMonitors(now);
      let mon = this.monitorAt(list, p.x, p.y);
      if (!mon) {
        this.monitorsAt = 0;
        list = await this.loadMonitors(Date.now());
        mon = this.monitorAt(list, p.x, p.y);
      }
      if (!mon) return;
      const localX = p.x - mon.x;
      const localY = p.y - mon.y;
      const key = mon.name + '|' + localX + '|' + localY + '|' + Math.round(mon.w) + '|' + Math.round(mon.h);
      if (key === this.lastKey) return;
      this.lastKey = key;
      if (this.label !== this.sentLabel) {
        this.sentLabel = this.label;
        this.send('status ' + this.label);
      }
      this.send('cursor ' + mon.name + ' ' + localX.toFixed(1) + ' ' + localY.toFixed(1) + ' ' + Math.round(mon.w) + ' ' + Math.round(mon.h));
    } finally {
      this.ticking = false;
    }
  }
  pulse(opts) {
    const ms = (opts && opts.ms) || 6000;
    const label = actionLabel(opts && opts.action);
    if (!this.ensureChild()) return;
    this.setRealCursorHidden(true);
    if (label !== this.label) {
      this.label = label;
      this.sentLabel = null;
    }
    if (opts && Array.isArray(opts.keys) && opts.keys.length) {
      const keys = opts.keys.map((k) => String(k)).slice(0, 4);
      this.send('keys ' + Buffer.from(keys.join('\x1f'), 'utf8').toString('base64'));
    } else if (opts && opts.text != null && String(opts.text).length) {
      const chars = Array.from(String(opts.text));
      const shown = chars.length > 40 ? '…' + chars.slice(-40).join('') : chars.join('');
      this.send('text ' + Buffer.from(shown, 'utf8').toString('base64'));
    }
    this.tick();
    if (!this.timer) this.timer = setInterval(() => this.tick(), 50);
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.hide(), ms);
  }
  hide() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.hideTimer) { clearTimeout(this.hideTimer); this.hideTimer = null; }
    this.lastKey = null;
    this.send('hide');
    this.setRealCursorHidden(false);
  }
  destroy() {
    this.setRealCursorHidden(false);
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.hideTimer) { clearTimeout(this.hideTimer); this.hideTimer = null; }
    const child = this.child;
    this.child = null;
    if (child && child.exitCode == null) {
      try { child.stdin.write('quit\n'); } catch {}
      setTimeout(() => { try { child.kill(); } catch {} }, 200);
    }
  }
}
module.exports = { AgentCursor };
