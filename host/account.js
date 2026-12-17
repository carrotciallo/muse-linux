// Hatch account API features ported from Muse.Auth / Embed (subscription,
// viewer name, invite reveal, Muse Mail email addresses, CVM waitlist).
'use strict';
const { HATCH_API, UA, refreshAccessToken } = require('./creds');

function parseBody(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch (e) { return null; }
}

async function accountCall(tokens, tokenFile, method, pathAndQuery, body) {
  if (!tokens || !tokens.abra_access_token) {
    const err = new Error('Account unavailable');
    err.status = 401;
    throw err;
  }
  const once = () => fetch(HATCH_API + pathAndQuery, {
    method,
    headers: {
      Authorization: 'Bearer ' + tokens.abra_access_token,
      'X-API-Version': '1.0.0',
      'User-Agent': UA,
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let res = await once();
  if (res.status === 401 && tokens.refresh_token) {
    await res.arrayBuffer().catch(() => {});
    await refreshAccessToken(tokens, tokenFile);
    res = await once();
  }
  const text = await res.text();
  return { status: res.status, body: parseBody(text) };
}

function problemType(body) {
  const t = body && typeof body === 'object' && typeof body.type === 'string' ? body.type : null;
  return t && /^[0-9a-z_]{1,64}$/.test(t) ? t : null;
}

function passThrough(result) {
  return { ok: true, status: result.status, body: result.body };
}

async function fetchSubscription(tokens, tokenFile, includeAgreement) {
  try {
    const r = await accountCall(tokens, tokenFile, 'GET', includeAgreement ? '/hatch/subscription?include=agreement' : '/hatch/subscription');
    if (r.status === 200 && r.body != null) return { ok: true, subscription: r.body };
    const out = { ok: false, error: 'Could not load subscription' };
    const type = problemType(r.body);
    if (type) out.type = type;
    return out;
  } catch (e) {
    console.error('[account] subscription failed: ' + e.message);
    return { ok: false, error: 'Could not load subscription' };
  }
}

const SUBSCRIPTION_CHANGES = new Set(['cancel', 'reactivate', 'revoke_and_refund']);

async function subscriptionOffer(tokens, tokenFile, msg) {
  let method = 'GET';
  let pathAndQuery = null;
  let body;
  const kind = msg.kind;
  if (kind === 'planOffer') pathAndQuery = '/hatch/onboarding_statuses';
  else if (kind === 'catalog') pathAndQuery = '/hatch/subscription/catalog' + (msg.isCvm === true ? '?is_cvm=true' : '');
  else if (kind === 'claim') { method = 'POST'; pathAndQuery = '/hatch/subscription/change'; body = { action: 'claim_complimentary' }; }
  else if (kind === 'change' && SUBSCRIPTION_CHANGES.has(msg.change)) { method = 'POST'; pathAndQuery = '/hatch/subscription/change'; body = { action: msg.change }; }
  if (!pathAndQuery) return { ok: false, error: 'Account unavailable' };
  try {
    const r = await accountCall(tokens, tokenFile, method, pathAndQuery, body);
    if (kind !== 'planOffer') return passThrough(r);
    if (r.status !== 200 || !r.body || typeof r.body !== 'object' || Array.isArray(r.body)) {
      return { ok: true, status: 502, body: null };
    }
    return {
      ok: true,
      status: 200,
      body: {
        has_offer: r.body.is_vm_type_plan_required === false,
        has_linked_wearables: r.body.hatch_wearables_linked === true,
      },
    };
  } catch (e) {
    console.error('[account] subscriptionOffer failed: ' + e.message);
    return { ok: false, error: 'Subscription offer request failed' };
  }
}

async function nameRequirement(tokens, tokenFile, locale) {
  const loc = typeof locale === 'string' && /^[a-z]{2}_[A-Z]{2}$/.test(locale) ? locale : 'en_US';
  try {
    const r = await accountCall(tokens, tokenFile, 'GET', '/hatch/onboarding_statuses?locale=' + encodeURIComponent(loc));
    if (r.status !== 200 || !r.body || typeof r.body !== 'object') {
      return { ok: false, error: 'Could not load the name requirement' };
    }
    const requiresName = r.body.requires_name === true;
    const d = r.body.name_dialog;
    const nameDialog = d && typeof d === 'object' && typeof d.title === 'string' && typeof d.subtitle === 'string'
      ? { title: d.title, subtitle: d.subtitle } : null;
    return { ok: true, requiresName, nameDialog };
  } catch (e) {
    console.error('[account] nameRequirement failed: ' + e.message);
    return { ok: false, error: 'Could not load the name requirement' };
  }
}

async function saveViewerName(tokens, tokenFile, msg) {
  const first = msg.firstName;
  const last = msg.lastName;
  if (typeof first !== 'string' || typeof last !== 'string' || first.length > 1024 || last.length > 1024) {
    return { ok: false, error: 'Account unavailable' };
  }
  try {
    const r = await accountCall(tokens, tokenFile, 'POST', '/hatch/viewer/name', { first_name: first, last_name: last });
    if (r.status === 204) return { ok: true };
    const out = { ok: false, status: r.status };
    if (r.body && typeof r.body === 'object') {
      if (typeof r.body.type === 'string') out.type = r.body.type;
      if (typeof r.body.detail === 'string') out.detail = r.body.detail;
    }
    return out;
  } catch (e) {
    console.error('[account] saveViewerName failed: ' + e.message);
    return { ok: false, error: 'Viewer name save failed' };
  }
}

function inviteValid(code) {
  return typeof code === 'string' && /^[0-9A-Z]{6,16}$/.test(code);
}

function inviteReveal(msg, userId, saved) {
  if (!inviteValid(msg.code) || typeof msg.mark !== 'boolean') return { ok: false, error: 'Invite account unavailable' };
  if (msg.mark === true) {
    saved.revealedInvite = { userId, code: msg.code };
    return { ok: true, isRevealed: true, changed: saved };
  }
  const reveal = saved.revealedInvite;
  return { ok: true, isRevealed: !!(reveal && inviteValid(msg.code) && reveal.userId === userId && reveal.code === msg.code) };
}

function vmTargets(msg, vm) {
  const env = typeof msg.environmentId === 'string' ? msg.environmentId.toLowerCase() : null;
  if (!env) return false;
  if (env === (vm.vmId || '').toLowerCase() || env === (vm.vmName || '').toLowerCase()) return true;
  try {
    const host = new URL(vm.vmWsUrl).hostname.toLowerCase().split('.')[0];
    if (host && host === env) return true;
  } catch (e) { /* bad url */ }
  return msg.operation === 'availability' && env === (vm.vmName || '').toLowerCase();
}

async function hatchEmail(tokens, tokenFile, msg, vm) {
  if (!vmTargets(msg, vm) || typeof msg.environmentId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(msg.environmentId)) {
    return { ok: false, error: 'Account unavailable' };
  }
  const env = msg.environmentId.toLowerCase();
  const q = 'environment_id=' + encodeURIComponent(env);
  let method;
  let pathAndQuery;
  let body;
  const op = msg.operation;
  if (op === 'list') {
    method = 'GET';
    pathAndQuery = '/hatch/email/addresses/owners?' + q + '&limit=100';
    if (msg.after !== undefined) {
      if (typeof msg.after !== 'string' || !msg.after || msg.after.length > 1024) return { ok: false, error: 'Account unavailable' };
      pathAndQuery += '&after=' + encodeURIComponent(msg.after);
    }
  } else if (op === 'verify') {
    const email = typeof msg.emailAddress === 'string' ? msg.emailAddress.trim() : '';
    if (!email || email.length > 320) return { ok: false, error: 'Account unavailable' };
    method = 'POST';
    pathAndQuery = '/hatch/email/addresses/owners/challenges';
    body = { environment_id: env, email_address: email };
  } else if (op === 'revoke') {
    const id = msg.ownerId;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(id)) return { ok: false, error: 'Account unavailable' };
    method = 'DELETE';
    pathAndQuery = '/hatch/email/addresses/owners/' + id + '?' + q;
  } else if (op === 'availability') {
    if (typeof msg.handle !== 'string' || !msg.handle || msg.handle.length > 320) return { ok: false, error: 'Account unavailable' };
    method = 'GET';
    pathAndQuery = '/hatch/email/mailbox/address-availability?' + q + '&handles=' + encodeURIComponent(JSON.stringify([msg.handle]));
  } else if (op === 'update_name') {
    if (typeof msg.name !== 'string' || !msg.name || msg.name.length > 512) return { ok: false, error: 'Account unavailable' };
    method = 'PATCH';
    pathAndQuery = '/hatch/email/mailbox';
    body = { environment_id: env, name: msg.name };
  } else {
    return { ok: false, error: 'Account unavailable' };
  }
  try {
    return passThrough(await accountCall(tokens, tokenFile, method, pathAndQuery, body));
  } catch (e) {
    console.error('[account] hatchEmail failed: ' + e.message);
    return { ok: false, error: 'Muse Mail request failed' };
  }
}

async function cvmAccount(tokens, tokenFile, action, msg) {
  let method;
  let pathAndQuery;
  if (action === 'cvmWaitlistRequest') {
    if (msg.method === 'GET') { method = 'GET'; pathAndQuery = '/hatch/cvm/waitlist'; }
    else if (msg.method === 'POST') { method = 'POST'; pathAndQuery = '/hatch/cvm/waitlist/join'; }
  } else if (action === 'cvmValuePropsRequest') {
    method = 'GET';
    pathAndQuery = msg.resource === 'loadingVideo' ? '/hatch/cvm_loading_video' : '/hatch/cvm_value_props';
  }
  if (!method) return { ok: false, error: 'Account unavailable' };
  try {
    return passThrough(await accountCall(tokens, tokenFile, method, pathAndQuery, undefined));
  } catch (e) {
    console.error('[account] ' + action + ' failed: ' + e.message);
    return { ok: false, error: action === 'cvmValuePropsRequest' ? 'CVM value props request failed' : 'CVM waitlist request failed' };
  }
}

module.exports = { accountCall, fetchSubscription, subscriptionOffer, nameRequirement, saveViewerName, inviteReveal, hatchEmail, cvmAccount };
