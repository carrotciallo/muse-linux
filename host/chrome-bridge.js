// Linux Chrome extension bridge: Unix-socket frame server, native messaging
// host install, and the page/extension protocol ported from ChromeExtensionLink.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { execFile } = require('child_process');

const HOST_NAME = 'com.meta.muse.endo';
const EXTENSION_ID = 'jnakhhjmpmoohbjgfccbccfoifnmbdjd';
const INSTALL_URL = 'https://chromewebstore.google.com/detail/' + EXTENSION_ID;
const ALLOWED_ORIGINS = [
  'chrome-extension://peepoimgofiaeppbeoipiemipdgfofhf/',
  'chrome-extension://caidcaemelnpopmfhimlhcnnhahccjmd/',
  'chrome-extension://jnakhhjmpmoohbjgfccbccfoifnmbdjd/',
];
const CAPABILITIES = ['preview', 'task.show', 'task.control'];
const MAX_FRAME = 65536;
const MAX_INBOUND = 6291456;
const MAX_TO_CHROME = 1048576;
const MAX_PREVIEW = 4194304;
const MAX_PEERS = 8;
const MAX_WATCHES = 16;
const MAX_SHOWS = 8;
const SHOW_TIMEOUT_MS = 10000;
const STATUSES = new Set(['connecting', 'ready', 'signed_out', 'unavailable', 'setup_required', 'off', 'error']);

function gatewayVmId(url) {
  if (typeof url !== 'string' || !url) return null;
  try {
    const u = new URL(url);
    const q = u.searchParams.get('vm_id');
    if (q && q.trim()) return q.trim();
    if (u.hostname.endsWith('.metaaivm.com') && u.hostname !== 'hatch.metaaivm.com') {
      const label = u.hostname.split('.')[0];
      if (label) return label;
    }
  } catch (e) { /* invalid url */ }
  return null;
}

function frame(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

function text(v, max) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s.length > 0 && s.length <= max ? s : null;
}

function reportFromState(state, activeVmId) {
  if (!state) return null;
  let status = null;
  const raw = state.status;
  if (raw === 'ready' || raw === 'connecting' || raw === 'signed_out') status = raw;
  else if (raw === 'unavailable') {
    status = (state.reason === 'setup_required' || state.reason === 'off' || state.reason === 'error') ? state.reason : 'installed';
  }
  if (status == null) return null;
  let nodeId = text(state.stableNodeId, 128);
  if (state.vmId != null && state.vmId !== activeVmId) {
    if (status === 'ready') status = 'installed';
    nodeId = null;
  }
  return { status, nodeId };
}

class ChromeBridge {
  constructor({ getWin, getAccountSession, getActiveVm, configDir }) {
    this.getWin = getWin;
    this.getAccountSession = getAccountSession;
    this.getActiveVm = getActiveVm;
    this.configDir = path.join(configDir, 'chrome-bridge');
    this.socketPath = path.join(this.configDir, 'bridge.sock');
    this.hostScriptPath = path.join(this.configDir, 'muse-chrome-host.js');
    this.configPath = path.join(this.configDir, 'config.json');
    this.server = null;
    this.peers = [];
    this.seq = 0;
    this.pendingShows = new Map();
    this.previewWatches = new Map();
    this.lastServing = null;
    this.lastReportKey = '';
    this.lastLinkedKey = '';
    this.report = { status: 'none', nodeId: null };
    this.linked = null;
  }

  start() {
    try {
      fs.mkdirSync(this.configDir, { recursive: true, mode: 0o700 });
      this.installHost();
      this.listen();
    } catch (e) {
      console.error('[chrome] bridge start failed: ' + e.message);
    }
  }

  stop() {
    for (const peer of this.peers.slice()) peer.socket.destroy();
    this.peers = [];
    if (this.server) { try { this.server.close(); } catch (e) { /* closed */ } this.server = null; }
    try { if (fs.existsSync(this.socketPath)) fs.unlinkSync(this.socketPath); } catch (e) { /* best effort */ }
  }

  installHost() {
    let secret = '';
    try {
      const old = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      if (typeof old.secret === 'string' && old.secret.length >= 32) secret = old.secret;
    } catch (e) { /* first run */ }
    if (!secret) secret = crypto.randomBytes(32).toString('hex');
    const config = JSON.stringify({ origins: ALLOWED_ORIGINS, socketPath: this.socketPath, secret });
    fs.writeFileSync(this.configPath, config, { mode: 0o600 });
    try { fs.chmodSync(this.configPath, 0o600); } catch (e) { /* best effort */ }
    const template = fs.readFileSync(path.join(__dirname, 'chrome-host-template.js'), 'utf8');
    fs.writeFileSync(this.hostScriptPath, template, { mode: 0o755 });
    try { fs.chmodSync(this.hostScriptPath, 0o755); } catch (e) { /* best effort */ }
    const manifest = JSON.stringify({
      allowed_origins: ALLOWED_ORIGINS,
      description: 'Muse Chrome extension handshake with the Endo app',
      name: HOST_NAME,
      path: this.hostScriptPath,
      type: 'stdio',
    }, null, 2);
    const home = os.homedir();
    const bases = [
      path.join(home, '.config', 'google-chrome'),
      path.join(home, '.config', 'google-chrome-beta'),
      path.join(home, '.config', 'chromium'),
      path.join(home, '.config', 'microsoft-edge'),
      path.join(home, '.config', 'BraveSoftware', 'Brave-Browser'),
    ];
    for (const base of bases) {
      if (!fs.existsSync(base)) continue;
      try {
        const dir = path.join(base, 'NativeMessagingHosts');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, HOST_NAME + '.json'), manifest, { mode: 0o644 });
        console.log('[chrome] native host installed: ' + path.join(dir, HOST_NAME + '.json'));
      } catch (e) {
        console.error('[chrome] manifest write failed: ' + e.message);
      }
    }
  }

  listen() {
    try {
      if (fs.existsSync(this.socketPath)) {
        const st = fs.lstatSync(this.socketPath);
        if (st.isSocket()) fs.unlinkSync(this.socketPath);
      }
    } catch (e) { /* ignore */ }
    this.server = net.createServer((socket) => this.onSocket(socket));
    this.server.on('error', (e) => console.error('[chrome] socket error: ' + e.message));
    this.server.listen(this.socketPath, () => {
      try { fs.chmodSync(this.socketPath, 0o600); } catch (e) { /* best effort */ }
      console.log('[chrome] bridge listening');
    });
  }

  onSocket(socket) {
    if (this.peers.length >= MAX_PEERS) { socket.destroy(); return; }
    const peer = { socket, authed: false, helloed: false, chunks: Buffer.alloc(0), state: null, seq: 0 };
    this.peers.push(peer);
    socket.on('data', (chunk) => {
      peer.chunks = peer.chunks.length ? Buffer.concat([peer.chunks, chunk]) : chunk;
      while (peer.chunks.length >= 4) {
        const len = peer.chunks.readUInt32LE(0);
        const limit = peer.authed ? MAX_INBOUND : MAX_FRAME;
        if (!len || len > limit) { socket.destroy(); return; }
        if (peer.chunks.length < 4 + len) return;
        const body = peer.chunks.subarray(4, 4 + len);
        peer.chunks = peer.chunks.subarray(4 + len);
        let msg;
        try { msg = JSON.parse(body.toString('utf8')); } catch (e) { socket.destroy(); return; }
        this.onFrame(peer, msg);
        if (socket.destroyed) return;
      }
    });
    const drop = () => this.dropPeer(peer);
    socket.on('close', drop);
    socket.on('error', () => {});
  }

  constantTimeEquals(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const ba = Buffer.from(a, 'utf8');
    const bb = Buffer.from(b, 'utf8');
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
  }

  onFrame(peer, msg) {
    if (!peer.authed) {
      let expected = '';
      try { expected = JSON.parse(fs.readFileSync(this.configPath, 'utf8')).secret || ''; } catch (e) { /* closed */ }
      if (msg && msg.type === 'endo.auth' && this.constantTimeEquals(msg.secret, expected)) {
        peer.authed = true;
      } else {
        peer.socket.destroy();
      }
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (!peer.helloed) {
      if (msg.type === 'endo.hello' && msg.version === 1) {
        peer.helloed = true;
        this.send(peer, { type: 'endo.ready', version: 1 });
        console.log('[chrome] extension connected');
      }
      return;
    }
    switch (msg.type) {
      case 'link.state':
        this.onLinkState(peer, msg);
        break;
      case 'task.shown':
        if (typeof msg.requestId === 'string') this.settleShow(msg.requestId, msg.shown === true, peer);
        break;
      case 'preview.frame':
        if (peer === this.servingPeer()) {
          const id = text(msg.browserTaskId, 2048);
          if (id && typeof msg.jpegBase64 === 'string' && msg.jpegBase64.length > 0 && msg.jpegBase64.length <= MAX_PREVIEW && /^[A-Za-z0-9+/]+={0,2}$/.test(msg.jpegBase64)) {
            this.deliverPreview(id, msg.jpegBase64);
          }
        }
        break;
      case 'preview.ended':
        if (peer === this.servingPeer()) {
          const id = text(msg.browserTaskId, 2048);
          if (id) this.deliverPreview(id, null);
        }
        break;
      default:
        break;
    }
  }

  send(peer, obj, limit = MAX_TO_CHROME) {
    if (!peer || peer.socket.destroyed) return false;
    const buf = frame(obj);
    if (buf.length - 4 > limit) {
      console.error('[chrome] dropped oversized frame ' + (buf.length - 4) + ' > ' + limit);
      return false;
    }
    try { peer.socket.write(buf); return true; } catch (e) { return false; }
  }

  onLinkState(peer, msg) {
    const status = typeof msg.status === 'string' && STATUSES.has(msg.status) ? msg.status : null;
    if (!status) return;
    peer.seq = ++this.seq;
    peer.state = {
      status,
      reason: typeof msg.reason === 'string' ? msg.reason : null,
      vmId: text(msg.vmId, 128),
      nodeId: text(msg.nodeId, 128),
      linkNonce: text(msg.linkNonce, 128),
      stableNodeId: text(msg.stableNodeId, 128),
      capabilities: Array.isArray(msg.capabilities) ? msg.capabilities.filter((c) => CAPABILITIES.includes(c)) : [],
    };
    console.log('[chrome] link.state ' + status + (peer.state.reason ? ' reason=' + peer.state.reason : '') + (peer.state.vmId ? ' vm=' + peer.state.vmId : '') + (peer.state.nodeId ? ' node=yes' : '') + ' caps=' + peer.state.capabilities.join(','));
    this.recompute();
  }

  activeVmId() {
    try { return this.getActiveVm() || null; } catch (e) { return null; }
  }

  servingPeer() {
    const active = this.activeVmId();
    for (const peer of this.peers) {
      if (!peer.helloed || !peer.state || peer.state.status !== 'ready') continue;
      if (peer.state.vmId && peer.state.vmId !== active) continue;
      if (peer.state.nodeId && peer.state.linkNonce) return peer;
    }
    return null;
  }

  recompute() {
    const active = this.activeVmId();
    const serving = this.servingPeer();
    const linked = serving ? {
      nodeId: serving.state.nodeId,
      linkNonce: serving.state.linkNonce,
      capabilities: serving.state.capabilities,
    } : null;
    let report = null;
    if (serving) report = reportFromState(serving.state, active);
    if (!report) {
      const ranked = this.peers
        .filter((p) => p.helloed && p.state)
        .sort((a, b) => {
          const ra = a.state.status === 'ready' ? 0 : a.state.status === 'connecting' ? 1 : 2;
          const rb = b.state.status === 'ready' ? 0 : b.state.status === 'connecting' ? 1 : 2;
          return ra - rb || b.seq - a.seq;
        });
      for (const p of ranked) {
        report = reportFromState(p.state, active);
        if (report) break;
      }
    }
    if (!report) report = { status: 'none', nodeId: null };
    if (serving !== this.lastServing) {
      if (!serving) this.deliverAllPreviews(null);
      this.lastServing = serving;
      for (const id of this.previewWatches.keys()) this.sendPreviewRequest(id);
    }
    this.linked = linked;
    this.report = report;
    console.log('[chrome] state report=' + report.status + ' linked=' + (linked ? 'yes(' + linked.capabilities.join(',') + ')' : 'no'));
    this.pushState(false);
  }

  dropPeer(peer) {
    const idx = this.peers.indexOf(peer);
    if (idx < 0) return;
    this.peers.splice(idx, 1);
    for (const [key, p] of this.pendingShows) {
      if (p.peer === peer) this.settleShow(key, false);
    }
    this.recompute();
  }

  pushState(force) {
    const win = this.getWin();
    if (!win || win.isDestroyed()) return;
    const session = this.getAccountSession();
    if (typeof session !== 'string' || !session) return;
    const reportKey = JSON.stringify(this.report);
    const linkedKey = JSON.stringify(this.linked);
    if (!force && reportKey === this.lastReportKey && linkedKey === this.lastLinkedKey) return;
    const script = '(() => { const h = window.endoHatch; if (!h) return; try { h.setBrowserExtension(' + JSON.stringify(session) + ',' + JSON.stringify(this.report) + '); } catch (e) {} try { h.setLinkedBrowser(' + JSON.stringify(session) + ',' + JSON.stringify(this.linked) + '); } catch (e) {} })()';
    win.webContents.executeJavaScript(script).catch(() => {});
    if (!force) {
      this.lastReportKey = reportKey;
      this.lastLinkedKey = linkedKey;
    }
  }

  pushCurrent() {
    this.lastReportKey = '';
    this.lastLinkedKey = '';
    this.pushState(false);
  }

  callPage(expr) {
    const win = this.getWin();
    if (!win || win.isDestroyed()) return;
    win.webContents.executeJavaScript('(() => { const h = window.endoHatch; if (!h) return; ' + expr + ' })()').catch(() => {});
  }

  replyShow(accountSession, id, shown) {
    const idArg = (typeof id === 'number' && Number.isFinite(id)) ? String(id) : JSON.stringify(id);
    this.callPage('try { h.provideLinkedBrowserTaskShown(' + JSON.stringify(accountSession) + ',' + idArg + ',' + (shown ? 'true' : 'false') + '); } catch (e) {}');
  }

  showTask(msg) {
    const session = msg.accountSession;
    if (typeof session !== 'string' || msg.id == null) return;
    const serving = this.servingPeer();
    const caps = serving && serving.state ? serving.state.capabilities : [];
    const browserTaskId = text(msg.browserTaskId, 2048);
    const control = msg.control === true;
    const canShow = serving && caps.includes('task.show') && (!control || caps.includes('task.control')) && browserTaskId && this.pendingShows.size < MAX_SHOWS;
    if (!canShow) { this.replyShow(session, msg.id, false); return; }
    const key = crypto.randomUUID().toUpperCase();
    const pending = { session, id: msg.id, peer: serving, timer: null };
    pending.timer = setTimeout(() => this.settleShow(key, false), SHOW_TIMEOUT_MS);
    this.pendingShows.set(key, pending);
    const message = { type: 'task.show', version: 1, requestId: key, browserTaskId };
    const targetId = text(msg.targetId, 2048);
    if (targetId) message.targetId = targetId;
    if (control) message.control = true;
    if (!this.send(serving, message)) this.settleShow(key, false);
  }

  settleShow(key, shown, peer) {
    const pending = this.pendingShows.get(key);
    if (!pending) return;
    if (peer && pending.peer !== peer) return;
    this.pendingShows.delete(key);
    clearTimeout(pending.timer);
    this.replyShow(pending.session, pending.id, shown);
  }

  watchPreview(msg, watch) {
    const session = msg.accountSession;
    const browserTaskId = text(msg.browserTaskId, 2048);
    if (typeof session !== 'string' || !browserTaskId) return;
    if (!watch) {
      this.previewWatches.delete(browserTaskId);
      const serving = this.servingPeer();
      if (serving) this.send(serving, { type: 'preview.unwatch', version: 1, browserTaskId });
      return;
    }
    if (!this.previewWatches.has(browserTaskId) && this.previewWatches.size >= MAX_WATCHES) {
      this.deliverPreview(browserTaskId, null);
      return;
    }
    const serving = this.servingPeer();
    const caps = serving && serving.state ? serving.state.capabilities : [];
    if (!serving || !caps.includes('preview')) {
      this.deliverPreview(browserTaskId, null);
      return;
    }
    const clamp = (v, max) => (typeof v === 'number' && Number.isFinite(v) && v >= 1) ? Math.min(Math.ceil(v), max) : max;
    this.previewWatches.set(browserTaskId, {
      session,
      targetId: text(msg.targetId, 2048),
      maxWidth: clamp(msg.maxWidth, 1280),
      maxHeight: clamp(msg.maxHeight, 800),
    });
    this.sendPreviewRequest(browserTaskId);
  }

  sendPreviewRequest(browserTaskId) {
    const serving = this.servingPeer();
    if (!serving) return;
    const caps = serving.state ? serving.state.capabilities : [];
    if (!caps.includes('preview')) return;
    const watch = this.previewWatches.get(browserTaskId);
    if (!watch) {
      this.send(serving, { type: 'preview.unwatch', version: 1, browserTaskId });
      return;
    }
    const message = { type: 'preview.watch', version: 1, browserTaskId, maxWidth: watch.maxWidth, maxHeight: watch.maxHeight };
    if (watch.targetId) message.targetId = watch.targetId;
    this.send(serving, message);
  }

  deliverPreview(browserTaskId, frame) {
    const watch = this.previewWatches.get(browserTaskId);
    if (!watch) return;
    const frameArg = frame == null ? 'null' : JSON.stringify(frame);
    this.callPage('try { h.provideLinkedBrowserPreview(' + JSON.stringify(watch.session) + ',' + JSON.stringify(browserTaskId) + ',' + frameArg + ',null); } catch (e) {}');
  }

  deliverAllPreviews(frame) {
    for (const id of this.previewWatches.keys()) this.deliverPreview(id, frame);
  }

  handleAction(action, msg) {
    switch (action) {
      case 'linkedBrowserTaskShow':
        this.showTask(msg);
        return true;
      case 'linkedBrowserPreview':
        this.watchPreview(msg, msg.watch === true);
        return true;
      case 'linkedBrowserInput':
      case 'linkedBrowserViewer':
        return true;
      case 'linkedBrowserTaskRequest':
        if (msg.id != null) {
          const payload = { requestSession: msg.accountSession, ok: false, code: 'unavailable', message: String(msg.method || 'unsupported'), rejected: true };
          this.callPage('try { h.provideLinkedBrowserTaskRequest(' + JSON.stringify(msg.id) + ',' + JSON.stringify(payload) + '); } catch (e) {}');
        }
        return true;
      case 'cardFillRequest':
        if (msg.id != null) {
          const payload = { requestSession: msg.accountSession, status: 'failed', reason: 'unavailable' };
          this.callPage('try { h.provideCardFillRequest(' + JSON.stringify(msg.id) + ',' + JSON.stringify(payload) + '); } catch (e) {}');
        }
        return true;
      case 'openChromeExtensionInstall':
        this.openUrl(INSTALL_URL);
        return true;
      case 'openChromeExtensionDetails':
        this.openDetails();
        return true;
      default:
        return false;
    }
  }

  openUrl(url) {
    const bins = [fs.existsSync('/opt/google/chrome/google-chrome') ? '/opt/google/chrome/google-chrome' : null, 'google-chrome', 'chromium', 'xdg-open'].filter(Boolean);
    let i = 0;
    const next = () => {
      if (i >= bins.length) return;
      const bin = bins[i++];
      const args = bin === 'xdg-open' ? [url] : ['--new-tab', url];
      try { const c = execFile(bin, args, { detached: true, stdio: 'ignore' }); c.on('error', next); c.unref(); } catch (e) { next(); }
    };
    next();
  }

  openDetails() {
    this.openUrl('chrome://extensions/?id=' + EXTENSION_ID);
  }
}
module.exports = { ChromeBridge, gatewayVmId };
