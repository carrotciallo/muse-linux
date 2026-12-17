// Isolated headless Sway compositor manager and optional live preview window
// for CUA headless sandbox mode (zero interference with the user's Hyprland desktop).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { BrowserWindow } = require('electron');

const DEFAULT_W = 1920;
const DEFAULT_H = 1080;

function runExec(bin, args, env, timeoutMs = 8000, encoding = 'utf8') {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { env, timeout: timeoutMs, maxBuffer: 24 * 1024 * 1024, encoding }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr && String(stderr).trim()) || err.message;
        reject(new Error(msg));
        return;
      }
      resolve(stdout);
    });
  });
}

class HeadlessCompositor {
  constructor({ width = DEFAULT_W, height = DEFAULT_H } = {}) {
    this.width = width;
    this.height = height;
    this.proc = null;
    this.sock = null;
    this.waylandDisplay = null;
    this.xDisplay = null;
    this.cfgFile = null;
    this.envFile = null;
    this.starting = null;
    this.previewWin = null;
    this.previewTimer = null;
  }

  isRunning() {
    return !!(this.proc && !this.proc.killed && this.sock && this.waylandDisplay);
  }

  runtimeDir() {
    return process.env.XDG_RUNTIME_DIR || ('/run/user/' + (process.getuid ? process.getuid() : 1000));
  }

  async ensureStarted() {
    if (this.isRunning()) return true;
    if (this.starting) return this.starting;
    this.starting = this._start().finally(() => { this.starting = null; });
    return this.starting;
  }

  async _start() {
    const uid = process.getuid ? process.getuid() : 1000;
    const rt = this.runtimeDir();
    const tag = 'muse-cua-' + process.pid + '-' + Date.now();
    this.cfgFile = path.join(os.tmpdir(), tag + '.sway.conf');
    this.envFile = path.join(os.tmpdir(), tag + '.env');
    const cfg = [
      'output HEADLESS-1 resolution ' + this.width + 'x' + this.height + '@60Hz',
      'xwayland enable',
      'default_border none',
      'exec sh -c \'printf "WAYLAND_DISPLAY=%s\\nDISPLAY=%s\\n" "$WAYLAND_DISPLAY" "$DISPLAY" > "' + this.envFile + '"\'',
      '',
    ].join('\n');
    fs.writeFileSync(this.cfgFile, cfg, { mode: 0o600 });

    const env = Object.assign({}, process.env);
    for (const k of ['WAYLAND_DISPLAY', 'HYPRLAND_INSTANCE_SIGNATURE', 'DISPLAY', 'SWAYSOCK', 'I3SOCK', 'ELECTRON_RUN_AS_NODE']) {
      delete env[k];
    }
    env.XDG_RUNTIME_DIR = rt;
    env.WLR_BACKENDS = 'headless';
    env.WLR_LIBINPUT_NO_DEVICES = '1';

    const proc = spawn('sway', ['-c', this.cfgFile], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = proc;
    proc.on('exit', () => {
      if (this.proc === proc) {
        this.proc = null;
        this.sock = null;
        this.waylandDisplay = null;
        this.xDisplay = null;
      }
    });

    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (!this.proc || this.proc.killed) throw new Error('Headless sway exited prematurely');
      if (!this.sock) {
        const expected = path.join(rt, 'sway-ipc.' + uid + '.' + proc.pid + '.sock');
        if (fs.existsSync(expected)) this.sock = expected;
      }
      if (this.sock && fs.existsSync(this.envFile)) {
        try {
          const raw = fs.readFileSync(this.envFile, 'utf8');
          for (const line of raw.split('\n')) {
            const idx = line.indexOf('=');
            if (idx < 0) continue;
            const k = line.slice(0, idx).trim();
            const v = line.slice(idx + 1).trim();
            if (k === 'WAYLAND_DISPLAY' && v) this.waylandDisplay = v;
            if (k === 'DISPLAY' && v) this.xDisplay = v;
          }
          if (this.waylandDisplay) break;
        } catch (e) { /* wait */ }
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    if (!this.sock || !this.waylandDisplay) {
      this.stop();
      throw new Error('Timed out waiting for headless sway compositor');
    }
    console.log('[cua-headless] started sway pid=' + proc.pid + ' wl=' + this.waylandDisplay + (this.xDisplay ? ' x11=' + this.xDisplay : ''));
    return true;
  }

  envForApp() {
    const env = Object.assign({}, process.env);
    delete env.HYPRLAND_INSTANCE_SIGNATURE;
    delete env.ELECTRON_RUN_AS_NODE;
    env.XDG_RUNTIME_DIR = this.runtimeDir();
    if (this.waylandDisplay) env.WAYLAND_DISPLAY = this.waylandDisplay;
    if (this.sock) env.SWAYSOCK = this.sock;
    if (this.xDisplay) env.DISPLAY = this.xDisplay;
    else delete env.DISPLAY;
    env.XDG_SESSION_TYPE = 'wayland';
    env.XDG_CURRENT_DESKTOP = 'sway';
    return env;
  }

  async swaymsg(args) {
    await this.ensureStarted();
    return runExec('swaymsg', ['-s', this.sock, ...args], this.envForApp(), 6000, 'utf8');
  }

  async swayJson(args) {
    const out = await this.swaymsg(['-t', ...args]);
    return JSON.parse(out);
  }

  async capturePng(rect) {
    await this.ensureStarted();
    const args = [];
    if (rect && rect.width > 0 && rect.height > 0) {
      args.push('-g', Math.round(rect.x) + ',' + Math.round(rect.y) + ' ' + Math.round(rect.width) + 'x' + Math.round(rect.height));
    }
    args.push('-t', 'png', '-');
    return runExec('grim', args, this.envForApp(), 8000, 'buffer');
  }

  async openPreview() {
    await this.ensureStarted();
    if (this.previewWin && !this.previewWin.isDestroyed()) {
      this.previewWin.show();
      this.previewWin.focus();
      return;
    }
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Muse CUA Headless Preview</title><style>
      html,body{margin:0;width:100%;height:100%;background:#111112;display:flex;align-items:center;justify-content:center;overflow:hidden;font-family:system-ui,sans-serif;color:#aaa}
      img{max-width:100%;max-height:100%;object-fit:contain;display:block}
      .tag{position:fixed;top:8px;left:10px;padding:3px 8px;border-radius:999px;background:rgba(0,0,0,.65);color:#fff;font-size:11px;pointer-events:none}
    </style></head><body>
      <div class="tag">CUA Headless (${this.width}×${this.height})</div>
      <img id="frame" alt="">
      <script>window.__setFrame = (b64) => { document.getElementById('frame').src = 'data:image/png;base64,' + b64; };</script>
    </body></html>`;
    const win = new BrowserWindow({
      width: 960, height: 560,
      title: 'Muse CUA Headless Preview',
      backgroundColor: '#111112',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false },
    });
    this.previewWin = win;
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => {});
    const pump = async () => {
      if (!this.previewWin || this.previewWin.isDestroyed() || !this.isRunning()) return;
      try {
        const png = await this.capturePng(null);
        if (this.previewWin && !this.previewWin.isDestroyed()) {
          await this.previewWin.webContents.executeJavaScript('window.__setFrame && window.__setFrame(' + JSON.stringify(png.toString('base64')) + ')');
        }
      } catch (e) { /* ignore frame error */ }
    };
    this.previewTimer = setInterval(pump, 600);
    setTimeout(pump, 200);
    win.on('closed', () => {
      if (this.previewTimer) { clearInterval(this.previewTimer); this.previewTimer = null; }
      this.previewWin = null;
    });
  }

  closePreview() {
    if (this.previewTimer) { clearInterval(this.previewTimer); this.previewTimer = null; }
    if (this.previewWin && !this.previewWin.isDestroyed()) this.previewWin.destroy();
    this.previewWin = null;
  }

  stop() {
    this.closePreview();
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      try { p.kill('SIGTERM'); } catch (e) { /* ignore */ }
      setTimeout(() => { try { if (!p.killed) p.kill('SIGKILL'); } catch (e) {} }, 1200);
    }
    this.sock = null;
    this.waylandDisplay = null;
    this.xDisplay = null;
    for (const f of [this.cfgFile, this.envFile]) {
      if (f) { try { fs.unlinkSync(f); } catch (e) {} }
    }
    this.cfgFile = null;
    this.envFile = null;
  }
}

module.exports = { HeadlessCompositor };
