// Media upload bridge matching Muse.Core.Auth.Rupload decoding and the
// rupload.meta.ai request used by HatchAuth.UploadToRuploadAsync.
'use strict';
const crypto = require('crypto');

const MAX_DECODED = 41943040;
const MAX_ENCODED = 55924056;
const MAX_NAME_BYTES = 512;
const RUPload_BASE = 'https://rupload.meta.ai/gen_ai_document_gen_ai_tenant/';
const RUPload_TIMEOUT_MS = 120000;
const HEIC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis']);
const HEIF_CONTAINER = new Set(['mif1', 'msf1']);
const MP4_BRANDS = new Set(['isom', 'iso2', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'dash', 'M4V ']);

function compatibleBrands(data) {
  const buf = data.subarray(0, Math.min(data.length, 64));
  const brands = new Set();
  if (buf.length < 8) return brands;
  let size = buf.readUInt32BE(0);
  if (size < 0 || size > 0x7fffffff) size = 0;
  const end = Math.min(size || buf.length, buf.length);
  for (let i = 16; i < end - 3; i += 4) brands.add(buf.toString('latin1', i, i + 4));
  return brands;
}

function sniffMime(data, declaredVideo) {
  const len = Math.min(data.length, 12);
  const head = data.subarray(0, len);
  const startsWith = (bytes) => len >= bytes.length && bytes.every((b, i) => head[i] === b);
  if (startsWith([0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (startsWith([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (head.length >= 4 && head.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (head.length >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (startsWith([0x1a, 0x45, 0xdf, 0xa3])) return 'video/webm';
  if (head.length >= 5 && head.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  if (head.length < 8 || head.toString('latin1', 4, 8) !== 'ftyp') return null;
  if (head.length >= 12 && head.toString('latin1', 8, 12) === 'qt  ') return 'video/quicktime';
  const brand = head.length >= 12 ? head.toString('latin1', 8, 12) : '';
  if (HEIC_BRANDS.has(brand)) return 'image/heic';
  if (MP4_BRANDS.has(brand)) return 'video/mp4';
  const brands = compatibleBrands(data);
  const overlap = (set) => [...brands].some((b) => set.has(b));
  if (HEIF_CONTAINER.has(brand) && overlap(HEIC_BRANDS)) return 'image/heic';
  if (declaredVideo && overlap(MP4_BRANDS)) return 'video/mp4';
  return null;
}

function decodeUpload(msg) {
  if (!msg || typeof msg !== 'object') throw new Error('Invalid upload request');
  const name = msg.name;
  if (typeof name !== 'string' || name.length === 0 || Buffer.byteLength(name, 'utf8') > MAX_NAME_BYTES) {
    throw new Error('Invalid upload request');
  }
  const b64 = msg.dataBase64;
  if (typeof b64 !== 'string' || b64.length === 0 || b64.length > MAX_ENCODED) {
    throw new Error('Invalid upload data');
  }
  if (b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw new Error('Invalid upload data');
  let data;
  try { data = Buffer.from(b64, 'base64'); } catch (e) { throw new Error('Invalid upload data'); }
  if (data.length === 0 || data.length > MAX_DECODED) throw new Error('Invalid upload data');
  const declaredVideo = typeof msg.mimeType === 'string' && msg.mimeType.startsWith('video/');
  const mimeType = sniffMime(data, declaredVideo);
  if (!mimeType) throw new Error('Invalid upload data');
  return { data, mimeType, name, mediaShare: msg.mediaShare === true };
}

function mediaIdFromPayload(payload) {
  if (!payload || typeof payload !== 'object') return null;
  for (const key of ['media_id', 'h', 'file_id', 'fileId', 'id']) {
    const v = payload[key];
    if (typeof v === 'string' && /^[0-9]+$/.test(v) && v.length > 0) return v;
    if (typeof v === 'number' && Number.isInteger(v) && v > 0) return String(v);
  }
  return null;
}

async function uploadMedia(upload, token) {
  if (!token) throw new Error('Upload unavailable');
  const headers = {
    'X-Entity-Length': String(upload.data.length),
    'X-Entity-Name': encodeURIComponent(upload.name),
    'X-Entity-Type': upload.mimeType,
    Offset: '0',
    Authorization: 'OAuth ' + token,
    desired_upload_handler: 'genai_document',
    is_abra_user: 'true',
    ecto_auth_token: 'true',
    file_source_type: 'hatch',
  };
  if (upload.mediaShare) headers.muse_media_share_upload = 'true';
  let res;
  try {
    res = await fetch(RUPload_BASE + crypto.randomUUID(), {
      method: 'POST',
      headers,
      body: upload.data,
      signal: AbortSignal.timeout(RUPload_TIMEOUT_MS),
    });
  } catch (e) {
    throw new Error('Upload failed: network');
  }
  if (res.status < 200 || res.status >= 300) {
    await res.arrayBuffer().catch(() => {});
    throw new Error('Upload failed: HTTP ' + res.status);
  }
  let json = null;
  try { json = await res.json(); } catch (e) { /* invalid response */ }
  const mediaId = mediaIdFromPayload(json);
  if (!mediaId) throw new Error('Upload failed: invalid response');
  return mediaId;
}

module.exports = { decodeUpload, sniffMime, uploadMedia };
