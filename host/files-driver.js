// Local Linux filesystem commands (files.list, files.search, files.read,
// files.write, files.edit, files.mkdir) matching Muse's official Node protocol.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { shell } = require('electron');
const { readSettings } = require('./settings-store');
const { isPathBlocked } = require('./files');

const MAX_READ_BYTES = 128 * 1024;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_SCAN_ENTRIES = 100000;
const MAX_SCAN_MS = 6000;
const MAX_MATCHES = 1000;

const IMAGE_MIMES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

const DENIED_DIR_NAMES = new Set([
  '.ssh', '.gnupg', '.aws', '.kube', '.docker', '.password-store',
]);

const DENIED_FILE_BASENAMES = new Set([
  'tokens.json', 'shadow', 'gshadow', 'master.passwd', 'login data', 'cookies',
]);

function fileDescriptorCommands() {
  return {
    'files.list': {
      description: 'List one folder on this PC. Accepts path, sort (size_desc, size_asc, modified_desc, modified_asc, name), limit (default 20, max 200), offset.',
      required: { path: { type: 1, description: 'Absolute folder path (~ expands to home directory).' } },
      optional: {
        sort: { type: 1, description: 'size_desc (default), size_asc, modified_desc, modified_asc, or name.' },
        limit: { type: 2, description: 'Entries to return (default 20, max 200).' },
        offset: { type: 2, description: 'Zero-based offset (default 0).' },
      },
      permissions: ['full_disk_access'],
      timeout_ms: 30000,
    },
    'files.search': {
      description: 'Find or list files and folders on this PC by name and metadata filters.',
      required: { path: { type: 1, description: 'Absolute folder path (~ expands to home directory).' } },
      optional: {
        query: { type: 1, description: 'Case-insensitive substring to match file/folder names.' },
        recursive: { type: 4, description: 'Search subfolders (default true).' },
        kind: { type: 1, description: 'any (default), file, or folder.' },
        extension: { type: 1, description: 'Case-insensitive file extension, e.g. pdf or .pdf.' },
        min_size_bytes: { type: 2, description: 'Inclusive minimum size in bytes.' },
        max_size_bytes: { type: 2, description: 'Inclusive maximum size in bytes.' },
        modified_after: { type: 1, description: 'ISO 8601 lower bound.' },
        modified_before: { type: 1, description: 'ISO 8601 upper bound.' },
        sort: { type: 1, description: 'modified_desc (default), modified_asc, size_desc, size_asc, name, or name_desc.' },
        offset: { type: 2, description: 'Zero-based offset.' },
        limit: { type: 2, description: 'Entries per page (default 50, max 200).' },
      },
      permissions: ['full_disk_access'],
      timeout_ms: 30000,
    },
    'files.read': {
      description: 'Read UTF-8 text from a file on this PC (or return PNG/JPEG/GIF/WebP images up to 3 MB as an attached file).',
      required: { path: { type: 1, description: 'Absolute file path (~ expands to home directory).' } },
      optional: {
        offset: { type: 2, description: '1-indexed line to start from (default 1).' },
        start_line: { type: 2, description: 'Alias for offset.' },
        limit: { type: 2, description: 'Max lines to return (default 2000).' },
      },
      permissions: ['full_disk_access'],
      timeout_ms: 30000,
    },
    'files.write': {
      description: 'Write UTF-8 text content to a file on this PC (requires user approval).',
      required: {
        path: { type: 1, description: 'Absolute file path (~ expands to home directory).' },
        content: { type: 1, description: 'Full UTF-8 file contents.' },
      },
      optional: {},
      permissions: ['full_disk_access'],
      timeout_ms: 30000,
    },
    'files.edit': {
      description: 'Replace one exact occurrence of old_text with new_text in an existing UTF-8 file (requires user approval).',
      required: {
        path: { type: 1, description: 'Absolute file path (~ expands to home directory).' },
        old_text: { type: 1, description: 'Exact text to find (must match once).' },
        new_text: { type: 1, description: 'Replacement text.' },
      },
      optional: {},
      permissions: ['full_disk_access'],
      timeout_ms: 30000,
    },
    'files.mkdir': {
      description: 'Create a folder on this PC (requires user approval).',
      required: { path: { type: 1, description: 'Absolute folder path (~ expands to home directory).' } },
      optional: { create_intermediates: { type: 4, description: 'Create missing parent folders (default false).' } },
      permissions: ['full_disk_access'],
      timeout_ms: 30000,
    },
    'files.trash': {
      description: 'Move a file or folder on this PC to the FreeDesktop Trash (safer than rm; requires user approval).',
      required: { path: { type: 1, description: 'Absolute file or folder path (~ expands to home directory).' } },
      optional: {},
      permissions: ['full_disk_access'],
      timeout_ms: 30000,
    },
    'files.rename': {
      description: 'Rename or move a file or folder on this PC (requires user approval).',
      required: {
        from: { type: 1, description: 'Source absolute path (~ expands to home directory).' },
        to: { type: 1, description: 'Destination absolute path (~ expands to home directory).' },
      },
      optional: { overwrite: { type: 4, description: 'Overwrite destination if it exists (default false).' } },
      permissions: ['full_disk_access'],
      timeout_ms: 30000,
    },
    'files.copy': {
      description: 'Copy a file or folder on this PC (requires user approval).',
      required: {
        from: { type: 1, description: 'Source absolute path (~ expands to home directory).' },
        to: { type: 1, description: 'Destination absolute path (~ expands to home directory).' },
      },
      optional: { overwrite: { type: 4, description: 'Overwrite destination if it exists (default false).' } },
      permissions: ['full_disk_access'],
      timeout_ms: 30000,
    },
  };
}

function expandPath(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let p = raw.trim();
  if (p === '~') p = os.homedir();
  else if (p.startsWith('~/')) p = path.join(os.homedir(), p.slice(2));
  if (!path.isAbsolute(p)) return null;
  return path.resolve(p);
}

function isSensitivePath(resolved) {
  const parts = resolved.split(path.sep).filter(Boolean).map((s) => s.toLowerCase());
  for (const part of parts) {
    if (DENIED_DIR_NAMES.has(part)) return true;
  }
  const base = path.basename(resolved).toLowerCase();
  if (DENIED_FILE_BASENAMES.has(base)) return true;
  if (resolved.startsWith('/proc') || resolved.startsWith('/sys')) return true;
  return false;
}

function toEntry(fullPath, st) {
  return {
    name: path.basename(fullPath),
    path: fullPath,
    size_bytes: st.isDirectory() ? 0 : st.size,
    modified_at: st.mtime.toISOString(),
    created_at: (st.birthtimeMs > 0 ? st.birthtime : st.ctime).toISOString(),
    is_directory: st.isDirectory(),
  };
}

function sortEntries(entries, sort) {
  const s = String(sort || 'size_desc');
  entries.sort((a, b) => {
    if (s === 'size_asc') return a.size_bytes - b.size_bytes || a.name.localeCompare(b.name);
    if (s === 'modified_desc') return b.modified_at.localeCompare(a.modified_at) || a.name.localeCompare(b.name);
    if (s === 'modified_asc') return a.modified_at.localeCompare(b.modified_at) || a.name.localeCompare(b.name);
    if (s === 'name') return a.name.localeCompare(b.name);
    if (s === 'name_desc') return b.name.localeCompare(a.name);
    return b.size_bytes - a.size_bytes || a.name.localeCompare(b.name);
  });
}

class FilesDriver {
  constructor({ configDir, filesSettings }) {
    this.configDir = configDir;
    this.filesSettings = filesSettings;
  }

  isEnabled() {
    if (this.filesSettings) return this.filesSettings.access === true;
    return readSettings(this.configDir).fileAccess === true;
  }

  checkPath(rawPath) {
    if (!this.isEnabled()) {
      return { error: { code: 'permission_denied', message: 'File access is off. Enable Files in Muse Settings → File system access.' } };
    }
    const resolved = expandPath(rawPath);
    if (!resolved) return { error: { code: 'invalid_params', message: 'path must be an absolute path or start with ~' } };
    if (isSensitivePath(resolved)) return { error: { code: 'permission_denied', message: 'Access to credential or system path is refused.' } };
    if (isPathBlocked(resolved, this.configDir)) return { error: { code: 'permission_denied', message: 'This folder is in the user blocked folders list.' } };
    return { resolved };
  }

  async invoke(command, params = {}) {
    if (command === 'files.list') return this.list(params);
    if (command === 'files.search') return this.search(params);
    if (command === 'files.read') return this.read(params);
    if (command === 'files.write') return this.write(params);
    if (command === 'files.edit') return this.edit(params);
    if (command === 'files.mkdir') return this.mkdir(params);
    if (command === 'files.trash') return this.trash(params);
    if (command === 'files.rename') return this.rename(params);
    if (command === 'files.copy') return this.copy(params);
    return { ok: false, error: { code: 'unknown_command', message: 'Unsupported file command: ' + command } };
  }

  async list(params) {
    const chk = this.checkPath(params.path);
    if (chk.error) return { ok: false, error: chk.error };
    const dir = chk.resolved;
    const sort = ['size_desc', 'size_asc', 'modified_desc', 'modified_asc', 'name'].includes(params.sort) ? params.sort : 'size_desc';
    const limit = Math.max(1, Math.min(200, Number(params.limit) || 20));
    const offset = Math.max(0, Math.min(999, Number(params.offset) || 0));
    let dirents;
    try { dirents = await fs.promises.readdir(dir, { withFileTypes: true }); }
    catch (e) { return { ok: false, error: { code: e.code === 'ENOENT' ? 'not_found' : 'permission_denied', message: e.message } }; }
    const entries = [];
    let scanned = 0;
    for (const d of dirents) {
      scanned++;
      if (d.name.startsWith('.')) continue;
      const full = path.join(dir, d.name);
      if (isSensitivePath(full) || isPathBlocked(full, this.configDir)) continue;
      try {
        const st = await fs.promises.lstat(full);
        if (st.isSymbolicLink()) continue;
        entries.push(toEntry(full, st));
      } catch (e) { /* skip unreadable */ }
    }
    sortEntries(entries, sort);
    const page = entries.slice(offset, offset + limit);
    const truncated = offset + page.length < entries.length;
    const payload = {
      path: dir, sort, offset,
      total_count: entries.length,
      match_count: entries.length,
      scanned_count: scanned,
      truncated,
      partial: false,
      entries: page,
    };
    if (truncated) payload.next_offset = offset + page.length;
    return { ok: true, payload };
  }

  async search(params) {
    const chk = this.checkPath(params.path);
    if (chk.error) return { ok: false, error: chk.error };
    const rootDir = chk.resolved;
    const query = typeof params.query === 'string' ? params.query.trim().toLowerCase() : '';
    const recursive = params.recursive !== false;
    const kind = ['any', 'file', 'folder'].includes(params.kind) ? params.kind : 'any';
    const ext = typeof params.extension === 'string' && params.extension.trim()
      ? (params.extension.trim().startsWith('.') ? params.extension.trim().toLowerCase() : '.' + params.extension.trim().toLowerCase())
      : '';
    const minSize = Number.isFinite(Number(params.min_size_bytes)) ? Number(params.min_size_bytes) : null;
    const maxSize = Number.isFinite(Number(params.max_size_bytes)) ? Number(params.max_size_bytes) : null;
    const modAfter = params.modified_after ? Date.parse(params.modified_after) : NaN;
    const modBefore = params.modified_before ? Date.parse(params.modified_before) : NaN;
    const sort = typeof params.sort === 'string' ? params.sort : 'modified_desc';
    const offset = Math.max(0, Math.min(999, Number(params.offset) || 0));
    const limit = Math.max(1, Math.min(200, Number(params.limit) || 50));

    const matches = [];
    const queue = [rootDir];
    let scanned = 0;
    let partial = false;
    let partialReason = null;
    const deadline = Date.now() + MAX_SCAN_MS;

    while (queue.length) {
      if (Date.now() > deadline) { partial = true; partialReason = 'timeout'; break; }
      if (scanned >= MAX_SCAN_ENTRIES) { partial = true; partialReason = 'scan_limit'; break; }
      const cur = queue.shift();
      let dirents;
      try { dirents = await fs.promises.readdir(cur, { withFileTypes: true }); }
      catch (e) { continue; }
      for (const d of dirents) {
        scanned++;
        if (scanned > MAX_SCAN_ENTRIES) { partial = true; partialReason = 'scan_limit'; break; }
        if (d.name.startsWith('.')) continue;
        const full = path.join(cur, d.name);
        if (isSensitivePath(full) || isPathBlocked(full, this.configDir)) continue;
        let st;
        try { st = await fs.promises.lstat(full); } catch (e) { continue; }
        if (st.isSymbolicLink()) continue;
        const isDir = st.isDirectory();
        if (isDir && recursive) queue.push(full);
        if (kind === 'file' && isDir) continue;
        if (kind === 'folder' && !isDir) continue;
        if (query && !d.name.toLowerCase().includes(query)) continue;
        if (ext && (isDir || path.extname(d.name).toLowerCase() !== ext)) continue;
        const size = isDir ? 0 : st.size;
        if (minSize !== null && size < minSize) continue;
        if (maxSize !== null && size > maxSize) continue;
        if (!Number.isNaN(modAfter) && st.mtimeMs < modAfter) continue;
        if (!Number.isNaN(modBefore) && st.mtimeMs > modBefore) continue;
        matches.push(toEntry(full, st));
        if (matches.length >= MAX_MATCHES) { partial = true; partialReason = 'match_limit'; break; }
      }
      if (partial) break;
    }

    sortEntries(matches, sort);
    const page = matches.slice(offset, offset + limit);
    const truncated = offset + page.length < matches.length;
    const payload = {
      path: rootDir, query, recursive, sort, offset,
      total_count: matches.length,
      match_count: matches.length,
      scanned_count: scanned,
      truncated,
      partial,
      entries: page,
    };
    if (partialReason) payload.partial_reason = partialReason;
    if (truncated) payload.next_offset = offset + page.length;
    return { ok: true, payload };
  }

  async read(params) {
    const chk = this.checkPath(params.path);
    if (chk.error) return { ok: false, error: chk.error };
    const file = chk.resolved;
    let st;
    try { st = await fs.promises.stat(file); }
    catch (e) { return { ok: false, error: { code: e.code === 'ENOENT' ? 'not_found' : 'permission_denied', message: e.message } }; }
    if (!st.isFile()) return { ok: false, error: { code: 'invalid_params', message: 'Path is not a regular file.' } };

    const ext = path.extname(file).toLowerCase();
    if (IMAGE_MIMES[ext]) {
      if (st.size > MAX_IMAGE_BYTES) return { ok: false, error: { code: 'too_large', message: 'Image exceeds 3 MB limit.' } };
      const buf = await fs.promises.readFile(file);
      return {
        ok: true,
        payload: { ok: true, path: file, mime_type: IMAGE_MIMES[ext], size_bytes: st.size },
        files: [{ filename: path.basename(file), mime_type: IMAGE_MIMES[ext], data_base64: buf.toString('base64') }],
      };
    }

    const buf = await fs.promises.readFile(file);
    if (buf.slice(0, 4096).includes(0)) {
      return { ok: false, error: { code: 'binary_file', message: 'Binary file cannot be read as UTF-8 text.' } };
    }
    const text = buf.toString('utf8');
    const lines = text.split(/\r?\n/);
    const startLine = Math.max(1, Number(params.offset || params.start_line) || 1);
    const limit = Math.max(1, Math.min(2000, Number(params.limit) || 2000));
    const slice = [];
    let bytes = 0;
    let truncated = false;
    let truncatedReason = null;
    for (let i = startLine - 1; i < lines.length && slice.length < limit; i++) {
      const line = lines[i];
      const lineBytes = Buffer.byteLength(line, 'utf8') + 1;
      if (bytes + lineBytes > MAX_READ_BYTES) {
        if (slice.length === 0) {
          slice.push(line.slice(0, MAX_READ_BYTES));
          truncatedReason = 'line_too_long';
        } else {
          truncatedReason = 'byte_limit';
        }
        truncated = true;
        break;
      }
      slice.push(line);
      bytes += lineBytes;
    }
    const endLine = startLine - 1 + slice.length;
    if (endLine < lines.length) truncated = true;
    const payload = {
      ok: true,
      path: file,
      content: slice.join('\n'),
      start_line: startLine,
      line_count: slice.length,
      total_lines: lines.length,
      truncated,
      eof: endLine >= lines.length,
      size_bytes: st.size,
    };
    if (truncated) {
      payload.next_offset = endLine + 1;
      if (truncatedReason) payload.truncated_reason = truncatedReason;
    }
    return { ok: true, payload };
  }

  async write(params) {
    const chk = this.checkPath(params.path);
    if (chk.error) return { ok: false, error: chk.error };
    if (typeof params.content !== 'string') return { ok: false, error: { code: 'invalid_params', message: 'content must be a string' } };
    const file = chk.resolved;
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) return { ok: false, error: { code: 'not_found', message: 'Parent directory does not exist.' } };
    const buf = Buffer.from(params.content, 'utf8');
    await fs.promises.writeFile(file, buf);
    return { ok: true, payload: { ok: true, path: file, bytes_written: buf.length } };
  }

  async edit(params) {
    const chk = this.checkPath(params.path);
    if (chk.error) return { ok: false, error: chk.error };
    if (typeof params.old_text !== 'string' || !params.old_text.length || typeof params.new_text !== 'string') {
      return { ok: false, error: { code: 'invalid_params', message: 'old_text (non-empty) and new_text strings are required.' } };
    }
    const file = chk.resolved;
    let raw;
    try { raw = await fs.promises.readFile(file, 'utf8'); }
    catch (e) { return { ok: false, error: { code: e.code === 'ENOENT' ? 'not_found' : 'permission_denied', message: e.message } }; }
    const first = raw.indexOf(params.old_text);
    if (first < 0) return { ok: false, error: { code: 'not_found', message: 'old_text not found in file.' } };
    if (raw.indexOf(params.old_text, first + 1) >= 0) {
      return { ok: false, error: { code: 'ambiguous_match', message: 'old_text matched more than one location.' } };
    }
    const updated = raw.slice(0, first) + params.new_text + raw.slice(first + params.old_text.length);
    await fs.promises.writeFile(file, updated, 'utf8');
    return { ok: true, payload: { ok: true, path: file, bytes_written: Buffer.byteLength(updated, 'utf8') } };
  }

  async mkdir(params) {
    const chk = this.checkPath(params.path);
    if (chk.error) return { ok: false, error: chk.error };
    const dir = chk.resolved;
    try {
      await fs.promises.mkdir(dir, { recursive: params.create_intermediates === true });
      return { ok: true, payload: { ok: true, path: dir } };
    } catch (e) {
      return { ok: false, error: { code: e.code === 'EEXIST' ? 'already_exists' : 'io_error', message: e.message } };
    }
  }

  async trash(params) {
    const chk = this.checkPath(params.path);
    if (chk.error) return { ok: false, error: chk.error };
    const target = chk.resolved;
    if (!fs.existsSync(target)) return { ok: false, error: { code: 'not_found', message: 'Path does not exist: ' + target } };
    if (target === '/' || target === os.homedir()) {
      return { ok: false, error: { code: 'permission_denied', message: 'Refusing to trash root or home directory.' } };
    }
    try {
      if (shell && typeof shell.trashItem === 'function') {
        await shell.trashItem(target);
      } else {
        await new Promise((resolve, reject) => {
          execFile('gio', ['trash', target], { timeout: 10000 }, (err, _out, stderr) => {
            if (err) reject(new Error((stderr && stderr.trim()) || err.message));
            else resolve();
          });
        });
      }
      return { ok: true, payload: { ok: true, trashed: target } };
    } catch (e) {
      // Fallback for filesystems without native trash mount (e.g. /tmp tmpfs):
      // move to ~/.local/share/Trash/files with a unique name.
      try {
        const trashFiles = path.join(os.homedir(), '.local', 'share', 'Trash', 'files');
        await fs.promises.mkdir(trashFiles, { recursive: true });
        const dest = path.join(trashFiles, path.basename(target) + '.' + Date.now());
        try {
          await fs.promises.rename(target, dest);
        } catch (ex) {
          if (ex.code === 'EXDEV') {
            await fs.promises.cp(target, dest, { recursive: true });
            await fs.promises.rm(target, { recursive: true, force: true });
          } else {
            throw ex;
          }
        }
        return { ok: true, payload: { ok: true, trashed: target, trash_path: dest } };
      } catch (e2) {
        return { ok: false, error: { code: 'io_error', message: String(e2 && e2.message || e2) } };
      }
    }
  }

  async rename(params) {
    const src = this.checkPath(params.from || params.source || params.path);
    if (src.error) return { ok: false, error: src.error };
    const dst = this.checkPath(params.to || params.destination);
    if (dst.error) return { ok: false, error: dst.error };
    if (!fs.existsSync(src.resolved)) return { ok: false, error: { code: 'not_found', message: 'Source does not exist.' } };
    if (!params.overwrite && fs.existsSync(dst.resolved)) {
      return { ok: false, error: { code: 'already_exists', message: 'Destination already exists. Pass overwrite=true to replace.' } };
    }
    try {
      await fs.promises.rename(src.resolved, dst.resolved);
      return { ok: true, payload: { ok: true, from: src.resolved, to: dst.resolved } };
    } catch (e) {
      if (e.code === 'EXDEV') {
        await fs.promises.cp(src.resolved, dst.resolved, { recursive: true, force: params.overwrite === true });
        await fs.promises.rm(src.resolved, { recursive: true, force: true });
        return { ok: true, payload: { ok: true, from: src.resolved, to: dst.resolved } };
      }
      return { ok: false, error: { code: 'io_error', message: e.message } };
    }
  }

  async copy(params) {
    const src = this.checkPath(params.from || params.source || params.path);
    if (src.error) return { ok: false, error: src.error };
    const dst = this.checkPath(params.to || params.destination);
    if (dst.error) return { ok: false, error: dst.error };
    if (!fs.existsSync(src.resolved)) return { ok: false, error: { code: 'not_found', message: 'Source does not exist.' } };
    if (!params.overwrite && fs.existsSync(dst.resolved)) {
      return { ok: false, error: { code: 'already_exists', message: 'Destination already exists. Pass overwrite=true to replace.' } };
    }
    try {
      await fs.promises.cp(src.resolved, dst.resolved, { recursive: true, force: params.overwrite === true, errorOnExist: !params.overwrite });
      return { ok: true, payload: { ok: true, from: src.resolved, to: dst.resolved } };
    } catch (e) {
      return { ok: false, error: { code: 'io_error', message: e.message } };
    }
  }
}

module.exports = { FilesDriver, fileDescriptorCommands };
