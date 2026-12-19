// Hyprland floating placement helper for auxiliary windows.
'use strict';
const fs = require('fs');
const { execFile, execFileSync } = require('child_process');

function hyprEnv() {
  const env = Object.assign({}, process.env);
  if (!env.HYPRLAND_INSTANCE_SIGNATURE) {
    try {
      const dirs = fs.readdirSync('/run/user/' + (process.getuid ? process.getuid() : 1000) + '/hypr');
      if (dirs.length) env.HYPRLAND_INSTANCE_SIGNATURE = dirs[0];
    } catch (e) { /* not Hyprland */ }
  }
  return env;
}

function hyprCli(args) {
  const env = hyprEnv();
  if (!env.HYPRLAND_INSTANCE_SIGNATURE) return null;
  try { return execFileSync('hyprctl', args, { env, timeout: 1500, encoding: 'utf8' }); } catch (e) { return null; }
}

function hyprCliAsync(args, cb) {
  const env = hyprEnv();
  if (!env.HYPRLAND_INSTANCE_SIGNATURE) { if (cb) cb(null); return; }
  execFile('hyprctl', args, { env, timeout: 1500, encoding: 'utf8' }, (err, stdout) => {
    if (cb) cb(err ? null : stdout);
  });
}

function escapeLuaRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function ensureFramelessFloatRule(ruleName, title, opts = {}) {
  const env = hyprEnv();
  if (!env.HYPRLAND_INSTANCE_SIGNATURE) return false;
  const noFrame = opts && opts.noFrame === true;
  const pin = opts && opts.pin === true;
  const key = '__museRule_' + String(ruleName).replace(/[^a-zA-Z0-9_]/g, '_') + (noFrame ? '_nf' : '') + (pin ? '_pin' : '');
  const titleRx = '^' + escapeLuaRegex(title) + '$';
  const extras = [];
  if (noFrame) extras.push('no_blur = true, no_shadow = true, border_size = 0, rounding = 0');
  if (pin) extras.push('pin = true');
  const lua =
    'if not _G.' + key + ' then ' +
    '_G.' + key + ' = true; ' +
    'hl.window_rule({ ' +
    'name = ' + JSON.stringify(String(ruleName)) + ', ' +
    'match = { title = ' + JSON.stringify(titleRx) + ' }, ' +
    'float = true' + (extras.length ? ', ' + extras.join(', ') : '') + ' ' +
    '}) end';
  const out = hyprCli(['eval', lua]);
  return !(out == null || /^error/i.test(String(out).trim()));
}

function findWindowByTitle(title) {
  const clientsText = hyprCli(['-j', 'clients']);
  if (!clientsText) return null;
  let list;
  try { list = JSON.parse(clientsText); } catch (e) { return null; }
  if (!Array.isArray(list)) return null;
  return list.find((c) => c && c.title === title) || null;
}

function getCursorPos() {
  const txt = hyprCli(['-j', 'cursorpos']);
  if (!txt) return null;
  try {
    const p = JSON.parse(txt);
    if (p && typeof p.x === 'number' && typeof p.y === 'number') return p;
  } catch (e) { /* ignore */ }
  return null;
}

function getFocusedMonitorArea() {
  const txt = hyprCli(['-j', 'monitors']);
  if (!txt) return null;
  let list;
  try { list = JSON.parse(txt); } catch (e) { return null; }
  if (!Array.isArray(list) || !list.length) return null;
  const cur = getCursorPos();
  let m = null;
  if (cur) {
    m = list.find((mon) => {
      const rot = (Number(mon.transform) || 0) % 2 === 1;
      const lw = (rot ? mon.height : mon.width) / (mon.scale || 1);
      const lh = (rot ? mon.width : mon.height) / (mon.scale || 1);
      return cur.x >= mon.x && cur.x < mon.x + lw && cur.y >= mon.y && cur.y < mon.y + lh;
    });
  }
  if (!m) m = list.find((mon) => mon && mon.focused) || list[0];
  if (!m) return null;
  const rot = (Number(m.transform) || 0) % 2 === 1;
  const lw = Math.round((rot ? m.height : m.width) / (m.scale || 1));
  const lh = Math.round((rot ? m.width : m.height) / (m.scale || 1));
  const res = Array.isArray(m.reserved) ? m.reserved : [0, 0, 0, 0];
  const rl = Number(res[0]) || 0;
  const rt = Number(res[1]) || 0;
  const rr = Number(res[2]) || 0;
  const rb = Number(res[3]) || 0;
  return {
    x: Math.round((Number(m.x) || 0) + rl),
    y: Math.round((Number(m.y) || 0) + rt),
    width: Math.max(200, lw - rl - rr),
    height: Math.max(200, lh - rt - rb),
    workspaceId: m.activeWorkspace && m.activeWorkspace.id != null ? String(m.activeWorkspace.id) : null,
  };
}

function moveWindowAsync(address, x, y, cb) {
  if (!address) { if (cb) cb(false); return; }
  const win = JSON.stringify('address:' + address);
  const cmd = 'hl.dsp.window.move({ window = ' + win + ', x = ' + Math.round(x) + ', y = ' + Math.round(y) + ', relative = false })';
  hyprCliAsync(['dispatch', cmd], (out) => {
    if (cb) cb(!(out == null || /^error/i.test(String(out).trim())));
  });
}

// Per-window props set through the dispatcher survive `hyprctl reload`, which
// drops window rules registered at runtime via `hyprctl eval`.
function applyNoFrameProps(address) {
  if (!address) return;
  const win = JSON.stringify('address:' + address);
  for (const [prop, value] of [['no_blur', '1'], ['no_shadow', '1'], ['border_size', '0'], ['rounding', '0']]) {
    hyprCli(['dispatch', 'hl.dsp.window.set_prop({ window = ' + win + ', prop = "' + prop + '", value = "' + value + '" })']);
  }
}

function placeFloating({ title, width, height, x, y, noFrame = false, workspaceId = null }) {
  const env = hyprEnv();
  if (!env.HYPRLAND_INSTANCE_SIGNATURE) return false;
  const match = findWindowByTitle(title);
  if (!match || !match.address) return false;
  const addr = match.address;
  const win = JSON.stringify('address:' + addr);
  const out = [];
  out.push(hyprCli(['dispatch', 'hl.dsp.window.float({ window = ' + win + ', action = "on" })']));
  if (workspaceId) {
    out.push(hyprCli(['dispatch', 'hl.dsp.window.move({ window = ' + win + ', workspace = ' + JSON.stringify(String(workspaceId)) + ' })']));
  }
  if (noFrame) applyNoFrameProps(addr);
  out.push(hyprCli(['dispatch', 'hl.dsp.window.resize({ window = ' + win + ', x = ' + Math.round(width) + ', y = ' + Math.round(height) + ', relative = false })']));
  out.push(hyprCli(['dispatch', 'hl.dsp.window.move({ window = ' + win + ', x = ' + Math.round(x) + ', y = ' + Math.round(y) + ', relative = false })']));
  if (noFrame) hyprCli(['dispatch', 'hl.dsp.window.bring_to_top({ window = ' + win + ' })']);
  if (out.some((s) => s == null || /^error/i.test(String(s).trim()))) return false;
  return true;
}

function setFloatingOnly(title) {
  const match = findWindowByTitle(title);
  if (!match || !match.address) return false;
  const win = JSON.stringify('address:' + match.address);
  const out = hyprCli(['dispatch', 'hl.dsp.window.float({ window = ' + win + ', action = "on" })']);
  return !(out == null || /^error/i.test(String(out).trim()));
}

module.exports = {
  placeFloating,
  setFloatingOnly,
  ensureFramelessFloatRule,
  findWindowByTitle,
  getCursorPos,
  getFocusedMonitorArea,
  moveWindowAsync,
};
