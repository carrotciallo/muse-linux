// Computer-use (CUA) settings snapshot and permission policy persistence.
'use strict';
const { powerSaveBlocker } = require('electron');
const { readSettings, updateSettings, callHatch } = require('./settings-store');

class CuaSettings {
  constructor({ getWin, configDir, onPolicyChange }) {
    this.getWin = getWin;
    this.configDir = configDir;
    this.onPolicyChange = onPolicyChange || null;
    this.enabled = false;
    this.keepScreenAwake = false;
    this.localBrowserEnabled = false;
    this.backend = 'desktop';
    this.rows = [
      { id: 'computer.control', label: 'Computer control', policy: 'ask' },
      { id: 'system.run', label: 'Run commands', policy: 'ask' },
      { id: 'files', label: 'Read and write files', policy: 'ask' },
    ];
    this.powerId = null;
    this.load();
  }
  load() {
    const s = readSettings(this.configDir);
    const c = s.cua;
    if (c && typeof c === 'object') {
      this.enabled = c.enabled === true;
      this.keepScreenAwake = c.keepScreenAwake === true;
      this.localBrowserEnabled = c.localBrowserEnabled === true;
      this.backend = c.backend === 'headless' ? 'headless' : 'desktop';
      if (Array.isArray(c.rows)) {
        const alias = { apps: 'computer.control', shell: 'system.run' };
        for (const row of c.rows) {
          const targetId = alias[row.id] || row.id;
          const cur = this.rows.find((r) => r.id === targetId);
          if (cur && ['ask', 'alwaysAllow', 'alwaysDeny'].includes(row.policy)) cur.policy = row.policy;
        }
      }
    }
  }
  persist() {
    updateSettings(this.configDir, {
      cua: { enabled: this.enabled, keepScreenAwake: this.keepScreenAwake, localBrowserEnabled: this.localBrowserEnabled, backend: this.backend, rows: this.rows },
    });
  }
  setBackend(mode) {
    const next = mode === 'headless' ? 'headless' : 'desktop';
    if (this.backend === next) return next;
    this.backend = next;
    this.persist();
    console.log('[cua] backend switched to ' + next);
    return next;
  }
  snapshot() {
    return {
      authorizationReady: this.enabled,
      permissionRows: this.rows.map((r) => ({ id: r.id, label: r.label, policy: r.policy, policies: ['ask', 'alwaysAllow', 'alwaysDeny'] })),
      keepScreenAwake: this.keepScreenAwake,
      showSnapshotPreview: false,
      osPermissions: [{ id: 'accessibility', label: 'Computer use on this PC', granted: this.enabled, isUsable: this.enabled, isAvailable: true, requiresRestart: false }],
      localBrowserEnabled: this.localBrowserEnabled,
    };
  }
  push() {
    callHatch(this.getWin, 'setCuaSettings', this.snapshot());
  }
  setKeep(on) {
    if (on && this.powerId === null) this.powerId = powerSaveBlocker.start('prevent-display-sleep');
    if (!on && this.powerId !== null) {
      if (powerSaveBlocker.isStarted(this.powerId)) powerSaveBlocker.stop(this.powerId);
      this.powerId = null;
    }
  }
  handle(action, msg) {
    if (action === 'openCuaSystemSettings') {
      if (msg.permissionId === 'accessibility') {
        this.enabled = !this.enabled;
        this.persist();
        this.push();
      }
      return true;
    }
    if (action === 'setCuaPermissionPolicy') {
      const row = this.rows.find((r) => r.id === msg.id);
      if (row && ['ask', 'alwaysAllow', 'alwaysDeny'].includes(msg.policy)) {
        row.policy = msg.policy;
        this.persist();
        this.push();
        if (this.onPolicyChange) {
          try { this.onPolicyChange(row.id, row.policy); } catch (e) { /* ignore */ }
        }
      }
      return true;
    }
    if (action === 'setCuaKeepScreenAwake' && typeof msg.enabled === 'boolean') {
      this.keepScreenAwake = msg.enabled;
      this.setKeep(msg.enabled);
      this.persist();
      this.push();
      return true;
    }
    if (action === 'setLocalBrowserEnabled' && typeof msg.enabled === 'boolean') {
      this.localBrowserEnabled = msg.enabled;
      this.persist();
      this.push();
      return true;
    }
    if (action === 'setLockedComputerUse') {
      if (msg.id != null) this.reply('provideLockedComputerUse', msg.id, { ok: true, requestSession: msg.accountSession || '', pageGeneration: msg.pageGeneration || 0 });
      return true;
    }
    if (action === 'restartForCuaPermission' || action === 'computerUseActivityEnded') {
      return true;
    }
    return false;
  }
  reply(func, id, payload) {
    callHatch(this.getWin, func, id, payload);
  }
  initFields() { return { cuaSettings: this.snapshot() }; }
}
module.exports = { CuaSettings };
