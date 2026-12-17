// Native dictation bridge: implements the page's DictationBridge protocol by
// driving the embedded page's Voyager streaming client from the host side.
'use strict';
const crypto = require('crypto');

const HELPER = `(() => {
  if (window.__museDictationStart) return;
  let cur = null;
  const send = (sessionId, o) => { try { window.museHost && window.museHost.dictationEvent({ sessionId, ...o }); } catch (e) {} };
  const cleanup = (s) => {
    if (!s || s.closed) return;
    s.closed = true;
    if (s.timer) clearInterval(s.timer);
    try { s.cap && s.cap.stop(); } catch (e) {}
    try { s.ctx && s.ctx.close(); } catch (e) {}
    try { s.ms && s.ms.getTracks().forEach((t) => t.stop()); } catch (e) {}
    try { s.stream && s.stream.close(); } catch (e) {}
    if (cur === s) cur = null;
  };
  window.__museDictationStart = async ({ sessionId, deviceId }) => {
    try {
      const [a, b] = await Promise.all([
        import('@endo-chunk/endo-chunks/voyagerDictationClient-Co_k4FKV.js'),
        import('@endo-chunk/endo-chunks/voyagerOggOpusEncoder-DA2M3dlW.js'),
      ]);
      await b.probeVoyagerOggOpusConfig(a.VOYAGER_TARGET_SAMPLE_RATE);
      const tr = await fetch('/api/hatch/voice/voyager-token', { method: 'POST' });
      if (!tr.ok) throw new Error('dictation token HTTP ' + tr.status);
      const tok = await tr.json();
      const audio = deviceId ? { deviceId: { exact: deviceId } } : true;
      const ms = await navigator.mediaDevices.getUserMedia({ audio });
      const ce = b.getCachedVoyagerOggOpusConfig(a.VOYAGER_TARGET_SAMPLE_RATE);
      const s = { ms, cap: null, stream: null, ctx: null, timer: null, closed: false };
      cur = s;
      const stream = a.openVoyagerDictationStream(tok, {
        onOpen: () => send(sessionId, { type: 'open' }),
        onSessionAccepted: () => send(sessionId, { type: 'session' }),
        onPartial: (text) => send(sessionId, { type: 'partial', text }),
        onFinal: (text) => send(sessionId, { type: 'final', text }),
        onError: (e, d) => send(sessionId, { type: 'error', message: String((e && e.message) || e), kind: d && d.kind }),
        onClose: (code) => { send(sessionId, { type: 'close', code }); cleanup(s); },
      }, { sessionId, opusEncoderConfig: ce });
      s.stream = stream;
      const cap = a.startVoyagerPcmCapture(ms, (frame) => stream.sendAudio(frame));
      s.cap = cap;
      try {
        const ctx = new AudioContext();
        s.ctx = ctx;
        const src = ctx.createMediaStreamSource(ms);
        const an = ctx.createAnalyser();
        an.fftSize = 256;
        src.connect(an);
        const buf = new Uint8Array(an.frequencyBinCount);
        let last = 0;
        let lastLevel = -1;
        let lastSent = 0;
        s.timer = setInterval(() => {
          if (s.closed) return;
          const now = Date.now();
          if (now - last < 90) return;
          last = now;
          an.getByteTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
          const level = Math.min(1, Math.sqrt(sum / buf.length) * 3);
          if (Math.abs(level - lastLevel) < 0.01 && now - lastSent < 500) return;
          lastLevel = level;
          lastSent = now;
          send(sessionId, { type: 'level', level });
        }, 60);
      } catch (e) {}
      await cap.ready;
      send(sessionId, { type: 'ready' });
    } catch (e) {
      send(sessionId, { type: 'error', message: String((e && e.message) || e) });
      send(sessionId, { type: 'close', code: 0 });
    }
  };
  window.__museDictationStop = async (sessionId) => {
    const s = cur;
    if (!s) return;
    try { await s.cap.flush(); } catch (e) {}
    try { s.cap.stop(); } catch (e) {}
    try { s.stream.finish(); } catch (e) {}
  };
  window.__museDictationCancel = (sessionId) => { if (cur) cleanup(cur); };
})();`;

class Dictation {
  constructor({ getWin, getSurfaceWin, audioSettings }) {
    this.getWin = getWin;
    this.getSurfaceWin = getSurfaceWin;
    this.audioSettings = audioSettings;
    this.composers = new Map();
    this.native = new Map();
    this.live = null;
  }
  registerNativeComposer(composerId, surface, callback) {
    if (typeof composerId !== 'string' || !composerId || typeof callback !== 'function') return false;
    this.composers.set(composerId, surface || 'full-app');
    this.native.set(composerId, callback);
    return true;
  }
  unregisterNativeComposer(composerId) {
    this.composers.delete(composerId);
    this.native.delete(composerId);
    if (this.live && this.live.composerId === composerId) this.cancel(this.live);
  }
  toggleNative(composerId) {
    if (this.live && this.live.composerId === composerId) {
      this.stop(this.live);
      return 'stop';
    }
    if (this.live) {
      console.log('[dictation] native toggle ignored: another dictation is running');
      return 'busy';
    }
    if (!this.composers.has(composerId)) {
      console.log('[dictation] native toggle ignored: composer not registered');
      return 'missing';
    }
    this.start(composerId, crypto.randomUUID(), this.composers.get(composerId));
    return 'start';
  }
  emitNative(live, phase, fields) {
    const cb = this.native.get(live.composerId);
    if (!cb) return false;
    const evt = { phase, composerId: live.composerId, sessionId: live.sessionId, ...(fields || {}) };
    try { cb(evt); } catch (e) { console.log('[dictation] native update failed: ' + e.message); }
    return true;
  }
  winFor(surface) {
    if (surface === 'thread' && this.getSurfaceWin) {
      const w = this.getSurfaceWin('thread');
      if (w && !w.isDestroyed()) return w;
    }
    return this.getWin();
  }
  js(script, surface) {
    const w = this.winFor(surface || 'full-app');
    if (!w || w.isDestroyed()) return Promise.resolve();
    return w.webContents.executeJavaScript(script).catch(() => {});
  }
  playCue(kind, surface) {
    if (this.audioSettings && this.audioSettings.settings && this.audioSettings.settings.muteCues) return;
    const tones = kind === 'start' ? [[587, 0.055], [880, 0.07]] : (kind === 'stop' ? [[784, 0.055], [523, 0.075]] : [[440, 0.08]]);
    const js = '(() => { try { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; const ctx = window.__museCueCtx || (window.__museCueCtx = new AC()); if (ctx.state === "suspended") ctx.resume().catch(() => {}); let t = ctx.currentTime + 0.005; for (const [f, d] of ' + JSON.stringify(tones) + ') { const o = ctx.createOscillator(), g = ctx.createGain(); o.type = "sine"; o.frequency.setValueAtTime(f, t); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.05, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + d); o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + d + 0.01); t += d * 0.85; } } catch (e) {} })()';
    this.js(js, surface || 'full-app');
  }
  update(live, phase, fields) {
    if (!live) return;
    if (phase === 'accepted') this.playCue('start', live.surface);
    else if (phase === 'final') this.playCue('stop', live.surface);
    else if (phase === 'cancelled') this.playCue('cancel', live.surface);
    if (this.native.has(live.composerId)) {
      this.emitNative(live, phase, fields);
      return;
    }
    const evt = { phase, composerId: live.composerId, sessionId: live.sessionId, ...(fields || {}) };
    this.js('window.endoHatch && window.endoHatch.onDictationUpdate && window.endoHatch.onDictationUpdate(' + JSON.stringify(evt) + ')', live.surface);
  }
  reject(composerId, requestId, surface) {
    const evt = { phase: 'rejected', composerId, requestId };
    this.js('window.endoHatch && window.endoHatch.onDictationUpdate && window.endoHatch.onDictationUpdate(' + JSON.stringify(evt) + ')', surface || this.composers.get(composerId));
    if (this.audioSettings) this.audioSettings.push();
  }
  start(composerId, requestId, surface) {
    const owner = surface || this.composers.get(composerId);
    if (!this.composers.has(composerId)) return this.reject(composerId, requestId, owner);
    if (this.live) return this.reject(composerId, requestId, owner);
    const live = {
      composerId, requestId, sessionId: crypto.randomUUID(), source: 'web', surface: owner || 'full-app',
      finishing: false, done: false, cancelled: false, recording: false,
      finals: [], partial: '', closeTimer: null,
    };
    this.live = live;
    this.update(live, 'accepted', { requestId, source: 'web' });
    this.update(live, 'preparing');
    const deviceId = this.audioSettings && this.audioSettings.settings.inputDevice || '';
    const script = HELPER + '\nwindow.__museDictationStart(' + JSON.stringify({ sessionId: live.sessionId, deviceId }) + ').catch(() => {});';
    this.js(script, live.surface);
  }
  startShortcut(preferredSurface) {
    if (this.live) return false;
    let composerId = null;
    for (const [id, surface] of this.composers) {
      if (!preferredSurface || surface === preferredSurface) composerId = id;
    }
    if (!composerId) {
      for (const [id] of this.composers) composerId = id;
    }
    if (!composerId) {
      console.log('[dictation] shortcut ignored: no composer registered');
      return false;
    }
    const surface = this.composers.get(composerId) || 'full-app';
    console.log('[dictation] shortcut start composer=' + composerId + ' surface=' + surface);
    this.start(composerId, crypto.randomUUID(), surface);
    return true;
  }
  stopShortcut() {
    if (!this.live) return false;
    console.log('[dictation] shortcut stop');
    this.stop(this.live);
    return true;
  }
  toggleShortcut(preferredSurface) {
    if (this.live) return this.stopShortcut();
    return this.startShortcut(preferredSurface);
  }
  transcript(live) {
    return (live.finals.join(' ') + ' ' + live.partial).replace(/\s+/g, ' ').trim();
  }
  finish(live) {
    if (!live || live.done) return;
    live.done = true;
    if (live.closeTimer) clearTimeout(live.closeTimer);
    const transcript = this.transcript(live);
    if (live.cancelled) this.update(live, 'cancelled');
    else this.update(live, 'final', { transcript });
    if (this.live === live) this.live = null;
    if (this.audioSettings) this.audioSettings.push();
  }
  stop(live) {
    if (!live || live.finishing) return;
    live.finishing = true;
    this.update(live, 'finishing');
    this.js('window.__museDictationStop && window.__museDictationStop(' + JSON.stringify(live.sessionId) + ')', live.surface);
    live.closeTimer = setTimeout(() => { if (this.live === live) this.finish(live); }, 6000);
  }
  cancel(live) {
    if (!live) return;
    live.cancelled = true;
    live.done = true;
    if (live.closeTimer) clearTimeout(live.closeTimer);
    this.update(live, 'cancelled');
    if (this.live === live) this.live = null;
    this.js('window.__museDictationCancel && window.__museDictationCancel(' + JSON.stringify(live.sessionId) + ')', live.surface);
    if (this.audioSettings) this.audioSettings.push();
  }
  match(msg) {
    const live = this.live;
    if (!live || msg.composerId !== live.composerId) return null;
    if (typeof msg.sessionId === 'string') return msg.sessionId === live.sessionId ? live : null;
    if (typeof msg.requestId === 'string') return msg.requestId === live.requestId ? live : null;
    return null;
  }
  onPageEvent(evt) {
    if (!evt || typeof evt.sessionId !== 'string') return;
    const live = this.live;
    if (!live || live.sessionId !== evt.sessionId) return;
    switch (evt.type) {
      case 'ready':
      case 'session':
      case 'open':
        if (!live.recording && !live.finishing) {
          live.recording = true;
          this.update(live, 'recording', { audioLevel: 0 });
        }
        break;
      case 'level': {
        const level = Number(evt.level);
        if (Number.isFinite(level) && !live.finishing) this.update(live, 'recording', { audioLevel: Math.max(0, Math.min(1, level)) });
        break;
      }
      case 'partial':
        if (typeof evt.text === 'string') live.partial = evt.text;
        if (this.native.has(live.composerId)) this.emitNative(live, 'partial', { transcript: this.transcript(live) });
        break;
      case 'final':
        if (typeof evt.text === 'string' && evt.text.trim()) live.finals.push(evt.text.trim());
        if (this.native.has(live.composerId)) this.emitNative(live, 'partial', { transcript: this.transcript(live) });
        break;
      case 'error':
        console.log('[dictation] error: ' + String(evt.message || '').slice(0, 200));
        if (!live.done) {
          live.done = true;
          if (live.closeTimer) clearTimeout(live.closeTimer);
          this.update(live, 'error', { transcript: this.transcript(live) });
          if (this.live === live) this.live = null;
          this.js('window.__museDictationCancel && window.__museDictationCancel(' + JSON.stringify(live.sessionId) + ')', live.surface);
          if (this.audioSettings) this.audioSettings.push();
        }
        break;
      case 'close':
        if (!live.cancelled) this.finish(live);
        break;
      default:
        break;
    }
  }
  handle(action, msg, surface) {
    if (action === 'registerDictationComposer') {
      const id = typeof msg.composerId === 'string' ? msg.composerId : '';
      if (id && id.length <= 128) this.composers.set(id, surface || 'full-app');
      return true;
    }
    if (action === 'unregisterDictationComposer') {
      const id = typeof msg.composerId === 'string' ? msg.composerId : '';
      this.composers.delete(id);
      if (this.live && this.live.composerId === id) this.cancel(this.live);
      return true;
    }
    if (action === 'startDictation') {
      const composerId = typeof msg.composerId === 'string' ? msg.composerId : '';
      const requestId = typeof msg.requestId === 'string' ? msg.requestId : '';
      if (!composerId || !requestId) return true;
      this.start(composerId, requestId, surface);
      return true;
    }
    if (action === 'stopDictation') {
      const live = this.match(msg);
      if (live) this.stop(live);
      return true;
    }
    if (action === 'cancelDictation') {
      const live = this.match(msg);
      if (live) this.cancel(live);
      return true;
    }
    if (action === 'setDictationBackend') {
      if (this.audioSettings) this.audioSettings.push();
      return true;
    }
    return false;
  }
  dispose() {
    if (this.live) this.cancel(this.live);
  }
}
module.exports = { Dictation };
