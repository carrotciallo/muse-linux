// OCR text extraction for CUA snapshots using the system tesseract binary.
'use strict';
const { spawn } = require('child_process');

function pngSize(buf) {
  if (!buf || buf.length < 24) return { w: 0, h: 0 };
  const sig = buf.slice(1, 4).toString('ascii');
  if (sig !== 'PNG') return { w: 0, h: 0 };
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

function runTesseract(png, env, timeoutMs) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn('tesseract', ['stdin', 'stdout', '-l', 'eng+chi_sim', '--psm', '11', 'tsv'], {
        env, stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) { reject(e); return; }
    const out = [];
    let err = '';
    let done = false;
    const finish = (e, buf) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (e) reject(e); else resolve(buf);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (e) {}
      finish(new Error('tesseract timeout'));
    }, timeoutMs);
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => { if (err.length < 2000) err += c.toString('utf8'); });
    child.on('error', (e) => finish(e));
    child.on('close', (code) => {
      if (code !== 0) finish(new Error('tesseract exit ' + code + (err ? ': ' + err.trim().slice(0, 200) : '')));
      else finish(null, Buffer.concat(out).toString('utf8'));
    });
    try { child.stdin.end(png); } catch (e) { finish(e); }
  });
}

async function ocrImage(png, win, env) {
  const size = pngSize(png);
  if (!size.w || !size.h) return { ok: false, error: 'invalid PNG', text: '', lines: [], words: [] };
  let tsv;
  try {
    tsv = await runTesseract(png, env, 9000);
  } catch (e) {
    return { ok: false, error: String(e && e.message || e).slice(0, 200), text: '', lines: [], words: [] };
  }
  const rows = String(tsv).split(/\r?\n/);
  const words = [];
  const lineMap = new Map();
  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i].split('\t');
    if (cols.length < 12) continue;
    if (Number(cols[0]) !== 5) continue;
    const conf = Number(cols[10]);
    const text = cols.slice(11).join('\t').trim();
    if (!text || !Number.isFinite(conf) || conf < 10) continue;
    const px = Number(cols[6]) || 0;
    const py = Number(cols[7]) || 0;
    const pw = Number(cols[8]) || 0;
    const ph = Number(cols[9]) || 0;
    if (pw <= 0 || ph <= 0) continue;
    const word = { text, confidence: Math.round(conf), px, py, pw, ph, block: cols[2], par: cols[3], line: cols[4] };
    words.push(word);
    const key = cols[2] + '|' + cols[3] + '|' + cols[4];
    let line = lineMap.get(key);
    if (!line) {
      line = { key, words: [], px0: px, py0: py, px1: px + pw, py1: py + ph };
      lineMap.set(key, line);
    }
    line.words.push(word);
    line.px0 = Math.min(line.px0, px);
    line.py0 = Math.min(line.py0, py);
    line.px1 = Math.max(line.px1, px + pw);
    line.py1 = Math.max(line.py1, py + ph);
  }
  const winW = win && win.width > 0 ? win.width : size.w;
  const winH = win && win.height > 0 ? win.height : size.h;
  const toRect = (px, py, pw, ph) => {
    const sx = size.w ? winW / size.w : 1;
    const sy = size.h ? winH / size.h : 1;
    const local = { x: Math.round(px * sx), y: Math.round(py * sy), width: Math.max(1, Math.round(pw * sx)), height: Math.max(1, Math.round(ph * sy)) };
    const nb = { x: Math.round(px / size.w * 1000), y: Math.round(py / size.h * 1000), width: Math.max(1, Math.round(pw / size.w * 1000)), height: Math.max(1, Math.round(ph / size.h * 1000)) };
    const cx = Math.max(0, Math.min(1000, nb.x + nb.width / 2));
    const cy = Math.max(0, Math.min(1000, nb.y + nb.height / 2));
    return { local, nb, center: [Number(cx.toFixed(1)), Number(cy.toFixed(1))] };
  };
  const lines = [];
  for (const line of lineMap.values()) {
    line.words.sort((a, b) => a.px - b.px);
    const parts = [];
    for (const w of line.words) {
      if (parts.length && w.text) {
        // Keep a space only between word-like tokens; CJK is written without spaces.
        const prev = parts[parts.length - 1];
        if (/[A-Za-z0-9]$/.test(prev) && /^[A-Za-z0-9]/.test(w.text)) parts.push(' ');
      }
      parts.push(w.text);
    }
    const text = parts.join('').trim();
    if (!text) continue;
    const r = toRect(line.px0, line.py0, line.px1 - line.px0, line.py1 - line.py0);
    lines.push({
      source: 'ocr',
      role: 'text',
      name: text,
      text,
      description: '',
      actions: [],
      bounds_reliable: true,
      confidence: Math.round(line.words.reduce((a, w) => a + w.confidence, 0) / line.words.length),
      bounds: r.local,
      normalized_bounds: r.nb,
      center: r.center,
    });
  }
  const outWords = words.map((w) => {
    const r = toRect(w.px, w.py, w.pw, w.ph);
    return {
      source: 'ocr',
      role: 'text',
      name: w.text,
      text: w.text,
      description: '',
      actions: [],
      bounds_reliable: true,
      confidence: w.confidence,
      bounds: r.local,
      normalized_bounds: r.nb,
      center: r.center,
    };
  });
  return {
    ok: true,
    text: lines.map((l) => l.text).join('\n').slice(0, 8000),
    lines,
    words: outWords,
  };
}

module.exports = { ocrImage, pngSize };
