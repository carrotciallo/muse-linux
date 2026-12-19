// Electron host for the Windows Muse Embed app.
// Serves local Embed assets at https://muse.ai and proxies other https requests.
'use strict';
const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { buildInit } = require('./bridge');
const creds = require('./creds');
const upload = require('./upload');
const { PrefsStore } = require('./prefs');
const { installProtocol } = require('./protocol');
const { showLoginWindow } = require('./login-window');
const { DataExport } = require('./data-export');
const { VmRecovery } = require('./vm-recovery');
const { AppBehavior } = require('./app-behavior');
const { FilesSettings } = require('./files-settings');
const { Shortcuts } = require('./shortcuts');
const { QuickChatWindow } = require('./quickchat');
const quickChatAttachments = require('./quickchat-attachments');
const { VoiceCallUI } = require('./voice-call');
const { AvatarService } = require('./avatar');
const { BlockedApps } = require('./blocked-apps');
const { AudioSettings } = require('./audio-settings');
const { Dictation } = require('./dictation');
const { Cua } = require('./cua');
const { AgentCursor } = require('./agent-cursor');
const { CuaSettings } = require('./cua-settings');
const { MiscActions } = require('./misc-actions');
const { PillWindow } = require('./pill-window');
const { ChromeBridge, gatewayVmId } = require('./chrome-bridge');
const { Tts } = require('./tts');
const { MuseTray } = require('./tray');
const { MuseNotifier } = require('./notifier');
const { UserPresence } = require('./presence');
const { createBridgeDispatcher } = require('./bridge-dispatch');
const { isHyprland, readLocale, loadBounds, saveBounds } = require('./settings');
const { callHatch } = require('./settings-store');
const account = require('./account');

app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer,WebRTCPipeWireCapturerScreenShare');
app.commandLine.appendSwitch('disable-features', 'WaylandWpColorManagerV1,WaylandColorManagement');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('force-color-profile', 'srgb');
const OFFLINE = process.env.MUSE_OFFLINE === '1';
const PROBE = process.env.MUSE_PROBE === '1';
const START_HIDDEN = process.argv.includes('--hidden') || process.argv.includes('--silent') || process.argv.includes('--background');
const PROBE_DIR = process.env.MUSE_PROBE_DIR || __dirname;
const CONFIG_DIR = path.join(os.homedir(), '.config', 'muse-embed-linux');
const TOKEN_FILE = process.env.MUSE_TOKEN_FILE || path.join(CONFIG_DIR, 'tokens.json');
const USER_DATA = path.join(CONFIG_DIR, 'electron');
const WINDOW_STATE_FILE = path.join(USER_DATA, 'window-state.json');
const EMBED = process.env.MUSE_EMBED_DIR || (app.isPackaged ? path.join(process.resourcesPath, 'embed', 'hatch') : path.join(__dirname, '..', 'embed', 'hatch'));
const MIME = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml' };
const APP_RUN_SESSION_ID = crypto.randomUUID().toUpperCase();
const OFFLINE_LEASE = { vm_list: [{ vm_ws_url: 'wss://example.invalid/', vm_name: 'offline-vm', vm_auth_token: 'offline-token', default: true, vm_notary_tokens: { '/v1/noise': 'offline-notary' } }] };

app.setPath('userData', USER_DATA);
app.setName('Muse');

let win = null;
let quickChat = null;
let voiceUI = null;
let avatarService = null;
let museTray = null;
let quitting = false;
let tokens = null;
let lease = null;
let credential = null;
let initPayload = null;
let leaseManager = null;
let prefsStore = null;
let loggingOut = false;
let probeConnected = false;
let probeEvents = [];
let saveBoundsTimer = null;
let preferredVmName = null;

const getLocale = () => readLocale(CONFIG_DIR, EMBED);
const dataExport = new DataExport();
const pillWindow = new PillWindow({ getMainWin: () => win, iconPath: path.join(__dirname, 'icon.png'), configDir: CONFIG_DIR });
const appBehavior = new AppBehavior({
  getWin: () => win,
  configDir: CONFIG_DIR,
  onFloatingButton: (on) => {
    pillWindow.setEnabled(on);
    if (museTray) museTray.refreshMenu();
  },
});
let cuaSettings = null;
const filesSettings = new FilesSettings({
  getWin: () => win,
  configDir: CONFIG_DIR,
  onHitlChange: (access, mode) => {
    if (access !== 'write' || !cuaSettings) return;
    const row = cuaSettings.rows.find((r) => r.id === 'files');
    const mapped = mode === 'allow' ? 'alwaysAllow' : (mode === 'deny' ? 'alwaysDeny' : 'ask');
    if (row && row.policy !== mapped) { row.policy = mapped; cuaSettings.persist(); cuaSettings.push(); }
  },
});
const shortcuts = new Shortcuts({ getWin: () => win, configDir: CONFIG_DIR, getLocale, onAction: (lane, phase) => handleShortcutAction(lane, phase) });
const blockedApps = new BlockedApps({ getWin: () => win, configDir: CONFIG_DIR });
const audioSettings = new AudioSettings({ getWin: () => win, configDir: CONFIG_DIR });
const dictation = new Dictation({ getWin: () => win, getSurfaceWin: (surface) => (surface === 'thread' && quickChat ? quickChat.window : null), audioSettings });
cuaSettings = new CuaSettings({
  getWin: () => win,
  configDir: CONFIG_DIR,
  onPolicyChange: (id, policy) => {
    if (id !== 'files') return;
    const mapped = policy === 'alwaysAllow' ? 'allow' : (policy === 'alwaysDeny' ? 'deny' : 'ask');
    filesSettings.setHitl('write', mapped, false);
  },
});
const agentCursor = new AgentCursor();
const notifier = new MuseNotifier({ getWin: () => win, getQuickChat: () => quickChat, getLocale, appBehavior });
const presence = new UserPresence({ getWin: () => win, getQuickChat: () => quickChat });
const cua = new Cua({ getWin: () => win, configDir: CONFIG_DIR, cuaSettings, filesSettings, agentCursor, getLocale, notifier });
const tts = new Tts({ getWin: () => win, getTokens: () => tokens });
const miscActions = new MiscActions({ getWin: () => win, configDir: CONFIG_DIR });
const chromeBridge = new ChromeBridge({
  getWin: () => win,
  getAccountSession: () => initPayload && initPayload.accountSession,
  getActiveVm: () => initPayload ? (gatewayVmId(initPayload.gatewayUrl) || initPayload.vmId) : null,
  configDir: CONFIG_DIR,
});
const vmRecovery = new VmRecovery({
  getTokens: () => tokens,
  tokenFile: TOKEN_FILE,
  accountCall: account.accountCall,
  onEnabled: (reason) => {
    console.log('[vm-recovery] reconnected via ' + reason);
    refreshSession({ force: true }).then(() => reloadPageSoon(500)).catch((e) => console.error('[vm-recovery] reconnect failed: ' + e.message));
  },
});

function pickVm(freshLease) {
  const list = (freshLease && freshLease.vm_list) || [];
  const vm = (preferredVmName && list.find((v) => v.vm_name === preferredVmName)) || list.find((v) => v.default) || list[0];
  if (!vm) throw new Error('lease_vm returned no VMs');
  return vm;
}

function buildInitPayload() {
  initPayload = buildInit(tokens, lease, preferredVmName);
  initPayload.viewerLocale = getLocale();
  if (prefsStore) prefsStore.applyToInit(initPayload);
  initPayload.appBehaviorSettings = appBehavior.snapshot();
  Object.assign(initPayload, filesSettings.initFields(), shortcuts.initFields(), blockedApps.initFields(), audioSettings.initFields(), cuaSettings.initFields());
  credential = { gatewayUrl: initPayload.gatewayUrl, vmAuthToken: initPayload.vmAuthToken, noiseNotaryToken: initPayload.noiseNotaryToken };
  chromeBridge.recompute();
}

function applyLease(freshLease) {
  const vm = pickVm(freshLease);
  const oldName = initPayload && initPayload.vmName;
  const oldGateway = initPayload && initPayload.gatewayUrl;
  const oldToken = credential && credential.vmAuthToken;
  lease = freshLease;
  vmRecovery.observe(freshLease);
  if (!initPayload || vm.vm_name !== oldName || vm.vm_ws_url !== oldGateway) {
    buildInitPayload();
    return { vmChanged: !!(oldName || oldGateway), tokenChanged: credential.vmAuthToken !== oldToken };
  }
  initPayload.gatewayUrl = vm.vm_ws_url;
  initPayload.vmName = vm.vm_name;
  initPayload.vmAuthToken = vm.vm_auth_token;
  initPayload.noiseNotaryToken = (vm.vm_notary_tokens || {})['/v1/noise'] || null;
  initPayload.vms = (freshLease.vm_list || []).map((v) => ({
    id: v.vm_name, name: v.vm_name, endpoint_url: v.vm_ws_url,
    is_preferred: !!v.default, classification: 'standard', provenStandard: true, vm_state: 'assigned',
  }));
  credential = { gatewayUrl: initPayload.gatewayUrl, vmAuthToken: initPayload.vmAuthToken, noiseNotaryToken: initPayload.noiseNotaryToken };
  return { vmChanged: false, tokenChanged: credential.vmAuthToken !== oldToken };
}

function notifyTokenUpdate() {
  if (!credential) return;
  for (const w of [win, quickChat && quickChat.window]) {
    if (w && !w.isDestroyed()) callHatch(w, 'updateToken', credential.vmAuthToken, null, credential.noiseNotaryToken);
  }
}

function reloadPageSoon(delay) {
  setTimeout(() => {
    dataExport.reset();
    for (const w of [win, quickChat && quickChat.window]) {
      if (w && !w.isDestroyed()) w.webContents.reload();
    }
  }, delay);
}

async function refreshSession({ force = false } = {}) {
  if (OFFLINE || process.env.MUSE_LEASE_FILE) return { vmChanged: false, tokenChanged: false, static: true };
  if (!leaseManager) throw new Error('Not signed in');
  const fresh = await leaseManager.refresh({ force });
  const applied = applyLease(fresh);
  if (applied.vmChanged) {
    console.log('[creds] VM changed to ' + initPayload.vmName + '; reloading');
    reloadPageSoon(700);
    return { ...applied, reloaded: true };
  }
  if (applied.tokenChanged) {
    console.log('[creds] VM token refreshed');
    notifyTokenUpdate();
  }
  return { ...applied, reloaded: false };
}

async function handleLogout(revoke) {
  if (loggingOut) return;
  loggingOut = true;
  dataExport.reset();
  console.log('[bridge] logout');
  try {
    const old = tokens;
    tokens = null; credential = null; initPayload = null; lease = null; leaseManager = null; prefsStore = null; preferredVmName = null;
    if (revoke && old) creds.revokeSession(old).catch(() => {});
    try { creds.clearTokens(TOKEN_FILE); } catch (e) { console.error('[logout] clear tokens failed: ' + e.message); }
    if (avatarService) avatarService.stop();
    presence.stop();
    if (dictation.live) dictation.cancel(dictation.live);
    if (quickChat) quickChat.resetForSignOut();
    if (voiceUI) voiceUI.reset();
    if (win && !win.isDestroyed()) { win.removeAllListeners('close'); win.destroy(); }
    win = null;
    try { await session.defaultSession.clearStorageData(); } catch (e) { /* best effort */ }
    startLoginFlow();
  } finally {
    loggingOut = false;
  }
}

function startLoginFlow() {
  showLoginWindow({
    hyprland: isHyprland(),
    onSuccess: (stored) => { tokens = stored; bootApp(); },
    onCancel: () => { quitting = true; app.quit(); },
  });
}

function startVoiceCall(source) {
  if (!win || win.isDestroyed()) return;
  const src = source === 'quick_chat' ? 'quick_chat' : 'shortcut';
  callHatch(win, 'startWebVoiceCall', { source: src }).then(() => console.log('[voice] start requested from ' + src));
}

function handleShortcutAction(lane, phase) {
  if (lane === 'quickAccess' && phase === 'trigger') { if (quickChat) quickChat.toggle(); return; }
  if (lane === 'voiceCall' && phase === 'trigger') { startVoiceCall('shortcut'); return; }
  const surface = quickChat && quickChat.visible() && quickChat.focused() ? 'thread' : 'full-app';
  if (lane === 'dictation') {
    if (phase === 'press') dictation.startShortcut(surface);
    else if (phase === 'release') dictation.stopShortcut();
    else if (phase === 'toggle') dictation.toggleShortcut(surface);
    return;
  }
  if (lane === 'dictationToggle' && (phase === 'toggle' || phase === 'trigger')) dictation.toggleShortcut(surface);
}

const handleBridge = createBridgeDispatcher({
  OFFLINE, OFFLINE_LEASE, CONFIG_DIR, TOKEN_FILE, EMBED, APP_RUN_SESSION_ID,
  probe: PROBE, probeEvents,
  getWin: () => win,
  getQuickChat: () => quickChat,
  getVoiceUI: () => voiceUI,
  getAvatarService: () => avatarService,
  getTray: () => museTray,
  getNotifier: () => notifier,
  getTokens: () => tokens,
  getLease: () => lease,
  setLease: (l) => { lease = l; },
  getCredential: () => credential,
  getInitPayload: () => initPayload,
  getPrefsStore: () => prefsStore,
  setPreferredVmName: (n) => { preferredVmName = n; },
  setProbeConnected: (v) => { probeConnected = v; },
  buildInitPayload, applyLease, refreshSession, reloadPageSoon, handleLogout,
  chromeBridge, tts, miscActions, filesSettings, appBehavior, shortcuts, blockedApps, dictation, audioSettings, cuaSettings, vmRecovery, presence,
});

function createWindow() {
  const bounds = loadBounds(WINDOW_STATE_FILE);
  const hyprland = isHyprland();
  win = new BrowserWindow({
    ...bounds,
    minWidth: 720, minHeight: 480, title: 'Muse', frame: !hyprland, show: !OFFLINE && !START_HIDDEN,
    backgroundColor: '#F2F1FA', icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false },
  });
  win.webContents.on('console-message', (_event, levelOrDetails, message) => {
    const level = levelOrDetails && typeof levelOrDetails === 'object' ? levelOrDetails.level : levelOrDetails;
    const text = levelOrDetails && typeof levelOrDetails === 'object' ? levelOrDetails.message : message;
    if (level === 'warning' || level === 'error' || level === 2 || level === 3) {
      console.log('[page] ' + String(text || '').slice(0, 400).replace(/\s+/g, ' '));
    }
  });
  win.webContents.on('did-finish-load', () => {
    setTimeout(() => { chromeBridge.recompute(); chromeBridge.pushCurrent(); audioSettings.refreshDevices(); cua.inject(); }, 600);
    if (!OFFLINE && !PROBE) {
      setTimeout(() => {
        if (quickChat && !quickChat.window && !quitting) {
          try { quickChat.ensureWindow(); } catch (e) { /* best effort */ }
        }
      }, 4500);
    }
  });
  win.loadURL('https://muse.ai/');
  win.on('close', (e) => {
    if (!quitting) { e.preventDefault(); win.hide(); }
    saveBounds(win, WINDOW_STATE_FILE);
  });
  win.on('resize', () => { clearTimeout(saveBoundsTimer); saveBoundsTimer = setTimeout(() => saveBounds(win, WINDOW_STATE_FILE), 400); });
  win.on('move', () => { clearTimeout(saveBoundsTimer); saveBoundsTimer = setTimeout(() => saveBounds(win, WINDOW_STATE_FILE), 400); });
  win.on('closed', () => { win = null; });
  presence.attach(win);
  if (PROBE) {
    const deadline = Date.now() + 45000;
    const tick = async () => {
      if (!win || win.isDestroyed()) return;
      if (probeConnected || Date.now() > deadline) {
        await new Promise((r) => setTimeout(r, 6000));
        try {
          const img = await win.webContents.capturePage();
          fs.writeFileSync(path.join(PROBE_DIR, 'electron-boot.png'), img.toPNG());
          const text = await win.webContents.executeJavaScript('document.body ? document.body.innerText.slice(0, 300) : ""');
          const counts = {};
          for (const a of probeEvents) counts[a] = (counts[a] || 0) + 1;
          console.log('PROBE_RESULT connected=' + probeConnected + ' actions=' + JSON.stringify(counts));
          console.log('PROBE_TEXT ' + String(text).replace(/\s+/g, ' ').slice(0, 200));
        } catch (e) { console.log('PROBE_ERR ' + e.message); }
        app.quit();
        return;
      }
      setTimeout(tick, 500);
    };
    tick();
  }
  if (OFFLINE) {
    win.webContents.on('did-finish-load', () => {
      setTimeout(async () => {
        try { console.log('OFFLINE_RESULT ' + await win.webContents.executeJavaScript('JSON.stringify(window.__test)')); }
        catch (e) { console.log('OFFLINE_ERR ' + e.message); }
        app.quit();
      }, 2500);
    });
  }
}

function bootApp() {
  prefsStore = OFFLINE ? null : new PrefsStore(CONFIG_DIR, () => tokens && tokens.abra_user_id);
  leaseManager = new creds.LeaseManager(tokens, TOKEN_FILE);
  if (!voiceUI) voiceUI = new VoiceCallUI({ getMainWin: () => win, iconPath: path.join(__dirname, 'icon.png'), configDir: CONFIG_DIR, embedDir: EMBED });
  if (!quickChat) {
    quickChat = new QuickChatWindow({
      getMainWin: () => win,
      configDir: CONFIG_DIR,
      onCall: () => startVoiceCall('quick_chat'),
      onShow: () => {
        if (avatarService) {
          if (avatarService.current && (avatarService.current.src || avatarService.current.videoSrc)) {
            quickChat.setAvatar({ src: avatarService.current.src, videoSrc: avatarService.current.videoSrc });
          }
          avatarService.refresh(true).catch(() => {});
        }
      },
    });
  }
  if (!avatarService) {
    avatarService = new AvatarService({ getWin: () => win, configDir: CONFIG_DIR });
    avatarService.onChange((a) => {
      const payload = { src: a && typeof a.src === 'string' ? a.src : '', videoSrc: a && typeof a.videoSrc === 'string' ? a.videoSrc : '' };
      if (quickChat) quickChat.setAvatar(payload);
      if (voiceUI) voiceUI.setAvatar(payload);
      if (pillWindow && typeof pillWindow.setAvatar === 'function') pillWindow.setAvatar(payload);
    });
  }
  dictation.registerNativeComposer('quickchat-native', 'thread', (evt) => {
    if (quickChat && quickChat.window && !quickChat.window.isDestroyed()) {
      try { quickChat.window.webContents.send('muse-qc-dictation', evt); } catch (e) { /* gone */ }
    }
  });
  if (!museTray) {
    museTray = new MuseTray({
      getWin: () => win, getLocale, appBehavior, cuaSettings,
      onQuickChat: () => { if (quickChat) quickChat.toggle(); },
      onVoiceCall: () => startVoiceCall('shortcut'),
      onToggleHeadless: (on) => {
        cuaSettings.setBackend(on ? 'headless' : 'desktop');
        if (!on) cua.stopHeadless();
      },
      onPreviewHeadless: () => {
        cua.openHeadlessPreview().catch((e) => console.log('[cua-headless] preview failed: ' + e.message));
      },
      onQuit: () => { quitting = true; app.quit(); },
    });
  }
  museTray.ensure();
  createWindow();
  shortcuts.register();
  if (avatarService) avatarService.start();
  if (!OFFLINE) chromeBridge.start();
  if (appBehavior.snapshot().showFloatingButton === true) pillWindow.setEnabled(true);
}

const gotLock = OFFLINE || app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  // A duplicate silent autostart must not surface the window.
  app.on('second-instance', (_e, argv) => {
    if (!win || argv.includes('--hidden') || argv.includes('--silent') || argv.includes('--background')) return;
    win.show(); win.focus();
  });
  app.on('before-quit', () => {
    quitting = true;
    if (prefsStore && typeof prefsStore.flushSync === 'function') prefsStore.flushSync();
    chromeBridge.stop();
    shortcuts.dispose();
    dictation.dispose();
    presence.stop();
    if (avatarService) avatarService.stop();
    if (voiceUI) voiceUI.destroy();
    if (quickChat) quickChat.destroy();
    pillWindow.destroy();
    if (museTray) museTray.destroy();
    cua.stopHeadless();
    agentCursor.destroy();
  });
  app.whenReady().then(() => {
    const allowedPermissions = new Set(['media', 'clipboard-read', 'clipboard-sanitized-write', 'notifications', 'fullscreen', 'pointerLock', 'speaker-selection', 'mediaKeySystem', 'geolocation']);
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      const allowed = allowedPermissions.has(permission);
      console.log('[perm] request ' + permission + ' -> ' + allowed);
      callback(allowed);
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowedPermissions.has(permission) || permission === 'media');
    tokens = OFFLINE ? { hatch_sess: 'offline', abra_user_id: 'offline-user' } : creds.loadTokens(TOKEN_FILE);
    installProtocol({ session, getTokens: () => tokens, OFFLINE, EMBED, MIME, offlineStubPath: path.join(__dirname, 'offline-stub.html') });
    ipcMain.on('muse-bridge', (event, name, msg) => { handleBridge(event, name, msg); });
    ipcMain.on('muse-dictation-event', (_event, evt) => { dictation.onPageEvent(evt); });
    ipcMain.on('muse-quickchat-control', (_event, action) => {
      if (!quickChat) return;
      if (action === 'close') {
        if (dictation.live && dictation.live.composerId === 'quickchat-native') dictation.cancel(dictation.live);
        quickChat.hide();
      } else if (action === 'expand') quickChat.expand();
      else if (action === 'call') quickChat.call();
      else if (action === 'dictate') {
        try { dictation.toggleNative('quickchat-native'); } catch (e) { console.log('[quickchat] dictate failed: ' + e.message); }
      }
    });
    ipcMain.on('muse-quickchat-drag', (_event, phase) => { if (quickChat) quickChat.drag(phase); });
    ipcMain.handle('muse-quickchat-pick-attachments', async (_e, req) => {
      if (!quickChat || !quickChat.window || quickChat.window.isDestroyed()) return { attachments: [], errors: ['Quick Chat is not open'], cancelled: true };
      try { return await quickChatAttachments.pick(quickChat.window, req || {}); }
      catch (e) { console.log('[quickchat] attachment picker failed: ' + e.message); return { attachments: [], errors: [String(e && e.message || e)], cancelled: false }; }
    });
    ipcMain.handle('muse-cua-invoke', async (_e, req) => cua.invoke(req));
    ipcMain.on('muse-window-control', (event, action) => {
      const target = BrowserWindow.fromWebContents(event.sender) || win;
      if (!target || target.isDestroyed()) return;
      if (action === 'minimize') target.minimize();
      else if (action === 'maximize') { if (target.isMaximized()) target.unmaximize(); else target.maximize(); }
      else if (action === 'close') target.close();
    });
    ipcMain.handle('muse-rupload', async (_e, msg) => {
      if (!tokens || !tokens.abra_access_token) throw new Error('Upload unavailable');
      const up = upload.decodeUpload(msg);
      const mediaId = await upload.uploadMedia(up, tokens.abra_access_token);
      console.log('[upload] ' + up.name + ' (' + up.data.length + ' bytes) -> ' + mediaId);
      return { mediaId };
    });
    ipcMain.handle('muse-data-export', async (_e, msg) => dataExport.handle(msg, win));
    if (!OFFLINE && (!tokens || !tokens.hatch_sess)) { startLoginFlow(); return; }
    bootApp();
  });
  app.on('window-all-closed', () => { if (OFFLINE || PROBE) app.quit(); });
}
