// Host-side locale, window-state and desktop-environment helpers.
'use strict';
const fs = require('fs');
const path = require('path');
const { readSettings, updateSettings } = require('./settings-store');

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
function readLocale(configDir, embedDir) {
  const s = readSettings(configDir);
  if (s && typeof s.locale === 'string' && /^[a-z]{2}_[A-Z]{2}$/.test(s.locale)) return s.locale;
  const m = /^([a-z]{2}_[A-Z]{2})/.exec(process.env.LANG || '');
  if (m && fs.existsSync(path.join(embedDir, 'i18n', m[1] + '.json'))) return m[1];
  return 'en_US';
}
function saveLocale(locale, configDir) {
  updateSettings(configDir, { locale });
}
function loadBounds(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (s && Number.isFinite(s.width) && Number.isFinite(s.height)) return s;
  } catch (e) { /* first run */ }
  return { width: 1280, height: 860 };
}
function saveBounds(win, file) {
  if (!win || win.isDestroyed() || win.isMinimized()) return;
  try { fs.writeFileSync(file, JSON.stringify(win.getBounds())); } catch (e) { /* best effort */ }
}

function loadAccountState(configDir) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(configDir, 'account-state.json'), 'utf8'));
    return s && typeof s === 'object' ? s : {};
  } catch (e) { return {}; }
}
function saveAccountState(configDir, state) {
  const file = path.join(configDir, 'account-state.json');
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const tmp = file + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}
module.exports = { isHyprland, readLocale, saveLocale, loadBounds, saveBounds, loadAccountState, saveAccountState };
