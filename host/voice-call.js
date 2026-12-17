// Official AmbientPill-style voice call capsule and live caption bubble.
'use strict';
const fs = require('fs');
const path = require('path');
const { BrowserWindow, ipcMain, screen } = require('electron');
const { isHyprland, readLocale } = require('./settings');
const { ensureFramelessFloatRule, placeFloating, getFocusedMonitorArea } = require('./hypr-layout');

const PILL_TITLE = 'Muse Ambient';
const CAPTION_TITLE = 'Muse Ambient Caption';
let FONT_B64 = '';
try { FONT_B64 = fs.readFileSync(path.join(__dirname, 'fonts', 'OptimisticAIVF.woff2')).toString('base64'); } catch (e) { /* fallback system font */ }

const STRINGS = {
  en_US: { connecting: 'Connecting…', mute: 'Mute', unmute: 'Unmute', muteSpeaker: 'Mute speaker', unmuteSpeaker: 'Unmute speaker', showCaptions: 'Show captions', hideCaptions: 'Hide captions', endCall: 'End call' },
  zh_CN: { connecting: '正在连接…', mute: '静音', unmute: '取消静音', muteSpeaker: '扬声器静音', unmuteSpeaker: '取消扬声器静音', showCaptions: '显示字幕', hideCaptions: '隐藏字幕', endCall: '结束通话' },
  zh_TW: { connecting: '正在連線…', mute: '靜音', unmute: '取消靜音', muteSpeaker: '喇叭靜音', unmuteSpeaker: '取消喇叭靜音', showCaptions: '顯示字幕', hideCaptions: '隱藏字幕', endCall: '結束通話' },
  ja_JP: { connecting: '接続中…', mute: 'ミュート', unmute: 'ミュート解除', muteSpeaker: 'スピーカーをミュート', unmuteSpeaker: 'スピーカーのミュートを解除', showCaptions: '字幕を表示', hideCaptions: '字幕を隠す', endCall: '通話を終了' },
  ko_KR: { connecting: '연결 중…', mute: '음소거', unmute: '음소거 해제', muteSpeaker: '스피커 음소거', unmuteSpeaker: '스피커 음소거 해제', showCaptions: '자막 표시', hideCaptions: '자막 숨기기', endCall: '통화 종료' },
};
function stringsFor(locale) {
  const raw = String(locale || 'en_US');
  if (STRINGS[raw]) return STRINGS[raw];
  if (/^zh/i.test(raw)) return /tw|hk|mo/i.test(raw) ? STRINGS.zh_TW : STRINGS.zh_CN;
  if (/^ja/i.test(raw)) return STRINGS.ja_JP;
  if (/^ko/i.test(raw)) return STRINGS.ko_KR;
  return STRINGS.en_US;
}

const BASE_CSS = `
  @font-face {
    font-family: 'Optimistic AI';
    src: url(data:font/woff2;base64,${FONT_B64}) format('woff2');
    font-weight: 100 900;
    font-style: normal;
    font-display: swap;
  }
  html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; background: transparent;
    -webkit-font-smoothing: antialiased; user-select: none;
    font-family: 'Optimistic AI', system-ui, -apple-system, 'Segoe UI', 'Noto Sans', 'Noto Sans CJK SC', sans-serif; }
  .spinner { display: block; width: 16px; height: 16px; flex: 0 0 auto; animation: spin 1s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
`;

function pillHtml(avatarSrc, videoSrc, locale) {
  const t = stringsFor(locale);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
${BASE_CSS}
  body { display: flex; align-items: flex-start; }
  .pill { display: inline-flex; align-items: center; height: 44px; width: max-content; max-width: 640px;
    box-sizing: border-box; padding: 0 6px 0 4px; gap: 4px; border-radius: 22px;
    background: #F9F9F9; border: 0; box-shadow: inset 0 0 0 1px rgba(0,0,0,.14);
    color: #111112; white-space: nowrap; flex: 0 0 auto; }
  .avatar-wrap { position: relative; width: 36px; height: 36px; flex: 0 0 auto; }
  .avatar { display: block; width: 36px; height: 36px; border-radius: 18px; object-fit: cover; }
  .avatar-video { position: absolute; inset: 0; width: 36px; height: 36px; border-radius: 18px; object-fit: cover; display: block; }
  .avatar-video[hidden] { display: none !important; }
  .reconnect { position: absolute; inset: 0; border-radius: 50%; background: rgba(249,249,249,.62);
    display: none; align-items: center; justify-content: center; }
  .reconnect.show { display: flex; }
  .connecting { display: none; align-items: center; gap: 4px; color: inherit; opacity: .9; }
  .connecting.show { display: flex; }
  .connecting-text { font-size: 13px; line-height: 20px; font-weight: 400; max-width: 564px;
    overflow: hidden; text-overflow: ellipsis; }
  .buttons { display: none; align-items: center; gap: 4px; }
  .buttons.show { display: flex; }
  .btn { width: 32px; height: 32px; box-sizing: border-box; flex: 0 0 auto; padding: 0;
    border: 1px solid transparent; border-radius: 16px; background: transparent; color: inherit;
    display: flex; align-items: center; justify-content: center; cursor: pointer; outline: none; }
  .btn svg { display: block; pointer-events: none; }
  .btn:disabled { opacity: .4; cursor: default; }
  .btn.end { background: #DC352F; border-color: #DC352F; color: #FFFFFF; }
  .btn.captions.active { color: #005FB8; }
  .btn.mic.muted { color: #C42B1C; }
  .hidden { display: none !important; }
  @media (prefers-color-scheme: dark) {
    .pill { background: #1E1E1E; box-shadow: inset 0 0 0 1px rgba(255,255,255,.18); color: #FFFFFF; }
    .reconnect { background: rgba(30,30,30,.62); }
    .btn.captions.active { color: #82C6FF; }
    .btn.mic.muted { color: #FF635C; }
  }
  html.dark .pill { background: #1E1E1E; box-shadow: inset 0 0 0 1px rgba(255,255,255,.18); color: #FFFFFF; }
  html.dark .reconnect { background: rgba(30,30,30,.62); }
  html.dark .btn.captions.active { color: #82C6FF; }
  html.dark .btn.mic.muted { color: #FF635C; }
  html.light .pill { background: #F9F9F9; box-shadow: inset 0 0 0 1px rgba(0,0,0,.14); color: #111112; }
  html.light .reconnect { background: rgba(249,249,249,.62); }
  html.light .btn.captions.active { color: #005FB8; }
  html.light .btn.mic.muted { color: #C42B1C; }
</style></head><body>
<div class="pill" id="pill">
  <div class="avatar-wrap">
    <img class="avatar" id="avatar" alt="">
    <video class="avatar-video" id="avatarVideo" muted autoplay loop playsinline hidden></video>
    <div class="reconnect" id="reconnect">
      <svg class="spinner" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5" opacity=".25"/><path d="M8 2a6 6 0 0 1 6 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
    </div>
  </div>
  <div class="connecting" id="connecting">
    <svg class="spinner" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5" opacity=".25"/><path d="M8 2a6 6 0 0 1 6 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
    <span class="connecting-text" id="connectingText"></span>
  </div>
  <div class="buttons" id="buttons">
    <button class="btn captions" id="captions" type="button">
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="1.5" y="3" width="13" height="10" rx="2" stroke="currentColor" stroke-width="1.2"/><path d="M7.2 6.2a2 2 0 1 0 0 3.6M11.4 6.2a2 2 0 1 0 0 3.6" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>
    </button>
    <button class="btn speaker" id="speaker" type="button">
      <svg id="spkOn" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.2 6h2.7L8.4 3.3v9.4L4.9 10H2.2V6Z" fill="currentColor"/><path d="M10.5 5.7a3.1 3.1 0 0 1 0 4.6M12.3 4.1a5.4 5.4 0 0 1 0 7.8" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>
      <svg id="spkOff" class="hidden" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.2 6h2.7L8.4 3.3v9.4L4.9 10H2.2V6Z" fill="currentColor"/><path d="M10.4 6.1l3.4 3.8M13.8 6.1l-3.4 3.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
    </button>
    <button class="btn mic" id="mic" type="button">
      <svg id="micOn" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="5.5" y="1.7" width="5" height="8" rx="2.5" stroke="currentColor" stroke-width="1.2"/><path d="M3.3 7.7a4.7 4.7 0 0 0 9.4 0M8 12.4v1.9M5.8 14.3h4.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>
      <svg id="micOff" class="hidden" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="5.5" y="1.7" width="5" height="8" rx="2.5" stroke="currentColor" stroke-width="1.2"/><path d="M3.3 7.7a4.7 4.7 0 0 0 9.4 0M8 12.4v1.9M5.8 14.3h4.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><path d="M2.5 2.5l11 11" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
    </button>
  </div>
  <button class="btn end" id="end" type="button">
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 5.2c-2.2 0-4.2.6-5.8 1.7-.4.3-.6.7-.5 1.2l.4 1.5c.1.5.6.8 1.1.7l1.9-.4c.4-.1.7-.4.8-.8l.1-.9c.6-.2 1.3-.3 2-.3s1.4.1 2 .3l.1.9c.1.4.4.7.8.8l1.9.4c.5.1 1-.2 1.1-.7l.4-1.5c.1-.5-.1-.9-.5-1.2C12.2 5.8 10.2 5.2 8 5.2Z"/></svg>
  </button>
</div>
<script>
const STR = ${JSON.stringify(t)};
const $ = (id) => document.getElementById(id);
const pill = $('pill'), reconnect = $('reconnect'), connecting = $('connecting'), connectingText = $('connectingText');
const buttons = $('buttons'), captions = $('captions'), speaker = $('speaker'), mic = $('mic'), end = $('end');
const spkOn = $('spkOn'), spkOff = $('spkOff'), micOn = $('micOn'), micOff = $('micOff');
const avatarImg = $('avatar'), avatarVideo = $('avatarVideo');
let currentVideoSrc = avatarVideo.getAttribute('src') || '';
if (currentVideoSrc) { try { const p = avatarVideo.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
window.__musePillAvatar = (src, videoSrc) => {
  if (typeof src === 'string' && src) avatarImg.src = src;
  if (typeof videoSrc === 'string' && videoSrc) {
    if (currentVideoSrc !== videoSrc) { currentVideoSrc = videoSrc; avatarVideo.src = videoSrc; try { avatarVideo.currentTime = 0; } catch (e) {} }
    avatarVideo.hidden = false;
    try { const p = avatarVideo.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
  } else {
    currentVideoSrc = '';
    avatarVideo.hidden = true;
    avatarVideo.removeAttribute('src');
  }
};
let state = {};
let lastW = 0, lastH = 0;
function render() {
  const st = state.status || 'idle';
  const connectingState = st === 'connecting';
  const reconnecting = st === 'reconnecting';
  const connected = !connectingState && st !== 'idle';
  reconnect.classList.toggle('show', reconnecting);
  connecting.classList.toggle('show', connectingState);
  buttons.classList.toggle('show', connected);
  connectingText.textContent = STR.connecting;
  captions.classList.toggle('active', state.captionsEnabled === true);
  captions.title = state.captionsEnabled === true ? STR.hideCaptions : STR.showCaptions;
  captions.setAttribute('aria-label', captions.title);
  const sm = state.speakerMuted === true;
  spkOn.classList.toggle('hidden', sm);
  spkOff.classList.toggle('hidden', !sm);
  speaker.title = sm ? STR.unmuteSpeaker : STR.muteSpeaker;
  speaker.setAttribute('aria-label', speaker.title);
  const mm = state.muted === true;
  mic.classList.toggle('muted', mm);
  micOn.classList.toggle('hidden', mm);
  micOff.classList.toggle('hidden', !mm);
  mic.title = mm ? STR.unmute : STR.mute;
  mic.setAttribute('aria-label', mic.title);
  end.title = STR.endCall;
  end.setAttribute('aria-label', STR.endCall);
  captions.disabled = reconnecting;
  speaker.disabled = reconnecting;
  mic.disabled = reconnecting;
  requestAnimationFrame(() => {
    const r = pill.getBoundingClientRect();
    const w = Math.max(44, Math.min(640, Math.ceil(r.width)));
    const h = Math.ceil(r.height) || 44;
    if (w !== lastW || h !== lastH) {
      lastW = w; lastH = h;
      window.museOverlay && window.museOverlay.metrics({ kind: 'pill', width: w, height: h });
    }
  });
}
window.museOverlay.onState((s) => { state = s || {}; render(); });
captions.addEventListener('click', () => window.museOverlay.action('captions'));
speaker.addEventListener('click', () => window.museOverlay.action('speaker'));
mic.addEventListener('click', () => window.museOverlay.action('mute'));
end.addEventListener('click', () => window.museOverlay.action('hangup'));
render();
</script></body></html>`;
}

function captionHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
${BASE_CSS}
  body { display: flex; align-items: flex-start; justify-content: center; }
  .bubble { display: none; box-sizing: border-box; width: auto; max-width: 340px; flex: 0 1 auto;
    padding: 6px 12px; border-radius: 14px; background: #F9F9F9; border: 1px solid rgba(0,0,0,.14);
    color: #111112; font-size: 12px; line-height: 18px; word-break: break-word; vertical-align: top; }
  .bubble.show { display: inline-block; }
  .scroll { display: block; max-width: 316px; max-height: 36px; overflow: hidden; }
  #text { white-space: pre-wrap; }
  @media (prefers-color-scheme: dark) {
    .bubble { background: #1E1E1E; border-color: rgba(255,255,255,.18); color: #FFFFFF; }
  }
  html.dark .bubble { background: #1E1E1E; border-color: rgba(255,255,255,.18); color: #FFFFFF; }
  html.light .bubble { background: #F9F9F9; border-color: rgba(0,0,0,.14); color: #111112; }
</style></head><body>
<div class="bubble" id="bubble"><div class="scroll" id="scroll"><span id="text"></span></div></div>
<script>
const $ = (id) => document.getElementById(id);
const bubble = $('bubble'), scroll = $('scroll'), text = $('text');
let last = '';
let lastW = 0, lastH = 0, pending = false;
function measure() {
  pending = false;
  const r = bubble.getBoundingClientRect();
  const w = Math.ceil(r.width) || 0;
  const h = Math.ceil(r.height) || 0;
  if (w !== lastW || h !== lastH) {
    lastW = w; lastH = h;
    window.museOverlay && window.museOverlay.metrics({ kind: 'caption', width: w, height: h });
  }
}
function render() {
  const value = typeof last === 'string' ? last : '';
  if (!value) {
    bubble.classList.remove('show');
    text.textContent = '';
    measure();
    return;
  }
  if (text.textContent !== value) text.textContent = value;
  bubble.classList.add('show');
  scroll.scrollTop = scroll.scrollHeight;
  if (!pending) { pending = true; requestAnimationFrame(measure); }
}
window.museOverlay.onState((s) => {
  const visible = s && s.visible === true;
  last = visible && typeof s.caption === 'string' ? s.caption : '';
  render();
});
</script></body></html>`;
}

class VoiceCallUI {
  constructor({ getMainWin, iconPath, configDir, embedDir }) {
    this.getMainWin = getMainWin;
    this.avatarSrc = '';
    for (const file of [path.join(__dirname, 'quickchat-avatar.png'), iconPath, path.join(__dirname, 'icon.png')]) {
      if (!file) continue;
      try { this.avatarSrc = 'data:image/png;base64,' + fs.readFileSync(file).toString('base64'); break; } catch (e) { /* try next */ }
    }
    this.defaultAvatarSrc = this.avatarSrc;
    this.videoSrc = '';
    this.themeMode = '';
    let locale = 'en_US';
    try {
      locale = readLocale(configDir || path.join(require('os').homedir(), '.config', 'muse-embed-linux'), embedDir || path.join(__dirname, '..', 'embed', 'hatch'));
    } catch (e) { /* default */ }
    this.locale = locale;
    this.state = this.blankState();
    this.pillWin = null;
    this.captionWin = null;
    this.metrics = { pill: { width: 0, height: 0 }, caption: { width: 0, height: 0 } };
    this.bounds = { pill: null, caption: null };
    this.ipcHandler = (_event, payload) => {
      if (payload && typeof payload.action === 'string') this.onAction(payload.action);
    };
    this.metricsHandler = (event, payload) => this.onMetrics(event, payload);
    ipcMain.on('muse-voice-ui', this.ipcHandler);
    ipcMain.on('muse-voice-metrics', this.metricsHandler);
  }
  blankState() {
    return {
      visible: false, live: false, status: 'idle', muted: false, speakerMuted: false,
      agentSpeaking: false, captionsEnabled: false, caption: '', hadConnected: false, error: '',
    };
  }
  snapshot() {
    const s = this.state;
    return {
      visible: s.visible, live: s.live, status: s.status, muted: s.muted,
      speakerMuted: s.speakerMuted, agentSpeaking: s.agentSpeaking,
      captionsEnabled: s.captionsEnabled, caption: s.visible ? s.caption : '', error: s.error,
    };
  }
  createWindow(html, { title, width, height, clickThrough }) {
    const win = new BrowserWindow({
      title, width, height, x: 0, y: 0, frame: false, transparent: true, resizable: false, movable: false,
      alwaysOnTop: true, skipTaskbar: true, hasShadow: false, focusable: !clickThrough, show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: path.join(__dirname, 'overlay-preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false,
      },
    });
    win.on('page-title-updated', (event) => { event.preventDefault(); if (!win.isDestroyed()) win.setTitle(title); });
    win.setAlwaysOnTop(true, 'screen-saver');
    if (clickThrough) { try { win.setIgnoreMouseEvents(true, { forward: false }); } catch (e) { /* ignore */ } }
    win.webContents.on('console-message', (_e, level, message) => {
      if (level === 2 || level === 3) console.log('[voice-ui] ' + String(message || '').slice(0, 200));
    });
    win.webContents.on('did-finish-load', () => {
      this.pushState(win);
      if (this.themeMode) this.applyThemeTo(win, this.themeMode);
      if (win === this.pillWin && (this.avatarSrc || this.videoSrc)) {
        win.webContents.executeJavaScript('window.__musePillAvatar && window.__musePillAvatar(' + JSON.stringify(this.avatarSrc) + ',' + JSON.stringify(this.videoSrc) + ')').catch(() => {});
      }
    });
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => {});
    return win;
  }
  applyThemeTo(win, mode) {
    if (!win || win.isDestroyed()) return;
    const js = 'document.documentElement.classList.toggle("dark",' + (mode === 'dark') + ');document.documentElement.classList.toggle("light",' + (mode === 'light') + ');';
    win.webContents.executeJavaScript(js).catch(() => {});
  }
  setTheme(mode) {
    if (mode !== 'dark' && mode !== 'light') return;
    this.themeMode = mode;
    this.applyThemeTo(this.pillWin, mode);
    this.applyThemeTo(this.captionWin, mode);
  }
  setAvatar(payload) {
    if (typeof payload === 'string') payload = { src: payload, videoSrc: '' };
    if (!payload || typeof payload !== 'object') return;
    this.avatarSrc = typeof payload.src === 'string' && payload.src ? payload.src : this.defaultAvatarSrc;
    this.videoSrc = typeof payload.videoSrc === 'string' ? payload.videoSrc : '';
    if (!this.pillWin || this.pillWin.isDestroyed()) return;
    try {
      this.pillWin.webContents.executeJavaScript('window.__musePillAvatar && window.__musePillAvatar(' + JSON.stringify(this.avatarSrc) + ',' + JSON.stringify(this.videoSrc) + ')').catch(() => {});
    } catch (e) { /* ignore */ }
  }
  ensurePill() {
    if (this.pillWin && !this.pillWin.isDestroyed()) return this.pillWin;
    this.pillWin = this.createWindow(pillHtml(this.avatarSrc, this.videoSrc, this.locale), { title: PILL_TITLE, width: 640, height: 44, clickThrough: false });
    this.pillWin.on('closed', () => { this.pillWin = null; });
    return this.pillWin;
  }
  ensureCaption() {
    if (this.captionWin && !this.captionWin.isDestroyed()) return this.captionWin;
    this.captionWin = this.createWindow(captionHtml(), { title: CAPTION_TITLE, width: 340, height: 50, clickThrough: true });
    this.captionWin.on('closed', () => { this.captionWin = null; });
    return this.captionWin;
  }
  pushState(win) {
    if (!win || win.isDestroyed()) return;
    try { win.webContents.send('muse-voice-state', this.snapshot()); } catch (e) { /* ignore */ }
  }
  pushAll() {
    if (this.pillWin && !this.pillWin.isDestroyed()) this.pushState(this.pillWin);
    if (this.captionWin && !this.captionWin.isDestroyed()) this.pushState(this.captionWin);
  }
  onMetrics(event, payload) {
    if (!payload || typeof payload.kind !== 'string') return;
    const sender = event && event.sender ? BrowserWindow.fromWebContents(event.sender) : null;
    if (payload.kind === 'pill' && sender === this.pillWin) {
      const w = Number(payload.width) || 0;
      if (w > 0 && w <= 640) {
        this.metrics.pill = { width: Math.max(44, Math.ceil(w)), height: 44 };
        this.layout();
      }
    } else if (payload.kind === 'caption' && sender === this.captionWin) {
      const w = Number(payload.width) || 0;
      const h = Number(payload.height) || 0;
      if (w >= 0 && h >= 0 && w <= 340 && h <= 60) {
        this.metrics.caption = { width: Math.ceil(w), height: Math.ceil(h) };
        this.layout();
      }
    }
  }
  layout() {
    const area = (isHyprland() && getFocusedMonitorArea()) || screen.getPrimaryDisplay().workArea;
    this.targetWorkspaceId = area.workspaceId || null;
    const visible = this.state.visible === true;
    const pillW = Math.max(44, Math.min(640, this.state.visible && this.metrics.pill.width ? this.metrics.pill.width : 190));
    const captionText = visible ? String(this.state.caption || '') : '';
    const capW = Math.max(0, Math.min(340, this.metrics.caption.width || 0));
    const capH = Math.max(0, Math.min(60, this.metrics.caption.height || 0));
    const showCaption = visible && captionText.length > 0 && capW > 0 && capH > 0;
    if (!visible) {
      this.bounds = { pill: null, caption: null };
      this.hideWindow(this.pillWin);
      this.hideWindow(this.captionWin);
      return;
    }
    const frameH = showCaption ? 50 + capH + 28 : 44 + 28;
    const frameTop = area.y + area.height - frameH - 12;
    const centerX = area.x + Math.floor(area.width / 2);
    const pillBounds = { x: centerX - Math.floor(pillW / 2), y: frameTop, width: pillW, height: 44 };
    const captionBounds = showCaption
      ? { x: centerX - 170, y: frameTop + 50, width: 340, height: capH }
      : null;
    this.bounds = { pill: pillBounds, caption: captionBounds };
    const pillWin = this.ensurePill();
    this.setBounds(pillWin, PILL_TITLE, pillBounds, true);
    if (showCaption) {
      const captionWin = this.ensureCaption();
      this.setBounds(captionWin, CAPTION_TITLE, captionBounds, true);
    } else {
      this.hideWindow(this.captionWin);
    }
  }
  hideWindow(win) {
    if (win && !win.isDestroyed() && win.isVisible()) win.hide();
  }
  setBounds(win, title, bounds, shouldShow) {
    if (!win || win.isDestroyed() || !bounds) return;
    if (isHyprland()) {
      ensureFramelessFloatRule('muse-voice-' + title.toLowerCase().replace(/\s+/g, '-'), title, { noFrame: true, pin: true });
      const opts = { title, width: bounds.width, height: bounds.height, x: bounds.x, y: bounds.y, noFrame: true, workspaceId: this.targetWorkspaceId || null };
      if (shouldShow && !win.isVisible()) {
        win.showInactive();
        setTimeout(() => {
          if (!win.isDestroyed() && win.isVisible()) placeFloating(opts);
        }, 70);
      } else if (win.isVisible()) {
        placeFloating(opts);
      }
      return;
    }
    try { win.setBounds({ x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) }); } catch (e) { /* ignore */ }
    if (shouldShow && !win.isVisible()) win.showInactive();
  }
  onAction(action) {
    const main = this.getMainWin();
    if (!main || main.isDestroyed()) return;
    let js = '';
    if (action === 'mute') js = 'window.endoHatch && window.endoHatch.setWebVoiceCallMuted && window.endoHatch.setWebVoiceCallMuted({muted:' + JSON.stringify(!this.state.muted) + '})';
    else if (action === 'speaker') js = 'window.endoHatch && window.endoHatch.setWebVoiceCallSpeakerMuted && window.endoHatch.setWebVoiceCallSpeakerMuted({muted:' + JSON.stringify(!this.state.speakerMuted) + '})';
    else if (action === 'captions') js = 'window.endoHatch && window.endoHatch.setNativeVoiceCaptions && window.endoHatch.setNativeVoiceCaptions(' + JSON.stringify(!this.state.captionsEnabled) + ')';
    else if (action === 'hangup') js = 'window.endoHatch && window.endoHatch.endWebVoiceCall && window.endoHatch.endWebVoiceCall()';
    if (!js) return;
    main.webContents.executeJavaScript(js).catch((e) => console.log('[voice-ui] action ' + action + ' failed: ' + e.message));
    console.log('[voice-ui] action ' + action);
  }
  handle(action, msg) {
    if (action === 'webVoiceCallState') {
      const live = msg.live === true;
      const status = typeof msg.status === 'string' ? msg.status : (live ? 'connected' : 'idle');
      const hadConnected = live && (this.state.hadConnected || status === 'connected' || !status || status === 'live');
      let callStatus = 'idle';
      if (live) {
        if (status === 'connected' || status === 'live' || !status) {
          callStatus = msg.muted === true ? 'muted' : (msg.agentSpeaking === true ? 'speaking' : 'listening');
        } else if (this.state.hadConnected) {
          callStatus = 'reconnecting';
        } else {
          callStatus = 'connecting';
        }
      }
      const prevCaption = this.state.caption;
      this.state.visible = live;
      this.state.live = live;
      this.state.status = callStatus;
      this.state.muted = live && msg.muted === true;
      this.state.speakerMuted = live && msg.speakerMuted === true;
      this.state.agentSpeaking = live && msg.agentSpeaking === true;
      this.state.hadConnected = hadConnected;
      this.state.error = msg.errorKind ? String(msg.errorKind) + (msg.errorPhase ? ':' + msg.errorPhase : '') : '';
      if (!live) this.state.caption = '';
      else if (!this.state.captionsEnabled) this.state.caption = '';
      this.sync();
      if (prevCaption !== this.state.caption) this.syncCaption();
      if (callStatus !== 'idle' || live) {
        console.log('[voice-ui] state status=' + callStatus + ' live=' + live + ' muted=' + this.state.muted + ' speakerMuted=' + this.state.speakerMuted + ' speaking=' + this.state.agentSpeaking);
      }
      return true;
    }
    if (action === 'webVoiceCallCaptions') {
      const live = msg.live === true;
      const enabled = msg.enabled === true;
      const caption = msg.caption && typeof msg.caption.text === 'string' && msg.caption.text.length > 0 ? msg.caption.text : '';
      this.state.captionsEnabled = enabled;
      this.state.caption = this.state.live && live && enabled ? caption : '';
      this.sync();
      return true;
    }
    if (action === 'webVoiceCallHungUp') {
      const prev = this.state.caption;
      this.state = this.blankState();
      this.sync();
      if (prev) this.syncCaption();
      console.log('[voice-ui] hung up');
      return true;
    }
    if (action === 'webVoiceCallOffered') {
      console.log('[voice-ui] offered=' + (msg.offered === true) + ' shown=' + (msg.shown === true));
      return true;
    }
    if (action === 'webVoiceCallStartResult') {
      console.log('[voice-ui] start source=' + String(msg.source) + ' accepted=' + (msg.accepted === true));
      return true;
    }
    if (action === 'voiceCallButtonShown') return true;
    return false;
  }
  sync() {
    if (!this.state.visible) {
      this.layout();
      this.pushAll();
      return;
    }
    const pillWin = this.ensurePill();
    this.pushState(pillWin);
    if (this.state.caption) {
      const captionWin = this.ensureCaption();
      this.pushState(captionWin);
    }
    this.layout();
  }
  syncCaption() {
    if (!this.captionWin || this.captionWin.isDestroyed()) return;
    this.pushState(this.captionWin);
    this.layout();
  }
  reset() {
    this.state = this.blankState();
    this.layout();
    this.pushAll();
  }
  destroy() {
    this.reset();
    for (const w of [this.pillWin, this.captionWin]) {
      try { if (w && !w.isDestroyed()) w.destroy(); } catch (e) { /* ignore */ }
    }
    this.pillWin = null;
    this.captionWin = null;
    try { ipcMain.removeListener('muse-voice-ui', this.ipcHandler); } catch (e) { /* ignore */ }
    try { ipcMain.removeListener('muse-voice-metrics', this.metricsHandler); } catch (e) { /* ignore */ }
  }
}
module.exports = { VoiceCallUI };
