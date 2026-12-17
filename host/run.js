#!/usr/bin/env node
// P2/P3 probe: serve the Embed at https://muse.ai, inject real init payload
// from lease_vm, answer bridge requests, optionally send a chat message.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { SHIM, buildInit } = require('./bridge');

const TOKEN_FILE = process.env.MUSE_TOKEN_FILE || path.join(os.homedir(), '.config', 'muse-embed-linux', 'tokens.json');
const HATCH_API = 'https://hatch-api.meta.ai';
const UA = 'HatchWindows/6.27.0.0 (Windows NT 10.0; Win64; x64)';
const CHROMIUM = process.env.CHROMIUM || 'chromium';
const WAIT_MS = parseInt(process.env.WAIT_MS || '20000', 10);
const CHAT_TEXT = process.env.CHAT_TEXT || '';
const VERBOSE = process.env.VERBOSE === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function leaseVm(tokens) {
  const res = await fetch(HATCH_API + '/hatch/lease_vm', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + tokens.abra_access_token, 'X-API-Version': '1.0.0', 'User-Agent': UA, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ hatchling_vm_type: 1, notary_token: true }),
  });
  if (!res.ok) throw new Error('lease_vm HTTP ' + res.status);
  return res.json();
}

async function main() {
  const tokens = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
  if (!tokens.hatch_sess) throw new Error('no hatch_sess in tokens.json; run auth/login.js first');
  let lease;
  let leaseAt = 0;
  if (process.env.MUSE_LEASE_FILE) {
    lease = JSON.parse(fs.readFileSync(process.env.MUSE_LEASE_FILE, 'utf8'));
  } else {
    lease = await leaseVm(tokens);
    leaseAt = Date.now();
  }
  let init = buildInit(tokens, lease);
  console.log('lease ok:', init.vmName, 'gateway=' + init.gatewayUrl.slice(0, 60) + '...', 'notary=' + !!init.noiseNotaryToken);
  let currentCredential = {
    gatewayUrl: init.gatewayUrl,
    vmAuthToken: init.vmAuthToken,
    noiseNotaryToken: init.noiseNotaryToken,
    authTokenExpiresAt: null,
  };

  const origin = spawn('sudo', ['-n', process.execPath, path.join(__dirname, 'origin.js')], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let originOut = '';
  await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error('origin helper timeout: ' + originOut.slice(0, 200))), 8000);
    origin.stdout.on('data', (d) => { originOut += d.toString(); if (originOut.includes('listening')) { clearTimeout(timer); res(); } });
    origin.stderr.on('data', (d) => { originOut += d.toString(); });
    origin.on('exit', (c) => { clearTimeout(timer); rej(new Error('origin exited ' + c + ': ' + originOut.slice(0, 200))); });
  });

  const port = 9400 + Math.floor(Math.random() * 300);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-p2-'));
  const chrome = spawn(CHROMIUM, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--window-size=1280,860',
    '--host-resolver-rules=MAP muse.ai 127.0.0.1', '--ignore-certificate-errors',
    '--remote-debugging-port=' + port, '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore', detached: true });

  const cleanup = () => {
    try { process.kill(-chrome.pid, 'SIGKILL'); } catch {}
    try {
      const opid = parseInt(fs.readFileSync('/tmp/muse-origin.pid', 'utf8').trim(), 10);
      if (opid > 0) require('child_process').execFileSync('sudo', ['-n', 'kill', String(opid)], { stdio: 'ignore' });
    } catch {}
    try { process.kill(-origin.pid, 'SIGKILL'); } catch {}
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  };

  try {
    let list;
    for (let i = 0; i < 60; i++) {
      try { list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json(); if (list.length) break; } catch {}
      await sleep(200);
    }
    if (!list) throw new Error('chromium devtools unreachable');
    const target = list.find((t) => t.type === 'page') || list[0];
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let id = 0;
    const pending = new Map();
    const events = [];
    let onBinding = null;
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      else if (m.method) {
        events.push(m);
        if (m.method === 'Runtime.bindingCalled' && onBinding) onBinding(m.params);
      }
    };
    const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
    const evalx = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.result && r.result.exceptionDetails) return { error: r.result.exceptionDetails.text };
      return r.result && r.result.result ? r.result.result.value : undefined;
    };

    await send('Runtime.enable');
    await send('Network.enable');
    await send('Page.enable');
    await send('Runtime.addBinding', { name: '__nativeSend' });
    await send('Network.setCookie', { name: 'hatch_sess', value: tokens.hatch_sess, domain: '.muse.ai', path: '/', url: 'https://muse.ai/' });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: SHIM });

    // Reuse the cached lease credential. Only re-lease when it is actually old
    // and the operator opted in via MUSE_ALLOW_REFRESH_LEASE=1 (no token hammering).
    const leaseMaxAgeMs = 25 * 60 * 1000;
    const handshake = {
      refreshToken: async (msg) => {
        if (process.env.MUSE_ALLOW_REFRESH_LEASE === '1' && Date.now() - leaseAt > leaseMaxAgeMs) {
          lease = await leaseVm(tokens);
          leaseAt = Date.now();
          const fresh = buildInit(tokens, lease);
          currentCredential = { gatewayUrl: fresh.gatewayUrl, vmAuthToken: fresh.vmAuthToken, noiseNotaryToken: fresh.noiseNotaryToken, authTokenExpiresAt: null };
        }
        return { ok: true, accountSession: msg.accountSession, vmAuthToken: currentCredential.vmAuthToken, authTokenExpiresAt: null, noiseNotaryToken: currentCredential.noiseNotaryToken };
      },
      requestVmToken: async () => ({ ok: true, gatewayUrl: currentCredential.gatewayUrl, vmAuthToken: currentCredential.vmAuthToken, noiseNotaryToken: currentCredential.noiseNotaryToken }),
      gatewayRecoveryNeeded: async (msg) => ({ accountSession: msg.accountSession, status: 'refreshed' }),
      vmWake: async () => ({ ok: true, outcome: 'awake' }),
      requestNameRequirement: async () => ({ ok: true, requiresName: false }),
      requestPasskeyEligibility: async (msg) => ({ status: 'unavailable', accountSession: msg.accountSession }),
      createPasskey: async (msg) => ({ status: 'unavailable', accountSession: msg.accountSession }),
      chatTurnStarted: async (msg) => ({ ok: true, accountSession: msg.accountSession }),
    };
    const handshakeMethod = {
      refreshToken: 'provideTokenRefresh',
      requestVmToken: 'provideVmToken',
      gatewayRecoveryNeeded: 'provideGatewayRecovery',
      vmWake: 'provideVmWake',
      requestNameRequirement: 'provideNameRequirement',
      requestPasskeyEligibility: 'providePasskeyUpsellResult',
      createPasskey: 'providePasskeyUpsellResult',
      chatTurnStarted: 'provideChatTurnStarted',
    };

    onBinding = async (p) => {
      if (p.name !== '__nativeSend') return;
      let env;
      try { env = JSON.parse(p.payload); } catch { return; }
      const payload = JSON.parse(env);
      const name = payload.bridge || 'endoHatch';
      const msg = payload.message || {};
      const action = msg.action;
      if (VERBOSE) console.log('BIND', name, action, JSON.stringify(msg).slice(0, 300));
      if (name === 'endoHatch' && action === 'initCapabilities') {
        // no-op placeholder
      }
      if (name === 'endoHatch' && handshake[action] && msg.id != null) {
        try {
          const reply = await handshake[action](msg);
          console.log('REPLY', action, 'id=' + msg.id);
          const expr = 'window.endoHatch && window.endoHatch.' + handshakeMethod[action] + '(' + JSON.stringify(msg.id) + ',' + JSON.stringify(reply) + ')';
          await evalx(expr);
        } catch (e) {
          console.log('REPLY-ERR', action, e.message);
        }
      }
      if (name === 'endoHatch' && (action === 'localUserMessageSubmitted' || action === 'confirmLocalUserSubmission') && msg.id != null) {
        const ok = action === 'localUserMessageSubmitted';
        const reply = { ok: true, generation: msg.generation, phase: ok ? 'prepared' : 'committed' };
        if (ok) reply.permit = crypto.randomUUID();
        else reply.cancellationGeneration = '0';
        console.log('REPLY', action, 'id=' + msg.id);
        await evalx('window.endoHatch && window.endoHatch.provideLocalUserSubmission(' + JSON.stringify(msg.id) + ',' + JSON.stringify(reply) + ')');
      }
    };

    await send('Page.navigate', { url: 'https://muse.ai/' });

    // Wait for the page's ready message (native replies with init), then init.
    let ready = false;
    for (let i = 0; i < 120; i++) {
      await sleep(500);
      const msgs = await evalx('window.__bridgeMessages || []');
      if (Array.isArray(msgs) && msgs.some((m) => { try { return JSON.parse(m.msg).action === 'ready'; } catch { return false; } })) { ready = true; break; }
    }
    console.log('page ready:', ready);
    let initResult = 'skipped';
    if (ready) {
      initResult = await evalx('(() => { try { return String(window.endoHatch.init(' + JSON.stringify(init) + ')); } catch (e) { return "ERR " + e.message; } })()');
    }
    console.log('init result:', initResult);

    // Wait for workspace.
    let connected = false;
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      const conn = events.some((e) => e.method === 'Runtime.consoleAPICalled' && (e.params.args || []).some((a) => String(a.value || '').includes('"state":"connected"')));
      if (conn) { connected = true; break; }
    }
    console.log('connectionState connected:', connected);
    await sleep(Math.max(2000, Math.min(WAIT_MS, 8000)));

    if (CHAT_TEXT) {
      console.log('--- sending chat message ---');
      const focusOk = await evalx(`(() => { const t = document.querySelector('textarea'); if (!t) return 'no-textarea'; t.focus(); return t.tagName; })()`);
      console.log('focus:', focusOk);
      await send('Input.insertText', { text: CHAT_TEXT });
      await sleep(400);
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      const before = String(await evalx('document.body.innerText') || '');
      let replied = false;
      for (let i = 0; i < 60; i++) {
        await sleep(1000);
        const now = String(await evalx('document.body.innerText') || '');
        const submitted = events.some((e) => e.method === 'Runtime.consoleAPICalled' && (e.params.args || []).some((a) => String(a.value || '').includes('localUserMessageSubmitted')));
        if (now !== before && (submitted || i > 5)) {
          const changed = now.replace(before, '');
          if (now.length > before.length + 40 || submitted) { replied = true; break; }
        }
      }
      const after = String(await evalx('document.body.innerText') || '');
      console.log('message sent/replied:', replied, 'textLen', before.length, '->', after.length);
      console.log('--- page text tail ---');
      console.log(after.slice(-900));
      const acts = events.filter((e) => e.method === 'Runtime.consoleAPICalled').map((e) => (e.params.args || []).map((a) => String(a.value || '')).join(' ')).filter((s) => /localUserMessageSubmitted|confirmLocalUserSubmission|chatTurnStarted|turnFinished/.test(s));
      console.log('chat bridge events:');
      for (const a of acts.slice(-12)) console.log(String(a).slice(0, 300));
    }

    const msgs = await evalx('window.__bridgeMessages || []');
    const counts = {};
    for (const m of msgs || []) {
      try { const a = JSON.parse(m.msg).action || '?'; counts[a] = (counts[a] || 0) + 1; } catch { counts['raw'] = (counts['raw'] || 0) + 1; }
    }
    console.log('--- bridge action counts ---');
    console.log(JSON.stringify(counts));
    if (VERBOSE) {
      for (const m of msgs || []) console.log('BRIDGE', m.name, String(m.msg).slice(0, 400));
    }

    const wsCreated = events.filter((e) => e.method === 'Network.webSocketCreated');
    const ws101 = events.filter((e) => e.method === 'Network.webSocketHandshakeResponseReceived' && e.params.response.status === 101);
    console.log('websockets created=' + wsCreated.length + ' handshake101=' + ws101.length);
    for (const e of wsCreated.slice(0, 3)) console.log('WS', e.params.url.replace(/(auth_token|notary_token)=[^&]+/g, '$1=<redacted>').slice(0, 140));

    const pageErrors = events.filter((e) => e.method === 'Runtime.exceptionThrown').map((e) => (e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description) || e.params.exceptionDetails.text);
    console.log('page errors:', pageErrors.length);
    for (const l of pageErrors.slice(-5)) console.log('PAGEERR', String(l).slice(0, 250));

    const consoleWarns = events.filter((e) => e.method === 'Runtime.consoleAPICalled').map((e) => (e.params.args || []).map((a) => a.value !== undefined ? String(a.value) : (a.description || a.type)).join(' ')).filter((l) => l.includes('debugLog') && (l.includes('failed') || l.includes('warn] [')));
    console.log('--- notable web warnings ---');
    for (const l of consoleWarns.slice(-10)) console.log(String(l).slice(0, 280));

    const text = await evalx('document.body ? document.body.innerText.slice(0, 400) : ""');
    console.log('--- page text head ---');
    console.log(String(text || '').slice(0, 400));

    const shot = await send('Page.captureScreenshot', { format: 'png' });
    if (shot.result && shot.result.data) {
      fs.writeFileSync(path.join(__dirname, 'boot-p2.png'), Buffer.from(shot.result.data, 'base64'));
      console.log('screenshot: host/boot-p2.png');
    }
    ws.close();
  } finally {
    cleanup();
  }
}

main().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
