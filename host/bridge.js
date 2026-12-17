// Bridge shim and init payload for the Muse Embed host (P2/P3 probe).
'use strict';
const crypto = require('crypto');

// Injected before any page script. The page defines window.endoHatch itself;
// we install the WebKit messageHandlers shim, log every message, and forward
// it to the Node side via the CDP binding __nativeSend.
const SHIM = `(() => {
  window.__bridgeMessages = [];
  const log = (name, msg) => {
    let s;
    try { s = JSON.stringify(msg); } catch (e) { s = '[unserializable]'; }
    window.__bridgeMessages.push({ name, msg: s.slice(0, 4000) });
    try { console.log('BRIDGE>>' + name + '>>' + s.slice(0, 1500)); } catch (e) {}
    try { if (window.__nativeSend) window.__nativeSend(name, s.slice(0, 200000)); } catch (e) {}
  };
  const mk = (name) => ({ postMessage: (msg) => log(name, msg) });
  window.webkit = window.webkit || {};
  window.webkit.messageHandlers = {
    endoHatch: mk('endoHatch'),
    endoRupload: mk('endoRupload'),
    endoDataExport: mk('endoDataExport'),
  };
})();`;

function buildInit(tokens, lease, preferredVmName) {
  const list = lease.vm_list || [];
  const vm = (preferredVmName && list.find((v) => v.vm_name === preferredVmName)) || list.find((v) => v.default) || list[0];
  if (!vm) throw new Error('lease_vm returned no VMs');
  const notary = (vm.vm_notary_tokens || {})['/v1/noise'] || null;
  return {
    gatewayUrl: vm.vm_ws_url,
    vmName: vm.vm_name,
    vmAuthToken: vm.vm_auth_token,
    nodeId: crypto.randomUUID(),
    platform: 'windows',
    gatewayAppId: '1831149514895559',
    displayName: 'Muse',
    surface: 'full-app',
    metaConfig: {
      hostFlags: {
        'hatch_web:is_debug_build': false,
        'endo_rollout:chrome_extension_upsell_enabled': true,
        'endo_rollout:chrome_extension_upsell_auto_show_enabled': false,
      },
      internalTraffic: { isEmployee: null, isInternalBuild: false },
      values: { 'hatch_web:ecto1_is_employee': false, 'hatch_web:chrome_extension_upsell_enabled': true, 'hatch_web:hatch_voice_feat': true },
      loggingIds: {},
    },
    hostCapabilities: {
      deviceNoun: 'pc',
      settingsApp: 'systemSettings',
      fileAccess: { grant: 'inApp', appPermissions: false, blockedFoldersNeedAccess: true },
      replaceVm: true,
      oauthCallbackClient: 'muse_windows',
    },
    accountSession: crypto.randomUUID(),
    subscriptionViewerKey: tokens.abra_user_id || 'viewer',
    viewerLocale: 'en_US',
    cookieSession: true,
    nativeSettingsWindow: false,
    nativeSpaceView: false,
    isEmployee: false,
    telemetryOwnerId: tokens.abra_user_id || null,
    sessionReachedCvm: false,
    attended: true,
    present: true,
    engaged: true,
    automaticVmWakeAllowed: true,
    timeSpentEligible: true,
    timeSpentIdleTimeoutMs: 30000,
    modelLockSimulated: false,
    computerControlGeneration: '0',
    vmId: vm.vm_name,
    vmState: 'assigned',
    authTokenExpiresAt: null,
    noiseNotaryToken: notary,
    vms: (lease.vm_list || []).map((v) => ({
      id: v.vm_name,
      name: v.vm_name,
      endpoint_url: v.vm_ws_url,
      is_preferred: !!v.default,
      classification: 'standard',
      provenStandard: true,
      vm_state: 'assigned',
    })),
    durablePreferences: {},
  };
}

module.exports = { SHIM, buildInit };
