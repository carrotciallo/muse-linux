// Host TTS: serves the page's ttsRequest through Muse's streaming TTS API.
'use strict';
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const MAX_TEXT = 4000;
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;

function localVoices() {
  const dir = process.env.MUSE_TTS_VOICE_DIR || path.join(os.homedir(), '.local/share/muse-embed-linux/voices');
  const faugus = path.join(os.homedir(), '.local/share/faugus-launcher/voices');
  return {
    zh: process.env.MUSE_PIPER_VOICE_ZH || path.join(dir, 'zh_CN-huayan-medium.onnx'),
    en: process.env.MUSE_PIPER_VOICE_EN || path.join(faugus, 'en_US-libritts_r-medium.onnx'),
  };
}

function localPiperBin() {
  const venv = process.env.MUSE_TTS_VENV || path.join(os.homedir(), '.local/share/muse-embed-linux/tts-venv');
  return process.env.MUSE_PIPER || path.join(venv, 'bin/piper');
}

let localChain = Promise.resolve();
function localTts(text) {
  const run = () => new Promise((resolve, reject) => {
    const bin = localPiperBin();
    const voices = localVoices();
    const model = CJK.test(text) ? voices.zh : voices.en;
    if (!fs.existsSync(bin)) return reject(new Error('piper not installed'));
    if (!fs.existsSync(model)) return reject(new Error('piper voice missing'));
    const out = path.join(os.tmpdir(), 'muse-tts-' + process.pid + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6) + '.wav');
    const child = spawn(bin, ['-m', model, '-f', out], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    let done = false;
    const finish = (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { fs.unlinkSync(out); } catch (_) {}
      if (e) reject(e);
    };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} finish(new Error('piper timeout')); }, 12000);
    child.stderr.on('data', (c) => { if (err.length < 2000) err += c; });
    child.on('error', (e) => finish(e));
    child.on('close', (code) => {
      if (done) return;
      if (code !== 0) return finish(new Error('piper exit ' + code + ': ' + err.slice(0, 200)));
      try {
        const wav = fs.readFileSync(out);
        if (wav.length < 44) return finish(new Error('piper produced no audio'));
        done = true;
        clearTimeout(timer);
        try { fs.unlinkSync(out); } catch (_) {}
        resolve({ audioBase64: wav.toString('base64'), mimeType: 'audio/wav' });
      } catch (e) { finish(e); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(text);
  });
  const next = localChain.then(run, run);
  localChain = next.catch(() => {});
  return next;
}

function requestTts(tokens, voiceId, text, signal) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ voiceId, text, audioFormat: 'mp3' });
    const req = https.request({
      host: 'muse.ai',
      path: '/api/hatch/voice/tts/stream',
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        'content-length': Buffer.byteLength(body),
        origin: 'https://muse.ai',
        referer: 'https://muse.ai/',
        'accept-language': 'zh-CN,zh;q=0.9',
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'cors',
        'sec-fetch-dest': 'empty',
        'user-agent': tokens.user_agent || 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
        cookie: 'hatch_sess=' + tokens.hatch_sess,
      },
    }, (res) => {
      const chunks = [];
      const finish = () => {
        if (res.statusCode !== 200) {
          const raw = Buffer.concat(chunks).toString('utf8').slice(0, 300);
          reject(new Error('TTS upstream ' + res.statusCode + (raw ? ': ' + raw : '')));
          return;
        }
        const all = Buffer.concat(chunks).toString('utf8');
        const audio = [];
        let total = 0;
        for (const line of all.split(/\r?\n/)) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let msg;
          try { msg = JSON.parse(data); } catch (e) { continue; }
          if (msg && msg.type === 'tts.delta' && typeof msg.audio === 'string' && msg.audio) {
            const buf = Buffer.from(msg.audio, 'base64');
            total += buf.length;
            if (total > MAX_AUDIO_BYTES) { reject(new Error('TTS audio too large')); return; }
            audio.push(buf);
          }
        }
        if (!audio.length) { reject(new Error('TTS returned no audio')); return; }
        resolve({ audioBase64: Buffer.concat(audio).toString('base64'), mimeType: 'audio/mpeg' });
      };
      res.on('data', (c) => chunks.push(c));
      res.on('end', finish);
      res.on('error', (e) => reject(new Error('TTS read failed: ' + e.message)));
    });
    const timeout = setTimeout(() => { req.destroy(new Error('TTS timeout')); }, 25000);
    req.on('error', (e) => { clearTimeout(timeout); reject(e); });
    req.on('close', () => clearTimeout(timeout));
    if (signal) signal.addEventListener('abort', () => req.destroy(new Error('TTS cancelled')), { once: true });
    req.end(body);
  });
}

class Tts {
  constructor({ getWin, getTokens, configDir }) {
    this.getWin = getWin;
    this.getTokens = getTokens;
    this.configDir = configDir;
  }
  reply(id, payload) {
    const win = this.getWin();
    if (!win || win.isDestroyed()) return;
    win.webContents.executeJavaScript('window.endoHatch && window.endoHatch.provideTts(' + id + ',' + JSON.stringify(payload) + ')').catch(() => {});
  }
  handle(action, msg) {
    if (action !== 'ttsRequest') return false;
    if (msg.id == null) return true;
    const id = Number(msg.id);
    if (!Number.isFinite(id)) return true;
    const voiceId = typeof msg.voiceId === 'string' ? msg.voiceId.trim() : '';
    const text = typeof msg.text === 'string' ? msg.text.trim() : '';
    if (!voiceId || !text) {
      this.reply(id, { ok: false, error: 'TTS unavailable' });
      return true;
    }
    if (text.length > MAX_TEXT) {
      this.reply(id, { ok: false, error: 'Text too long' });
      return true;
    }
    localTts(text).then((out) => {
      this.reply(id, { ok: true, ...out });
    }).catch((localErr) => {
      const tokens = this.getTokens();
      if (!tokens || !tokens.hatch_sess) {
        console.log('[tts] local failed: ' + String(localErr.message || localErr).slice(0, 160));
        this.reply(id, { ok: false, error: 'TTS unavailable' });
        return;
      }
      requestTts(tokens, voiceId, text, null).then((out) => {
        this.reply(id, { ok: true, ...out });
      }).catch((e) => {
        console.log('[tts] local: ' + String(localErr.message || localErr).slice(0, 120) + ' | remote: ' + String(e.message || e).slice(0, 120));
        this.reply(id, { ok: false, error: 'TTS unavailable' });
      });
    });
    return true;
  }
}

module.exports = { Tts, requestTts, localTts };
