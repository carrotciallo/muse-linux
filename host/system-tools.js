// Additional Linux device capabilities: clipboard.read/write, system.notify,
// net.fetch, and environment.describe.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { execFile, spawn } = require('child_process');
const { clipboard } = require('electron');
const { isPathBlocked } = require('./files');

const MAX_FETCH_TEXT_BYTES = 256 * 1024;
const MAX_FETCH_SAVE_BYTES = 50 * 1024 * 1024;
const MAX_CLIPBOARD_IMAGE_BYTES = 5 * 1024 * 1024;

function systemToolDescriptorCommands() {
  return {
    'clipboard.read': {
      description: 'Read current desktop clipboard content on this Linux PC. Returns UTF-8 text, or if the clipboard holds an image (PNG), returns it as an attached image file.',
      required: {},
      optional: {},
      permissions: ['accessibility'],
      timeout_ms: 10000,
    },
    'clipboard.write': {
      description: 'Write UTF-8 text into the desktop clipboard on this Linux PC.',
      required: { text: { type: 1, description: 'Text to place on the clipboard.' } },
      optional: {},
      permissions: ['accessibility'],
      timeout_ms: 10000,
    },
    'system.notify': {
      description: 'Show a native Linux desktop notification (FreeDesktop/Electron) to alert the user, e.g. when a background task finishes.',
      required: {
        title: { type: 1, description: 'Notification title.' },
        body: { type: 1, description: 'Notification message body.' },
      },
      optional: {},
      permissions: ['accessibility'],
      timeout_ms: 10000,
    },
    'net.fetch': {
      description: 'Fetch a public http or https URL using this PC network and return UTF-8 text, or save binary/text directly to save_to (up to 50 MB). Localhost/private LAN addresses are refused.',
      required: { url: { type: 1, description: 'Public http:// or https:// URL (max 2048 chars).' } },
      optional: {
        save_to: { type: 1, description: 'Absolute file path (~ expands to home) to save the downloaded response directly.' },
      },
      permissions: ['full_disk_access'],
      timeout_ms: 60000,
    },
    'environment.describe': {
      description: 'Return a snapshot of this Linux PC: hostname, OS, uptime, CPU load, RAM, AMD GPU VRAM/temperature, disk usage, Hyprland monitors & active window, and CUA mode.',
      required: {},
      optional: {},
      permissions: ['accessibility'],
      timeout_ms: 10000,
    },
  };
}

function expandPath(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let p = raw.trim();
  if (p === '~') p = os.homedir();
  else if (p.startsWith('~/')) p = path.join(os.homedir(), p.slice(2));
  if (!path.isAbsolute(p)) return null;
  return path.resolve(p);
}

function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h || h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(h)) return true;
  return false;
}

function runCmd(bin, args, timeoutMs = 4000, encoding = 'utf8') {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding }, (err, stdout) => {
      resolve(err ? null : stdout);
    });
  });
}

function fetchUrl(targetUrl, maxBytes, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 5) { reject(new Error('Too many redirects')); return; }
    let parsed;
    try { parsed = new URL(targetUrl); } catch (e) { reject(new Error('Invalid URL')); return; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') { reject(new Error('Only http/https allowed')); return; }
    if (isPrivateHost(parsed.hostname)) { reject(new Error('Refusing local or private network address')); return; }
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.get(parsed, { headers: { 'User-Agent': 'Muse-Linux/0.1.0' }, timeout: 25000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, parsed).href;
        fetchUrl(next, maxBytes, redirectCount + 1).then(resolve, reject);
        return;
      }
      const chunks = [];
      let total = 0;
      let truncated = false;
      res.on('data', (chunk) => {
        if (total >= maxBytes) { truncated = true; return; }
        const remain = maxBytes - total;
        const slice = chunk.length > remain ? chunk.subarray(0, remain) : chunk;
        if (chunk.length > remain) truncated = true;
        chunks.push(slice);
        total += slice.length;
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode || 0,
          contentType: String(res.headers['content-type'] || ''),
          finalUrl: parsed.href,
          redirected: redirectCount > 0,
          body: Buffer.concat(chunks),
          truncated,
        });
      });
    });
    req.on('timeout', () => { req.destroy(new Error('Request timed out')); });
    req.on('error', reject);
  });
}

function readGpuInfo() {
  const gpus = [];
  try {
    const cards = fs.readdirSync('/sys/class/drm').filter((d) => /^card\d+$/.test(d));
    for (const card of cards) {
      const dev = path.join('/sys/class/drm', card, 'device');
      const vramTotal = path.join(dev, 'mem_info_vram_total');
      if (!fs.existsSync(vramTotal)) continue;
      const total = Number(fs.readFileSync(vramTotal, 'utf8').trim()) || 0;
      const used = fs.existsSync(path.join(dev, 'mem_info_vram_used')) ? Number(fs.readFileSync(path.join(dev, 'mem_info_vram_used'), 'utf8').trim()) || 0 : 0;
      let tempC = null;
      try {
        const hwDir = path.join(dev, 'hwmon');
        const hws = fs.readdirSync(hwDir);
        if (hws.length) {
          const tFile = path.join(hwDir, hws[0], 'temp1_input');
          if (fs.existsSync(tFile)) tempC = Math.round(Number(fs.readFileSync(tFile, 'utf8').trim()) / 100) / 10;
        }
      } catch (e) { /* ignore */ }
      gpus.push({ card, vendor: 'amd', vram_used_mb: Math.round(used / 1048576), vram_total_mb: Math.round(total / 1048576), temp_c: tempC });
    }
  } catch (e) { /* no sysfs */ }
  return gpus;
}

async function readGpuInfoAll() {
  const gpus = readGpuInfo();
  if (gpus.length > 0) return gpus;
  const nv = await runCmd('nvidia-smi', ['--query-gpu=name,memory.used,memory.total,temperature.gpu', '--format=csv,noheader,nounits'], 2000, 'utf8');
  if (nv && nv.trim()) {
    for (const line of nv.trim().split('\n')) {
      const [name, used, total, temp] = line.split(',').map((s) => s.trim());
      if (name) gpus.push({ vendor: 'nvidia', name, vram_used_mb: Number(used) || 0, vram_total_mb: Number(total) || 0, temp_c: Number(temp) || null });
    }
  }
  return gpus;
}

class SystemToolsDriver {
  constructor({ configDir, notifier, cuaSettings }) {
    this.configDir = configDir;
    this.notifier = notifier;
    this.cuaSettings = cuaSettings;
  }

  async invoke(command, params = {}) {
    if (command === 'clipboard.read') return this.clipboardRead();
    if (command === 'clipboard.write') return this.clipboardWrite(params);
    if (command === 'system.notify') return this.systemNotify(params);
    if (command === 'net.fetch') return this.netFetch(params);
    if (command === 'environment.describe') return this.environmentDescribe();
    return { ok: false, error: { code: 'unknown_command', message: 'Unsupported tool: ' + command } };
  }

  async clipboardRead() {
    try {
      // Try Wayland image first via wl-paste, then Electron clipboard
      const types = await runCmd('wl-paste', ['--list-types'], 2000, 'utf8');
      if (types && /image\/png/i.test(types)) {
        const buf = await runCmd('wl-paste', ['--type', 'image/png'], 4000, 'buffer');
        if (buf && buf.length > 0 && buf.length <= MAX_CLIPBOARD_IMAGE_BYTES) {
          return {
            ok: true,
            payload: { ok: true, kind: 'image', mime_type: 'image/png', size_bytes: buf.length },
            files: [{ filename: 'clipboard.png', mime_type: 'image/png', data_base64: buf.toString('base64') }],
          };
        }
      }
      const wlText = await runCmd('wl-paste', ['--no-newline'], 2000, 'utf8');
      if (typeof wlText === 'string' && wlText.length > 0) {
        return { ok: true, payload: { ok: true, kind: 'text', text: wlText.slice(0, MAX_FETCH_TEXT_BYTES), truncated: wlText.length > MAX_FETCH_TEXT_BYTES } };
      }
    } catch (e) { /* fallback to electron clipboard */ }
    try {
      if (clipboard) {
        const img = clipboard.readImage();
        if (img && !img.isEmpty()) {
          const png = img.toPNG();
          if (png.length <= MAX_CLIPBOARD_IMAGE_BYTES) {
            return {
              ok: true,
              payload: { ok: true, kind: 'image', mime_type: 'image/png', size_bytes: png.length },
              files: [{ filename: 'clipboard.png', mime_type: 'image/png', data_base64: png.toString('base64') }],
            };
          }
        }
        const txt = clipboard.readText() || '';
        return { ok: true, payload: { ok: true, kind: 'text', text: txt.slice(0, MAX_FETCH_TEXT_BYTES), truncated: txt.length > MAX_FETCH_TEXT_BYTES } };
      }
    } catch (e) { /* ignore */ }
    return { ok: true, payload: { ok: true, kind: 'empty', text: '' } };
  }

  async clipboardWrite(params) {
    if (typeof params.text !== 'string') {
      return { ok: false, error: { code: 'invalid_params', message: 'text must be a string' } };
    }
    try {
      if (clipboard && typeof clipboard.writeText === 'function') clipboard.writeText(params.text);
    } catch (e) { /* ignore */ }
    try {
      const child = spawn('wl-copy', [], { stdio: ['pipe', 'ignore', 'ignore'], detached: true });
      child.stdin.end(params.text);
      child.unref();
    } catch (e) { /* ignore */ }
    return { ok: true, payload: { ok: true, bytes: Buffer.byteLength(params.text, 'utf8') } };
  }

  async systemNotify(params) {
    const title = typeof params.title === 'string' && params.title.trim() ? params.title.trim().slice(0, 120) : 'Muse';
    const body = typeof params.body === 'string' ? params.body.slice(0, 500) : '';
    if (!body) return { ok: false, error: { code: 'invalid_params', message: 'body is required' } };
    const shown = this.notifier ? this.notifier.show({ title, body, force: true }) : false;
    if (!shown) {
      await runCmd('notify-send', ['-a', 'Muse', title, body], 3000, 'utf8');
    }
    return { ok: true, payload: { ok: true, title, body } };
  }

  async netFetch(params) {
    const rawUrl = typeof params.url === 'string' ? params.url.trim() : '';
    if (!rawUrl || rawUrl.length > 2048) {
      return { ok: false, error: { code: 'invalid_params', message: 'Valid http/https url is required.' } };
    }
    const saveToRaw = typeof params.save_to === 'string' && params.save_to.trim() ? params.save_to.trim() : null;
    let savePath = null;
    if (saveToRaw) {
      savePath = expandPath(saveToRaw);
      if (!savePath) return { ok: false, error: { code: 'invalid_params', message: 'save_to must be an absolute path or start with ~' } };
      if (isPathBlocked(savePath, this.configDir)) return { ok: false, error: { code: 'permission_denied', message: 'save_to is in blocked folders.' } };
      if (fs.existsSync(savePath)) return { ok: false, error: { code: 'already_exists', message: 'save_to already exists.' } };
    }
    try {
      const res = await fetchUrl(rawUrl, savePath ? MAX_FETCH_SAVE_BYTES : MAX_FETCH_TEXT_BYTES);
      if (savePath) {
        if (res.truncated) return { ok: false, error: { code: 'too_large', message: 'Response exceeded 50 MB save limit.' } };
        await fs.promises.writeFile(savePath, res.body);
        return {
          ok: true,
          payload: { ok: res.status >= 200 && res.status < 400, status: res.status, content_type: res.contentType, requested_url: rawUrl, final_url: res.finalUrl, redirected: res.redirected, path: savePath, bytes_written: res.body.length },
        };
      }
      if (res.body.slice(0, 4096).includes(0)) {
        return { ok: false, error: { code: 'binary', message: 'Response is binary. Pass save_to to save it to a file.' } };
      }
      return {
        ok: true,
        payload: { ok: res.status >= 200 && res.status < 400, status: res.status, content_type: res.contentType, requested_url: rawUrl, final_url: res.finalUrl, redirected: res.redirected, bytes: res.body.length, text: res.body.toString('utf8'), truncated: res.truncated },
      };
    } catch (e) {
      return { ok: false, error: { code: 'fetch_failed', message: String(e && e.message || e) } };
    }
  }

  async environmentDescribe() {
    const dfOut = await runCmd('df', ['-h', '--output=source,size,used,avail,pcent,target', '/', os.homedir()], 3000, 'utf8');
    const hyprEnv = Object.assign({}, process.env);
    if (!hyprEnv.HYPRLAND_INSTANCE_SIGNATURE) {
      try {
        const dirs = fs.readdirSync('/run/user/' + (process.getuid ? process.getuid() : 1000) + '/hypr');
        if (dirs.length) hyprEnv.HYPRLAND_INSTANCE_SIGNATURE = dirs[0];
      } catch (e) { /* ignore */ }
    }
    const hyprJson = (args) => new Promise((resolve) => {
      if (!hyprEnv.HYPRLAND_INSTANCE_SIGNATURE) { resolve(null); return; }
      execFile('hyprctl', ['-j', ...args], { env: hyprEnv, timeout: 2000 }, (err, out) => {
        if (err) { resolve(null); return; }
        try { resolve(JSON.parse(out)); } catch (e) { resolve(null); }
      });
    });
    const [monitors, activeWin, gpus] = await Promise.all([hyprJson(['monitors']), hyprJson(['activewindow']), readGpuInfoAll()]);
    return {
      ok: true,
      payload: {
        ok: true,
        hostname: os.hostname(),
        platform: process.platform,
        arch: process.arch,
        kernel: os.release(),
        desktop: process.env.XDG_CURRENT_DESKTOP || 'unknown',
        session_type: process.env.XDG_SESSION_TYPE || 'unknown',
        uptime_sec: Math.round(os.uptime()),
        cpu_count: os.cpus().length,
        loadavg: os.loadavg().map((n) => Math.round(n * 100) / 100),
        memory: {
          total_mb: Math.round(os.totalmem() / 1048576),
          free_mb: Math.round(os.freemem() / 1048576),
          used_mb: Math.round((os.totalmem() - os.freemem()) / 1048576),
        },
        gpus,
        disk: dfOut ? dfOut.trim().split('\n') : [],
        monitors: Array.isArray(monitors) ? monitors.map((m) => ({ name: m.name, width: m.width, height: m.height, scale: m.scale, focused: m.focused })) : [],
        active_window: activeWin && activeWin.title ? { class: activeWin.class, title: activeWin.title } : null,
        cua_backend: this.cuaSettings ? this.cuaSettings.backend : 'desktop',
      },
    };
  }
}

module.exports = { SystemToolsDriver, systemToolDescriptorCommands };
