// Fetches the assistant identity and custom avatar image/video through the
// page's existing Noise gateway connection, and broadcasts data URLs to host UIs.
'use strict';

const fs = require('fs');
const path = require('path');

function buildPageFetch(knownImagePath, knownVideoPath) {
  return `(async () => {
  const KNOWN_IMG = ${JSON.stringify(knownImagePath || '')};
  const KNOWN_VID = ${JSON.stringify(knownVideoPath || '')};
  function findCtx() {
    try {
      const cached = window.__museGatewayCtx;
      if (cached && typeof cached.sendRequest === 'function' && cached.isReady) return cached;
      const rootEl = document.getElementById('root') || document.body;
      if (!rootEl) return null;
      const key = Object.keys(rootEl).find((k) => k.startsWith('__reactContainer$'));
      if (!key) return null;
      const seen = new Set();
      const stack = [rootEl[key]];
      while (stack.length) {
        const f = stack.pop();
        if (!f || seen.has(f)) continue;
        seen.add(f);
        const vals = [f.memoizedProps && f.memoizedProps.value, f.memoizedProps];
        for (const v of vals) {
          if (v && typeof v === 'object' && typeof v.sendRequest === 'function' && v.isReady) {
            window.__museGatewayCtx = v;
            return v;
          }
        }
        if (f.child) stack.push(f.child);
        if (f.sibling) stack.push(f.sibling);
      }
    } catch (e) {}
    return null;
  }
  function normAvatarPath(p) {
    let s = String(p || '').trim();
    while (s.startsWith('/')) s = s.slice(1);
    if (!s || s.includes('..')) return '';
    const parts = s.split('/');
    if (parts.length !== 3 || parts[0] !== 'workspace' || parts[1] !== 'avatars' || !parts[2]) return '';
    return s;
  }
  async function fetchFileBase64(path) {
    if (!path) return '';
    try {
      const stat = await ctx.sendRequest('fs.stat', { path });
      const st = stat && stat.result && typeof stat.result === 'object' ? stat.result : stat;
      const size = st && typeof st.size === 'number' ? st.size : 0;
      if (!st || (st.kind && st.kind !== 'file') || size <= 0 || size > 8 * 1024 * 1024) return '';
      const read = await ctx.sendRequest('fs.read', { path, offset: 0, len: size });
      const rd = read && read.result && typeof read.result === 'object' ? read.result : read;
      return rd && typeof rd.data_base64 === 'string' ? rd.data_base64 : '';
    } catch (e) {
      return '';
    }
  }
  const ctx = findCtx();
  if (!ctx) return { ok: false, error: 'gateway_context_not_found' };
  if (ctx.connectionState !== 'connected') return { ok: false, error: 'not_connected' };
  let identity;
  try {
    identity = await ctx.sendRequest('identity', {});
  } catch (e) {
    return { ok: false, error: 'identity_failed: ' + String((e && e.message) || e).slice(0, 200) };
  }
  const body = identity && typeof identity === 'object' && identity.result && typeof identity.result === 'object' && !Array.isArray(identity.result)
    ? identity.result : identity;
  const avatar = body && typeof body === 'object' && body.avatar && typeof body.avatar === 'object' ? body.avatar : {};
  const name = body && typeof body.name === 'string' ? body.name : '';
  function baseName(p) {
    const s = String(p || '').split(String.fromCharCode(92)).join('/');
    const b = s.split('/').pop() || '';
    const dot = b.lastIndexOf('.');
    return dot > 0 ? b.slice(0, dot) : b;
  }
  function safeStem(s) {
    return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s) && !s.includes('..') ? s : '';
  }
  let imagePath = normAvatarPath(avatar.image_path);
  if (!imagePath) {
    let stem = '';
    if (typeof avatar.canonical_path === 'string' && avatar.canonical_path.trim()) stem = safeStem(baseName(avatar.canonical_path));
    if (!stem && typeof avatar.image_path === 'string' && avatar.image_path.trim()) stem = safeStem(baseName(avatar.image_path));
    if (stem) imagePath = 'workspace/avatars/' + stem + '.webp';
  }
  const imageExists = avatar.image_exists !== false;
  let imageBase64 = '';
  let imageUnchanged = false;
  let mime = 'image/webp';
  if (imageExists && imagePath) {
    const lower = imagePath.toLowerCase();
    if (lower.endsWith('.png')) mime = 'image/png';
    else if (lower.endsWith('.jpeg') || lower.endsWith('.jpg')) mime = 'image/jpeg';
    else if (lower.endsWith('.gif')) mime = 'image/gif';
    if (KNOWN_IMG && imagePath === KNOWN_IMG) {
      imageUnchanged = true;
    } else {
      imageBase64 = await fetchFileBase64(imagePath);
    }
  }
  const variants = avatar.video_variants && typeof avatar.video_variants === 'object' ? avatar.video_variants : {};
  let videoPath = '';
  if (avatar.video_exists !== false) {
    videoPath = normAvatarPath(variants.idle) || normAvatarPath(variants.default);
  }
  let videoBase64 = '';
  let videoUnchanged = false;
  if (videoPath) {
    if (KNOWN_VID && videoPath === KNOWN_VID) videoUnchanged = true;
    else videoBase64 = await fetchFileBase64(videoPath);
  }
  return { ok: true, name, imagePath, imageBase64, imageUnchanged, mime, imageExists, videoPath, videoBase64, videoUnchanged };
})()`;
}

class AvatarService {
  constructor({ getWin, configDir }) {
    this.getWin = getWin;
    this.configDir = configDir || null;
    this.cacheFile = this.configDir ? path.join(this.configDir, 'cache', 'avatar-cache.json') : null;
    this.listeners = [];
    this.current = { name: '', imagePath: '', videoPath: '', src: '', videoSrc: '', mime: '' };
    this.busy = false;
    this.timer = null;
    this.lastRefresh = 0;
    this.loadDiskCache();
  }
  loadDiskCache() {
    if (!this.cacheFile) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
      if (parsed && typeof parsed === 'object' && (parsed.src || parsed.videoSrc)) {
        this.current = {
          name: typeof parsed.name === 'string' ? parsed.name : '',
          imagePath: typeof parsed.imagePath === 'string' ? parsed.imagePath : '',
          videoPath: typeof parsed.videoPath === 'string' ? parsed.videoPath : '',
          src: typeof parsed.src === 'string' ? parsed.src : '',
          videoSrc: typeof parsed.videoSrc === 'string' ? parsed.videoSrc : '',
          mime: typeof parsed.mime === 'string' ? parsed.mime : '',
        };
      }
    } catch (e) { /* no cache yet */ }
  }
  saveDiskCache() {
    if (!this.cacheFile) return;
    const snap = { ...this.current };
    const dir = path.dirname(this.cacheFile);
    const tmp = this.cacheFile + '.tmp.' + process.pid;
    fs.promises.mkdir(dir, { recursive: true, mode: 0o700 })
      .then(() => fs.promises.writeFile(tmp, JSON.stringify(snap), { mode: 0o600 }))
      .then(() => fs.promises.rename(tmp, this.cacheFile))
      .catch(() => {});
  }
  onChange(cb) {
    if (typeof cb === 'function') this.listeners.push(cb);
    if (this.current.src || this.current.videoSrc) {
      try { cb({ ...this.current }); } catch (e) { /* ignore */ }
    }
  }
  emit() {
    for (const cb of this.listeners) {
      try { cb({ ...this.current }); } catch (e) { /* ignore */ }
    }
  }
  async refresh(force) {
    if (this.busy) return null;
    const w = this.getWin();
    if (!w || w.isDestroyed()) return null;
    if (!force && Date.now() - this.lastRefresh < 5000) return null;
    this.busy = true;
    try {
      const knownImg = this.current.src ? this.current.imagePath : '';
      const knownVid = this.current.videoSrc ? this.current.videoPath : '';
      const res = await w.webContents.executeJavaScript(buildPageFetch(knownImg, knownVid));
      this.lastRefresh = Date.now();
      if (!res || !res.ok) {
        if (res && res.error && res.error !== 'gateway_context_not_found' && res.error !== 'not_connected') {
          console.log('[avatar] fetch failed: ' + res.error);
        }
        return null;
      }
      const nextSrc = res.imageUnchanged
        ? this.current.src
        : (res.imageBase64 ? ('data:' + (res.mime || 'image/webp') + ';base64,' + res.imageBase64) : '');
      const nextVideo = res.videoUnchanged
        ? this.current.videoSrc
        : (res.videoBase64 ? ('data:video/mp4;base64,' + res.videoBase64) : '');
      const changed = nextSrc !== this.current.src || nextVideo !== this.current.videoSrc || res.name !== this.current.name || res.imagePath !== this.current.imagePath || res.videoPath !== this.current.videoPath;
      this.current = {
        name: res.name || '',
        imagePath: res.imagePath || '',
        videoPath: res.videoPath || '',
        src: nextSrc,
        videoSrc: nextVideo,
        mime: res.mime || '',
      };
      if (changed) {
        console.log('[avatar] ' + (nextSrc ? 'custom avatar ' + res.imagePath : 'fallback avatar; image_exists=' + res.imageExists) + (nextVideo ? ' + idle clip ' + res.videoPath : '') + (res.name ? ' name=' + res.name : ''));
        this.saveDiskCache();
        this.emit();
      }
      return this.current;
    } catch (e) {
      console.log('[avatar] refresh failed: ' + String((e && e.message) || e).slice(0, 200));
      return null;
    } finally {
      this.busy = false;
    }
  }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { this.refresh().catch(() => {}); }, 120000);
    if (this.timer.unref) this.timer.unref();
    setTimeout(() => { this.refresh(true).catch(() => {}); }, 1500);
  }
  stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }
  snapshot() {
    return { ...this.current };
  }
}
module.exports = { AvatarService };
