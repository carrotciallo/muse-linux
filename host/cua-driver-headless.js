// Headless Sway CUA driver implementing screen.snap, computer.observe,
// computer.session, and computer.control inside an isolated headless compositor.
'use strict';
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { ocrPng } = require('./cua-ocr');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function collectSwayWindows(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  const isLeaf = (node.type === 'con' || node.type === 'floating_con') &&
    (node.pid > 0 || node.app_id || (node.window_properties && node.window_properties.class));
  if (isLeaf && node.rect && node.rect.width > 0 && node.rect.height > 0) {
    const app = node.app_id || (node.window_properties && (node.window_properties.class || node.window_properties.instance)) || '';
    out.push({
      id: String(node.id),
      conId: node.id,
      title: node.name || '',
      app,
      class: app,
      pid: node.pid || 0,
      focused: node.focused === true,
      rect: { x: node.rect.x, y: node.rect.y, width: node.rect.width, height: node.rect.height },
    });
  }
  for (const child of (node.nodes || [])) collectSwayWindows(child, out);
  for (const child of (node.floating_nodes || [])) collectSwayWindows(child, out);
  return out;
}

class CuaHeadlessDriver {
  constructor({ headless }) {
    this.headless = headless;
    this.selected = null;
    this.sessionId = null;
    this.observationSeq = 0;
    this.sessionSeq = 0;
  }

  async windows() {
    const tree = await this.headless.swayJson(['get_tree']);
    return collectSwayWindows(tree, []);
  }

  async resolveSelected() {
    const wins = await this.windows();
    if (this.selected) {
      const hit = wins.find((w) => w.id === this.selected.id);
      if (hit) { this.selected = hit; return hit; }
    }
    const foc = wins.find((w) => w.focused) || wins[0] || null;
    this.selected = foc;
    return foc;
  }

  targetRect(win) {
    if (win && win.rect && win.rect.width > 0 && win.rect.height > 0) return win.rect;
    return { x: 0, y: 0, width: this.headless.width, height: this.headless.height };
  }

  normToAbs(coord, rect) {
    const nx = Array.isArray(coord) ? Number(coord[0]) : Number(coord && coord.x);
    const ny = Array.isArray(coord) ? Number(coord[1]) : Number(coord && coord.y);
    const cx = Math.max(0, Math.min(1000, Number.isFinite(nx) ? nx : 500));
    const cy = Math.max(0, Math.min(1000, Number.isFinite(ny) ? ny : 500));
    return {
      x: Math.round(rect.x + (cx / 1000) * rect.width),
      y: Math.round(rect.y + (cy / 1000) * rect.height),
    };
  }

  async invoke(command, params = {}) {
    await this.headless.ensureStarted();
    if (command === 'computer.session') return this.handleSession(params);
    if (command === 'screen.snap') return this.handleSnap(params);
    if (command === 'computer.observe') return this.handleObserve(params);
    if (command === 'computer.control') return this.handleControl(params);
    return { ok: false, error: { code: 'unknown_command', message: 'Unsupported headless command: ' + command } };
  }

  async handleSession(params) {
    const action = String(params.action || 'start').toLowerCase();
    if (action === 'end' || action === 'stop') {
      const id = this.sessionId;
      this.sessionId = null;
      return { ok: true, payload: { ok: true, session_id: id, state: 'ended', backend: 'headless' } };
    }
    if (!this.sessionId) this.sessionId = 'headless-' + (++this.sessionSeq);
    return {
      ok: true,
      payload: {
        ok: true,
        session_id: this.sessionId,
        state: 'started',
        backend: 'headless',
        resolution: this.headless.width + 'x' + this.headless.height,
        user_can_see_preview: !!(this.headless.previewWin && !this.headless.previewWin.isDestroyed()),
      },
    };
  }

  async captureObservation(win) {
    const rect = this.targetRect(win);
    const png = await this.headless.capturePng(win ? rect : null);
    const digest = crypto.createHash('sha256').update(png).digest('hex').slice(0, 16);
    const obsId = 'hobs-' + (++this.observationSeq);
    let ocr = [];
    try {
      const res = await ocrPng(png, rect.width, rect.height);
      if (res && Array.isArray(res.lines)) ocr = res.lines;
    } catch (e) { /* optional */ }
    return { png, rect, digest, obsId, ocr };
  }

  async handleSnap() {
    const win = await this.resolveSelected();
    const { png, rect, digest, obsId, ocr } = await this.captureObservation(win);
    return {
      ok: true,
      payload: {
        ok: true,
        target: win ? 'window' : 'desktop',
        backend: 'headless',
        window: win ? { id: win.id, title: win.title, app: win.app } : null,
        width: rect.width,
        height: rect.height,
        coordinate_space: 'normalized_1000',
        image_digest: digest,
        observation_id: obsId,
        elements: [],
        element_count: 0,
        ocr_text: ocr,
      },
      files: [{ filename: 'headless-snap.png', mime_type: 'image/png', data_base64: png.toString('base64') }],
    };
  }

  async handleObserve() {
    const win = await this.resolveSelected();
    const { png, rect, digest, obsId, ocr } = await this.captureObservation(win);
    return {
      ok: true,
      payload: {
        ok: true,
        backend: 'headless',
        window: win ? { id: win.id, title: win.title, app: win.app } : null,
        width: rect.width,
        height: rect.height,
        coordinate_space: 'normalized_1000',
        image_digest: digest,
        observation_id: obsId,
        elements: [],
        element_count: 0,
        ocr_text: ocr,
        sources: ['grim_headless', 'ocr'],
      },
      files: [{ filename: 'headless-observe.png', mime_type: 'image/png', data_base64: png.toString('base64') }],
    };
  }

  async clickAt(x, y, button = 'button1', count = 1) {
    await this.headless.swaymsg(['seat', 'seat0', 'cursor', 'set', String(x), String(y)]);
    for (let i = 0; i < count; i++) {
      await this.headless.swaymsg(['seat', 'seat0', 'cursor', 'press', button]);
      await sleep(25);
      await this.headless.swaymsg(['seat', 'seat0', 'cursor', 'release', button]);
      if (i + 1 < count) await sleep(60);
    }
  }

  async typeText(text) {
    const env = this.headless.envForApp();
    return new Promise((resolve) => {
      execFile('wtype', ['--', String(text)], { env, timeout: 6000 }, (err) => {
        if (!err) { resolve(true); return; }
        // Fallback: copy to headless clipboard + Ctrl+V
        const cp = spawn('wl-copy', [], { env, stdio: ['pipe', 'ignore', 'ignore'] });
        cp.stdin.end(String(text));
        cp.on('close', () => {
          execFile('wtype', ['-M', 'ctrl', '-k', 'v', '-m', 'ctrl'], { env, timeout: 4000 }, () => resolve(true));
        });
      });
    });
  }

  async sendKey(key, modifiers) {
    const env = this.headless.envForApp();
    const mods = Array.isArray(modifiers) ? modifiers : (typeof modifiers === 'string' && modifiers ? modifiers.split('+') : []);
    const keyMap = { enter: 'Return', return: 'Return', esc: 'Escape', escape: 'Escape', tab: 'Tab', space: 'space', backspace: 'BackSpace', delete: 'Delete', up: 'Up', down: 'Down', left: 'Left', right: 'Right' };
    const normMod = (m) => ({ ctrl: 'ctrl', control: 'ctrl', alt: 'alt', shift: 'shift', super: 'logo', meta: 'logo', cmd: 'logo' }[String(m).toLowerCase()] || null);
    const args = [];
    const activeMods = mods.map(normMod).filter(Boolean);
    for (const m of activeMods) args.push('-M', m);
    const k = String(key || '');
    args.push('-k', keyMap[k.toLowerCase()] || k);
    for (const m of activeMods.slice().reverse()) args.push('-m', m);
    return new Promise((resolve) => {
      execFile('wtype', args, { env, timeout: 5000 }, () => resolve(true));
    });
  }

  async handleControl(params) {
    const action = String(params.action || '').toLowerCase();
    if (action === 'list_windows' || action === 'list_apps') {
      const wins = await this.windows();
      return { ok: true, payload: { ok: true, backend: 'headless', windows: wins, apps: Array.from(new Set(wins.map((w) => w.app).filter(Boolean))) } };
    }
    if (action === 'open_app') {
      const appCmd = String(params.app || params.name || params.command || '').trim();
      if (!appCmd) return { ok: false, error: { code: 'invalid_params', message: 'app is required' } };
      const env = this.headless.envForApp();
      const child = spawn('/bin/bash', ['-lc', appCmd], { env, detached: true, stdio: 'ignore' });
      child.unref();
      await sleep(700);
      const wins = await this.windows();
      const matched = wins.find((w) => (w.app + ' ' + w.title).toLowerCase().includes(appCmd.toLowerCase())) || wins[wins.length - 1] || null;
      if (matched) this.selected = matched;
      return { ok: true, payload: { ok: true, backend: 'headless', launched: appCmd, pid: child.pid, window: matched } };
    }
    if (action === 'activate' || action === 'focus') {
      const wins = await this.windows();
      const target = String(params.window_id || params.id || params.app || params.title || '').toLowerCase();
      const hit = wins.find((w) => w.id === target || w.app.toLowerCase().includes(target) || w.title.toLowerCase().includes(target)) || wins[0];
      if (!hit) return { ok: false, error: { code: 'not_found', message: 'No matching window in headless compositor' } };
      await this.headless.swaymsg(['[con_id=' + hit.conId + ']', 'focus']);
      this.selected = hit;
      return { ok: true, payload: { ok: true, backend: 'headless', window: hit } };
    }
    if (action === 'close') {
      const win = await this.resolveSelected();
      if (!win) return { ok: false, error: { code: 'not_found', message: 'No active window to close' } };
      await this.headless.swaymsg(['[con_id=' + win.conId + ']', 'kill']);
      this.selected = null;
      return { ok: true, payload: { ok: true, backend: 'headless', closed: win.id } };
    }
    const win = await this.resolveSelected();
    const rect = this.targetRect(win);
    if (action === 'move') {
      const pt = this.normToAbs(params.coordinate || params.point || [params.x, params.y], rect);
      await this.headless.swaymsg(['seat', 'seat0', 'cursor', 'set', String(pt.x), String(pt.y)]);
      return { ok: true, payload: { ok: true, backend: 'headless', x: pt.x, y: pt.y } };
    }
    if (action === 'click' || action === 'double_click' || action === 'right_click') {
      const pt = this.normToAbs(params.coordinate || params.point || [params.x, params.y], rect);
      const btn = action === 'right_click' ? 'button3' : 'button1';
      const cnt = action === 'double_click' ? 2 : 1;
      await this.clickAt(pt.x, pt.y, btn, cnt);
      return { ok: true, payload: { ok: true, backend: 'headless', action, x: pt.x, y: pt.y } };
    }
    if (action === 'drag') {
      const from = this.normToAbs(params.from || params.start, rect);
      const to = this.normToAbs(params.to || params.end, rect);
      await this.headless.swaymsg(['seat', 'seat0', 'cursor', 'set', String(from.x), String(from.y)]);
      await this.headless.swaymsg(['seat', 'seat0', 'cursor', 'press', 'button1']);
      await sleep(50);
      await this.headless.swaymsg(['seat', 'seat0', 'cursor', 'set', String(to.x), String(to.y)]);
      await sleep(50);
      await this.headless.swaymsg(['seat', 'seat0', 'cursor', 'release', 'button1']);
      return { ok: true, payload: { ok: true, backend: 'headless', from, to } };
    }
    if (action === 'type' || action === 'fill' || action === 'paste') {
      if (params.coordinate || params.point) {
        const pt = this.normToAbs(params.coordinate || params.point, rect);
        await this.clickAt(pt.x, pt.y, 'button1', 1);
        await sleep(60);
      }
      await this.typeText(params.text || '');
      return { ok: true, payload: { ok: true, backend: 'headless', typed: String(params.text || '').length } };
    }
    if (action === 'key') {
      await this.sendKey(params.key, params.modifiers);
      return { ok: true, payload: { ok: true, backend: 'headless', key: params.key } };
    }
    if (action === 'wait') {
      await sleep(Math.max(50, Math.min(10000, Number(params.ms) || 500)));
      return { ok: true, payload: { ok: true, backend: 'headless' } };
    }
    return { ok: false, error: { code: 'unsupported_action', message: 'Unsupported headless action: ' + action } };
  }
}

module.exports = { CuaHeadlessDriver };
