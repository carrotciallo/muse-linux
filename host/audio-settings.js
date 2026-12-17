// Dictation settings snapshot and preference actions.
'use strict';
const { readSettings, updateSettings, callHatch } = require('./settings-store');

class AudioSettings {
  constructor({ getWin, configDir }) {
    this.getWin = getWin;
    this.configDir = configDir;
    this.settings = { autoSend: false, muteCues: false, streaming: true, inputDevice: '' };
    this.devices = [];
    this.micAvailable = false;
    this.load();
  }
  load() {
    const s = readSettings(this.configDir);
    if (s.dictation && typeof s.dictation === 'object') Object.assign(this.settings, s.dictation);
  }
  persist() {
    updateSettings(this.configDir, { dictation: this.settings });
  }
  deviceOptions() {
    const options = [{ uid: '', name: 'System default' }];
    for (const d of this.devices) {
      if (!d || !d.deviceId || d.deviceId === 'default' || d.deviceId === 'communications') continue;
      options.push({ uid: d.deviceId, name: d.label || 'Microphone' });
    }
    const selected = this.settings.inputDevice;
    if (selected && !options.some((o) => o.uid === selected)) options.push({ uid: selected, name: 'Saved microphone' });
    return options;
  }
  snapshot() {
    return {
      backend: { value: 'voyager', options: [{ value: 'voyager', label: 'Voyager' }], shown: false },
      inputDevice: { value: this.settings.inputDevice || '', options: this.deviceOptions() },
      available: true,
      routesToVM: true,
      autoSend: this.settings.autoSend === true,
      muteCues: this.settings.muteCues === true,
      streaming: { enabled: this.settings.streaming !== false, shown: true },
      permissions: { microphone: this.micAvailable },
    };
  }
  async refreshDevices(probe = false) {
    const w = this.getWin();
    if (!w || w.isDestroyed()) return;
    try {
      const devices = await w.webContents.executeJavaScript(
        'navigator.mediaDevices && navigator.mediaDevices.enumerateDevices ? navigator.mediaDevices.enumerateDevices().then(ds => ds.filter(d => d.kind === "audioinput").map(d => ({ deviceId: d.deviceId, label: d.label }))) : []'
      );
      if (Array.isArray(devices)) this.devices = devices;
      if (probe) {
        const ok = await w.webContents.executeJavaScript(
          'navigator.mediaDevices && navigator.mediaDevices.getUserMedia ? navigator.mediaDevices.getUserMedia({ audio: true }).then(s => { s.getTracks().forEach(t => t.stop()); return true; }).catch(() => false) : Promise.resolve(false)'
        );
        this.micAvailable = ok === true;
      } else if (this.devices.length > 0) {
        this.micAvailable = true;
      }
      this.push();
    } catch (e) {
      console.log('[audio] device refresh failed: ' + String(e.message || e).slice(0, 160));
    }
  }
  push() {
    callHatch(this.getWin, 'setDictationSettings', this.snapshot());
  }
  handle(action, msg) {
    if (action === 'setDictationAutoSend' && typeof msg.enabled === 'boolean') { this.settings.autoSend = msg.enabled; this.persist(); this.push(); return true; }
    if (action === 'setDictationMuteCues' && typeof msg.enabled === 'boolean') { this.settings.muteCues = msg.enabled; this.persist(); this.push(); return true; }
    if (action === 'setDictationStreaming' && typeof msg.enabled === 'boolean') { this.settings.streaming = msg.enabled; this.persist(); this.push(); return true; }
    if (action === 'setDictationInputDevice' && typeof msg.deviceId === 'string') { this.settings.inputDevice = msg.deviceId; this.persist(); this.push(); return true; }
    if (action === 'refreshDictationSettings') { this.refreshDevices(); this.push(); return true; }
    if (action === 'openDictationPermissionSettings') { this.refreshDevices(true); return true; }
    if (action === 'grantDictationMicrophone') { this.refreshDevices(true); return true; }
    if (action === 'setDictationBackend' || action === 'dictationTabVisible') { this.push(); return true; }
    if (action === 'registerDictationComposer' || action === 'unregisterDictationComposer') { return true; }
    return false;
  }
  initFields() { return { dictationSettings: this.snapshot() }; }
}
module.exports = { AudioSettings };
