// https://muse.ai protocol handler: cached local embed assets (with ETag &
// Cache-Control for V8 bytecode caching), keep-alive Node https proxy with
// injected hatch_sess cookie, bounded GET response LRU cache, and offline stub.
'use strict';
const fs = require('fs');
const https = require('https');
const path = require('path');

const KEEP_ALIVE_AGENT = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30000,
  maxSockets: 24,
  maxFreeSockets: 12,
});

const MAX_CACHE_ITEM_BYTES = 8 * 1024 * 1024;
const MAX_CACHE_TOTAL_BYTES = 64 * 1024 * 1024;

function isStatic(pathname) {
  return pathname === '/' || pathname === '/index.html' || pathname === '/metaconfig.json' || pathname.startsWith('/i18n/');
}

function parseMaxAgeSec(cacheControl) {
  if (!cacheControl || /no-store|no-cache|private/i.test(cacheControl)) return 0;
  const m = /max-age=(\d+)/i.exec(cacheControl);
  return m ? Number(m[1]) || 0 : 0;
}

function proxyTo(url, method, headers, body) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method,
      agent: KEEP_ALIVE_AGENT,
      headers: { ...headers, host: url.hostname },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (body && body.length) req.write(body);
    req.end();
  });
}

function installProtocol({ session, getTokens, OFFLINE, EMBED, MIME, offlineStubPath }) {
  const staticMeta = new Map();
  const smallStaticBuf = new Map();
  const responseCache = new Map();
  let cacheBytes = 0;

  function cacheGet(key) {
    const entry = responseCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      responseCache.delete(key);
      cacheBytes -= entry.size;
      return null;
    }
    // Refresh LRU order
    responseCache.delete(key);
    responseCache.set(key, entry);
    return entry;
  }

  function cacheSet(key, status, headers, body, ttlSec) {
    if (!body || body.length === 0 || body.length > MAX_CACHE_ITEM_BYTES || ttlSec <= 0) return;
    if (responseCache.has(key)) {
      cacheBytes -= responseCache.get(key).size;
      responseCache.delete(key);
    }
    while (cacheBytes + body.length > MAX_CACHE_TOTAL_BYTES && responseCache.size > 0) {
      const oldestKey = responseCache.keys().next().value;
      const oldest = responseCache.get(oldestKey);
      responseCache.delete(oldestKey);
      cacheBytes -= oldest.size;
    }
    responseCache.set(key, {
      status,
      headers,
      body,
      size: body.length,
      expiresAt: Date.now() + Math.min(ttlSec, 3600) * 1000,
    });
    cacheBytes += body.length;
  }

  session.defaultSession.protocol.handle('https', async (request) => {
    const url = new URL(request.url);
    if (OFFLINE) {
      if (url.hostname === 'muse.ai' && (url.pathname === '/' || url.pathname === '/index.html')) {
        return new Response(fs.readFileSync(offlineStubPath), { status: 200, headers: { 'content-type': MIME['.html'] } });
      }
      return new Response('offline', { status: 404 });
    }
    if (url.hostname === 'muse.ai' && isStatic(url.pathname)) {
      const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const file = path.join(EMBED, rel);
      if (!file.startsWith(EMBED)) return new Response('not found', { status: 404 });
      let meta = staticMeta.get(file);
      if (!meta) {
        if (!fs.existsSync(file)) return new Response('not found', { status: 404 });
        const stat = fs.statSync(file);
        meta = {
          size: stat.size,
          etag: '"' + stat.size.toString(16) + '-' + Math.trunc(stat.mtimeMs).toString(16) + '"',
          mime: MIME[path.extname(file)] || 'application/octet-stream',
        };
        staticMeta.set(file, meta);
      }
      const inm = request.headers.get('if-none-match');
      const staticHeaders = {
        'content-type': meta.mime,
        'content-length': String(meta.size),
        'etag': meta.etag,
        'cache-control': 'public, max-age=31536000, immutable',
      };
      if (inm && inm === meta.etag) {
        return new Response(null, { status: 304, headers: staticHeaders });
      }
      if (rel === 'index.html') {
        return new Response(fs.createReadStream(file), { status: 200, headers: staticHeaders });
      }
      let buf = smallStaticBuf.get(file);
      if (!buf) {
        buf = fs.readFileSync(file);
        smallStaticBuf.set(file, buf);
      }
      return new Response(buf, { status: 200, headers: staticHeaders });
    }
    // Drop high-frequency Falco telemetry posts locally so clicks never stall sockets.
    if (url.hostname === 'muse.ai' && url.pathname === '/api/falco') {
      return new Response(null, { status: 204 });
    }
    const isGet = request.method === 'GET';
    const cacheKey = isGet ? url.href : '';
    if (isGet) {
      const hit = cacheGet(cacheKey);
      if (hit) return new Response(hit.body, { status: hit.status, headers: hit.headers });
    }

    const headers = {};
    request.headers.forEach((v, k) => {
      if (k.toLowerCase() === 'accept-encoding') return;
      headers[k] = v;
    });
    headers['accept-encoding'] = 'identity';
    const tokens = getTokens();
    if (url.hostname === 'muse.ai') {
      if (tokens && tokens.hatch_sess) {
        headers.cookie = headers.cookie ? headers.cookie + '; hatch_sess=' + tokens.hatch_sess : 'hatch_sess=' + tokens.hatch_sess;
      }
      if (!headers.origin) headers.origin = 'https://muse.ai';
      if (!headers.referer) headers.referer = 'https://muse.ai/';
      if (!headers['sec-fetch-site']) headers['sec-fetch-site'] = 'same-origin';
      if (!headers['sec-fetch-mode']) headers['sec-fetch-mode'] = 'cors';
      if (!headers['sec-fetch-dest']) headers['sec-fetch-dest'] = 'empty';
    }
    const body = request.method === 'GET' || request.method === 'HEAD' ? null : Buffer.from(await request.arrayBuffer());
    const up = await proxyTo(url, request.method, headers, body);
    const outHeaders = {};
    for (const [k, v] of Object.entries(up.headers)) {
      if (k === 'content-encoding' || k === 'content-length' || k === 'transfer-encoding' || k === 'connection') continue;
      if (Array.isArray(v)) outHeaders[k] = v.join(', ');
      else if (v != null) outHeaders[k] = String(v);
    }
    if (isGet && up.status === 200) {
      const ttl = parseMaxAgeSec(outHeaders['cache-control']);
      const ct = String(outHeaders['content-type'] || '');
      const cacheableAsset = ttl > 0 || /^(image|font)\//i.test(ct);
      if (cacheableAsset) cacheSet(cacheKey, up.status, outHeaders, up.body, ttl || 600);
    }
    return new Response(up.body, { status: up.status, headers: outHeaders });
  });
}

module.exports = { installProtocol };
