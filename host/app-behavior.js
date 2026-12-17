// Desktop behavior settings (startup, keep-awake, notifications) and the
// setAppBehaviorSettings snapshot pushed back to the embed page.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, powerSaveBlocker, shell } = require('electron');
const { readSettings, updateSettings, callHatch } = require('./settings-store');

const AUTOSTART_DIR = path.join(os.homedir(), '.config', 'autostart');
const AUTOSTART_FILE = path.join(AUTOSTART_DIR, 'ai.muse.embed.linux.desktop');

class AppBehavior {
  constructor({ getWin, configDir, onFloatingButton }) {
    this.getWin = getWin;
    this.onFloatingButton = onFloatingButton || null;
    this.configDir = configDir;
    this.keepAwakeId = null;
  }

  runOnStartupEnabled() {
    return fs.existsSync(AUTOSTART_FILE);
  }

  updateSettings(patch) {
    updateSettings(this.configDir, patch);
  }

  setRunOnStartup(on) {
    try {
      if (on) {
        const wrapper = path.join(os.homedir(), '.local', 'share', 'muse-linux', 'Muse');
        const args = fs.existsSync(wrapper)
          ? [wrapper, '--hidden']
          : [process.env.APPIMAGE || app.getPath('exe'), '--no-sandbox', '--ozone-platform-hint=auto', '--hidden'];
        fs.mkdirSync(AUTOSTART_DIR, { recursive: true });
        const exec = args.map((s) => '"' + String(s).replace(/"/g, '\\"') + '"').join(' ');
        const desktop = '[Desktop Entry]\nType=Application\nName=Muse\nComment=Muse\nExec=' + exec + '\nTerminal=false\nX-GNOME-Autostart-enabled=true\n';
        fs.writeFileSync(AUTOSTART_FILE, desktop, { mode: 0o644 });
      } else {
        try { fs.unlinkSync(AUTOSTART_FILE); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      }
      this.updateSettings({ runOnStartup: !!on });
      return true;
    } catch (e) {
      console.error('[behavior] setRunOnStartup failed: ' + e.message);
      return false;
    }
  }

  setKeepAwake(on) {
    if (on && this.keepAwakeId === null) {
      this.keepAwakeId = powerSaveBlocker.start('prevent-display-sleep');
    } else if (!on && this.keepAwakeId !== null) {
      if (powerSaveBlocker.isStarted(this.keepAwakeId)) powerSaveBlocker.stop(this.keepAwakeId);
      this.keepAwakeId = null;
    }
    this.updateSettings({ keepAwake: !!on });
  }

  setNotificationsEnabled(on) {
    this.updateSettings({ notificationsEnabled: !!on });
  }

  setShowFloatingButton(on) {
    this.updateSettings({ showFloatingButton: !!on });
    if (this.onFloatingButton) this.onFloatingButton(!!on);
  }

  setContainedFileChanges() {
    // Windows registry/containment is not available on Linux.
  }

  snapshot() {
    const settings = readSettings(this.configDir);
    const run = this.runOnStartupEnabled();
    const keepAwake = this.keepAwakeId !== null;
    const notifications = settings.notificationsEnabled !== false;
    return {
      runOnStartup: run,
      startupRequiresApproval: false,
      startupChangeFailed: false,
      startupChangePending: false,
      startupManaged: false,
      showFloatingButton: settings.showFloatingButton === true,
      keepAwake,
      notificationPermission: notifications ? 'granted' : 'denied',
      containedFileChanges: null,
    };
  }

  push() {
    callHatch(this.getWin, 'setAppBehaviorSettings', this.snapshot());
  }

  openStartupFolder() {
    fs.mkdirSync(AUTOSTART_DIR, { recursive: true });
    shell.openPath(AUTOSTART_DIR).catch(() => {});
  }

  handle(action, msg) {
    const enabled = msg && msg.enabled === true;
    if (action === 'setRunOnStartup') { this.setRunOnStartup(enabled); this.push(); return true; }
    if (action === 'setKeepAwake') { this.setKeepAwake(enabled); this.push(); return true; }
    if (action === 'setNotificationsEnabled') { this.setNotificationsEnabled(enabled); this.push(); return true; }
    if (action === 'setShowFloatingButton') { this.setShowFloatingButton(enabled); this.push(); return true; }
    if (action === 'setContainedFileChanges') { this.setContainedFileChanges(enabled); this.push(); return true; }
    if (action === 'refreshAppBehaviorSettings') { this.push(); return true; }
    if (action === 'openLoginItemSettings') { this.openStartupFolder(); return true; }
    if (action === 'openSystemPermissionSettings') { console.log('[behavior] openSystemPermissionSettings ' + String(msg && msg.permission || '')); return true; }
    return false;
  }
}

module.exports = { AppBehavior };
