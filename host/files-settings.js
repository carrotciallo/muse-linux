// Local file-access settings and the local.filesystem connector.
'use strict';
const path = require('path');
const { dialog } = require('electron');
const { readSettings, updateSettings, callHatch } = require('./settings-store');

class FilesSettings {
  constructor({ getWin, configDir, onHitlChange }) {
    this.getWin = getWin;
    this.configDir = configDir;
    this.onHitlChange = onHitlChange || null;
    this.blockedFolders = [];
    this.hitl = { read: 'allow', write: 'ask' };
    this.load();
  }

  load() {
    const s = readSettings(this.configDir);
    this.access = s.fileAccess === true;
    this.blockedFolders = Array.isArray(s.blockedFolders) ? s.blockedFolders.filter((f) => f && typeof f.path === 'string') : [];
    const h = s.fileHitl;
    if (h && typeof h === 'object') {
      if (['allow', 'ask', 'deny'].includes(h.read)) this.hitl.read = h.read;
      if (['allow', 'ask', 'deny'].includes(h.write)) this.hitl.write = h.write;
    }
  }

  persist() {
    updateSettings(this.configDir, { fileAccess: this.access, blockedFolders: this.blockedFolders, fileHitl: { ...this.hitl } });
  }

  setHitl(access, mode, notify = true) {
    if (!['read', 'write'].includes(access) || !['allow', 'ask', 'deny'].includes(mode)) return false;
    if (this.hitl[access] === mode) return true;
    this.hitl[access] = mode;
    this.persist();
    this.push();
    if (notify && this.onHitlChange) {
      try { this.onHitlChange(access, mode); } catch (e) { /* ignore */ }
    }
    return true;
  }

  fileSettings() {
    const granted = this.access;
    return {
      fullDiskAccess: {
        enabled: granted,
        authorization: granted ? 'granted' : 'notDetermined',
        usable: granted,
        available: true,
        requiresRestart: false,
        pending: false,
      },
      photos: { enabled: false, authorization: 'notDetermined', usable: false, available: false, requiresRestart: false, pending: false },
      blockedFoldersLoading: false,
      blockedFolderError: false,
      blockedFolders: this.blockedFolders.map((f) => ({ path: f.path, name: path.basename(f.path), displayPath: f.path, iconDataUrl: '' })),
      containedFileChanges: null,
    };
  }

  connectors() {
    const enabled = this.access;
    return [{
      id: 'local.filesystem',
      name: 'Files',
      description: 'Let Muse read and work with files on this PC',
      iconKey: 'filesystem',
      dogfoodUpsell: false,
      dogfoodEnrolled: false,
      unavailable: false,
      enabled,
      accessDenied: false,
      permissionState: enabled ? 'granted' : 'notDetermined',
      canPromptForAccess: true,
      grantsInApp: true,
      connectionRequiresRestart: false,
      permissions: [{ id: 'fullDiskAccess', label: 'File access', state: enabled ? 'granted' : 'notDetermined', action: 'grant' }],
      statusText: enabled ? 'Connected' : 'Not enabled',
      statusTone: enabled ? 'success' : 'warning',
      hitl: [
        { access: 'read', mode: this.hitl.read, modeSource: this.hitl.read === 'allow' ? 'default' : 'user_override', label: 'Read files', hasSeparateActionApprovals: false },
        { access: 'write', mode: this.hitl.write, modeSource: this.hitl.write === 'ask' ? 'default' : 'user_override', label: 'Change files', hasSeparateActionApprovals: false },
      ],
    }];
  }

  systemPermissions() {
    return { fullDiskAccess: this.access ? 'granted' : 'notDetermined' };
  }

  initFields() {
    return {
      fileSystemAccessSettings: this.fileSettings(),
      localConnectors: this.connectors(),
      systemPermissions: this.systemPermissions(),
    };
  }

  push() {
    const win = this.getWin();
    if (!win || win.isDestroyed()) return;
    const call = (fn, value) => 'window.endoHatch && window.endoHatch.' + fn + ' && window.endoHatch.' + fn + '(' + JSON.stringify(value) + ')';
    const script = [
      call('setFileSystemAccessSettings', this.fileSettings()),
      call('setLocalConnectors', this.connectors()),
      call('setSystemPermissions', this.systemPermissions()),
    ].join(';');
    win.webContents.executeJavaScript(script).catch(() => {});
  }

  handle(action, msg) {
    if (action === 'requestFileSystemAccessPermission') {
      if (msg.permission === 'fullDiskAccess') {
        const act = msg.expectedAction;
        if (act === 'grant' || act === 'openSettings') {
          if (!this.access) { this.access = true; this.persist(); }
          this.push();
        }
      }
      return true;
    }
    if (action === 'setFullDiskAccessEnabled') {
      if (typeof msg.enabled === 'boolean') { this.access = msg.enabled; this.persist(); this.push(); }
      return true;
    }
    if (action === 'setLocalConnectorEnabled') {
      if (msg.id === 'local.filesystem' && typeof msg.enabled === 'boolean') {
        this.access = msg.enabled; this.persist(); this.push();
      }
      return true;
    }
    if (action === 'requestLocalConnectorPermission' && msg.id === 'local.filesystem') {
      this.access = true; this.persist(); this.push();
      return true;
    }
    if (action === 'refreshLocalConnectors') { this.push(); return true; }
    if (action === 'setConnectorPermissionDefault') {
      if (msg.id != null) this.reply('provideConnectorPermissionDefault', msg.id, { ok: true, settings: null });
      return true;
    }
    if (action === 'addBlockedFolder') {
      const win = this.getWin();
      (async () => {
        try {
          const r = await dialog.showOpenDialog(win, { title: 'Block a folder', properties: ['openDirectory'] });
          if (!r.canceled && r.filePaths[0]) {
            const p = r.filePaths[0];
            if (!this.blockedFolders.some((f) => f.path === p)) this.blockedFolders.push({ path: p });
            this.persist();
            this.push();
          }
        } catch (e) { console.error('[files-settings] addBlockedFolder failed: ' + e.message); }
      })();
      return true;
    }
    if (action === 'removeBlockedFolder') {
      if (typeof msg.path === 'string') {
        this.blockedFolders = this.blockedFolders.filter((f) => f.path !== msg.path);
        this.persist();
        this.push();
      }
      return true;
    }
    if (action === 'setLocalConnectorHitlMode') {
      if ((!msg.id || msg.id === 'local.filesystem') && typeof msg.access === 'string' && typeof msg.mode === 'string') {
        const norm = msg.mode === 'alwaysAllow' ? 'allow' : (msg.mode === 'alwaysDeny' ? 'deny' : msg.mode);
        this.setHitl(msg.access, norm, true);
      }
      return true;
    }
    if (action === 'setLocalConnectorAutoSync' || action === 'openLocalConnectorSettings' || action === 'restartToConnectLocalConnector') {
      if (action === 'restartToConnectLocalConnector' || action === 'openLocalConnectorSettings') this.push();
      return true;
    }
    return false;
  }

  reply(func, id, payload) {
    callHatch(this.getWin, func, id, payload);
  }
}

module.exports = { FilesSettings };
