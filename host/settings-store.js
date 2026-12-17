// Unified atomic settings.json store and shared endoHatch invocation helper.
'use strict';
const fs = require('fs');
const path = require('path');

function settingsPath(configDir) {
  return path.join(configDir, 'settings.json');
}

function readSettings(configDir) {
  try {
    const raw = fs.readFileSync(settingsPath(configDir), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    return {};
  }
}

function updateSettings(configDir, patchOrFn) {
  const file = settingsPath(configDir);
  const current = readSettings(configDir);
  const next = typeof patchOrFn === 'function'
    ? (patchOrFn(current) || current)
    : Object.assign({}, current, patchOrFn || {});
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const tmp = file + '.tmp.' + process.pid + '.' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch (e) { /* ignore */ }
  fs.renameSync(tmp, file);
  return next;
}

function callHatch(winOrGetter, method, ...args) {
  const win = typeof winOrGetter === 'function' ? winOrGetter() : winOrGetter;
  if (!win || win.isDestroyed()) return Promise.resolve();
  const serialized = args.map((a) => JSON.stringify(a)).join(',');
  const js = 'window.endoHatch && typeof window.endoHatch.' + method + ' === "function" && window.endoHatch.' + method + '(' + serialized + ')';
  return win.webContents.executeJavaScript(js).catch(() => {});
}

module.exports = { settingsPath, readSettings, updateSettings, callHatch };
