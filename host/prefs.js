// Per-account persistence for page preferences and durable caches, mirroring
// Muse.Core.Embed.EmbedPreferences and EmbedDurableCache file formats.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PREF_PREFIX = 'hatch:preference:';
const MAX_KEY = 128;
const MAX_VALUE = 3800;
const MAX_ENTRIES = 32;
const MAX_CACHE_BYTES = 4194304;
const CACHE_NAMES = new Set(['chat:main-transcript', 'avatar:manifest', 'avatar:image']);

function ownerFor(userId) {
  if (!userId) return null;
  return crypto.createHash('sha256').update(String(userId)).digest('hex').slice(0, 16).toUpperCase();
}
function viewerKeyFor(userId) {
  if (!userId) return null;
  const h = crypto.createHash('sha256').update('hatch-layout-user-v1:' + String(userId)).digest('hex').slice(0, 32).toUpperCase();
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20, 32);
}
function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (e) {
    return null;
  }
}
function writeJsonAtomicSync(file, value) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = file + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}
async function writeJsonAtomicAsync(file, value) {
  const dir = path.dirname(file);
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = file + '.tmp.' + process.pid + '.' + Date.now();
  await fs.promises.writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
  try { await fs.promises.chmod(tmp, 0o600); } catch (e) { /* ignore */ }
  await fs.promises.rename(tmp, file);
}

class PrefsStore {
  constructor(configDir, getUserId) {
    this.prefFile = path.join(configDir, 'preferences.json');
    this.cacheFile = path.join(configDir, 'durable-cache.json');
    this.getUserId = getUserId;
    this.prefs = { owner: null, values: {} };
    this.cache = { owner: null, entries: {} };
    this.prefTimer = null;
    this.cacheTimer = null;
    this.prefDirty = false;
    this.cacheDirty = false;
    this.loadPrefs();
    this.loadCache();
  }
  get owner() { return ownerFor(this.getUserId()); }
  get viewerKey() { return viewerKeyFor(this.getUserId()); }

  schedulePrefSave() {
    this.prefDirty = true;
    if (this.prefTimer) clearTimeout(this.prefTimer);
    this.prefTimer = setTimeout(() => {
      this.prefTimer = null;
      if (!this.prefDirty || !this.prefs.owner) return;
      this.prefDirty = false;
      const snap = { version: 1, owner: this.prefs.owner, values: { ...this.prefs.values } };
      writeJsonAtomicAsync(this.prefFile, snap).catch((e) => console.error('[prefs] save failed: ' + e.message));
    }, 350);
  }
  scheduleCacheSave() {
    this.cacheDirty = true;
    if (this.cacheTimer) clearTimeout(this.cacheTimer);
    this.cacheTimer = setTimeout(() => {
      this.cacheTimer = null;
      if (!this.cacheDirty || !this.cache.owner) return;
      this.cacheDirty = false;
      const snap = { version: 1, owner: this.cache.owner, entries: { ...this.cache.entries } };
      writeJsonAtomicAsync(this.cacheFile, snap).catch((e) => console.error('[prefs] cache save failed: ' + e.message));
    }, 500);
  }
  flushSync() {
    if (this.prefTimer) { clearTimeout(this.prefTimer); this.prefTimer = null; }
    if (this.cacheTimer) { clearTimeout(this.cacheTimer); this.cacheTimer = null; }
    if (this.prefDirty && this.prefs.owner) {
      this.prefDirty = false;
      try { writeJsonAtomicSync(this.prefFile, { version: 1, owner: this.prefs.owner, values: this.prefs.values }); } catch (e) { /* ignore */ }
    }
    if (this.cacheDirty && this.cache.owner) {
      this.cacheDirty = false;
      try { writeJsonAtomicSync(this.cacheFile, { version: 1, owner: this.cache.owner, entries: this.cache.entries }); } catch (e) { /* ignore */ }
    }
  }

  loadPrefs() {
    const raw = readJson(this.prefFile);
    if (!raw || raw.version !== 1 || typeof raw.owner !== 'string' || !raw.values || typeof raw.values !== 'object') return;
    const values = {};
    for (const [k, v] of Object.entries(raw.values)) {
      if (Object.keys(values).length >= MAX_ENTRIES) break;
      if (typeof k === 'string' && k.length <= MAX_KEY && k.startsWith(PREF_PREFIX) && typeof v === 'string' && v.length <= MAX_VALUE) values[k] = v;
    }
    this.prefs = { owner: raw.owner, values };
  }
  loadCache() {
    const raw = readJson(this.cacheFile);
    if (!raw || raw.version !== 1 || typeof raw.owner !== 'string' || !raw.entries || typeof raw.entries !== 'object') return;
    const entries = {};
    for (const [k, v] of Object.entries(raw.entries)) {
      if (CACHE_NAMES.has(k) && typeof v === 'string' && Buffer.byteLength(v, 'utf8') <= MAX_CACHE_BYTES) entries[k] = v;
    }
    this.cache = { owner: raw.owner, entries };
  }
  setPreference(key, value) {
    const owner = this.owner;
    if (!owner) return false;
    if (typeof key !== 'string' || key.length > MAX_KEY || !key.startsWith(PREF_PREFIX)) return false;
    if (typeof value !== 'string' || value.length > MAX_VALUE) return false;
    if (this.prefs.owner !== owner) this.prefs = { owner, values: {} };
    if (!(key in this.prefs.values) && Object.keys(this.prefs.values).length >= MAX_ENTRIES) return false;
    if (this.prefs.values[key] === value) return true;
    this.prefs.values[key] = value;
    this.schedulePrefSave();
    return true;
  }
  setCache(name, value, confidential) {
    const owner = this.owner;
    if (!owner || typeof name !== 'string' || !CACHE_NAMES.has(name)) return false;
    if (this.cache.owner !== owner) this.cache = { owner, entries: {} };
    if (value == null || confidential || typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > MAX_CACHE_BYTES) {
      delete this.cache.entries[name];
    } else {
      if (this.cache.entries[name] === value) return true;
      this.cache.entries[name] = value;
    }
    this.scheduleCacheSave();
    return true;
  }
  applyToInit(init) {
    const owner = this.owner;
    init.layoutViewerKey = this.viewerKey;
    init.durablePreferences = owner && this.prefs.owner === owner ? { ...this.prefs.values } : {};
    init.durableCaches = owner && this.cache.owner === owner ? { ...this.cache.entries } : {};
  }
}

module.exports = { PrefsStore };
