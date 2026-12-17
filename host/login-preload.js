// Login window preload: exposes minimal IPC API and localized strings.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pickLocale, stringsFor } = require('./login-i18n');

const CONFIG_DIR = path.join(os.homedir(), '.config', 'muse-embed-linux');

function readLocale() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'settings.json'), 'utf8'));
    if (typeof s.locale === 'string' && /^[a-z]{2}_[A-Z]{2}$/.test(s.locale)) return s.locale;
  } catch (e) { /* first run */ }
  const m = /^([a-z]{2}_[A-Z]{2})/.exec(process.env.LANG || '');
  return m ? m[1] : 'en_US';
}

const locale = readLocale();
const invoke = async (payload) => {
  const res = await ipcRenderer.invoke('muse-login', payload);
  return res;
};
const api = {
  locale,
  strings: stringsFor(locale),
  requestCode: (contact) => invoke({ action: 'request_code', contact }),
  verify: (code) => invoke({ action: 'verify', code }),
  selectAccount: (accountId) => invoke({ action: 'select_account', accountId }),
  sendTwoFactor: (methodId) => invoke({ action: 'send_twofactor', methodId }),
  confirmTwoFactor: (methodId, code) => invoke({ action: 'confirm_twofactor', methodId, code }),
  restart: () => invoke({ action: 'restart' }),
  openUrl: (url) => ipcRenderer.invoke('muse-login-open-url', url),
};
contextBridge.exposeInMainWorld('museLogin', api);
