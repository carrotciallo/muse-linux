// Electron preload: installs the WebKit-style bridge shim, __endoBoot shim,
// i18n table and host window API before the page scripts run.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CONFIG_DIR = path.join(os.homedir(), '.config', 'muse-embed-linux');
const SETTINGS_FILE = path.join(CONFIG_DIR, 'settings.json');
const RESOURCE_EMBED = process.resourcesPath ? path.join(process.resourcesPath, 'embed', 'hatch') : '';
const EMBED = process.env.MUSE_EMBED_DIR || (RESOURCE_EMBED && fs.existsSync(RESOURCE_EMBED)
  ? RESOURCE_EMBED
  : path.join(__dirname, '..', 'embed', 'hatch'));

function isHyprland() {
  if (process.env.HYPRLAND_INSTANCE_SIGNATURE) return true;
  if (!process.env.WAYLAND_DISPLAY && !/wayland/i.test(process.env.XDG_SESSION_TYPE || '')) return false;
  const desktop = String(process.env.XDG_CURRENT_DESKTOP || '').trim();
  if (/hyprland/i.test(desktop)) return true;
  if (desktop) return false;
  try {
    return fs.readdirSync(path.join('/run/user', String(process.getuid()), 'hypr')).length > 0;
  } catch (e) {
    return false;
  }
}

function readLocale() {
  try {
    const s = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    if (typeof s.locale === 'string' && /^[a-z]{2}_[A-Z]{2}$/.test(s.locale)) return s.locale;
  } catch (e) { /* first run */ }
  const m = /^([a-z]{2}_[A-Z]{2})/.exec(process.env.LANG || '');
  if (m && fs.existsSync(path.join(EMBED, 'i18n', m[1] + '.json'))) return m[1];
  return 'en_US';
}

function loadTable(locale) {
  if (locale === 'en_US') return {};
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(EMBED, 'i18n', locale + '.json'), 'utf8'));
    const table = raw && typeof raw === 'object' ? raw[locale] || {} : {};
    try {
      const app = JSON.parse(fs.readFileSync(path.join(EMBED, 'i18n', 'app', locale + '.json'), 'utf8'));
      if (app && typeof app === 'object') {
        for (const [k, v] of Object.entries(app)) {
          if (typeof v === 'string') table[k] = v;
        }
      }
    } catch (e) { /* app strings optional */ }
    return table;
  } catch (e) {
    return {};
  }
}

const locale = readLocale();
const hyprland = isHyprland();
const surfaceArg = process.argv.find((a) => typeof a === 'string' && a.startsWith('--muse-surface='));
const surface = surfaceArg ? surfaceArg.slice('--muse-surface='.length) : 'full-app';

const mk = (name) => ({
  postMessage: (msg) => {
    try { ipcRenderer.send('muse-bridge', name, msg); } catch (e) { /* channel closed */ }
  },
});
const invoke = async (channel, msg) => {
  try {
    return await ipcRenderer.invoke(channel, msg);
  } catch (e) {
    const raw = String((e && e.message) || e);
    const marker = raw.lastIndexOf('Error: ');
    throw new Error(marker >= 0 ? raw.slice(marker + 7) : raw);
  }
};
const api = {
  messageHandlers: {
    endoHatch: mk('endoHatch'),
    endoRupload: { postMessage: (msg) => invoke('muse-rupload', msg) },
    endoDataExport: { postMessage: (msg) => invoke('muse-data-export', msg) },
  },
};
const host = {
  windowControl: (action) => { try { ipcRenderer.send('muse-window-control', action); } catch (e) { /* gone */ } },
  dictationEvent: (evt) => { try { ipcRenderer.send('muse-dictation-event', evt); } catch (e) { /* gone */ } },
  cuaInvoke: (req) => invoke('muse-cua-invoke', req),
  quickChatControl: (action) => { try { ipcRenderer.send('muse-quickchat-control', action); } catch (e) { /* gone */ } },
  quickChatDrag: (phase) => { try { ipcRenderer.send('muse-quickchat-drag', phase); } catch (e) { /* gone */ } },
  quickChatPickAttachments: (req) => invoke('muse-quickchat-pick-attachments', req || {}),
  onQuickChatDictation: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_event, evt) => { try { cb(evt); } catch (e) { /* renderer gone */ } };
    ipcRenderer.on('muse-qc-dictation', listener);
    return () => { try { ipcRenderer.removeListener('muse-qc-dictation', listener); } catch (e) { /* gone */ } };
  },
};
// Native EmbedDocument injects window.__endoBoot before page scripts run. The
// page reads generation/surface from it during submission gating, so it must
// exist before index.html executes.
const endoBoot = {
  surface,
  locale,
  windowTitle: 'Muse',
  generation: 1,
  nativeDictation: true,
  windowControlsTopInset: 0,
  nativeVoiceCall: false,
  webVoiceCallsDisabled: false,
  nativeActivationControls: false,
  // The page's own drag-region tracker hit-tests ~3 points every 8px across the
  // top bar on every resize/DOM mutation (60ms+ per frame on a wide window).
  // A static CSS region below gives the same result for free.
  windowDragRegions: false,
};
// Frameless Hyprland window: top 40px strip is draggable, interactive elements
// (same selector the page uses) are carved out. The strip is inserted before
// <body> because Electron folds drag/no-drag rects in document order.
if (hyprland) {
  window.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = '#muse-drag-strip{position:fixed;top:0;left:0;right:0;height:40px;pointer-events:none;-webkit-app-region:drag;}'
      + 'a[href],button,input,textarea,select,summary,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="switch"],[role="slider"],[role="textbox"],'
      + '[contenteditable]:not([contenteditable="false"]),[draggable="true"],[tabindex]:not([tabindex="-1"]),[data-hatch-native-space-slot],img,svg,canvas,video{-webkit-app-region:no-drag;}';
    const strip = document.createElement('div');
    strip.id = 'muse-drag-strip';
    document.head.appendChild(style);
    document.documentElement.insertBefore(strip, document.body);
  }, { once: true });
}
const i18n = { [locale]: loadTable(locale) };
if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('webkit', api);
  contextBridge.exposeInMainWorld('museHost', host);
  contextBridge.exposeInMainWorld('__endoBoot', endoBoot);
  contextBridge.exposeInMainWorld('__HATCH_I18N__', i18n);
} else {
  window.webkit = api;
  window.museHost = host;
  window.__endoBoot = endoBoot;
  window.__HATCH_I18N__ = i18n;
}
