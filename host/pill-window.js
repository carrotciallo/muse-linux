// Official-style floating Muse avatar pill: secure context-isolated, draggable
// launcher supporting custom avatar image/video and Hyprland floating placement.
'use strict';
const fs = require('fs');
const path = require('path');
const { BrowserWindow, ipcMain, screen } = require('electron');
const { isHyprland } = require('./settings');
const { readSettings, updateSettings } = require('./settings-store');
const {
  ensureFramelessFloatRule,
  placeFloating,
  findWindowByTitle,
  getCursorPos,
  getFocusedMonitorArea,
  moveWindowAsync,
} = require('./hypr-layout');

const PILL_TITLE = 'Muse Pill';

class PillWindow {
  constructor({ getMainWin, iconPath, configDir }) {
    this.getMainWin = getMainWin;
    this.iconPath = iconPath;
    this.configDir = configDir || null;
    this.win = null;
    this.visible = false;
    this.placed = false;
    this.quitting = false;
    this.dragState = null;
    this.hasCustomPos = false;
    this.posX = 0;
    this.posY = 0;
    this.targetWorkspaceId = null;
    if (this.configDir) {
      const s = readSettings(this.configDir);
      if (s.pillPos && Number.isFinite(s.pillPos.x) && Number.isFinite(s.pillPos.y)) {
        this.posX = Math.round(s.pillPos.x);
        this.posY = Math.round(s.pillPos.y);
        this.hasCustomPos = true;
      }
    }
    this.defaultAvatarSrc = '';
    for (const file of [path.join(__dirname, 'quickchat-avatar.png'), iconPath, path.join(__dirname, 'icon.png')]) {
      if (!file) continue;
      try { this.defaultAvatarSrc = 'data:image/png;base64,' + fs.readFileSync(file).toString('base64'); break; } catch (e) { /* next */ }
    }
    this.avatarSrc = this.defaultAvatarSrc;
    this.videoSrc = '';
    ipcMain.on('muse-pill-focus', () => {
      const main = this.getMainWin();
      if (!main || main.isDestroyed()) return;
      if (main.isVisible() && main.isFocused()) main.hide(); else { main.show(); main.focus(); }
    });
    ipcMain.on('muse-pill-drag', (_e, phase) => this.drag(phase));
  }

  savePos() {
    if (!this.configDir || !this.hasCustomPos) return;
    try { updateSettings(this.configDir, { pillPos: { x: Math.round(this.posX), y: Math.round(this.posY) } }); } catch (e) { /* ignore */ }
  }

  setAvatar(payload) {
    if (typeof payload === 'string') payload = { src: payload, videoSrc: '' };
    if (!payload || typeof payload !== 'object') return;
    this.avatarSrc = (typeof payload.src === 'string' && payload.src) ? payload.src : this.defaultAvatarSrc;
    this.videoSrc = typeof payload.videoSrc === 'string' ? payload.videoSrc : '';
    if (this.win && !this.win.isDestroyed()) {
      const js = 'window.__museFloatingPillAvatar && window.__museFloatingPillAvatar(' + JSON.stringify(this.avatarSrc) + ',' + JSON.stringify(this.videoSrc) + ')';
      this.win.webContents.executeJavaScript(js).catch(() => {});
    }
  }

  drag(phase) {
    if (!this.win || this.win.isDestroyed()) { this.dragState = null; return; }
    if (phase === 'end') {
      this.dragState = null;
      this.savePos();
      return;
    }
    if (isHyprland()) {
      if (phase === 'start') {
        const match = findWindowByTitle(PILL_TITLE);
        const cur = getCursorPos();
        if (!match || !match.address || !Array.isArray(match.at) || !cur) {
          this.dragState = null;
          return;
        }
        this.dragState = {
          mode: 'hypr',
          address: match.address,
          startWinX: match.at[0],
          startWinY: match.at[1],
          startCurX: cur.x,
          startCurY: cur.y,
          inFlight: false,
          pending: false,
        };
        return;
      }
      if (phase === 'move') {
        const st = this.dragState;
        if (!st || st.mode !== 'hypr') return;
        if (st.inFlight) { st.pending = true; return; }
        const cur = getCursorPos();
        if (!cur) return;
        const nx = Math.round(st.startWinX + (cur.x - st.startCurX));
        const ny = Math.round(st.startWinY + (cur.y - st.startCurY));
        this.posX = nx;
        this.posY = ny;
        this.hasCustomPos = true;
        st.inFlight = true;
        moveWindowAsync(st.address, nx, ny, () => {
          st.inFlight = false;
          if (st.pending && this.dragState === st) {
            st.pending = false;
            this.drag('move');
          }
        });
      }
      return;
    }
    if (phase === 'start') {
      try {
        const [wx, wy] = this.win.getPosition();
        const cur = screen.getCursorScreenPoint();
        this.dragState = { mode: 'electron', startWinX: wx, startWinY: wy, startCurX: cur.x, startCurY: cur.y };
      } catch (e) { this.dragState = null; }
      return;
    }
    if (phase === 'move') {
      const st = this.dragState;
      if (!st || st.mode !== 'electron') return;
      try {
        const cur = screen.getCursorScreenPoint();
        const nx = Math.round(st.startWinX + (cur.x - st.startCurX));
        const ny = Math.round(st.startWinY + (cur.y - st.startCurY));
        this.posX = nx;
        this.posY = ny;
        this.hasCustomPos = true;
        this.win.setPosition(nx, ny);
      } catch (e) { /* ignore */ }
    }
  }

  show() {
    if (this.win && !this.win.isDestroyed()) {
      this.win.show();
      this.visible = true;
      this.placed = false;
      setTimeout(() => this.placeIfNeeded(), 80);
      return;
    }
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      html, body { margin:0; width:60px; height:60px; overflow:hidden; background:transparent; display:flex; align-items:center; justify-content:center; user-select:none; }
      button { position:relative; width:56px; height:56px; border-radius:50%; padding:0; overflow:hidden; cursor:grab; outline:none;
        border:1.5px solid rgba(0,0,0,.16); background:#FCFCFC; transition:transform .12s ease; }
      button:hover { transform:scale(1.04); }
      button:active { cursor:grabbing; transform:scale(.96); }
      img, video { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; display:block; pointer-events:none; -webkit-user-drag:none; }
      video[hidden] { display:none !important; }
      @media (prefers-color-scheme:dark) { button { border-color:rgba(255,255,255,.24); background:#1E1E1E; } }
    </style></head><body>
      <button id="pillBtn" type="button" title="Muse">
        <img id="avImg" alt="">
        <video id="avVid" muted autoplay loop playsinline hidden></video>
      </button>
      <script>
        const btn = document.getElementById('pillBtn');
        const img = document.getElementById('avImg');
        const vid = document.getElementById('avVid');
        let armed = false, dragging = false, suppressClick = false, startX = 0, startY = 0;
        function endDrag() {
          if (!armed && !dragging) return;
          armed = false;
          if (dragging) {
            dragging = false;
            window.museOverlay && window.museOverlay.pillDrag('end');
          }
        }
        btn.addEventListener('mousedown', (e) => {
          if (e.button !== 0) return;
          armed = true;
          dragging = false;
          suppressClick = false;
          startX = e.clientX;
          startY = e.clientY;
        });
        window.addEventListener('mousemove', (e) => {
          if (!armed) return;
          if ((e.buttons & 1) === 0) { endDrag(); return; }
          if (!dragging) {
            if (Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return;
            dragging = true;
            suppressClick = true;
            window.museOverlay && window.museOverlay.pillDrag('start');
          }
          window.museOverlay && window.museOverlay.pillDrag('move');
        });
        window.addEventListener('mouseup', endDrag);
        window.addEventListener('blur', endDrag);
        btn.addEventListener('click', () => {
          if (suppressClick) { suppressClick = false; return; }
          window.museOverlay && window.museOverlay.pillClick();
        });
        if (vid.getAttribute('src')) { try { const p = vid.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
        window.__museFloatingPillAvatar = (src, videoSrc) => {
          if (src) img.src = src;
          if (videoSrc) { vid.src = videoSrc; vid.hidden = false; try { const p = vid.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
          else { vid.hidden = true; vid.removeAttribute('src'); }
        };
      </script></body></html>`;
    const area = (isHyprland() && getFocusedMonitorArea()) || screen.getPrimaryDisplay().workArea;
    const inArea = this.hasCustomPos &&
      this.posX >= area.x && this.posX <= area.x + area.width - 40 &&
      this.posY >= area.y && this.posY <= area.y + area.height - 40;
    if (!inArea) {
      this.posX = area.x + area.width - 80;
      this.posY = area.y + area.height - 80;
    }
    this.targetWorkspaceId = area.workspaceId || null;
    this.placed = false;
    if (isHyprland()) ensureFramelessFloatRule('muse-pill', PILL_TITLE, { noFrame: true, pin: true });
    this.win = new BrowserWindow({
      width: 60, height: 60, x: this.posX, y: this.posY,
      title: PILL_TITLE,
      frame: false, transparent: true, resizable: false, movable: true,
      alwaysOnTop: true, skipTaskbar: true, hasShadow: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: path.join(__dirname, 'overlay-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    this.win.setAlwaysOnTop(true, 'screen-saver');
    this.win.on('page-title-updated', (e) => { e.preventDefault(); if (this.win && !this.win.isDestroyed()) this.win.setTitle(PILL_TITLE); });
    this.win.on('close', (e) => {
      if (!this.quitting) {
        e.preventDefault();
      }
    });
    this.win.webContents.on('did-finish-load', () => {
      if (!this.win || this.win.isDestroyed()) return;
      const js = 'window.__museFloatingPillAvatar && window.__museFloatingPillAvatar(' + JSON.stringify(this.avatarSrc) + ',' + JSON.stringify(this.videoSrc) + ')';
      this.win.webContents.executeJavaScript(js).catch(() => {});
    });
    this.win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch((e) => console.log('[pill] load failed: ' + e.message));
    this.win.on('closed', () => { this.win = null; this.visible = false; this.placed = false; });
    this.visible = true;
    setTimeout(() => this.placeIfNeeded(), 80);
  }

  placeIfNeeded(attempt = 0) {
    if (this.placed || !this.win || this.win.isDestroyed() || !this.visible) return;
    if (!isHyprland()) { this.placed = true; return; }
    const ok = placeFloating({
      title: PILL_TITLE,
      width: 60,
      height: 60,
      x: this.posX,
      y: this.posY,
      noFrame: true,
      workspaceId: this.targetWorkspaceId || null,
    });
    if (ok) { this.placed = true; return; }
    if (attempt < 10) setTimeout(() => this.placeIfNeeded(attempt + 1), 160);
  }

  hide() {
    this.dragState = null;
    if (this.win && !this.win.isDestroyed()) this.win.hide();
    this.visible = false;
  }

  setEnabled(on) {
    if (on) this.show(); else this.hide();
  }

  destroy() {
    this.quitting = true;
    this.dragState = null;
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
    this.visible = false;
  }
}

module.exports = { PillWindow };
