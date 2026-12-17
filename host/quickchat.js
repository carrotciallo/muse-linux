// Independent Quick Chat window. Hosts the Embed "thread" surface in a compact
// floating BrowserWindow with a native top bar and composer overlay.
'use strict';
const path = require('path');
const { BrowserWindow, screen } = require('electron');
const { isHyprland } = require('./settings');
const {
  placeFloating,
  ensureFramelessFloatRule,
  findWindowByTitle,
  getCursorPos,
  getFocusedMonitorArea,
  moveWindowAsync,
} = require('./hypr-layout');
const { SCRIPT: UI_SCRIPT } = require('./quickchat-ui');

const QC_TITLE = 'Muse Quick Chat';

class QuickChatWindow {
  constructor({ getMainWin, configDir, onExpand, onCall, onShow }) {
    this.getMainWin = getMainWin;
    this.configDir = configDir;
    this.onExpand = onExpand || (() => {});
    this.onCall = onCall || (() => {});
    this.onShow = onShow || (() => {});
    this.win = null;
    this.quitting = false;
    this.placed = false;
    this.hasCustomPos = false;
    this.dragState = null;
    this.status = 'connecting';
    this.avatarPayload = null;
    this.uiInstalled = false;
    this.width = 440;
    this.height = 576;
    this.posX = 0;
    this.posY = 0;
  }
  get window() { return this.win; }
  visible() { return !!(this.win && !this.win.isDestroyed() && this.win.isVisible()); }
  focused() { return !!(this.win && !this.win.isDestroyed() && this.win.isFocused()); }
  computeTargetArea() {
    if (isHyprland()) {
      const m = getFocusedMonitorArea();
      if (m) return m;
    }
    const main = this.getMainWin();
    try {
      if (main && !main.isDestroyed()) return screen.getDisplayMatching(main.getBounds()).workArea;
    } catch (e) { /* primary */ }
    return screen.getPrimaryDisplay().workArea;
  }
  ensureWindow() {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const area = this.computeTargetArea();
    const width = this.width;
    const height = Math.min(this.height, Math.max(320, area.height - 80));
    const inArea = this.hasCustomPos &&
      this.posX >= area.x && this.posX < area.x + area.width - 80 &&
      this.posY >= area.y && this.posY < area.y + area.height - 80;
    const x = inArea ? this.posX : (area.x + Math.floor((area.width - width) / 2));
    const y = inArea ? this.posY : (area.y + Math.max(0, area.height - 80 - height));
    this.posX = x; this.posY = y; this.height = height;
    this.targetWorkspaceId = area.workspaceId || null;
    this.placed = false;
    if (isHyprland()) ensureFramelessFloatRule('muse-quickchat', QC_TITLE);
    this.win = new BrowserWindow({
      width, height, x, y,
      minWidth: 375, minHeight: 270, maxWidth: 800, maxHeight: 808,
      title: QC_TITLE,
      frame: false,
      transparent: false,
      hasShadow: false,
      resizable: true,
      movable: true,
      show: false,
      alwaysOnTop: true,
      backgroundColor: '#FCFCFC',
      icon: path.join(__dirname, 'icon.png'),
      skipTaskbar: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        additionalArguments: ['--muse-surface=thread'],
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: true,
      },
    });
    try { this.win.setAlwaysOnTop(true, 'floating'); } catch (e) { /* ignore */ }
    this.win.on('page-title-updated', (event) => {
      event.preventDefault();
      if (this.win && !this.win.isDestroyed()) this.win.setTitle(QC_TITLE);
    });
    this.win.on('move', () => {
      if (!this.win || this.win.isDestroyed() || isHyprland()) return;
      try {
        const [mx, my] = this.win.getPosition();
        this.posX = mx;
        this.posY = my;
        this.hasCustomPos = true;
      } catch (e) { /* ignore */ }
    });
    this.win.webContents.on('console-message', (_event, levelOrDetails, message) => {
      let level = levelOrDetails;
      let text = message;
      if (levelOrDetails && typeof levelOrDetails === 'object') {
        level = levelOrDetails.level;
        text = levelOrDetails.message;
      }
      if (level === 'warning' || level === 'error' || level === 2 || level === 3) {
        console.log('[quickchat.page] ' + String(text || '').slice(0, 300).replace(/\s+/g, ' '));
      }
    });
    this.win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault();
        this.hide();
      }
    });
    this.win.on('close', (event) => {
      if (!this.quitting) {
        event.preventDefault();
        this.hide();
      }
    });
    this.win.on('closed', () => { this.win = null; });
    this.uiInstalled = false;
    this.win.loadURL('https://muse.ai/').catch((e) => console.log('[quickchat] load failed: ' + e.message));
    return this.win;
  }
  placeIfNeeded() {
    if (this.placed || !this.win || this.win.isDestroyed()) return;
    if (!isHyprland()) { this.placed = true; return; }
    const ok = placeFloating({
      title: QC_TITLE,
      width: this.width,
      height: this.height,
      x: this.posX,
      y: this.posY,
      noFrame: false,
      workspaceId: this.targetWorkspaceId || null,
    });
    if (ok) this.placed = true;
    if (!ok) setTimeout(() => { if (this.visible() && !this.placed) this.placeIfNeeded(); }, 180);
  }
  drag(phase) {
    if (!this.win || this.win.isDestroyed()) { this.dragState = null; return; }
    if (phase === 'end') {
      this.dragState = null;
      return;
    }
    if (isHyprland()) {
      if (phase === 'start') {
        const match = findWindowByTitle(QC_TITLE);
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
    const win = this.ensureWindow();
    if (win.isMinimized()) win.restore();
    if (isHyprland()) {
      const area = this.computeTargetArea();
      const inArea = this.hasCustomPos &&
        this.posX >= area.x && this.posX < area.x + area.width - 80 &&
        this.posY >= area.y && this.posY < area.y + area.height - 80;
      if (!inArea) {
        this.posX = area.x + Math.floor((area.width - this.width) / 2);
        this.posY = area.y + Math.max(0, area.height - 80 - this.height);
      }
      this.targetWorkspaceId = area.workspaceId || null;
      ensureFramelessFloatRule('muse-quickchat', QC_TITLE);
      this.placed = false;
    }
    win.show();
    win.focus();
    win.webContents.executeJavaScript('(() => { const v = document.getElementById("qc-avatar-video"); if (v && !v.hidden && v.src) { const p = v.play(); if (p && p.catch) p.catch(() => {}); } })()').catch(() => {});
    setTimeout(() => this.placeIfNeeded(), 80);
    setTimeout(() => { if (this.win && !this.win.isDestroyed() && this.win.isVisible()) { this.win.focus(); this.win.webContents.focus(); } }, 260);
    try { this.onShow(); } catch (e) { /* ignore */ }
    console.log('[quickchat] shown');
  }
  hide() {
    this.dragState = null;
    if (isHyprland()) {
      try {
        const match = findWindowByTitle(QC_TITLE);
        if (match && Array.isArray(match.at)) {
          this.posX = match.at[0];
          this.posY = match.at[1];
          this.hasCustomPos = true;
        }
      } catch (e) { /* ignore */ }
      this.placed = false;
    }
    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.executeJavaScript('(() => { const v = document.getElementById("qc-avatar-video"); if (v) v.pause(); })()').catch(() => {});
      this.win.hide();
      console.log('[quickchat] hidden');
    }
  }
  toggle() {
    if (this.visible() && this.focused()) this.hide();
    else this.show();
  }
  async installUI() {
    if (!this.win || this.win.isDestroyed()) return;
    try {
      await this.win.webContents.executeJavaScript(UI_SCRIPT);
      this.uiInstalled = true;
      if (this.win && !this.win.isDestroyed()) {
        this.setStatus(this.status);
        if (this.avatarPayload) this.setAvatar(this.avatarPayload);
      }
      console.log('[quickchat] UI installed');
    } catch (e) {
      console.log('[quickchat] UI install failed: ' + e.message);
    }
  }
  setAvatar(payload) {
    if (typeof payload === 'string') payload = { src: payload, videoSrc: '' };
    if (!payload || typeof payload !== 'object') return;
    this.avatarPayload = {
      src: typeof payload.src === 'string' ? payload.src : '',
      videoSrc: typeof payload.videoSrc === 'string' ? payload.videoSrc : '',
    };
    if (!this.win || this.win.isDestroyed() || !this.uiInstalled) return;
    const js = 'window.__museQcAvatar && window.__museQcAvatar(' + JSON.stringify(this.avatarPayload) + ')';
    this.win.webContents.executeJavaScript(js).catch(() => {});
  }
  setStatus(state) {
    this.status = state;
    if (!this.win || this.win.isDestroyed()) return;
    const js = 'window.__museQcStatus && window.__museQcStatus(' + JSON.stringify(state) + ')';
    this.win.webContents.executeJavaScript(js).catch(() => {});
  }
  sendResult(ok, reason) {
    if (!this.win || this.win.isDestroyed()) return;
    const js = 'window.__museQcSendResult && window.__museQcSendResult(' + JSON.stringify(ok === true) + ',' + JSON.stringify(String(reason || '')) + ')';
    this.win.webContents.executeJavaScript(js).catch(() => {});
  }
  expand() {
    const main = this.getMainWin();
    this.hide();
    if (main && !main.isDestroyed()) { main.show(); main.focus(); }
    if (this.onExpand) this.onExpand();
  }
  call() {
    if (this.onCall) this.onCall();
  }
  resetForSignOut() {
    this.quitting = true;
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
    this.uiInstalled = false;
    this.quitting = false;
    this.placed = false;
  }
  destroy() {
    this.quitting = true;
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
    this.uiInstalled = false;
  }
}
module.exports = { QuickChatWindow };
