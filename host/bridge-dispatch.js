// endoHatch bridge message router and drag-region injection helper.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const { BrowserWindow, shell } = require('electron');
const { handleOpenFile, handleSaveFile } = require('./files');
const { readLocale, saveLocale, loadAccountState, saveAccountState } = require('./settings');
const account = require('./account');
const creds = require('./creds');

const lastDragRects = new WeakMap();

function applyDragRegions(targetWin, rects) {
  if (!targetWin || targetWin.isDestroyed() || !Array.isArray(rects)) return;
  const serialized = JSON.stringify(rects);
  if (lastDragRects.get(targetWin) === serialized) return;
  lastDragRects.set(targetWin, serialized);
  const script = `(() => {
    if (!window.__museElementFromPointOrig && document.elementsFromPoint) {
      window.__museElementFromPointOrig = document.elementFromPoint.bind(document);
      document.elementFromPoint = function (x, y) {
        const list = document.elementsFromPoint(x, y);
        for (const el of list) {
          if (el && el.closest && el.closest('#muse-drag-layer')) continue;
          return el;
        }
        return window.__museElementFromPointOrig(x, y);
      };
    }
    let layer = document.getElementById('muse-drag-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'muse-drag-layer';
      document.documentElement.appendChild(layer);
    }
    layer.innerHTML = '';
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
    for (const r of ${serialized}) {
      const d = document.createElement('div');
      d.style.cssText = 'position:fixed;left:' + r.x + 'px;top:' + r.y + 'px;width:' + r.width + 'px;height:' + r.height + 'px;-webkit-app-region:drag;pointer-events:auto;background:transparent;';
      layer.appendChild(d);
    }
  })()`;
  targetWin.webContents.executeJavaScript(script).catch(() => {});
}

function createBridgeDispatcher(ctx) {
  let lastGatewayRefreshAt = 0;

  return async function handleBridge(event, name, msg) {
    if (name !== 'endoHatch' || !msg || !msg.action) return;
    const action = msg.action;
    const win = ctx.getWin();
    const quickChat = ctx.getQuickChat();
    const voiceUI = ctx.getVoiceUI();
    const avatarService = ctx.getAvatarService();
    const tray = ctx.getTray();
    const notifier = ctx.getNotifier();
    const sourceWin = (event && event.sender ? BrowserWindow.fromWebContents(event.sender) : null) || win;
    const isQuickChat = !!(quickChat && quickChat.window && sourceWin === quickChat.window);
    const surface = isQuickChat ? 'thread' : 'full-app';
    ctx.probeEvents.push(action);

    if (action !== 'windowDragRegions' && action !== 'connectionState' && action !== 'setFloatingButtonPosition') {
      const meta = [];
      if (msg.id != null) meta.push('id=' + msg.id);
      if (action === 'localUserMessageSubmitted' || action === 'confirmLocalUserSubmission' || action === 'cancelLocalUserSubmission') {
        meta.push('generation=' + msg.generation);
        if (msg.phase) meta.push('phase=' + msg.phase);
        if (msg.deadlineUnixMs != null) meta.push('deadlineIn=' + (msg.deadlineUnixMs - Date.now()) + 'ms');
      }
      if (action === 'vmWake') {
        meta.push('vmId=' + msg.vmId, 'retryCount=' + msg.retryCount);
        if (msg.attemptId) meta.push('attemptId=' + msg.attemptId);
      }
      if (action === 'chatTurnStarted' || action === 'chatTurnStopped') {
        if (msg.sessionId) meta.push('sessionId=' + msg.sessionId);
      }
      if (action === 'turnFinished') {
        if (msg.failed != null) meta.push('failed=' + msg.failed);
        if (msg.tag) meta.push('tag=' + msg.tag);
        if (msg.excerpt) meta.push('excerpt=' + String(msg.excerpt).slice(0, 200).replace(/\s+/g, ' '));
      }
      if (action === 'sendResult') {
        meta.push('ok=' + msg.ok);
        if (msg.reason) meta.push('reason=' + String(msg.reason).slice(0, 120));
      }
      if (action === 'debugLog') {
        const line = String(msg.message || '');
        if (/fail|error|refus|wake|submit|gateway|not_ready|timed out/i.test(line)) {
          console.log('[bridge] debugLog ' + line.slice(0, 600).replace(/\s+/g, ' '));
        }
        return;
      }
      console.log('[bridge] ' + action + (meta.length ? ' ' + meta.join(' ') : ''));
    }

    if (action === 'connectionState' && msg.state) {
      console.log('[bridge] connectionState ' + msg.state);
      if (msg.state === 'connected') {
        ctx.setProbeConnected(true);
        if (avatarService) setTimeout(() => { avatarService.refresh(true).catch(() => {}); }, 900);
      }
      if (quickChat) quickChat.setStatus(msg.state);
    }
    if (action === 'chatThemeChanged' || action === 'settingsThemeChanged') {
      const dark = msg.isDark === true || msg.theme === 'dark' || msg.colorScheme === 'dark';
      const light = msg.isDark === false || msg.theme === 'light' || msg.colorScheme === 'light';
      if (dark || light) {
        const mode = dark ? 'dark' : 'light';
        if (voiceUI && typeof voiceUI.setTheme === 'function') voiceUI.setTheme(mode);
      }
    }
    if (action === 'windowDragRegions') {
      applyDragRegions(sourceWin, msg.rects);
      return;
    }
    if (voiceUI && (action.startsWith('webVoiceCall') || action === 'voiceCallButtonShown')) {
      voiceUI.handle(action, msg);
      return;
    }

    const reply = (method, payload) => {
      if (!sourceWin || sourceWin.isDestroyed()) return;
      const args = msg.id != null ? msg.id + ',' + JSON.stringify(payload) : JSON.stringify(payload);
      sourceWin.webContents.executeJavaScript('window.endoHatch && window.endoHatch.' + method + '(' + args + ')').catch(() => {});
    };

    try {
      switch (action) {
        case 'ready': {
          if (!ctx.getInitPayload()) {
            const freshLease = ctx.OFFLINE
              ? ctx.OFFLINE_LEASE
              : (process.env.MUSE_LEASE_FILE
                ? JSON.parse(fs.readFileSync(process.env.MUSE_LEASE_FILE, 'utf8'))
                : await ctx.refreshSession({ force: true }).then(() => ctx.getLease()));
            if (freshLease) ctx.setLease(freshLease);
            if (!ctx.getInitPayload()) ctx.buildInitPayload();
          }
          const base = ctx.getInitPayload();
          const payload = surface === 'thread' ? Object.assign({}, base, { surface: 'thread' }) : base;
          if (!sourceWin || sourceWin.isDestroyed()) break;
          await sourceWin.webContents.executeJavaScript('(() => { try { return String(window.endoHatch.init(' + JSON.stringify(payload) + ')); } catch (e) { return "ERR " + e.message; } })()');
          if (surface === 'thread') {
            console.log('[quickchat] thread surface ready');
            if (quickChat) quickChat.installUI();
          } else {
            ctx.chromeBridge.recompute();
            ctx.chromeBridge.pushCurrent();
            setTimeout(() => ctx.chromeBridge.pushCurrent(), 800);
            if (ctx.presence) ctx.presence.push(true);
          }
          break;
        }
        case 'refreshToken':
          (async () => {
            try {
              const r = await ctx.refreshSession({ force: true });
              if (r.reloaded) {
                reply('provideTokenRefresh', { ok: false, accountSession: msg.accountSession, error: 'VM changed', transient: true });
                return;
              }
              const cred = ctx.getCredential();
              reply('provideTokenRefresh', { ok: true, accountSession: msg.accountSession, vmAuthToken: cred.vmAuthToken, authTokenExpiresAt: null, noiseNotaryToken: cred.noiseNotaryToken });
            } catch (e) {
              console.error('[creds] refreshToken failed: ' + e.message);
              reply('provideTokenRefresh', { ok: false, accountSession: msg.accountSession, error: e.message || 'Token refresh failed', transient: true });
            }
          })();
          break;
        case 'requestVmToken': {
          const vmName = msg.vmName;
          const ip = ctx.getInitPayload();
          const curLease = ctx.getLease();
          let out = null;
          if (!vmName || !ip || vmName === ip.vmName) out = ctx.getCredential();
          else if (curLease && Array.isArray(curLease.vm_list)) {
            const vm = curLease.vm_list.find((v) => v.vm_name === vmName);
            if (vm) out = { gatewayUrl: vm.vm_ws_url, vmAuthToken: vm.vm_auth_token, noiseNotaryToken: (vm.vm_notary_tokens || {})['/v1/noise'] || null };
          }
          reply('provideVmToken', out ? { ok: true, ...out } : { ok: false });
          break;
        }
        case 'gatewayRecoveryNeeded':
          (async () => {
            let status = 'failed';
            try {
              if (Date.now() - lastGatewayRefreshAt < 60000) status = 'refreshed';
              else {
                const r = await ctx.refreshSession({ force: true });
                lastGatewayRefreshAt = Date.now();
                status = r.reloaded ? 'reloading' : 'refreshed';
              }
            } catch (e) { console.error('[creds] gateway recovery failed: ' + e.message); }
            reply('provideGatewayRecovery', { accountSession: msg.accountSession, status });
          })();
          break;
        case 'connectionCommand':
          (async () => {
            const result = Object.assign(await creds.handleConnectionCommand(msg, () => ctx.refreshSession({ force: true })), { requestSession: msg.accountSession });
            reply('provideConnectionCommand', result);
          })();
          break;
        case 'recoverAccountSession':
          (async () => {
            let outcome = 'indeterminate';
            let expired = false;
            try { await ctx.refreshSession({ force: true }); outcome = 'validated'; }
            catch (e) { console.error('[creds] session recovery failed: ' + e.message); expired = !!(e && e.authRejected); }
            reply('provideSessionRecovery', { accountSession: msg.accountSession, outcome });
            if (expired) setTimeout(() => ctx.handleLogout(false), 500);
          })();
          break;
        case 'revalidateAccount':
          ctx.refreshSession({ force: true }).catch((e) => {
            console.error('[creds] revalidate failed: ' + e.message);
            if (e && e.authRejected) ctx.handleLogout(false);
          });
          break;
        case 'vmRecoveryRequest':
          (async () => {
            if (msg.id == null) return;
            reply('provideVmRecovery', await ctx.vmRecovery.handle(msg, readLocale(ctx.CONFIG_DIR, ctx.EMBED)));
          })();
          break;
        case 'selectVm': {
          const vmName = typeof msg.vmName === 'string' ? msg.vmName : (typeof msg.name === 'string' ? msg.name : null);
          const curLease = ctx.getLease();
          const list = (curLease && Array.isArray(curLease.vm_list)) ? curLease.vm_list : [];
          const ip = ctx.getInitPayload();
          if (vmName && list.some((v) => v.vm_name === vmName) && (!ip || ip.vmName !== vmName)) {
            ctx.setPreferredVmName(vmName);
            try { ctx.applyLease(curLease); console.log('[bridge] selectVm switched to ' + vmName + '; reloading'); ctx.reloadPageSoon(500); }
            catch (e) { console.error('[bridge] selectVm failed: ' + e.message); }
          }
          break;
        }
        case 'logout':
          ctx.handleLogout(true);
          break;
        case 'vmWake': {
          const ip = ctx.getInitPayload();
          const result = ip
            ? await creds.wakeVm({ tokens: ctx.getTokens(), vmId: ip.vmId, vmName: ip.vmName, msg, appRunSessionId: ctx.APP_RUN_SESSION_ID })
            : { ok: false, outcome: 'no_session' };
          console.log('[bridge] vmWake result ' + JSON.stringify(result));
          reply('provideVmWake', result);
          break;
        }
        case 'requestNameRequirement':
          (async () => { if (msg.id != null) reply('provideNameRequirement', await account.nameRequirement(ctx.getTokens(), ctx.TOKEN_FILE, readLocale(ctx.CONFIG_DIR, ctx.EMBED))); })();
          break;
        case 'saveViewerName':
          (async () => { if (msg.id != null) reply('provideViewerNameSave', await account.saveViewerName(ctx.getTokens(), ctx.TOKEN_FILE, msg)); })();
          break;
        case 'requestInviteReveal': {
          if (msg.id == null) break;
          const userId = ctx.getTokens() && ctx.getTokens().abra_user_id;
          if (!userId) { reply('provideInviteReveal', { ok: false, error: 'Invite account unavailable' }); break; }
          const state = loadAccountState(ctx.CONFIG_DIR);
          const out = account.inviteReveal(msg, userId, state);
          if (out.changed) {
            delete out.changed;
            try { saveAccountState(ctx.CONFIG_DIR, state); } catch (e) { console.error('[account] invite state save failed: ' + e.message); }
          }
          reply('provideInviteReveal', out);
          break;
        }
        case 'hatchEmailRequest':
          (async () => {
            if (msg.id == null) return;
            const ip = ctx.getInitPayload();
            const vm = ip ? { vmId: ip.vmId, vmName: ip.vmName, vmWsUrl: ip.gatewayUrl } : {};
            reply('provideHatchEmail', await account.hatchEmail(ctx.getTokens(), ctx.TOKEN_FILE, msg, vm));
          })();
          break;
        case 'cvmWaitlistRequest':
        case 'cvmValuePropsRequest':
          (async () => {
            if (msg.id == null) return;
            reply(action === 'cvmValuePropsRequest' ? 'provideCvmValueProps' : 'provideCvmWaitlist', await account.cvmAccount(ctx.getTokens(), ctx.TOKEN_FILE, action, msg));
          })();
          break;
        case 'requestPasskeyEligibility':
        case 'createPasskey':
          reply('providePasskeyUpsellResult', { status: 'unavailable', accountSession: msg.accountSession });
          break;
        case 'chatTurnStarted':
          reply('provideChatTurnStarted', { ok: true, accountSession: msg.accountSession });
          break;
        case 'localUserMessageSubmitted':
          if (msg.id != null) reply('provideLocalUserSubmission', { ok: true, generation: msg.generation, phase: 'prepared', permit: crypto.randomUUID() });
          break;
        case 'confirmLocalUserSubmission':
          if (msg.id != null) reply('provideLocalUserSubmission', { ok: true, generation: msg.generation, phase: 'committed', cancellationGeneration: '0' });
          break;
        case 'cancelLocalUserSubmission':
          break;
        case 'setLanguagePreference':
          if (msg.id != null && typeof msg.locale === 'string' && /^[a-z]{2}_[A-Z]{2}$/.test(msg.locale)) {
            saveLocale(msg.locale, ctx.CONFIG_DIR);
            if (tray) tray.refreshMenu();
            reply('provideLanguagePreference', { ok: true });
            ctx.reloadPageSoon(600);
          } else if (msg.id != null) {
            reply('provideLanguagePreference', { ok: false });
          }
          break;
        case 'setDurablePreference':
          if (ctx.getPrefsStore() && typeof msg.key === 'string' && typeof msg.value === 'string') ctx.getPrefsStore().setPreference(msg.key, msg.value);
          break;
        case 'setDurableCache':
          if (ctx.getPrefsStore() && typeof msg.name === 'string') ctx.getPrefsStore().setCache(msg.name, typeof msg.value === 'string' ? msg.value : null, false);
          break;
        case 'openFile':
          handleOpenFile(msg.path, ctx.CONFIG_DIR).catch((e) => console.error('[files] openFile failed: ' + e.message));
          break;
        case 'saveFile':
          handleSaveFile(msg, sourceWin).catch((e) => console.error('[files] saveFile failed: ' + e.message));
          break;
        case 'unreadBadge':
          if (Number.isFinite(msg.count)) {
            const count = Math.min(9999, Math.max(0, Math.trunc(msg.count)));
            if (tray) tray.setToolTip(count > 0 ? 'Muse (' + count + ')' : 'Muse');
            if (notifier) notifier.onUnreadCount(count);
          }
          break;
        case 'agentStatus':
          if (tray) {
            const parts = [msg.activityEmoji, msg.activityText || msg.activityCode].filter((x) => typeof x === 'string' && x.trim());
            tray.setToolTip(parts.length ? 'Muse · ' + parts.join(' ').slice(0, 80) : 'Muse');
          }
          break;
        case 'accountsCenterEntrypointRequest':
          if (msg.id != null) reply('provideAccountsCenterEntrypoint', { ok: true, title: 'Accounts Center' });
          break;
        case 'accountsCenterLinkRequest':
          if (msg.id != null) reply('provideAccountsCenterLink', { ok: true, url: 'https://accountscenter.meta.com/' });
          break;
        case 'openLink':
          if (msg.url) shell.openExternal(msg.url).catch((e) => console.error('[bridge] openLink failed: ' + e.message));
          break;
        case 'sendResult':
          if (isQuickChat && quickChat) quickChat.sendResult(msg.ok === true, msg.reason || '');
          break;
        case 'requestSubscription':
          (async () => { if (msg.id != null) reply('provideSubscription', await account.fetchSubscription(ctx.getTokens(), ctx.TOKEN_FILE, msg.includeAgreement === true)); })();
          break;
        case 'subscriptionOfferRequest':
          (async () => { if (msg.id != null) reply('provideSubscriptionOffer', await account.subscriptionOffer(ctx.getTokens(), ctx.TOKEN_FILE, msg)); })();
          break;
        default:
          if (!ctx.chromeBridge.handleAction(action, msg) && !ctx.tts.handle(action, msg) && !ctx.miscActions.handle(action, msg) && !ctx.filesSettings.handle(action, msg) && !ctx.appBehavior.handle(action, msg) && !ctx.shortcuts.handle(action, msg) && !ctx.blockedApps.handle(action, msg) && !ctx.dictation.handle(action, msg, surface) && !ctx.audioSettings.handle(action, msg)) {
            ctx.cuaSettings.handle(action, msg);
          }
          break;
      }
    } catch (e) {
      console.error('[bridge] ' + action + ' failed: ' + e.message);
    }
  };
}

module.exports = { applyDragRegions, createBridgeDispatcher };
