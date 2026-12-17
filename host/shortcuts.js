// Global keyboard shortcuts: evdev global listener (Wayland friendly),
// native shortcut recorder, settings snapshot push, and Electron fallback.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { BrowserWindow, globalShortcut, ipcMain, screen } = require('electron');
const { readSettings, updateSettings, callHatch } = require('./settings-store');
const { isHyprland } = require('./settings');
const { ensureFramelessFloatRule, placeFloating, getFocusedMonitorArea } = require('./hypr-layout');

let FONT_B64 = '';
try { FONT_B64 = fs.readFileSync(path.join(__dirname, 'fonts', 'OptimisticAIVF.woff2')).toString('base64'); } catch (e) { /* fallback system font */ }
const RECORDER_TITLE = 'Muse Shortcut Recorder';
const REC_STRINGS = {
  zh_CN: { title: '录制快捷键', hint: '请按下新的组合键 · 按 Esc 取消', cancel: '取消', waiting: '等待按键…' },
  zh_TW: { title: '錄製快速鍵', hint: '請按下新的組合鍵 · 按 Esc 取消', cancel: '取消', waiting: '等待按鍵…' },
  ja_JP: { title: 'ショートカットを記録', hint: '新しいキーの組み合わせを押してください · Esc でキャンセル', cancel: 'キャンセル', waiting: 'キー入力待機中…' },
  ko_KR: { title: '단축키 기록', hint: '새 키 조합을 누르세요 · Esc로 취소', cancel: '취소', waiting: '키 입력 대기 중…' },
  en_US: { title: 'Record shortcut', hint: 'Press the new key combination · Esc to cancel', cancel: 'Cancel', waiting: 'Waiting for keys…' },
};
function recStrings(locale) {
  const raw = String(locale || 'en_US');
  if (REC_STRINGS[raw]) return REC_STRINGS[raw];
  if (/^zh/i.test(raw)) return /tw|hk|mo/i.test(raw) ? REC_STRINGS.zh_TW : REC_STRINGS.zh_CN;
  if (/^ja/i.test(raw)) return REC_STRINGS.ja_JP;
  if (/^ko/i.test(raw)) return REC_STRINGS.ko_KR;
  return REC_STRINGS.en_US;
}

const LANES = ['quickAccess', 'voiceCall', 'pushToTalk', 'dictationToggle'];
const DEFAULTS = { quickAccess: 'ctrlAltSpace', voiceCall: 'ctrlAltShiftSpace', pushToTalk: 'holdRightControl', dictationToggle: 'none' };
const TITLES = { quickAccess: 'Quick Chat', voiceCall: 'Voice call', pushToTalk: 'Push to talk', dictationToggle: 'Hands-free mode' };
const OPTIONS = {
  quickAccess: [['ctrlAltSpace', 'Ctrl+Alt+Space'], ['ctrlShiftSpace', 'Ctrl+Shift+Space'], ['altShiftSpace', 'Alt+Shift+Space'], ['none', 'Off']],
  voiceCall: [['ctrlAltShiftSpace', 'Ctrl+Alt+Shift+Space'], ['none', 'Off']],
  pushToTalk: [['holdRightControl', 'Hold Right Ctrl'], ['holdRightAlt', 'Hold Right Alt'], ['doubleTapRightControl', 'Double-tap Right Ctrl'], ['none', 'Off']],
  dictationToggle: [['none', 'Off'], ['doubleTapRightControl', 'Double-tap Right Ctrl'], ['holdRightControl', 'Hold Right Ctrl'], ['holdRightAlt', 'Hold Right Alt']],
};
const ACCELERATORS = {
  ctrlAltSpace: 'CommandOrControl+Alt+Space',
  ctrlShiftSpace: 'CommandOrControl+Shift+Space',
  altShiftSpace: 'Alt+Shift+Space',
  ctrlAltShiftSpace: 'CommandOrControl+Alt+Shift+Space',
};

class Shortcuts {
  constructor({ getWin, configDir, getLocale, onAction }) {
    this.getWin = getWin;
    this.configDir = configDir;
    this.getLocale = getLocale;
    this.onAction = onAction || (() => {});
    this.values = Object.assign({}, DEFAULTS);
    this.customChords = {};
    this.daemon = null;
    this.daemonReady = false;
    this.fallbackRegistered = false;
    this.recorder = null;
    ipcMain.on('muse-shortcut-recorder-cancel', () => {
      if (this.recorder && !this.recorder.isDestroyed()) this.recorder.destroy();
      this.recorder = null;
    });
    this.load();
  }
  load() {
    const s = readSettings(this.configDir);
    if (s.shortcuts && typeof s.shortcuts === 'object') {
      for (const lane of LANES) {
        const v = s.shortcuts[lane] != null ? s.shortcuts[lane] : (lane === 'pushToTalk' ? s.shortcuts.dictation : null);
        if (typeof v === 'string' && this.isValidValue(lane, v)) this.values[lane] = v;
      }
    }
    if (s.shortcutChords && typeof s.shortcutChords === 'object') {
      for (const lane of LANES) {
        if (typeof s.shortcutChords[lane] === 'string' && s.shortcutChords[lane].length <= 64) this.customChords[lane] = s.shortcutChords[lane];
      }
    }
  }
  isValidValue(lane, value) {
    if (value === 'custom') return true;
    return (OPTIONS[lane] || []).some((o) => o[0] === value);
  }
  persist() {
    const shortcuts = Object.assign({}, this.values);
    delete shortcuts.dictation;
    updateSettings(this.configDir, { shortcuts, shortcutChords: Object.assign({}, this.customChords) });
  }
  label(lane, value) {
    if (value === 'custom') return this.customChords[lane] || 'Not set';
    const hit = (OPTIONS[lane] || []).find((o) => o[0] === value);
    return hit ? hit[1] : value;
  }
  snapshot() {
    const rows = LANES.map((lane) => {
      const opts = (OPTIONS[lane] || []).map(([value, label]) => ({ value, label, disabled: false, separatorBefore: false }));
      if (lane === 'quickAccess') {
        opts.push({ value: 'custom', label: 'Custom', disabled: false, separatorBefore: true });
        if (this.customChords[lane]) opts.push({ value: 'quickAccess.record', label: 'Record again', disabled: false, separatorBefore: true });
      } else if (this.customChords[lane]) {
        opts.push({ value: 'quickAccess.record', label: 'Record again', disabled: false, separatorBefore: true });
      } else {
        opts.push({ value: 'quickAccess.record', label: 'Record shortcut', disabled: false, separatorBefore: true });
      }
      if (this.values[lane] === 'custom' && !this.customChords[lane]) {
        opts.push({ value: 'custom', label: 'Not set', disabled: true, separatorBefore: true });
      }
      return {
        id: lane,
        title: TITLES[lane],
        value: this.values[lane],
        valueLabel: this.label(lane, this.values[lane]),
        options: opts,
        conflictsWithSibling: false,
      };
    });
    return { rows, notices: [], reference: [] };
  }
  daemonConfig() {
    const lanes = {};
    for (const lane of ['quickAccess', 'voiceCall']) lanes[lane] = this.values[lane] === 'custom' && this.customChords[lane] ? 'custom:' + this.customChords[lane] : this.values[lane];
    const dict = this.values.pushToTalk === 'custom' && this.customChords.pushToTalk ? 'custom:' + this.customChords.pushToTalk : this.values.pushToTalk;
    const toggle = this.values.dictationToggle === 'custom' && this.customChords.dictationToggle ? 'custom:' + this.customChords.dictationToggle : this.values.dictationToggle;
    lanes.pushToTalk = dict;
    lanes.dictation = dict;
    lanes.dictationToggle = toggle;
    return { type: 'config', lanes };
  }
  sendConfig() {
    if (!this.daemon || !this.daemon.stdin || this.daemon.stdin.destroyed) return;
    try { this.daemon.stdin.write(JSON.stringify(this.daemonConfig()) + '\n'); } catch (e) { /* ignore */ }
  }
  startDaemon() {
    if (this.daemon && !this.daemon.killed) return;
    let script = path.join(__dirname, 'hotkeys.py');
    const unpacked = process.resourcesPath ? path.join(process.resourcesPath, 'app.asar.unpacked', 'host', 'hotkeys.py') : '';
    if (unpacked && fs.existsSync(unpacked)) script = unpacked;
    try {
      this.daemon = spawn('python3', ['-u', script], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      console.warn('[shortcuts] evdev daemon unavailable: ' + e.message);
      this.registerFallback();
      return;
    }
    this.daemonReady = false;
    let buf = '';
    this.daemon.stdout.setEncoding('utf8');
    this.daemon.stdout.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch (e) { continue; }
        if (!msg || typeof msg !== 'object') continue;
        if (msg.type === 'ready') {
          this.daemonReady = true;
          console.log('[shortcuts] evdev ready combos=' + JSON.stringify(msg.combos || []));
        } else if (msg.type === 'devices') {
          console.log('[shortcuts] evdev keyboards=' + (msg.count || 0));
        } else if (msg.lane && msg.phase) {
          try { this.onAction(msg.lane, msg.phase); } catch (e) { console.error('[shortcuts] action failed: ' + e.message); }
        }
      }
    });
    this.daemon.stderr.on('data', (d) => {
      const s = String(d || '').trim();
      if (s) console.warn('[shortcuts] ' + s.slice(0, 300));
    });
    this.daemon.on('error', (e) => {
      console.warn('[shortcuts] evdev daemon error: ' + e.message);
      this.daemon = null;
      this.registerFallback();
    });
    this.daemon.on('exit', (code) => {
      this.daemon = null;
      this.daemonReady = false;
      if (code !== 0 && code != null) console.warn('[shortcuts] evdev daemon exited ' + code);
      this.registerFallback();
    });
    this.sendConfig();
  }
  registerFallback() {
    if (this.fallbackRegistered) return;
    this.fallbackRegistered = true;
    try {
      globalShortcut.unregisterAll();
      for (const lane of ['quickAccess', 'voiceCall']) {
        const value = this.values[lane];
        if (value === 'custom' && this.customChords[lane]) {
          const acc = this.acceleratorFromChord(this.customChords[lane]);
          if (acc) { try { globalShortcut.register(acc, () => this.onAction(lane, 'trigger')); } catch (e) { /* ignore */ } }
          continue;
        }
        const acc = ACCELERATORS[value];
        if (!acc) continue;
        try { globalShortcut.register(acc, () => this.onAction(lane, 'trigger')); } catch (e) { console.warn('[shortcuts] register failed: ' + e.message); }
      }
    } catch (e) { /* ignore */ }
  }
  acceleratorFromChord(chord) {
    const parts = String(chord || '').split('+').map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return null;
    const map = { ctrl: 'CommandOrControl', control: 'CommandOrControl', alt: 'Alt', shift: 'Shift', super: 'Super', cmd: 'CommandOrControl' };
    const out = [];
    for (const p of parts) {
      const low = p.toLowerCase();
      if (map[low]) out.push(map[low]);
      else if (p.length === 1) out.push(p.toUpperCase());
      else out.push(p[0].toUpperCase() + p.slice(1));
    }
    return out.join('+');
  }
  register() {
    this.startDaemon();
    this.sendConfig();
    if (!this.daemon && !this.fallbackRegistered) this.registerFallback();
  }
  dispose() {
    if (this.daemon) {
      try { this.daemon.stdin.write('{"type":"stop"}\n'); } catch (e) { /* ignore */ }
      try { this.daemon.kill(); } catch (e) { /* ignore */ }
      this.daemon = null;
    }
    try { globalShortcut.unregisterAll(); } catch (e) { /* ignore */ }
    if (this.recorder && !this.recorder.isDestroyed()) this.recorder.destroy();
    this.recorder = null;
  }
  push() {
    callHatch(this.getWin, 'setShortcutSettings', this.snapshot());
  }
  recordCustom(lane) {
    if (this.recorder && !this.recorder.isDestroyed()) { this.recorder.focus(); return; }
    const t = recStrings(this.getLocale ? this.getLocale() : 'en_US');
    const width = 380;
    const height = 186;
    const area = (isHyprland() && getFocusedMonitorArea()) || screen.getPrimaryDisplay().workArea;
    const x = area.x + Math.floor((area.width - width) / 2);
    const y = area.y + Math.floor((area.height - height) / 2);
    const workspaceId = area.workspaceId || null;
    if (isHyprland()) ensureFramelessFloatRule('muse-shortcut-recorder', RECORDER_TITLE);
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      @font-face { font-family:'Optimistic AI'; src:url(data:font/woff2;base64,${FONT_B64}) format('woff2'); font-weight:100 900; font-display:swap; }
      :root { --bg:#FCFCFC; --card:#FFFFFF; --text:#111112; --muted:rgba(0,4,9,.588); --div:rgba(0,0,0,.102); --sec:rgba(0,0,0,.055); --sec-h:rgba(0,0,0,.09); }
      @media (prefers-color-scheme:dark) { :root { --bg:#181819; --card:#28292B; --text:#FFFFFF; --muted:rgba(242,247,255,.58); --div:rgba(255,255,255,.122); --sec:rgba(255,255,255,.1); --sec-h:rgba(255,255,255,.16); } }
      * { box-sizing:border-box; }
      html, body { margin:0; width:100%; height:100%; overflow:hidden; background:var(--bg); color:var(--text); font-family:'Optimistic AI',system-ui,sans-serif; -webkit-font-smoothing:antialiased; user-select:none; }
      .wrap { height:100%; padding:18px 20px; display:flex; flex-direction:column; align-items:center; justify-content:space-between; border:1px solid var(--div); }
      h3 { margin:0; font-size:16px; font-weight:600; }
      .keys { display:flex; align-items:center; justify-content:center; gap:6px; min-height:36px; }
      .cap { padding:5px 10px; border-radius:8px; background:var(--card); border:1px solid var(--div); font-size:13px; font-weight:600; }
      .waiting { font-size:13px; color:var(--muted); }
      .foot { width:100%; display:flex; align-items:center; justify-content:space-between; }
      .hint { font-size:12px; color:var(--muted); }
      button { border:0; border-radius:16px; padding:6px 14px; background:var(--sec); color:var(--text); font-family:inherit; font-size:12px; font-weight:500; cursor:pointer; }
      button:hover { background:var(--sec-h); }
    </style></head><body><div class="wrap">
      <h3>${t.title}</h3>
      <div class="keys" id="keys"><span class="waiting">${t.waiting}</span></div>
      <div class="foot"><span class="hint">${t.hint}</span><button id="cancel" type="button">${t.cancel}</button></div>
    </div><script>
      document.getElementById('cancel').onclick = () => window.museOverlay && window.museOverlay.recorderCancel();
      window.__museRecPreview = (parts) => {
        const box = document.getElementById('keys');
        box.textContent = '';
        if (!parts || !parts.length) { const s = document.createElement('span'); s.className = 'waiting'; s.textContent = ${JSON.stringify(t.waiting)}; box.appendChild(s); return; }
        for (const p of parts) { const k = document.createElement('span'); k.className = 'cap'; k.textContent = p; box.appendChild(k); }
      };
    </script></body></html>`;
    const win = new BrowserWindow({
      width, height, x, y,
      title: RECORDER_TITLE,
      frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: true,
      backgroundColor: '#181819',
      webPreferences: { preload: path.join(__dirname, 'overlay-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
    });
    this.recorder = win;
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => {});
    if (isHyprland()) {
      const place = (attempt = 0) => {
        if (win.isDestroyed()) return;
        const ok = placeFloating({ title: RECORDER_TITLE, width, height, x, y, workspaceId });
        if (!ok && attempt < 8) setTimeout(() => place(attempt + 1), 120);
      };
      setTimeout(() => place(0), 80);
    }
    win.on('closed', () => { if (this.recorder === win) this.recorder = null; });
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      event.preventDefault();
      if (input.key === 'Escape') { win.destroy(); return; }
      const mods = [];
      if (input.control) mods.push('Ctrl');
      if (input.alt) mods.push('Alt');
      if (input.shift) mods.push('Shift');
      if (input.meta) mods.push('Super');
      if (['Control', 'Alt', 'Shift', 'Meta', 'Super'].includes(input.key)) {
        win.webContents.executeJavaScript('window.__museRecPreview && window.__museRecPreview(' + JSON.stringify(mods) + ')').catch(() => {});
        return;
      }
      if (!mods.length) return;
      let key = input.key;
      if (key === ' ') key = 'Space';
      else if (key.length === 1) key = key.toUpperCase();
      const parts = mods.concat([key]);
      win.webContents.executeJavaScript('window.__museRecPreview && window.__museRecPreview(' + JSON.stringify(parts) + ')').catch(() => {});
      const chord = parts.join('+');
      this.values[lane] = 'custom';
      this.customChords[lane] = chord;
      this.persist();
      this.register();
      this.push();
      console.log('[shortcuts] recorded ' + lane + ' = ' + chord);
      setTimeout(() => { if (!win.isDestroyed()) win.destroy(); }, 180);
    });
  }
  setLane(lane, value) {
    if (value === 'quickAccess.record') { this.recordCustom(lane); return; }
    if (value === 'custom') {
      if (!this.customChords[lane]) { this.recordCustom(lane); return; }
      this.values[lane] = 'custom';
      this.persist(); this.register(); this.push();
      return;
    }
    if (!this.isValidValue(lane, value)) return;
    this.values[lane] = value;
    this.persist();
    this.register();
    this.push();
  }
  handle(action, msg) {
    if (action === 'setKeyboardShortcut') {
      let id = msg.id;
      if (id === 'dictation') id = 'pushToTalk';
      if (typeof id === 'string' && LANES.includes(id) && typeof msg.value === 'string' && msg.value.length <= 64) {
        this.setLane(id, msg.value);
      }
      return true;
    }
    if (action === 'openShortcutPermissions') { console.log('[shortcuts] openShortcutPermissions'); return true; }
    return false;
  }
  initFields() { return { shortcutSettings: this.snapshot() }; }
}
module.exports = { Shortcuts };
