// Native openFile / saveFile bridge for the embed page.
'use strict';
const fs = require('fs');
const path = require('path');
const { app, dialog, shell } = require('electron');
const { readSettings } = require('./settings-store');

function isPathBlocked(targetPath, configDir) {
  if (!configDir) return false;
  const s = readSettings(configDir);
  const blocked = Array.isArray(s.blockedFolders) ? s.blockedFolders : [];
  const norm = path.resolve(targetPath);
  for (const item of blocked) {
    const dir = item && typeof item.path === 'string' ? path.resolve(item.path) : '';
    if (!dir) continue;
    if (norm === dir || norm.startsWith(dir + path.sep)) return true;
  }
  return false;
}

const MAX_SAVE_BASE64 = 69905068;
const MIME_EXTENSIONS = {
  'application/pdf': '.pdf',
  'application/json': '.json',
  'application/zip': '.zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'text/markdown': '.md',
  'text/html': '.html',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/mp4': '.m4a',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
};
const EXECUTABLE_EXTENSIONS = new Set([
  '.exe', '.com', '.scr', '.pif', '.msi', '.msix', '.msixbundle', '.appx', '.appxbundle', '.appinstaller',
  '.dll', '.sys', '.cpl', '.bat', '.cmd', '.ps1', '.psm1', '.psd1', '.vbs', '.vbe',
  '.js', '.jse', '.wsf', '.wsh', '.hta', '.lnk', '.url', '.reg', '.jar', '.application',
  '.gadget', '.msc', '.scf', '.inf', '.chm', '.xll', '.iso', '.img', '.vhd', '.vhdx',
  '.library-ms', '.settingcontent-ms', '.ps1xml', '.wsc', '.ws', '.msp', '.mst', '.appref-ms', '.website', '.diagcab',
  '.psc1', '.xbap', '.vb', '.search-ms', '.searchconnector-ms', '.sct', '.rdp', '.shs', '.shb', '.hlp',
  '.ocx', '.theme', '.themepack', '.deskthemepack', '.msu', '.ppkg', '.vsto', '.jnlp', '.wsb', '.dotm',
  '.xltm', '.xlam', '.xla', '.ppam', '.potm',
]);

function extensionOf(name) {
  const clean = name.replace(/[. ]+$/, '');
  const i = clean.lastIndexOf('.');
  return i < 0 ? '' : clean.slice(i);
}

function resolveSaveName(filename, mimeType) {
  let text = typeof filename === 'string' ? filename : '';
  const slash = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'));
  text = text.slice(slash + 1);
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code <= 0x1f || code === 0x7f) out += '_';
    else if ('"%*:<>?|'.includes(ch)) out += '_';
    else if ([0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069].includes(code)) continue;
    else out += ch;
  }
  out = out.trim().replace(/[. ]+$/, '');
  if (!out) out = 'download';
  let ext = extensionOf(out);
  const validExt = ext.length > 1 && ext.length <= 17 && /^\.[A-Za-z0-9]+$/.test(ext) && /[A-Za-z]/.test(ext);
  if (!validExt) {
    const mime = typeof mimeType === 'string' ? mimeType.split(';')[0].trim() : '';
    const mapped = MIME_EXTENSIONS[mime];
    if (mapped) out += mapped;
    ext = mapped || '';
  }
  if (out.length > 200) {
    const extLen = Math.max(0, ext.length);
    out = out.slice(0, 200 - extLen).replace(/[. ]+$/, '') + ext;
  }
  return out;
}

async function handleOpenFile(filePath, configDir) {
  if (typeof filePath !== 'string' || filePath.length === 0 || filePath.length > 4096) return;
  const resolved = path.resolve(filePath);
  if (!path.isAbsolute(resolved)) return;
  if (isPathBlocked(resolved, configDir)) {
    console.warn('[files] openFile blocked by blockedFolders: ' + resolved);
    return;
  }
  try {
    await fs.promises.access(resolved);
  } catch (e) {
    console.warn('[files] openFile missing: ' + resolved);
    return;
  }
  const err = await shell.openPath(resolved);
  if (err) console.warn('[files] openFile failed: ' + err);
}

async function handleSaveFile(msg, win) {
  if (!msg || typeof msg !== 'object') return;
  const name = resolveSaveName(msg.filename, msg.mimeType);
  const b64 = msg.dataBase64;
  if (typeof b64 !== 'string' || b64.length === 0) {
    console.warn('[files] saveFile refused: no data (' + path.extname(name) + ')');
    return;
  }
  if (b64.length > MAX_SAVE_BASE64) {
    console.warn('[files] saveFile refused: too large (' + path.extname(name) + ')');
    return;
  }
  if (EXECUTABLE_EXTENSIONS.has(extensionOf(name).toLowerCase())) {
    console.warn('[files] saveFile refused: executable (' + path.extname(name) + ')');
    return;
  }
  if (b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) {
    console.warn('[files] saveFile refused: invalid base64');
    return;
  }
  const data = Buffer.from(b64, 'base64');
  const defaultPath = path.join(app.getPath('downloads'), name);
  const result = await dialog.showSaveDialog(win, {
    title: 'Save file',
    defaultPath,
    buttonLabel: 'Save',
  });
  if (result.canceled || !result.filePath) return;
  try {
    await fs.promises.writeFile(result.filePath, data);
    console.log('[files] saved ' + path.basename(result.filePath) + ' (' + data.length + ' bytes)');
  } catch (e) {
    console.error('[files] saveFile write failed: ' + e.message);
  }
}

module.exports = { handleOpenFile, handleSaveFile, resolveSaveName, isPathBlocked };
