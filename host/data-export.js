// Native endoDataExport handler: streams a base64 archive into a temp zip,
// then asks the user where to save it (ported from Muse.Core.Embed.DataExport).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { app, dialog } = require('electron');

const MAX_CHUNK_BASE64 = 12582912;
const MAX_ARCHIVE_BYTES = 4294967296;
const IDLE_LIMIT_MS = 5 * 60 * 1000;

class DataExport {
  constructor() {
    this.active = null;
  }

  cleanup(archive) {
    if (!archive) return;
    if (archive.timer) clearTimeout(archive.timer);
    try { if (archive.fd !== null) fs.closeSync(archive.fd); } catch (e) { /* closed */ }
    archive.fd = null;
    try { fs.rmSync(archive.folder, { recursive: true, force: true }); } catch (e) { console.warn('[data-export] cleanup failed: ' + e.message); }
  }

  reset() {
    const active = this.active;
    this.active = null;
    if (active) this.cleanup(active);
  }

  drop() {
    if (!this.active) return;
    const active = this.active;
    this.active = null;
    this.cleanup(active);
  }

  touch(archive) {
    if (archive.timer) clearTimeout(archive.timer);
    archive.timer = setTimeout(() => {
      if (this.active === archive) {
        console.warn('[data-export] dropped: idle');
        this.drop();
      }
    }, IDLE_LIMIT_MS);
  }

  async handle(msg, win) {
    if (!msg || typeof msg !== 'object') return { ok: false };
    const action = typeof msg.action === 'string' ? msg.action : '';
    const id = typeof msg.id === 'string' ? msg.id : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return { ok: false };
    if (action === 'discard') {
      if (this.active && this.active.id === id) this.drop();
      return { ok: true };
    }
    if (action === 'begin') {
      if (this.active) return { ok: false };
      const folder = path.join(os.tmpdir(), 'muse-export-' + crypto.randomUUID().replace(/-/g, ''));
      try {
        fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
        const archivePath = path.join(folder, 'archive.zip');
        const fd = fs.openSync(archivePath, 'wx', 0o600);
        const archive = { id, folder, archivePath, fd, bytes: 0, timer: null };
        this.touch(archive);
        this.active = archive;
        return { ok: true };
      } catch (e) {
        try { fs.rmSync(folder, { recursive: true, force: true }); } catch (e2) { /* ignore */ }
        console.warn('[data-export] begin failed: ' + e.message);
        return { ok: false };
      }
    }
    const archive = this.active;
    if (!archive || archive.id !== id) return { ok: false };
    this.touch(archive);
    if (action === 'write') {
      const b64 = msg.dataBase64;
      if (typeof b64 !== 'string' || b64.length > MAX_CHUNK_BASE64 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) {
        this.drop();
        return { ok: false };
      }
      let data;
      try { data = Buffer.from(b64, 'base64'); } catch (e) { this.drop(); return { ok: false }; }
      if (archive.bytes + data.length > MAX_ARCHIVE_BYTES) {
        console.warn('[data-export] write refused: too_large');
        this.drop();
        return { ok: false };
      }
      try {
        fs.writeSync(archive.fd, data);
        archive.bytes += data.length;
        return { ok: true };
      } catch (e) {
        console.warn('[data-export] write failed: ' + e.message);
        this.drop();
        return { ok: false };
      }
    }
    if (action === 'complete') {
      const filename = msg.filename;
      if (typeof filename !== 'string' || !filename) { this.drop(); return { ok: false }; }
      const base = path.basename(filename).replace(/[\u0000-\u001f\u007f]/g, '_').replace(/["*:<>?|]/g, '_').trim().slice(0, 180);
      const safe = (base || 'export') + (/.zip$/i.test(base || '') ? '' : '.zip');
      if (archive.timer) clearTimeout(archive.timer);
      try { fs.closeSync(archive.fd); archive.fd = null; } catch (e) { /* ignore */ }
      let result;
      try {
        result = await dialog.showSaveDialog(win, {
          title: 'Save export',
          defaultPath: path.join(app.getPath('downloads'), safe),
          buttonLabel: 'Save',
          filters: [{ name: 'ZIP archive', extensions: ['zip'] }],
        });
      } catch (e) {
        console.error('[data-export] dialog failed: ' + e.message);
        if (this.active === archive) this.drop();
        return { ok: false };
      }
      if (result.canceled || !result.filePath) {
        if (this.active === archive) this.drop();
        return { ok: false, cancelled: true };
      }
      try {
        await fs.promises.copyFile(archive.archivePath, result.filePath);
        console.log('[data-export] saved ' + path.basename(result.filePath) + ' (' + archive.bytes + ' bytes)');
        if (this.active === archive) this.drop();
        return { ok: true };
      } catch (e) {
        console.error('[data-export] save failed: ' + e.message);
        if (this.active === archive) this.drop();
        return { ok: false };
      }
    }
    return { ok: false };
  }
}

module.exports = { DataExport };
