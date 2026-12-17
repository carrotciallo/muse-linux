// QuickChat attachment picker and preparation, matching Windows AttachmentRules.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { dialog } = require('electron');

const MAX_FILE_BYTES = 40 * 1024 * 1024;
const MAX_SEND_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 10;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/heic', 'image/heif', 'image/webp', 'image/gif']);
const DOCUMENT_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/msword',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/vnd.ms-powerpoint',
]);
const TEXT_TYPES = new Set([
  'text/plain', 'text/html', 'text/css', 'text/csv', 'text/markdown', 'text/javascript', 'text/xml',
  'text/x-python', 'text/x-swift', 'text/x-csrc', 'text/x-c++src', 'text/x-java', 'text/x-rust',
  'text/x-go', 'text/x-typescript', 'text/x-yaml', 'text/x-toml', 'application/json', 'application/xml', 'application/x-sh',
]);
const EXTENSIONS = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', heif: 'image/heif',
  webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ppt: 'application/vnd.ms-powerpoint',
  txt: 'text/plain', log: 'text/plain', html: 'text/html', htm: 'text/html', css: 'text/css', csv: 'text/csv',
  md: 'text/markdown', markdown: 'text/markdown', js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript',
  jsx: 'text/javascript', json: 'application/json', xml: 'application/xml', sh: 'application/x-sh', bash: 'application/x-sh',
  zsh: 'application/x-sh', py: 'text/x-python', swift: 'text/x-swift', c: 'text/x-csrc', h: 'text/x-csrc',
  cpp: 'text/x-c++src', cc: 'text/x-c++src', cxx: 'text/x-c++src', hpp: 'text/x-c++src', java: 'text/x-java',
  rs: 'text/x-rust', go: 'text/x-go', ts: 'text/x-typescript', tsx: 'text/x-typescript',
  yaml: 'text/x-yaml', yml: 'text/x-yaml', toml: 'text/x-toml',
};

function mimeType(name) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return 'application/octet-stream';
  return EXTENSIONS[name.slice(dot + 1).toLowerCase()] || 'application/octet-stream';
}
function isSupported(mime) {
  return IMAGE_TYPES.has(mime) || DOCUMENT_TYPES.has(mime) || TEXT_TYPES.has(mime);
}
function category(mime) {
  if (IMAGE_TYPES.has(mime)) return 'image';
  if (TEXT_TYPES.has(mime)) return 'text';
  return 'document';
}
function readableImageType(data) {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47 && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a) return 'image/png';
  if (data.length >= 6 && (data.slice(0, 6).toString('ascii') === 'GIF87a' || data.slice(0, 6).toString('ascii') === 'GIF89a')) return 'image/gif';
  if (data.length >= 12 && data.slice(0, 4).toString('ascii') === 'RIFF' && data.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}
function transcodeImage(file) {
  const tools = ['magick', 'convert'];
  for (const tool of tools) {
    for (const size of [4096, 2048, 1024]) {
      try {
        const out = execFileSync(tool, [file, '-auto-orient', '-colorspace', 'sRGB', '-resize', size + 'x' + size + '>', '-quality', '85', 'jpg:-'], { maxBuffer: MAX_SEND_BYTES + 1024, stdio: ['ignore', 'pipe', 'ignore'] });
        if (out.length > 0 && out.length <= MAX_SEND_BYTES) return out;
      } catch (e) { /* try next */ }
    }
  }
  return null;
}
function preparePath(file, remaining) {
  let stat;
  try { stat = fs.statSync(file); } catch (e) { return { error: 'Cannot read ' + path.basename(file) }; }
  const name = path.basename(file);
  if (stat.isDirectory()) return { error: 'Folders cannot be attached' };
  if (stat.size === 0) return { error: name + ' is empty' };
  if (stat.size > MAX_FILE_BYTES) return { error: name + ' is too large' };
  const mime = mimeType(name);
  if (!isSupported(mime)) return { error: name + ' is not supported' };
  let data;
  try { data = fs.readFileSync(file); } catch (e) { return { error: 'Cannot read ' + name }; }
  let outMime = mime;
  let outName = name;
  if (IMAGE_TYPES.has(mime) && !readableImageType(data)) {
    const converted = transcodeImage(file);
    if (!converted) return { error: name + ' is unreadable' };
    data = converted;
    outMime = 'image/jpeg';
    const dot = name.lastIndexOf('.');
    outName = (dot > 0 ? name.slice(0, dot) : name || 'image') + '.jpg';
  }
  if (data.length > remaining) return { error: name + ' exceeds the 8MB send limit' };
  return { attachment: { filename: outName, mimeType: outMime, category: category(outMime), dataBase64: data.toString('base64'), size: data.length } };
}
function preparePaths(files, existing) {
  const attachments = [];
  const errors = [];
  let count = existing.count || 0;
  let total = existing.bytes || 0;
  for (const file of files) {
    if (count >= MAX_FILES) { errors.push('You can attach up to ' + MAX_FILES + ' files'); break; }
    const r = preparePath(file, MAX_SEND_BYTES - total);
    if (r.error) { errors.push(r.error); continue; }
    attachments.push(r.attachment);
    count += 1;
    total += r.attachment.size;
  }
  return { attachments, errors };
}
async function pick(win, existing) {
  const opts = { title: 'Attach files', properties: ['openFile', 'multiSelections'] };
  const result = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (result.canceled || !result.filePaths || result.filePaths.length === 0) return { attachments: [], errors: [], cancelled: true };
  const out = preparePaths(result.filePaths, existing || {});
  console.log('[quickchat] attachments picked=' + out.attachments.length + ' errors=' + out.errors.length);
  return out;
}
module.exports = { pick, preparePaths, MAX_FILE_BYTES, MAX_SEND_BYTES, MAX_FILES };
