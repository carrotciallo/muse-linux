// Blocked apps list settings (best-effort on Linux; list persisted for UI).
'use strict';
const path = require('path');
const { dialog } = require('electron');
const { readSettings, updateSettings, callHatch } = require('./settings-store');

class BlockedApps {
  constructor({ getWin, configDir }) {
    this.getWin = getWin;
    this.configDir = configDir;
    this.apps = [];
    this.load();
  }
  load() {
    const s = readSettings(this.configDir);
    this.apps = Array.isArray(s.blockedApps) ? s.blockedApps.filter((a) => a && typeof a.bundleID === 'string') : [];
  }
  persist() {
    updateSettings(this.configDir, { blockedApps: this.apps });
  }
  snapshot() {
    return {
      apps: this.apps.map((a) => ({ bundleID: a.bundleID, name: a.name || a.bundleID, source: 'user' })),
      error: false,
    };
  }
  push() {
    callHatch(this.getWin, 'setBlockedAppsSettings', this.snapshot());
  }
  handle(action, msg) {
    if (action === 'addBlockedApp') {
      const win = this.getWin();
      (async () => {
        try {
          const r = await dialog.showOpenDialog(win, { title: 'Choose an application to block', properties: ['openFile'] });
          if (!r.canceled && r.filePaths[0]) {
            const p = r.filePaths[0];
            if (!this.apps.some((a) => a.bundleID === p)) this.apps.push({ bundleID: p, name: path.basename(p) });
            this.persist();
            this.push();
          }
        } catch (e) { console.error('[blocked-apps] add failed: ' + e.message); }
      })();
      return true;
    }
    if (action === 'removeBlockedApp') {
      if (typeof msg.bundleID === 'string' && msg.bundleID) {
        this.apps = this.apps.filter((a) => a.bundleID !== msg.bundleID);
        this.persist();
        this.push();
      }
      return true;
    }
    return false;
  }
  initFields() { return { blockedAppsSettings: this.snapshot() }; }
}
module.exports = { BlockedApps };
