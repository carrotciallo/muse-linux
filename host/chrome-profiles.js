// Chrome extension install/details URLs and local Chrome/Chromium profile discovery.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { shell } = require('electron');

const EXT_ID = 'jnakhhjmpmoohbjgfccbccfoifnmbdjd';
const EXT_STORE_URL = 'https://chromewebstore.google.com/detail/' + EXT_ID;

const BROWSER_DIRS = [
  { id: 'chrome', name: 'Google Chrome', dir: path.join(os.homedir(), '.config', 'google-chrome') },
  { id: 'chromium', name: 'Chromium', dir: path.join(os.homedir(), '.config', 'chromium') },
  { id: 'edge', name: 'Microsoft Edge', dir: path.join(os.homedir(), '.config', 'microsoft-edge') },
];

function discoverProfiles() {
  const out = [];
  for (const b of BROWSER_DIRS) {
    const stateFile = path.join(b.dir, 'Local State');
    if (!fs.existsSync(stateFile)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      const cache = parsed && parsed.profile && parsed.profile.info_cache;
      if (!cache || typeof cache !== 'object') continue;
      for (const [dirName, info] of Object.entries(cache)) {
        if (!info || typeof info !== 'object') continue;
        const profilePath = path.join(b.dir, dirName);
        if (!fs.existsSync(profilePath)) continue;
        out.push({
          browser: b.id,
          browserName: b.name,
          id: b.id + ':' + dirName,
          directory: dirName,
          name: info.name || info.shortcut_name || dirName,
          email: info.user_name || '',
          path: profilePath,
        });
      }
    } catch (e) { /* unreadable Local State */ }
  }
  return out;
}

function openExtensionInstall() {
  return shell.openExternal(EXT_STORE_URL).catch((e) => {
    console.log('[chrome-profiles] openExtensionInstall failed: ' + e.message);
  });
}

function openExtensionDetails() {
  return shell.openExternal(EXT_STORE_URL).catch((e) => {
    console.log('[chrome-profiles] openExtensionDetails failed: ' + e.message);
  });
}

module.exports = { EXT_ID, EXT_STORE_URL, discoverProfiles, openExtensionInstall, openExtensionDetails };
