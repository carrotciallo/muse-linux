// Dynamic UserPresence tracker (attended, present, engaged) pushed to endoHatch.
'use strict';
const { powerMonitor } = require('electron');
const { callHatch } = require('./settings-store');

const IDLE_THRESHOLD_SEC = 30;
const POLL_MS = 5000;

class UserPresence {
  constructor({ getWin, getQuickChat }) {
    this.getWin = getWin;
    this.getQuickChat = getQuickChat;
    this.timer = null;
    this.last = null;
  }

  compute() {
    let idleSec = 0;
    try { idleSec = powerMonitor.getSystemIdleTime(); } catch (e) { idleSec = 0; }
    const win = this.getWin();
    const qc = this.getQuickChat && this.getQuickChat();
    const visible = !!(
      (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) ||
      (qc && qc.visible())
    );
    const focused = !!(
      (win && !win.isDestroyed() && win.isFocused()) ||
      (qc && qc.focused())
    );
    const present = idleSec < IDLE_THRESHOLD_SEC * 4;
    const attended = visible && idleSec < IDLE_THRESHOLD_SEC;
    const engaged = focused && idleSec < IDLE_THRESHOLD_SEC;
    return { attended, present, engaged };
  }

  push(force = false) {
    const next = this.compute();
    if (!force && this.last &&
        this.last.attended === next.attended &&
        this.last.present === next.present &&
        this.last.engaged === next.engaged) {
      return;
    }
    this.last = next;
    const win = this.getWin();
    if (win && !win.isDestroyed()) {
      callHatch(win, 'setUserPresence', next);
    }
  }

  attach(win) {
    if (!win || win.isDestroyed()) return;
    for (const ev of ['focus', 'blur', 'show', 'hide', 'minimize', 'restore']) {
      win.on(ev, () => this.push());
    }
    if (!this.timer) {
      this.timer = setInterval(() => this.push(), POLL_MS);
    }
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

module.exports = { UserPresence };
