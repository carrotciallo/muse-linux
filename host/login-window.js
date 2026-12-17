// Electron login window for Muse's native hatch-api auth flow.
'use strict';
const path = require('path');
const { BrowserWindow, ipcMain, shell } = require('electron');
const flow = require('../auth/flow');

let loginWin = null;
let onSuccessCb = null;
let onCancelCb = null;
let ipcReady = false;
let state = {};

function resetState() {
  state = { tempToken: null, authState: null, twoFactorState: null, selectionState: null, methods: [], done: false };
}
resetState();

function methodById(methodId) {
  return state.methods.find((m) => String(m.id) === String(methodId)) || state.methods[Number(methodId)] || null;
}
function mapMethods(methods) {
  state.methods = (methods || []).map((m) => ({ id: m.method_id, type: m.method_type || '', label: m.label || m.display_contact_point || m.method_type || String(m.method_id) }));
  return state.methods.map((m) => ({ id: m.id, type: m.type, label: m.label }));
}
async function finishWithOutcome(outcome) {
  state.done = true;
  const result = await flow.finalize(outcome, flow.TOKEN_FILE);
  console.log('[login] authenticated (abra_user_id=' + (result.tokens.abra_user_id || '?') + ')');
  setTimeout(() => {
    const cb = onSuccessCb;
    closeLoginWindow(false);
    if (cb) cb(result.tokens);
  }, 450);
  return { ok: true, next: 'done', warning: result.warning };
}
async function handleOutcome(res) {
  if (flow.hasCredentials(res)) return finishWithOutcome(res);
  if (res && res.two_factor_required) {
    state.twoFactorState = res.two_factor_state;
    return { ok: true, next: 'twofactor', methods: mapMethods(res.two_factor_methods) };
  }
  if (res && res.account_selection_required) {
    state.selectionState = res.selection_state;
    const accounts = (res.accounts || []).map((a) => ({
      id: a.cuid || a.id || a.account_id || '',
      name: a.name || a.email || a.cuid || a.id || '',
    })).filter((a) => a.id);
    return { ok: true, next: 'account', accounts };
  }
  if (res && res.checkpoint_required) {
    return { ok: true, next: 'checkpoint', url: res.checkpoint_url || '' };
  }
  return { ok: false, error: '验证码未通过，请重试' };
}

async function handleAction(_event, payload) {
  const action = payload && payload.action;
  try {
    if (action === 'restart') { resetState(); return { ok: true }; }
    if (action === 'request_code') {
      resetState();
      const contact = String(payload.contact || '').trim();
      if (!contact) return { ok: false, error: '请输入邮箱或手机号' };
      const tempToken = await flow.startAuth();
      const sent = await flow.sendOtp(tempToken, contact);
      state.tempToken = tempToken;
      state.authState = sent && sent.auth_state;
      console.log('[login] send_otp flow=' + (sent && sent.flow) + ' code_sent=' + JSON.stringify(sent && sent.code_sent));
      if (sent && sent.two_factor_required) return handleOutcome(sent);
      if (!state.authState) return { ok: false, error: '发送验证码失败，请重试' };
      return { ok: true, next: 'code', codeSent: !!(sent && sent.code_sent) };
    }
    if (action === 'verify') {
      const code = String(payload.code || '').trim();
      if (!state.tempToken || !state.authState) return { ok: false, error: '请先重新发送验证码' };
      if (!code) return { ok: false, error: '请输入验证码' };
      const res = await flow.confirmOtp(state.tempToken, state.authState, code);
      if (res && res.auth_state) state.authState = res.auth_state;
      return await handleOutcome(res);
    }
    if (action === 'select_account') {
      if (!state.tempToken || !state.selectionState) return { ok: false, error: '会话已过期，请重新开始' };
      const res = await flow.selectAccount(state.tempToken, state.selectionState, payload.accountId);
      return await handleOutcome(res);
    }
    if (action === 'send_twofactor') {
      const method = methodById(payload.methodId);
      if (!state.tempToken || !state.twoFactorState || !method) return { ok: false, error: '验证方式不可用' };
      if (String(method.type).includes('sms')) await flow.sendTwoFactorCode(state.tempToken, state.twoFactorState, method.id);
      return { ok: true };
    }
    if (action === 'confirm_twofactor') {
      const method = methodById(payload.methodId);
      const code = String(payload.code || '').trim();
      if (!state.tempToken || !state.twoFactorState || !method) return { ok: false, error: '会话已过期，请重新开始' };
      if (!code) return { ok: false, error: '请输入验证码' };
      const res = await flow.confirmTwoFactor(state.tempToken, state.twoFactorState, method.id, code);
      if (res && res.two_factor_required) {
        state.twoFactorState = res.two_factor_state;
        return { ok: true, next: 'twofactor', methods: mapMethods(res.two_factor_methods) };
      }
      return await handleOutcome(res);
    }
    return { ok: false, error: '未知操作' };
  } catch (e) {
    console.error('[login] ' + action + ' failed: ' + e.message);
    return { ok: false, error: e.message || '登录请求失败' };
  }
}

function closeLoginWindow(notifyCancel) {
  const w = loginWin;
  loginWin = null;
  if (w && !w.isDestroyed()) {
    if (notifyCancel && !state.done && onCancelCb) {
      const cb = onCancelCb;
      w.destroy();
      cb();
      return;
    }
    w.destroy();
  }
}

function showLoginWindow({ hyprland = false, onSuccess, onCancel }) {
  if (!ipcReady) {
    ipcMain.handle('muse-login', handleAction);
    ipcMain.handle('muse-login-open-url', (_e, url) => {
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) return shell.openExternal(url).then(() => true, () => false);
      return false;
    });
    ipcReady = true;
  }
  onSuccessCb = onSuccess || null;
  onCancelCb = onCancel || null;
  resetState();
  if (loginWin && !loginWin.isDestroyed()) { loginWin.show(); loginWin.focus(); return loginWin; }
  loginWin = new BrowserWindow({
    width: 900,
    height: 680,
    minWidth: 720,
    minHeight: 480,
    title: 'Muse',
    frame: !hyprland,
    backgroundColor: '#FCFCFC',
    webPreferences: {
      preload: path.join(__dirname, 'login-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  loginWin.loadFile(path.join(__dirname, 'login.html'));
  loginWin.on('close', (e) => {
    if (!state.done && onCancelCb) {
      e.preventDefault();
      closeLoginWindow(true);
    }
  });
  loginWin.on('closed', () => { loginWin = null; });
  return loginWin;
}

function hasOpenLoginWindow() {
  return !!(loginWin && !loginWin.isDestroyed());
}

module.exports = { showLoginWindow, hasOpenLoginWindow, closeLoginWindow };
