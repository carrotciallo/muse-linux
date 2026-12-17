// Misc bridge actions: Chrome extension install/profiles, bug report export,
// and reply shims for Windows-only wallet/CVM actions.
'use strict';
const { callHatch } = require('./settings-store');
const chromeProfiles = require('./chrome-profiles');
const bugReport = require('./bug-report');

class MiscActions {
  constructor({ getWin, configDir }) {
    this.getWin = getWin;
    this.configDir = configDir;
  }
  handle(action, msg) {
    if (action === 'museWalletCardsRequest' && msg.id != null) {
      callHatch(this.getWin, 'provideMuseWalletCards', msg.id, { status: 'failed', reason: 'unavailable', requestSession: msg.accountSession || '' });
      return true;
    }
    if (action === 'museWalletAddCardRequest' && msg.id != null) {
      callHatch(this.getWin, 'provideMuseWalletAddCard', msg.id, { status: 'unavailable', reason: 'unavailable', requestSession: msg.accountSession || '' });
      return true;
    }
    if (action === 'museWalletEditCardRequest' && msg.id != null) {
      callHatch(this.getWin, 'provideMuseWalletEditCard', msg.id, { status: 'unavailable', reason: 'unavailable', requestSession: msg.accountSession || '' });
      return true;
    }
    if (action === 'setFileSystemAppAccess' && msg.requestId != null) {
      callHatch(this.getWin, 'provideFileSystemAppAccess', msg.requestId, { status: 'unavailable' });
      return true;
    }
    if (action === 'openChromeExtensionInstall') {
      chromeProfiles.openExtensionInstall();
      return true;
    }
    if (action === 'openChromeExtensionDetails') {
      chromeProfiles.openExtensionDetails();
      return true;
    }
    if (action === 'discoverChromeProfiles') {
      const profiles = chromeProfiles.discoverProfiles();
      if (msg.id != null) callHatch(this.getWin, 'provideChromeProfiles', msg.id, { ok: true, profiles });
      else callHatch(this.getWin, 'setChromeProfiles', profiles);
      return true;
    }
    if (action === 'chromeExtensionUpsellAutoShown' || action === 'chooseChromeFolder' || action === 'startChromeImport') {
      return true;
    }
    if (action === 'openBugReport') {
      bugReport.openBugReport(this.getWin(), this.configDir).catch((e) => console.log('[bug-report] failed: ' + e.message));
      return true;
    }
    if (action === 'submitHelpTicket' && msg.id != null) {
      bugReport.openBugReport(this.getWin(), this.configDir)
        .then((res) => callHatch(this.getWin, 'provideHelpTicketResult', msg.id, res.ok ? { ok: true } : { ok: false, error: res.canceled ? 'Cancelled' : 'Export failed' }))
        .catch(() => callHatch(this.getWin, 'provideHelpTicketResult', msg.id, { ok: false, error: 'Export failed' }));
      return true;
    }
    if (action === 'triggerTestCrash') {
      console.log('[misc] triggerTestCrash ignored');
      return true;
    }
    const cvmReplies = {
      getRecoverySecret: ['provideRecoverySecret', { status: 'absent' }],
      storeRecoverySecret: ['provideRecoverySecret', { status: 'error' }],
      clearRecoverySecret: ['provideRecoverySecret', { status: 'absent' }],
      deriveCvmKey: ['provideCvmDerivedKey', { status: 'error' }],
      readCvmHostDataPin: ['provideCvmHostDataPin', { status: 'error' }],
      readCvmProvisioningPins: ['provideCvmProvisioningPins', { status: 'error' }],
      retireCvmProvisioningPins: ['provideCvmProvisioningPins', { status: 'error' }],
      authorizeCvmKeyDisclosure: ['provideCvmKeyDisclosure', { ok: false, error: 'surface not permitted' }],
      resolveCvmFirstKeyWait: ['provideCvmFirstKeyWait', { status: 'proceed' }],
      leaseCvm: ['provideCvmLease', { ok: false, error: 'surface not permitted' }],
      vestaAuth: ['provideVestaAuth', { ok: false, error: 'surface not permitted' }],
    };
    if (cvmReplies[action] && msg.id != null) {
      callHatch(this.getWin, cvmReplies[action][0], msg.id, cvmReplies[action][1]);
      return true;
    }
    if (action === 'openCvmPinChange' && msg.id != null) {
      callHatch(this.getWin, 'provideCvmPinChange', msg.id, { status: 'unavailable' });
      return true;
    }
    if (action === 'cvmSwitchReset' || action === 'cvmSwitchInventory' || action === 'cvmSwitchLease' || action === 'cvmSwitchAdopt' || action === 'cvmSwitchTakePinVerifier' || action === 'cvmSwitchMigrate' || action === 'cvmSwitchMigrationRetry' || action === 'cvmSwitchMigrationCancel' || action === 'cvmSwitchSubscriptionEndedRecheck') {
      if (msg.id != null) callHatch(this.getWin, 'provideCvmSwitch', msg.id, { ok: false, error: 'surface not permitted' });
      return true;
    }
    if (action === 'openSettingsWindow') {
      const w = this.getWin();
      if (w && !w.isDestroyed()) { w.show(); w.focus(); }
      return true;
    }
    if (action === 'resetHatch') {
      const w = this.getWin();
      if (w && !w.isDestroyed()) w.webContents.reload();
      return true;
    }
    return false;
  }
}
module.exports = { MiscActions };
