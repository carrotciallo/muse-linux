// Provision the muse.ai hatch_sess cookie from an FRL token.
// Primary path: HTTP-only OIDC graph mint (WebSessionProvisioner).
// Fallback path: Chromium-driven auth.meta.com/hatch/session/bootstrap/ +
// silent authorize, mirroring NativeWebSessionBootstrap when graph mint is refused.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MUSE_WEB = 'https://muse.ai';
const OIDC_APP_ID = '1302642031697155';
const HATCH_UA = 'HatchWindows/6.27.0.0 (Windows NT 10.0; Win64; x64)';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CHROMIUM = process.env.CHROMIUM || 'chromium';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function graphMint(frlToken) {
  const startRes = await fetch(MUSE_WEB + '/api/oidc/start?return_to=/', {
    redirect: 'manual',
    headers: { 'User-Agent': HATCH_UA, Accept: 'application/json' },
  });
  const location = startRes.headers.get('location');
  if (!location) throw new Error('oidc start: no Location (HTTP ' + startRes.status + ')');
  const loc = new URL(location, MUSE_WEB);
  const state = loc.searchParams.get('state');
  const redirectUri = loc.searchParams.get('redirect_uri');
  const codeChallenge = loc.searchParams.get('code_challenge');
  const method = loc.searchParams.get('code_challenge_method') || 'S256';
  if (!state || !redirectUri) throw new Error('oidc start: missing state/redirect_uri');
  const startCookies = startRes.headers.getSetCookie().map((c) => c.split(';')[0]);
  const form = new URLSearchParams({
    app_id: OIDC_APP_ID,
    oidc_callback_uri: redirectUri,
    json_blob: '{"next_url":"https:\\/\\/muse.ai\\/"}',
    code_challenge: codeChallenge || '',
    code_challenge_method: method,
  });
  const mintRes = await fetch('https://meta.graph.meta.com/oidc_callback_uri/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Bearer ' + frlToken, 'User-Agent': HATCH_UA, Accept: 'application/json' },
    body: form.toString(),
  });
  const mintJson = await mintRes.json().catch(() => null);
  if (!mintRes.ok || !mintJson || !mintJson.uri) {
    const err = mintJson && mintJson.error ? mintJson.error.message || mintJson.error : 'HTTP ' + mintRes.status;
    const e = new Error('graph mint failed: ' + String(err).slice(0, 200));
    e.graphRejected = true;
    throw e;
  }
  const code = new URL(mintJson.uri).searchParams.get('code');
  if (!code) throw new Error('graph mint: response uri carries no code');
  const cbRes = await fetch(MUSE_WEB + '/oidc/callback?' + new URLSearchParams({ code, state }), {
    redirect: 'manual',
    headers: { 'User-Agent': HATCH_UA, Cookie: startCookies.join('; ') },
  });
  const hatchSess = cbRes.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.toLowerCase().startsWith('hatch_sess='));
  if (!hatchSess) throw new Error('oidc callback: no hatch_sess cookie (HTTP ' + cbRes.status + ')');
  return hatchSess.slice('hatch_sess='.length);
}

function resolveOriginHelper() {
  let helperPath = path.join(__dirname, 'origin-helper.js');
  if (helperPath.includes('app.asar')) {
    const external = path.join(os.homedir(), 'pi', 'muse-embed-linux', 'auth', 'origin-helper.js');
    if (fs.existsSync(external)) {
      helperPath = external;
    } else {
      const extracted = path.join(os.homedir(), '.config', 'muse-embed-linux', 'origin-helper.js');
      fs.mkdirSync(path.dirname(extracted), { recursive: true, mode: 0o700 });
      fs.writeFileSync(extracted, fs.readFileSync(helperPath));
      helperPath = extracted;
    }
  }
  return helperPath;
}

async function startOriginHelper(frlToken) {
  const helperPath = resolveOriginHelper();
  const args = [helperPath];
  const nodeBin = process.versions.electron
    ? (fs.existsSync('/usr/bin/node') ? '/usr/bin/node' : 'node')
    : process.execPath;
  const useSudo = process.getuid && process.getuid() !== 0;
  const child = spawn(useSudo ? 'sudo' : nodeBin, useSudo ? ['-n', nodeBin, ...args] : args, { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('origin helper did not start' + (out ? ': ' + out.slice(0, 150) : ' (is port 443 busy? does sudo -n work?)'))), 8000);
    child.stdout.on('data', (d) => { out += d.toString(); if (out.includes('listening')) { clearTimeout(timer); resolve(); } });
    child.stderr.on('data', (d) => { out += d.toString(); });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error('origin helper exited ' + code + ': ' + out.slice(0, 200))); });
  });
  child.stdin.end(frlToken + '\n');
  await ready;
  return child;
}

function connectCdp(port) {
  return (async () => {
    let list;
    for (let i = 0; i < 50; i++) {
      try { list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json(); if (list.length) break; } catch { /* not up yet */ }
      await sleep(200);
    }
    if (!list) throw new Error('chromium devtools not reachable');
    const target = list.find((t) => t.type === 'page') || list[0];
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let id = 0;
    const pending = new Map();
    ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
    const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
    const evalx = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true }); return r.result && r.result.result && r.result.result.value; };
    return { ws, send, evalx };
  })();
}

async function bootstrapViaChromium(frlToken) {
  const helper = await startOriginHelper(frlToken);
  const port = 9300 + Math.floor(Math.random() * 400);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-login-'));
  const chrome = spawn(CHROMIUM, [
    '--headless=new', '--no-sandbox', '--disable-gpu',
    '--host-resolver-rules=MAP muse.ai 127.0.0.1', '--ignore-certificate-errors',
    '--remote-debugging-port=' + port, '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore' });
  const cleanup = () => {
    try { chrome.kill(); } catch { /* gone */ }
    try { helper.kill(); } catch { /* gone */ }
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  try {
    const cdp = await connectCdp(port);
    const { ws, send, evalx } = cdp;
    await send('Network.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: MUSE_WEB + '/' });
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      const href = await evalx('location.href');
      if (href && href.startsWith(MUSE_WEB) && i > 3) break;
    }
    const startRes = await fetch(MUSE_WEB + '/api/oidc/start?return_to=/', { redirect: 'manual', headers: { 'User-Agent': BROWSER_UA } });
    for (const raw of startRes.headers.getSetCookie()) {
      const nv = raw.split(';')[0];
      const i = nv.indexOf('=');
      await send('Network.setCookie', { name: nv.slice(0, i), value: nv.slice(i + 1), domain: '.muse.ai', path: '/', url: MUSE_WEB + '/' });
    }
    const loc = startRes.headers.get('location');
    if (!loc) throw new Error('oidc start: no Location');
    const authUrl = new URL(loc, MUSE_WEB);
    authUrl.searchParams.delete('prompt');
    await send('Page.navigate', { url: authUrl.toString() });
    let final = '';
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      final = await evalx('location.href');
      if (final && final.startsWith(MUSE_WEB) && !final.includes('/oidc/callback')) break;
    }
    const cookies = (await send('Network.getAllCookies')).result.cookies;
    const hs = cookies.find((c) => c.name === 'hatch_sess' && c.domain.includes('muse.ai'));
    ws.close();
    if (!hs) throw new Error('bootstrap: no hatch_sess cookie (final ' + String(final).slice(0, 80) + ')');
    return hs.value;
  } finally {
    cleanup();
  }
}

async function provisionWebSession(frlToken) {
  try {
    return { cookie: await graphMint(frlToken), strategy: 'graph_mint' };
  } catch (e) {
    if (!e.graphRejected) throw e;
    try {
      return { cookie: await bootstrapViaChromium(frlToken), strategy: 'auth_meta_bootstrap' };
    } catch (e2) {
      throw new Error(e.message + '; bootstrap fallback failed: ' + e2.message);
    }
  }
}

module.exports = { provisionWebSession, graphMint, bootstrapViaChromium };
