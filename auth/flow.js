// Interactive Muse native login flow helpers used by the Electron login window.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { provisionWebSession } = require('./provision');

const HATCH_API = 'https://hatch-api.meta.ai';
const MUSE_WEB = 'https://muse.ai';
const USER_AGENT = 'HatchWindows/6.27.0.0 (Windows NT 10.0; Win64; x64)';
const TOKEN_DIR = path.join(os.homedir(), '.config', 'muse-embed-linux');
const TOKEN_FILE = path.join(TOKEN_DIR, 'tokens.json');

async function postJson(pathName, body, bearer) {
  const headers = { 'Content-Type': 'application/json', 'X-API-Version': '1.0.0', 'User-Agent': USER_AGENT };
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  const res = await fetch(HATCH_API + pathName, { method: 'POST', headers, body: JSON.stringify(body ?? {}) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { /* non-JSON */ }
  if (!res.ok) {
    const detail = json && (json.title || json.error || json.message) ? (json.title || json.error || json.message) + ': ' + (json.detail || '') : text.slice(0, 300);
    throw new Error(pathName.split('/').pop() + ' HTTP ' + res.status + ' ' + detail.trim());
  }
  return json;
}
function hasCredentials(json) {
  return !!(json && json.abra_access_token && json.frl_access_token);
}
function saveTokens(file, tokens) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(tokens, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

async function startAuth() {
  const start = await postJson('/hatch/auth/start', {});
  if (!start || !start.access_token) throw new Error('start: no access_token');
  return start.access_token;
}
async function sendOtp(tempToken, contact) {
  const sent = await postJson('/hatch/auth/send_otp', {
    contact_point: contact,
    supported_landing_presentations: ['muse_link', 'standard'],
  }, tempToken);
  if (sent && sent.registration_state === 'sign_up_on_web') {
    throw new Error('该账号还没有 Muse 账号，请先在 Muse 应用中注册');
  }
  return sent;
}
async function confirmOtp(tempToken, authState, code) {
  return postJson('/hatch/auth/confirm_otp', {
    auth_state: authState,
    otp_code: code,
    supports_account_selection: true,
    supports_reactivation: true,
    supports_inactive_account_labels: true,
    supported_landing_presentations: ['muse_link', 'standard'],
  }, tempToken);
}
async function selectAccount(tempToken, selectionState, accountId) {
  return postJson('/hatch/auth/select_account', {
    selection_state: selectionState,
    account_id: accountId,
    supports_account_selection: true,
    supports_reactivation: true,
  }, tempToken);
}
async function sendTwoFactorCode(tempToken, twoFactorState, methodId) {
  return postJson('/hatch/auth/two_factor/send_code', {
    two_factor_state: twoFactorState,
    method_id: methodId,
  }, tempToken).catch(() => null);
}
async function confirmTwoFactor(tempToken, twoFactorState, methodId, code) {
  return postJson('/hatch/auth/two_factor', {
    two_factor_state: twoFactorState,
    method_id: methodId,
    code,
    supports_reactivation: true,
  }, tempToken);
}

async function finalize(tokens, tokenFile) {
  const stored = {
    abra_access_token: tokens.abra_access_token,
    abra_user_id: tokens.abra_user_id,
    frl_access_token: tokens.frl_access_token,
    frl_account_id: tokens.frl_account_id,
    refresh_token: tokens.refresh_token || null,
    user_agent: USER_AGENT,
    updated_at: new Date().toISOString(),
  };
  saveTokens(tokenFile, stored);
  let warning = null;
  try {
    const ws = await provisionWebSession(stored.frl_access_token);
    stored.hatch_sess = ws.cookie;
    stored.web_session_at = new Date().toISOString();
    const sess = await fetch(MUSE_WEB + '/api/session', {
      headers: { Cookie: 'hatch_sess=' + ws.cookie, Accept: 'application/json', 'User-Agent': USER_AGENT },
    }).catch(() => null);
    stored.web_session_ok = !!(sess && sess.ok);
    console.log('[login] web session provisioned via ' + ws.strategy + '; /api/session ' + (sess ? sess.status : 'network error'));
  } catch (e) {
    warning = '登录已保存，但创建网页会话失败：' + e.message;
    console.warn('[login] web session provisioning failed: ' + e.message);
  }
  saveTokens(tokenFile, stored);
  return { tokens: stored, warning };
}

module.exports = {
  HATCH_API, MUSE_WEB, USER_AGENT, TOKEN_DIR, TOKEN_FILE,
  postJson, hasCredentials, saveTokens, startAuth, sendOtp, confirmOtp,
  selectAccount, sendTwoFactorCode, confirmTwoFactor, finalize,
};
