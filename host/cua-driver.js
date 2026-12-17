// Linux computer-use driver: Hyprland window list/focus, grim screenshots and
// ydotool/wtype input, with X11 fallbacks where cheap.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { ocrImage } = require('./cua-ocr');
const { atspiElements, normalizeAtspi } = require('./cua-atspi');

function desktopEnv() {
  const uid = process.getuid();
  const env = { ...process.env };
  if (!env.XDG_RUNTIME_DIR) env.XDG_RUNTIME_DIR = '/run/user/' + uid;
  if (!env.DBUS_SESSION_BUS_ADDRESS) env.DBUS_SESSION_BUS_ADDRESS = 'unix:path=/run/user/' + uid + '/bus';
  if (!env.WAYLAND_DISPLAY) {
    try {
      const wa = fs.readdirSync(env.XDG_RUNTIME_DIR).find((n) => /^wayland-\d+$/.test(n));
      if (wa) env.WAYLAND_DISPLAY = wa;
    } catch (e) {}
  }
  if (!env.HYPRLAND_INSTANCE_SIGNATURE) {
    try {
      const dir = path.join(env.XDG_RUNTIME_DIR, 'hypr');
      const sig = fs.readdirSync(dir).find((n) => /^[a-f0-9]+_\d+_\d+$/.test(n));
      if (sig) env.HYPRLAND_INSTANCE_SIGNATURE = sig;
    } catch (e) {}
  }
  if (!env.DISPLAY) {
    try {
      if (fs.existsSync('/tmp/.X11-unix/X0')) env.DISPLAY = ':0';
    } catch (e) {}
  }
  return env;
}

function run(cmd, args, { timeout = 8000, input = null, maxBuffer = 40 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env: desktopEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = [];
    let len = 0;
    let err = '';
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { child.kill('SIGKILL'); } catch (e) {}
      reject(new Error(cmd + ' timed out'));
    }, timeout);
    child.stdout.on('data', (c) => {
      if (done) return;
      len += c.length;
      if (len > maxBuffer) {
        done = true;
        clearTimeout(timer);
        try { child.kill('SIGKILL'); } catch (e) {}
        reject(new Error(cmd + ' output too large'));
        return;
      }
      chunks.push(c);
    });
    child.stderr.on('data', (c) => { if (err.length < 4000) err += c; });
    child.on('error', (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(cmd + ' exit ' + code + (err ? ': ' + err.trim().slice(0, 400) : '')));
      resolve(Buffer.concat(chunks));
    });
    if (input != null) child.stdin.end(input);
    else child.stdin.end();
  });
}

async function runText(cmd, args, opts) {
  return (await run(cmd, args, opts)).toString('utf8');
}

class CuaDriver {
  constructor({ configDir } = {}) {
    this.configDir = configDir;
    this.selected = null;
    this.sessionId = null;
    this.observationSeq = 0;
    this.sessionSeq = 0;
    this.doubleClickMs = 500;
    this.blockedMtime = 0;
    this.blocked = [];
    this.loadBlocked();
  }
  loadBlocked() {
    const file = path.join(this.configDir || '', 'settings.json');
    try {
      const st = fs.statSync(file);
      if (st.mtimeMs === this.blockedMtime && this.blocked.length > 0) return this.blocked;
      this.blockedMtime = st.mtimeMs;
      const s = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
      const list = s.blockedApps || s.blocked_apps || [];
      const terms = [];
      if (Array.isArray(list)) {
        for (const x of list) {
          if (typeof x === 'string' && x.trim()) {
            const low = x.trim().toLowerCase();
            terms.push(low);
            const base = path.basename(low).replace(/\.(desktop|exe|bin|sh)$/i, '');
            if (base) terms.push(base);
          } else if (x && typeof x === 'object') {
            for (const cand of [x.name, x.bundleID]) {
              if (typeof cand === 'string' && cand.trim()) {
                const low = cand.trim().toLowerCase();
                terms.push(low);
                const base = path.basename(low).replace(/\.(desktop|exe|bin|sh)$/i, '');
                if (base) terms.push(base);
              }
            }
          }
        }
      }
      this.blocked = Array.from(new Set(terms));
      return this.blocked;
    } catch (e) {
      this.blocked = [];
      return this.blocked;
    }
  }
  isBlocked(win) {
    this.loadBlocked();
    const terms = [win.class || '', win.app || '', win.title || ''].map((x) => String(x).toLowerCase());
    if (terms.includes('muse') || terms.includes('hatch') || terms.includes('muse quick chat')) return true;
    return this.blocked.some((b) => b && terms.some((t) => t.includes(b)));
  }
  async hyprJson(args) {
    const out = await runText('hyprctl', ['-j', ...args]);
    return JSON.parse(out);
  }
  async clients() {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const list = await this.hyprJson(['clients']);
        if (Array.isArray(list) && (list.length > 0 || attempt === 1)) return list;
      } catch (e) {}
      if (attempt === 0) await new Promise((r) => setTimeout(r, 120));
    }
    return [];
  }
  async monitors() {
    try {
      const list = await this.hyprJson(['monitors']);
      if (!Array.isArray(list)) return [];
      return list.map((m) => ({
        name: m.name,
        x: Number(m.x) || 0,
        y: Number(m.y) || 0,
        width: Number(m.width) || 0,
        height: Number(m.height) || 0,
        scale: Number(m.scale) || 1,
        transform: Number(m.transform) || 0,
        focused: !!m.focused,
        activeWorkspace: m.activeWorkspace && Number.isFinite(Number(m.activeWorkspace.id)) ? Number(m.activeWorkspace.id) : null,
      }));
    } catch (e) { return []; }
  }
  async activeAddress() {
    try {
      const a = await this.hyprJson(['activewindow']);
      return a && a.address || null;
    } catch (e) { return null; }
  }
  normalizeWindow(w, active) {
    const at = Array.isArray(w.at) ? w.at : [0, 0];
    const size = Array.isArray(w.size) ? w.size : [0, 0];
    return {
      window_id: w.address || String(w.id || ''),
      app: w.class || w.initialClass || 'Unknown',
      title: w.title || '',
      pid: Number(w.pid) || 0,
      x: Number(at[0]) || 0,
      y: Number(at[1]) || 0,
      width: Math.max(0, Number(size[0]) || 0),
      height: Math.max(0, Number(size[1]) || 0),
      workspace: w.workspace && Number.isFinite(Number(w.workspace.id)) ? Number(w.workspace.id) : null,
      hidden: !!w.hidden,
      mapped: w.mapped !== false,
      xwayland: !!w.xwayland,
      is_foreground: active != null && w.address === active,
    };
  }
  async listWindows() {
    const active = await this.activeAddress();
    const list = await this.clients();
    return list
      .filter((w) => w && w.address)
      .map((w) => this.normalizeWindow(w, active))
      .filter((w) => !this.isBlocked(w));
  }
  async currentWindow() {
    const active = await this.activeWindow();
    const windows = await this.listWindows();
    if (active) {
      const fresh = windows.find((w) => w.window_id === active.window_id);
      if (fresh) { this.selected = fresh; return fresh; }
      this.selected = active;
      return active;
    }
    if (this.selected) {
      const fresh = windows.find((w) => w.window_id === this.selected.window_id);
      if (fresh) { this.selected = fresh; return fresh; }
    }
    const fallback = windows.find((w) => w.is_foreground) || windows[0] || null;
    if (fallback) this.selected = fallback;
    return fallback;
  }
  async resolveWindow({ app, title, window_id } = {}) {
    const windows = await this.listWindows();
    if (window_id != null) {
      const id = String(window_id);
      const exact = windows.find((w) => w.window_id === id || w.window_id === '0x' + id || w.window_id === id.replace(/^0x/, ''));
      if (exact) return exact;
      return null;
    }
    const appQ = typeof app === 'string' ? app.trim().toLowerCase() : '';
    const titleQ = typeof title === 'string' ? title.trim().toLowerCase() : '';
    if (!appQ && !titleQ) {
      if (this.selected) {
        const still = windows.find((w) => w.window_id === this.selected.window_id);
        if (still) return still;
      }
      return windows.find((w) => w.is_foreground) || windows[0] || null;
    }
    const matches = windows.filter((w) =>
      (!appQ || w.app.toLowerCase().includes(appQ)) &&
      (!titleQ || w.title.toLowerCase().includes(titleQ))
    );
    if (!matches.length) return null;
    return matches.find((w) => w.is_foreground) || matches[0];
  }
  async selectWindow(win) {
    if (!win) return null;
    this.selected = win;
    if (win.workspace != null) await runText('hyprctl', ['dispatch', 'workspace', String(win.workspace)]).catch(() => {});
    await runText('hyprctl', ['dispatch', 'focuswindow', 'address:' + win.window_id]).catch(() => {});
    await new Promise((r) => setTimeout(r, 180));
    const windows = await this.listWindows();
    const fresh = windows.find((w) => w.window_id === win.window_id);
    if (fresh) this.selected = fresh;
    return this.selected;
  }
  async activeWindow() {
    const a = await this.hyprJson(['activewindow']);
    if (!a || !a.address) return null;
    return this.normalizeWindow(a, a.address);
  }
  async screenshot(win) {
    const args = ['-t', 'png', '-'];
    if (win) args.unshift('-g', win.x + ',' + win.y + ' ' + win.width + 'x' + win.height);
    const buf = await run('grim', args, { timeout: 10000 });
    if (buf.length < 8) throw new Error('screenshot failed');
    return buf;
  }
  async listApps() {
    const found = new Map();
    const dirs = ['/usr/share/applications', '/usr/local/share/applications', path.join(os.homedir(), '.local/share/applications')];
    for (const dir of dirs) {
      let names = [];
      try { names = fs.readdirSync(dir); } catch (e) { continue; }
      for (const n of names) {
        if (!n.endsWith('.desktop')) continue;
        try {
          const raw = fs.readFileSync(path.join(dir, n), 'utf8');
          if (/^NoDisplay=true/m.test(raw) || /^Hidden=true/m.test(raw)) continue;
          const nm = /^Name=(.+)$/m.exec(raw);
          if (!nm) continue;
          const key = nm[1].trim().toLowerCase();
          if (!found.has(key)) found.set(key, { id: n.replace(/\.desktop$/, ''), name: nm[1].trim(), path: path.join(dir, n) });
        } catch (e) {}
      }
    }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 300);
  }
  async openApp({ app, file_path, url } = {}) {
    const env = desktopEnv();
    const detach = (cmd, args) => {
      const c = spawn(cmd, args, { env, detached: true, stdio: 'ignore' });
      c.unref();
    };
    if (url) { detach('xdg-open', [String(url)]); return { ok: true, launched: String(url) }; }
    if (file_path) { detach('xdg-open', [String(file_path)]); return { ok: true, launched: String(file_path) }; }
    const name = typeof app === 'string' ? app.trim() : '';
    if (!name) throw new Error('open_app requires app, file_path or url');
    const apps = await this.listApps();
    const q = name.toLowerCase();
    const hit = apps.find((a) => a.name.toLowerCase() === q) || apps.find((a) => a.id.toLowerCase() === q) || apps.find((a) => a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q));
    if (!hit) throw new Error('app not found: ' + name);
    detach('gtk-launch', [hit.id]);
    return { ok: true, launched: hit.name, app_id: hit.id };
  }
  async moveTo(x, y) {
    const env = desktopEnv();
    if (env.HYPRLAND_INSTANCE_SIGNATURE) {
      const tx = Math.round(x);
      const ty = Math.round(y);
      await runText('hyprctl', ['dispatch', 'hl.dsp.cursor.move({ x = ' + tx + ', y = ' + ty + ' })']);
      return;
    }
    await runText('ydotool', ['mousemove', '--absolute', String(Math.round(x)), String(Math.round(y))]);
  }
  async clickAt(x, y, { count = 1, button = 'left' } = {}) {
    await this.moveTo(x, y);
    const code = button === 'right' ? '0xC1' : button === 'middle' ? '0xC2' : '0xC0';
    const n = Math.max(1, Math.min(3, Number(count) || 1));
    await runText('ydotool', ['click', '-r', String(n), code]);
  }
  async setXClipboard(text, env) {
    if (!env || !env.DISPLAY) return;
    const code = [
      'import base64, sys, time, tkinter as tk',
      "data = base64.b64decode(sys.stdin.buffer.read()).decode('utf-8', 'replace')",
      'root = tk.Tk()',
      'root.withdraw()',
      'root.clipboard_clear()',
      'root.clipboard_append(data)',
      'root.update()',
      "print('ready', flush=True)",
      'end = time.time() + 4.0',
      'while time.time() < end:',
      '    root.update()',
      '    time.sleep(0.05)',
    ].join('\n');
    const b64 = Buffer.from(String(text), 'utf8').toString('base64');
    await new Promise((resolve) => {
      let settled = false;
      const done = () => { if (!settled) { settled = true; resolve(); } };
      let child;
      try {
        child = spawn('python3', ['-c', code], { env, stdio: ['pipe', 'pipe', 'ignore'] });
      } catch (e) { done(); return; }
      let out = '';
      const timer = setTimeout(done, 900);
      child.stdout.on('data', (c) => {
        out += c.toString('utf8');
        if (out.includes('ready')) { clearTimeout(timer); done(); }
      });
      child.on('error', () => { clearTimeout(timer); done(); });
      child.on('exit', () => { if (this.clipChild === child) this.clipChild = null; });
      try { child.stdin.end(b64); } catch (e) { done(); }
      const prev = this.clipChild;
      this.clipChild = child;
      if (prev && prev !== child) { try { prev.kill(); } catch (e) {} }
    });
  }
  async setClipboard(text) {
    const s = String(text == null ? '' : text);
    const env = desktopEnv();
    await runText('wl-copy', ['--type', 'text/plain;charset=utf-8', s], { timeout: 3000 }).catch(() => {});
    if (env.DISPLAY) await this.setXClipboard(s, env);
    await new Promise((r) => setTimeout(r, 120));
  }
  async pasteText(text, win) {
    const s = String(text == null ? '' : text);
    if (!s) return;
    const target = win || this.selected || (await this.activeWindow());
    await this.setClipboard(s);
    await this.keyChord('v', ['ctrl'], target);
    await new Promise((r) => setTimeout(r, 140));
  }
  async typeText(value, win) {
    const s = String(value == null ? '' : value);
    if (!s) return;
    const target = win || this.selected || (await this.activeWindow());
    const appName = String(target && target.app || '').toLowerCase();
    const terminal = /terminal|kitty|alacritty|foot|konsole|xterm|wezterm|ghostty|tilix|sakura|qterminal/.test(appName);
    if (!terminal) {
      try {
        await this.pasteText(s, target);
        return;
      } catch (e) {}
    }
    if (target && target.xwayland) {
      if (/^[\x20-\x7E\r\n\t]*$/.test(s) && s.length <= 200) {
        await runText('xdotool', ['type', '--delay', '8', '--', s], { timeout: 15000 }).catch(async () => {
          await this.pasteText(s, target);
        });
      } else {
        await this.pasteText(s, target);
      }
      return;
    }
    await runText('wtype', ['--', s], { timeout: 15000 }).catch(async () => {
      await this.pasteText(s, target);
    });
  }
  async keyChord(key, modifiers = [], win = null) {
    const map = { enter: 'Return', return: 'Return', esc: 'Escape', escape: 'Escape', tab: 'Tab', backspace: 'BackSpace', delete: 'Delete', del: 'Delete', space: 'space', up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pageup: 'Prior', pagedown: 'Next' };
    const raw = String(key || '').trim();
    if (!raw) return;
    const keysym = map[raw.toLowerCase()] || raw;
    const mods = (Array.isArray(modifiers) ? modifiers : String(modifiers || '').split(/[+,\s]+/)).map((m) => String(m).trim().toLowerCase()).filter(Boolean);
    const target = win || this.selected || (await this.activeWindow());
    if (target && target.xwayland) {
      const xmap = { enter: 'Return', return: 'Return', esc: 'Escape', escape: 'Escape', tab: 'Tab', backspace: 'BackSpace', delete: 'Delete', del: 'Delete', space: 'space', up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pageup: 'Prior', pagedown: 'Next' };
      const xmod = { ctrl: 'ctrl', control: 'ctrl', alt: 'alt', shift: 'shift', super: 'super', meta: 'super', win: 'super', logo: 'super' };
      const chord = [...mods.map((m) => xmod[m]).filter(Boolean), xmap[raw.toLowerCase()] || raw].join('+');
      await runText('xdotool', ['key', '--clearmodifiers', chord], { timeout: 8000 });
      return;
    }
    const modMap = { ctrl: 'ctrl', control: 'ctrl', alt: 'alt', shift: 'shift', super: 'logo', meta: 'logo', win: 'logo' };
    const args = [];
    for (const m of mods) {
      const mm = modMap[m];
      if (mm) args.push('-M', mm);
    }
    args.push('-k', keysym);
    for (const m of mods.slice().reverse()) {
      const mm = modMap[m];
      if (mm) args.push('-m', mm);
    }
    await runText('wtype', args).catch(async () => {
      await runText('ydotool', ['type', '--', raw], { timeout: 8000 });
    });
  }
  toScreen(win, coord) {
    if (!win) throw new Error('no window selected');
    let nx;
    let ny;
    if (Array.isArray(coord)) { nx = Number(coord[0]); ny = Number(coord[1]); }
    else if (coord && typeof coord === 'object') { nx = Number(coord.x ?? coord[0]); ny = Number(coord.y ?? coord[1]); }
    else throw new Error('coordinate required');
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) throw new Error('invalid coordinate');
    const x = win.x + (Math.max(0, Math.min(1000, nx)) / 1000) * win.width;
    const y = win.y + (Math.max(0, Math.min(1000, ny)) / 1000) * win.height;
    return { x: Math.round(x), y: Math.round(y), nx, ny };
  }
  async drag(from, to) {
    const win = this.selected;
    const a = this.toScreen(win, from);
    const b = this.toScreen(win, to);
    await this.moveTo(a.x, a.y);
    await runText('ydotool', ['click', '0x40']);
    try {
      const steps = 8;
      for (let i = 1; i <= steps; i++) {
        const x = a.x + ((b.x - a.x) * i) / steps;
        const y = a.y + ((b.y - a.y) * i) / steps;
        await this.moveTo(x, y);
        await new Promise((r) => setTimeout(r, 16));
      }
    } finally {
      await runText('ydotool', ['click', '0x80']).catch(() => {});
    }
  }
  windowForResult(win) {
    return win ? { app: win.app, pid: win.pid, window_id: win.window_id, title: win.title, x: win.x, y: win.y, width: win.width, height: win.height, xwayland: !!win.xwayland } : null;
  }
  async nativeScroll(direction, amount) {
    const dir = ['up', 'down', 'left', 'right'].includes(direction) ? direction : 'down';
    const n = Math.max(1, Math.min(30, Math.round(Number(amount) || 3)));
    const py = [
      'import sys, time, evdev',
      'from evdev import UInput, ecodes as e',
      'd = sys.argv[1]; n = int(sys.argv[2])',
      "ui = UInput({e.EV_REL: [e.REL_WHEEL, e.REL_HWHEEL]}, name='muse-scroll')",
      'time.sleep(0.08)',
      'for _ in range(n):',
      "    if d == 'up': ui.write(e.EV_REL, e.REL_WHEEL, 1)",
      "    elif d == 'down': ui.write(e.EV_REL, e.REL_WHEEL, -1)",
      "    elif d == 'left': ui.write(e.EV_REL, e.REL_HWHEEL, -1)",
      '    else: ui.write(e.EV_REL, e.REL_HWHEEL, 1)',
      '    ui.syn(); time.sleep(0.02)',
      'time.sleep(0.06); ui.close()',
    ].join('\n');
    await runText('python3', ['-c', py, dir, String(n)], { timeout: 10000 });
  }
  async collectElements(png, win, env) {
    const [ocrRes, atspiRes] = await Promise.all([
      ocrImage(png, win, env).catch((e) => ({ ok: false, error: String(e && e.message || e).slice(0, 200), text: '', lines: [], words: [] })),
      win ? atspiElements({
        pid: win.pid,
        name: win.app,
        title: win.title,
        win: { x: win.x, y: win.y, width: win.width, height: win.height },
        maxElements: 260,
        maxDepth: 60,
      }, env).catch((e) => ({ ok: false, error: String(e && e.message || e).slice(0, 200), elements: [] })) : Promise.resolve({ ok: false, error: 'no window', elements: [] }),
    ]);
    const atspi = normalizeAtspi(atspiRes && atspiRes.elements, win);
    const ocr = ocrRes && ocrRes.ok && Array.isArray(ocrRes.lines) ? ocrRes.lines : [];
    const merged = [...atspi, ...ocr].slice(0, 300);
    for (let i = 0; i < merged.length; i++) merged[i].element_number = i + 1;
    this.lastElements = merged;
    return {
      elements: merged,
      ocr_text: (ocrRes && ocrRes.text) || '',
      sources: {
        atspi: { ok: !!(atspiRes && atspiRes.ok), count: atspi.length, error: atspiRes && atspiRes.error ? String(atspiRes.error).slice(0, 160) : null },
        ocr: { ok: !!(ocrRes && ocrRes.ok), count: ocr.length, error: ocrRes && ocrRes.error ? String(ocrRes.error).slice(0, 160) : null },
      },
    };
  }
  descriptorCommands() {
    return {
      'screen.snap': {
        description: 'Take a PNG screenshot of the selected window (or the whole desktop if no window is selected). Returns the image as an attachment plus window geometry and observation_id; coordinates are normalised [0..1000] in the selected window.',
        required: {},
        optional: { annotate: { type: 4, description: 'Ignored on Linux; included for compatibility.' } },
        permissions: ['accessibility'],
        timeout_ms: 30000,
      },
      'computer.observe': {
        description: 'Observe the selected window and return a fresh observation_id, PNG screenshot, AT-SPI element tree and OCR text lines with normalized bounds/centers (elements, ocr_text, sources). This sends no input.',
        required: {},
        optional: {
          view: { type: 1, description: 'compact (default), controls or image. controls returns elements list.' },
          element_number: { type: 2, description: 'Element number from the previous observation.' },
          observation_id: { type: 1, description: 'Previous observation id.' },
          mode: { type: 1, description: 'current (default).' },
          action_id: { type: 1, description: 'Retained evidence id.' },
        },
        permissions: ['accessibility'],
        timeout_ms: 30000,
      },
      'computer.session': {
        description: 'Start or end a computer-use session. action=start returns {ok, session_id, state:"started", user_can_see_preview}; action=end returns {ok, state:"ended"}.',
        required: { action: { type: 1, description: '"start" or "end"' } },
        optional: {
          task: { type: 1, description: 'Short sentence describing the task.' },
          session_id: { type: 1, description: 'Session id to end.' },
        },
        permissions: ['accessibility'],
        timeout_ms: 15000,
      },
      'computer.control': {
        description: 'Act on the Linux desktop. Actions: list_windows, list_apps, list_monitors, open_app (app/file_path/url), activate (app/title/window_id), click (coordinate [x,y] in 0..1000 of the selected window, click_count, button, or element_number), move (coordinate), drag (start_coordinate, coordinate), type (text), key (key + modifiers), fill (text), paste (text), wait (seconds), scroll (coordinate + direction/amount), find_text (text), click_text (text), focus (window_id). Coordinates are normalised 0..1000 within the selected window. Use computer.observe or screen.snap for screenshots and element/OCR locations.',
        required: { action: { type: 1, description: 'Action name from the description.' } },
        optional: {
          app: { type: 1, description: 'App name for open_app/activate.' },
          title: { type: 1, description: 'Window title filter for activate.' },
          window_id: { type: 1, description: 'Window id for activate/focus.' },
          file_path: { type: 1, description: 'File path for open_app.' },
          url: { type: 1, description: 'URL for open_app.' },
          coordinate: { type: 6, description: '[x, y] normalised 0..1000 within the selected window.' },
          start_coordinate: { type: 6, description: '[x, y] drag start.' },
          x: { type: 2, description: 'X coordinate 0..1000.' },
          y: { type: 2, description: 'Y coordinate 0..1000.' },
          click_count: { type: 2, description: 'Click count 1..3.' },
          button: { type: 1, description: 'left, right or middle.' },
          text: { type: 1, description: 'Text for type/fill/paste/find_text/click_text.' },
          key: { type: 1, description: 'Key name or single character.' },
          modifiers: { type: 6, description: 'Modifier names such as ctrl, alt, shift.' },
          direction: { type: 1, description: 'Scroll direction up/down/left/right.' },
          amount: { type: 2, description: 'Scroll amount.' },
          seconds: { type: 3, description: 'Wait seconds.' },
          task: { type: 1, description: 'Short task description for a new session.' },
          element_number: { type: 2, description: 'Element number from the last observation; click uses its normalized center.' },
        },
        permissions: ['accessibility'],
        timeout_ms: 120000,
      },
    };
  }
  async snapshotPayload(win) {
    const png = await this.screenshot(win);
    this.observationSeq += 1;
    const digest = crypto.createHash('sha256').update(png).digest('hex');
    const observationId = 'obs-' + this.observationSeq;
    const selected = win || (await this.activeWindow());
    const found = await this.collectElements(png, selected, desktopEnv());
    const payload = {
      ok: true,
      observation_id: observationId,
      session_id: this.sessionId,
      window: this.windowForResult(selected),
      width: selected ? selected.width : 0,
      height: selected ? selected.height : 0,
      coordinate_space: '0-1000',
      image_digest: digest,
      elements: found.elements,
      element_count: found.elements.length,
      ocr_text: found.ocr_text,
      sources: found.sources,
      view: 'image',
    };
    return { payload, files: [{ data_base64: png.toString('base64'), mime_type: 'image/png', name: 'screenshot.png' }] };
  }
  async control(params) {
    const action = String(params.action || '').trim().toLowerCase();
    if (!action) throw new Error('action required');
    if (action === 'list_windows') {
      const windows = await this.listWindows();
      const monitors = await this.monitors();
      return { payload: { ok: true, action, count: windows.length, windows: windows.slice(0, 50), truncated: windows.length > 50, monitors }, files: [] };
    }
    if (action === 'list_monitors') {
      const monitors = await this.monitors();
      return { payload: { ok: true, action, count: monitors.length, monitors }, files: [] };
    }
    if (action === 'list_apps') {
      const apps = await this.listApps();
      return { payload: { ok: true, action, count: apps.length, apps: apps.slice(0, 100) }, files: [] };
    }
    if (action === 'open_app') {
      const out = await this.openApp(params);
      if (!this.sessionId) this.sessionId = 'cc-' + (++this.sessionSeq);
      return { payload: { ok: true, action, session_id: this.sessionId, ...out, user_can_see_preview: true }, files: [] };
    }
    if (action === 'activate' || action === 'focus') {
      const win = await this.resolveWindow(params);
      if (!win) return { payload: { ok: false, error: { code: 'not_found', message: 'No matching window' } }, files: [] };
      const selected = await this.selectWindow(win);
      if (!this.sessionId) this.sessionId = 'cc-' + (++this.sessionSeq);
      return { payload: { ok: true, action, session_id: this.sessionId, window: this.windowForResult(selected), user_can_see_preview: true, observation_id: 'obs-' + this.observationSeq }, files: [] };
    }
    if (action === 'wait') {
      const s = Math.max(0, Math.min(5, Number(params.seconds) || 0.5));
      await new Promise((r) => setTimeout(r, s * 1000));
      return { payload: { ok: true, action }, files: [] };
    }
    const win = await this.currentWindow();
    if (action === 'key') {
      await this.keyChord(params.key, params.modifiers, win);
      return { payload: { ok: true, action, key: params.key }, files: [] };
    }
    if (action === 'type') {
      await this.typeText(params.text, win);
      return { payload: { ok: true, action, typed: String(params.text || '').length }, files: [] };
    }
    if (action === 'paste') {
      const s = String(params.text || '');
      await this.pasteText(s, win);
      return { payload: { ok: true, action, pasted: s.length }, files: [] };
    }
    if (action === 'fill') {
      await this.keyChord('a', ['ctrl'], win);
      await new Promise((r) => setTimeout(r, 60));
      await this.pasteText(params.text, win);
      return { payload: { ok: true, action, filled: String(params.text || '').length }, files: [] };
    }
    if (action === 'scroll') {
      if (!win) return { payload: { ok: false, error: { code: 'not_found', message: 'No window selected' } }, files: [] };
      if (params.coordinate != null || params.x != null) {
        const target = this.toScreen(win, params.coordinate != null ? params.coordinate : [params.x, params.y]);
        await this.moveTo(target.x, target.y);
      }
      const dir = ['up', 'down', 'left', 'right'].includes(String(params.direction || 'down').toLowerCase()) ? String(params.direction || 'down').toLowerCase() : 'down';
      const amount = Math.max(1, Math.min(30, Math.round(Number(params.amount) || 3)));
      try {
        await this.nativeScroll(dir, amount);
      } catch (e) {
        const btn = dir === 'up' ? 4 : dir === 'left' ? 6 : dir === 'right' ? 7 : 5;
        await runText('xdotool', ['click', '--repeat', String(amount), '--delay', '25', String(btn)], { timeout: 10000 });
      }
      return { payload: { ok: true, action, direction: dir, amount }, files: [] };
    }
    if (action === 'find_text' || action === 'click_text') {
      const q = String(params.text || '').trim();
      if (!q) return { payload: { ok: false, error: { code: 'invalid_params', message: 'text is required' } }, files: [] };
      if (!win) return { payload: { ok: false, error: { code: 'not_found', message: 'No window selected' } }, files: [] };
      const shot = await this.snapshotPayload(win);
      const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, '');
      const nq = norm(q);
      const matches = [];
      for (const el of shot.payload.elements || []) {
        let best = 0;
        for (const c of [el.name, el.text, el.description]) {
          const nc = norm(c);
          if (!nc) continue;
          if (nc === nq) best = Math.max(best, 100);
          else if (nc.startsWith(nq)) best = Math.max(best, 80);
          else if (nc.includes(nq)) best = Math.max(best, 60);
        }
        if (!best) continue;
        let score = best;
        if (el.bounds_reliable !== false) score += 20;
        if (el.source === 'atspi') score += 10;
        if (Array.isArray(el.actions) && el.actions.length && el.bounds_reliable !== false) score += 8;
        matches.push({ ...el, score });
      }
      matches.sort((a, b) => b.score - a.score);
      const out = matches.slice(0, 20);
      if (action === 'find_text') {
        return { payload: { ok: true, action: 'find_text', text: q, count: matches.length, matches: out, observation_id: shot.payload.observation_id, ocr_text: shot.payload.ocr_text }, files: [] };
      }
      if (!matches.length) return { payload: { ok: false, error: { code: 'not_found', message: 'No element or OCR text matched: ' + q } }, files: [] };
      const locatable = matches.find((m) => m.bounds_reliable !== false && Array.isArray(m.center));
      if (!locatable) return { payload: { ok: false, error: { code: 'not_found', message: 'Text matched but no reliable on-screen bounds: ' + q }, matches: out.slice(0, 5) }, files: [] };
      const best = locatable;
      const target = this.toScreen(win, best.center);
      await this.clickAt(target.x, target.y, {});
      return { payload: { ok: true, action: 'click_text', text: q, clicked: best, coordinate: best.center, matches: out.slice(0, 5) }, files: [] };
    }
    if (action === 'move') {
      const target = this.toScreen(win, params.coordinate != null ? params.coordinate : [params.x, params.y]);
      await this.moveTo(target.x, target.y);
      return { payload: { ok: true, action, coordinate: [target.nx, target.ny] }, files: [] };
    }
    if (action === 'click') {
      let coord = params.coordinate != null ? params.coordinate : (params.x != null ? [params.x, params.y] : null);
      if (coord == null && params.element_number != null) {
        const el = (this.lastElements || []).find((item) => item.element_number === Number(params.element_number));
        if (!el) return { payload: { ok: false, error: { code: 'not_found', message: 'Unknown element_number: ' + params.element_number } }, files: [] };
        coord = el.center;
      }
      const target = this.toScreen(win, coord);
      await this.clickAt(target.x, target.y, { count: params.click_count || params.count, button: params.button });
      return { payload: { ok: true, action, coordinate: [target.nx, target.ny] }, files: [] };
    }
    if (action === 'drag') {
      await this.drag(params.start_coordinate || [params.start_x, params.start_y], params.coordinate || [params.x, params.y]);
      return { payload: { ok: true, action }, files: [] };
    }
    return { payload: { ok: false, error: { code: 'unsupported_action', message: 'Unsupported action: ' + action } }, files: [] };
  }
  async invoke(command, params) {
    const p = params && typeof params === 'object' ? params : {};
    if (command === 'computer.session') {
      const action = String(p.action || '').trim().toLowerCase();
      if (action === 'start') {
        this.sessionId = 'cc-' + (++this.sessionSeq);
        return { ok: true, payload: { ok: true, session_id: this.sessionId, state: 'started', user_can_see_preview: true } };
      }
      if (action === 'end') {
        this.sessionId = null;
        return { ok: true, payload: { ok: true, state: 'ended' } };
      }
      return { ok: false, error: { code: 'invalid_params', message: 'action must be start or end' } };
    }
    if (command === 'screen.snap') {
      const win = await this.currentWindow();
      const shot = await this.snapshotPayload(win);
      if (!win) {
        shot.payload.target = 'screen';
      } else {
        shot.payload.target = 'window';
      }
      return { ok: true, ...shot };
    }
    if (command === 'computer.observe') {
      const win = await this.currentWindow();
      if (!win) return { ok: false, error: { code: 'observation_unavailable', message: 'No selected window; select a window with computer.control action=activate or open_app.' } };
      const shot = await this.snapshotPayload(win);
      shot.payload.view = p.view || 'compact';
      return { ok: true, ...shot };
    }
    if (command === 'computer.control') {
      const out = await this.control(p);
      return { ok: true, ...out };
    }
    return { ok: false, error: { code: 'unsupported', message: 'Unsupported command ' + command } };
  }
}

module.exports = { CuaDriver };
