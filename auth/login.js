#!/usr/bin/env node
// Headless login for Muse's native auth flow (hatch-api), replacing the
// Windows native login UI. Interactive: prompts for email + OTP/2FA code.
// Never prints tokens. Saves credentials to ~/.config/muse-embed-linux/tokens.json (0600).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { provisionWebSession } = require('./provision');

const HATCH_API = 'https://hatch-api.meta.ai';
const MUSE_WEB = 'https://muse.ai';
const USER_AGENT = 'HatchWindows/6.27.0.0 (Windows NT 10.0; Win64; x64)';
const TOKEN_DIR = path.join(os.homedir(), '.config', 'muse-embed-linux');
const TOKEN_FILE = path.join(TOKEN_DIR, 'tokens.json');

function rlPrompt(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); resolve(a.trim()); }));
}

async function postJson(pathName, body, { bearer, datr } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    'X-API-Version': '1.0.0',
    'User-Agent': USER_AGENT,
  };
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  if (datr) headers.Cookie = 'datr=' + datr;
  const res = await fetch(HATCH_API + pathName, { method: 'POST', headers, body: JSON.stringify(body ?? {}) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error body */ }
  if (!res.ok) {
    const detail = json && (json.title || json.error || json.message)
      ? (json.title || json.error || json.message) + ': ' + (json.detail || '')
      : text.slice(0, 300);
    throw new Error('POST ' + pathName + ' HTTP ' + res.status + ' ' + detail);
  }
  return json;
}

function saveTokens(tokens) {
  fs.mkdirSync(TOKEN_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(tokens, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(TOKEN_FILE, 0o600);
}

async function fetchVms(abraToken) {
  const res = await fetch(HATCH_API + '/hatch/fetch_vms?notary_token=true', {
    headers: {
      Authorization: 'Bearer ' + abraToken,
      'X-API-Version': '1.0.0',
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    },
  });
  const text = await res.text();
  return { status: res.status, body: text.slice(0, 500) };
}

function hasCredentials(json) {
  return json && json.abra_access_token && json.frl_access_token;
}

async function main() {
  console.log('Muse native login (hatch-api). Credentials stay local; tokens are never printed.');
  const start = await postJson('/hatch/auth/start', {});
  let tempToken = start.access_token;
  if (!tempToken) throw new Error('start: no access_token');
  console.log('auth session started.');

  const contact = await rlPrompt('Email / phone: ');
  if (!contact) throw new Error('no contact point given');

  const sent = await postJson('/hatch/auth/send_otp', {
    contact_point: contact,
    supported_landing_presentations: ['muse_link', 'standard'],
  }, { bearer: tempToken });
  if (sent.registration_state === 'sign_up_on_web') {
    throw new Error('account has no Muse account (sign_up_on_web); create it in the Muse app/web first');
  }
  let authState = sent.auth_state;
  console.log('send_otp: flow=' + (sent.flow ?? '?') +
    ' code_sent=' + JSON.stringify(sent.code_sent ?? null) +
    ' password_login_available=' + JSON.stringify(sent.password_login_available ?? null));
  if (!authState) throw new Error('send_otp: no auth_state');

  let outcome = null;
  for (let attempt = 0; attempt < 3 && !outcome; attempt++) {
    const code = await rlPrompt('Verification code: ');
    const res = await postJson('/hatch/auth/confirm_otp', {
      auth_state: authState,
      otp_code: code,
      supports_account_selection: true,
      supports_reactivation: true,
      supports_inactive_account_labels: true,
      supported_landing_presentations: ['muse_link', 'standard'],
    }, { bearer: tempToken });
    if (hasCredentials(res)) { outcome = res; break; }
    if (res.checkpoint_required) {
      console.log('checkpoint required: open this URL in a browser, complete it, then rerun login:');
      console.log('  ' + res.checkpoint_url);
      return;
    }
    if (res.account_selection_required) {
      console.log('account selection required; accounts:');
      for (const a of res.accounts || []) console.log(' ', a.cuid || a.id || JSON.stringify(a).slice(0, 80), a.name || a.email || '');
      const pick = await rlPrompt('Account id: ');
      const sel = await postJson('/hatch/auth/select_account', {
        selection_state: res.selection_state,
        account_id: pick,
        supports_account_selection: true,
        supports_reactivation: true,
      }, { bearer: tempToken });
      if (hasCredentials(sel)) { outcome = sel; break; }
      if (sel.two_factor_required) { outcome = await handleTwoFactor(sel, tempToken, authState); break; }
      throw new Error('select_account: unexpected response ' + JSON.stringify(Object.keys(sel)));
    }
    if (res.two_factor_required) {
      outcome = await handleTwoFactor(res, tempToken);
      break;
    }
    console.log('confirm_otp: not authenticated (state=' + (res.registration_state || '?') + '), try again');
    authState = res.auth_state || authState;
  }
  if (!outcome) throw new Error('login did not complete');

  const tokens = {
    abra_access_token: outcome.abra_access_token,
    abra_user_id: outcome.abra_user_id,
    frl_access_token: outcome.frl_access_token,
    frl_account_id: outcome.frl_account_id,
    refresh_token: outcome.refresh_token || null,
    user_agent: USER_AGENT,
    updated_at: new Date().toISOString(),
  };
  console.log('authenticated (abra_user_id=' + (tokens.abra_user_id || '?') + ').');
  saveTokens(tokens);
  await finalize(tokens);
}

async function handleTwoFactor(challenge, tempToken) {
  const state = challenge.two_factor_state;
  const methods = challenge.two_factor_methods || [];
  console.log('two-factor required. methods:');
  methods.forEach((m, i) => console.log(' [' + i + '] id=' + m.method_id + ' type=' + m.method_type + ' ' + (m.label || '') + ' ' + (m.display_contact_point || '')));
  const idx = parseInt(await rlPrompt('Method index: '), 10) || 0;
  const method = methods[idx];
  if (!method) throw new Error('no two-factor method selected');
  if (method.method_type && String(method.method_type).includes('sms')) {
    await postJson('/hatch/auth/two_factor/send_code', { two_factor_state: state, method_id: method.method_id }, { bearer: tempToken }).catch(() => {});
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = await rlPrompt('Two-factor code: ');
    const res = await postJson('/hatch/auth/two_factor', {
      two_factor_state: state,
      method_id: method.method_id,
      code,
      supports_reactivation: true,
    }, { bearer: tempToken });
    if (hasCredentials(res)) return res;
    if (res.two_factor_required) { challenge = res; continue; }
    console.log('two_factor: not accepted (state=' + (res.registration_state || '?') + ')');
  }
  throw new Error('two-factor did not complete');
}

async function finalize(tokens) {
  try {
    const ws = await provisionWebSession(tokens.frl_access_token);
    tokens.hatch_sess = ws.cookie;
    tokens.web_session_at = new Date().toISOString();
    const sess = await fetch(MUSE_WEB + '/api/session', {
      headers: { Cookie: 'hatch_sess=' + ws.cookie, Accept: 'application/json', 'User-Agent': USER_AGENT },
    });
    console.log('web session provisioned via ' + ws.strategy + '; /api/session HTTP ' + sess.status);
    tokens.web_session_ok = sess.ok;
  } catch (e) {
    console.log('web session provisioning failed: ' + e.message);
  }
  const vms = await fetchVms(tokens.abra_access_token);
  console.log('hatch-api fetch_vms HTTP ' + vms.status);
  if (vms.status !== 200) console.log('  body: ' + vms.body.replace(/\s+/g, ' ').slice(0, 300));
  saveTokens(tokens);
  console.log('saved credentials to ' + TOKEN_FILE);
}

if (require.main === module) {
  main().catch((e) => { console.error('ERROR: ' + e.message); process.exit(1); });
}

module.exports = { provisionWebSession, fetchVms };
