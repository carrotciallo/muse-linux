// Hatch account credential lifecycle: lease_vm, refresh_access_token, logout.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const HATCH_API = 'https://hatch-api.meta.ai';
const UA = 'HatchWindows/6.27.0.0 (Windows NT 10.0; Win64; x64)';

function loadTokens(tokenFile) {
  try {
    const tokens = JSON.parse(fs.readFileSync(tokenFile, 'utf8'));
    return tokens && typeof tokens === 'object' ? tokens : null;
  } catch (e) {
    return null;
  }
}
function saveTokens(tokenFile, tokens) {
  fs.mkdirSync(path.dirname(tokenFile), { recursive: true, mode: 0o700 });
  const tmp = tokenFile + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(tokens, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, tokenFile);
}
function clearTokens(tokenFile) {
  try { fs.unlinkSync(tokenFile); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}

async function hatchPost(pathName, body, headers) {
  const res = await fetch(HATCH_API + pathName, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Version': '1.0.0',
      'User-Agent': UA,
      Accept: 'application/json',
      ...headers,
    },
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) {
    const err = new Error(pathName + ' HTTP ' + res.status);
    err.status = res.status;
    await res.arrayBuffer().catch(() => {});
    throw err;
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function leaseVmRequest(tokens) {
  if (!tokens || !tokens.abra_access_token) {
    const err = new Error('Not signed in');
    err.status = 401;
    throw err;
  }
  return hatchPost('/hatch/lease_vm', { hatchling_vm_type: 1, notary_token: true }, {
    Authorization: 'Bearer ' + tokens.abra_access_token,
  });
}

async function refreshAccessToken(tokens, tokenFile) {
  if (!tokens || !tokens.refresh_token) {
    const err = new Error('Session expired');
    err.status = 401;
    err.authRejected = true;
    throw err;
  }
  let json;
  try {
    json = await hatchPost('/hatch/refresh_access_token', { refresh_token: tokens.refresh_token }, {});
  } catch (e) {
    if (e.status === 401 || e.status === 403) {
      const err = new Error('Session expired');
      err.status = 401;
      err.authRejected = true;
      throw err;
    }
    throw e;
  }
  if (!json || typeof json.access_token !== 'string' || !json.access_token || typeof json.refresh_token !== 'string' || !json.refresh_token) {
    const err = new Error('Token refresh failed');
    err.transient = true;
    throw err;
  }
  tokens.abra_access_token = json.access_token;
  tokens.refresh_token = json.refresh_token;
  if (typeof json.abra_user_id === 'string' && json.abra_user_id) tokens.abra_user_id = json.abra_user_id;
  tokens.updated_at = new Date().toISOString();
  try { saveTokens(tokenFile, tokens); } catch (e) { console.error('[creds] token save failed: ' + e.message); }
  console.log('[creds] access token refreshed');
  return tokens;
}

async function revokeSession(tokens) {
  if (!tokens || !tokens.abra_access_token) return;
  const body = { logout_reason: 'web_embed' };
  if (tokens.refresh_token) body.refresh_token = tokens.refresh_token;
  try {
    await hatchPost('/hatch/logout', body, { Authorization: 'Bearer ' + tokens.abra_access_token });
  } catch (e) {
    console.log('[creds] logout request failed: ' + e.message);
  }
}

class LeaseManager {
  constructor(tokens, tokenFile) {
    this.tokens = tokens;
    this.tokenFile = tokenFile;
    this.lastLease = null;
    this.lastLeaseAt = 0;
    this.inflight = null;
  }
  async refresh({ force = false, minIntervalMs = 4000 } = {}) {
    if (this.inflight) return this.inflight;
    const now = Date.now();
    if (!force && this.lastLease && now - this.lastLeaseAt < minIntervalMs) return this.lastLease;
    this.inflight = (async () => {
      let lease;
      try {
        lease = await leaseVmRequest(this.tokens);
      } catch (e) {
        if (e.status !== 401) throw e;
        await refreshAccessToken(this.tokens, this.tokenFile);
        lease = await leaseVmRequest(this.tokens);
      }
      this.lastLease = lease;
      this.lastLeaseAt = Date.now();
      return lease;
    })();
    try {
      return await this.inflight;
    } finally {
      this.inflight = null;
    }
  }
}

async function wakeVm({ tokens, vmId, vmName, msg, appRunSessionId }) {
  const retryCount = Math.min(100, Math.max(0, Number.isFinite(msg.retryCount) ? Math.trunc(msg.retryCount) : 0));
  const requested = typeof msg.vmId === 'string' ? msg.vmId : null;
  if (requested && requested !== vmId && requested !== vmName) return { ok: false, outcome: 'not_active_vm' };
  if (!tokens || !tokens.abra_access_token) return { ok: false, outcome: 'no_session' };
  const headers = {
    Authorization: 'Bearer ' + tokens.abra_access_token,
    'X-API-Version': '1.0.0',
    'User-Agent': UA,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (typeof msg.attemptId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(msg.attemptId)) {
    headers['X-Gateway-Connect-Attempt-Id'] = msg.attemptId;
  }
  console.log('[bridge] vmWake request vmId=' + vmId + ' retry=' + retryCount);
  try {
    const res = await fetch(HATCH_API + '/hatch/vm/wake', {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({
        vm_id: vmId,
        retry_count: retryCount,
        wake_trigger: 'embed',
        start_source: 'request_dispatch',
        client_app_session_id: appRunSessionId,
        app_state: 'active',
      }),
    });
    if (res.ok) {
      await res.arrayBuffer().catch(() => {});
      return { ok: true, outcome: 'succeeded' };
    }
    const status = res.status;
    await res.arrayBuffer().catch(() => {});
    return { ok: false, outcome: status === 400 && retryCount === 0 ? 'http_400_awake' : 'http_' + status, status };
  } catch (e) {
    const outcome = e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'timeout' : 'transport_error';
    return { ok: false, outcome };
  }
}

async function handleConnectionCommand(msg, forceRefresh) {
  if (msg.command === 'connection.health') {
    return { ok: true, status: 'observed', health: { native: { state: 'connected', healthy: true, reason: null }, web: [] } };
  }
  if (msg.command === 'connection.repair') {
    const target = msg.params && typeof msg.params === 'object' ? msg.params.target : undefined;
    if (target !== 'native') return { ok: false, error: 'invalid_params' };
    try {
      await forceRefresh();
      return { ok: true, status: 'reconnected' };
    } catch (e) {
      return { ok: false, error: 'unavailable' };
    }
  }
  return { ok: false, error: 'invalid_params' };
}

module.exports = { loadTokens, saveTokens, clearTokens, leaseVmRequest, refreshAccessToken, revokeSession, wakeVm, LeaseManager, handleConnectionCommand, HATCH_API, UA };
