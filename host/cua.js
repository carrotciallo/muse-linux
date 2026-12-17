// CUA bridge: registers Linux computer-use commands on the page's existing
// Noise gateway connection via its React gateway context, then dispatches
// client.invoke calls to the local Linux driver.
'use strict';
const os = require('os');
const crypto = require('crypto');
const { CuaDriver } = require('./cua-driver');
const { HeadlessCompositor } = require('./cua-headless');
const { CuaHeadlessDriver } = require('./cua-driver-headless');
const { FilesDriver, fileDescriptorCommands } = require('./files-driver');
const { ShellDriver, shellDescriptorCommands } = require('./shell-driver');
const { SystemToolsDriver, systemToolDescriptorCommands } = require('./system-tools');
const { showCuaApproval } = require('./cua-approval');

function makeNodeId() {
  const hash = crypto.createHash('sha256').update(os.hostname() + '|' + os.userInfo().username).digest('hex').slice(0, 16);
  return 'muse-linux-' + hash;
}

const PAGE_SCRIPT = `(function () {
  const NODE_ID = __NODE_ID__;
  const COMMANDS = __COMMANDS__;
  const DESCRIPTORS = __DESCRIPTORS__;
  if (window.__museCuaInstalled) return;
  window.__museCuaInstalled = true;
  // Keep the main Embed page's Noise gateway & device node online even when
  // the window is hidden to the system tray (--hidden or close-to-tray).
  try {
    Object.defineProperty(Document.prototype, 'hidden', { get: () => false, configurable: true });
    Object.defineProperty(Document.prototype, 'visibilityState', { get: () => 'visible', configurable: true });
    const blockVis = (e) => { try { e.stopImmediatePropagation(); } catch (_) {} };
    window.addEventListener('visibilitychange', blockVis, true);
    document.addEventListener('visibilitychange', blockVis, true);
  } catch (e) {}
  let currentCtx = null;
  let registered = false;
  let lastRegisterAt = 0;
  let busy = false;
  let handlersAttached = false;
  function findCtx() {
    try {
      const cached = window.__museGatewayCtx;
      if (cached && typeof cached.sendRequest === 'function' && typeof cached.onClientInvoke === 'function' && cached.isReady) return cached;
      const rootEl = document.getElementById('root') || document.body;
      if (!rootEl) return null;
      const key = Object.keys(rootEl).find((k) => k.startsWith('__reactContainer$'));
      if (!key) return null;
      const seen = new Set();
      const stack = [rootEl[key]];
      while (stack.length) {
        const f = stack.pop();
        if (!f || seen.has(f)) continue;
        seen.add(f);
        const vals = [f.memoizedProps && f.memoizedProps.value, f.memoizedProps];
        for (const v of vals) {
          if (v && typeof v === 'object' && typeof v.sendRequest === 'function' && typeof v.onClientInvoke === 'function') {
            window.__museGatewayCtx = v;
            return v;
          }
        }
        if (f.child) stack.push(f.child);
        if (f.sibling) stack.push(f.sibling);
      }
    } catch (e) {}
    return null;
  }
  function parseParams(payload, cmd) {
    if (payload && payload.params_json != null) {
      if (typeof payload.params_json === 'string') {
        try { const v = JSON.parse(payload.params_json); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; }
      }
      if (typeof payload.params_json === 'object') return payload.params_json;
    }
    const out = {};
    const skip = new Set(['invoke_id', 'request_id', 'command_id', 'command', 'node_id', 'client_id', 'idempotency_key', 'timeout_ms', 'params_json', 'device_approval_binding']);
    if (payload && typeof payload === 'object') {
      for (const k of Object.keys(payload)) if (!skip.has(k)) out[k] = payload[k];
    }
    return out;
  }
  function attach(ctx) {
    if (handlersAttached) return;
    handlersAttached = true;
    for (const cmd of COMMANDS) {
      try {
        ctx.onClientInvoke(cmd, async (payload) => {
          const id = payload && (payload.invoke_id || payload.request_id);
          if (!id) return;
          let result;
          try {
            result = await window.museHost.cuaInvoke({ command: cmd, invokeId: id, params: parseParams(payload, cmd) });
          } catch (e) {
            result = { ok: false, error: { code: 'internal_error', message: String((e && e.message) || e) } };
          }
          const body = { client_id: NODE_ID, invoke_id: id, command: cmd };
          if (result && result.ok) {
            body.ok = true;
            body.payload_json = JSON.stringify(result.payload || {});
            if (Array.isArray(result.files) && result.files.length) body.files = result.files;
          } else {
            body.ok = false;
            body.error = (result && result.error) || { code: 'internal_error', message: 'Computer use failed' };
          }
          try { await ctx.sendRequest('client.invoke.result', body); } catch (e) {}
        });
      } catch (e) {}
    }
  }
  async function register(ctx) {
    const body = {
      client_id: NODE_ID,
      platform: 'linux',
      display_name: 'Linux PC',
      version: '0.1.0',
      device_metadata: { device_family: 'PC', model_id: 'PC', is_wakeup_supported: false, delivery_app: 'hatch' },
      enabled_permissions: ['accessibility', 'full_disk_access'],
      capabilities: {
        data_sources: {},
        device_commands: DESCRIPTORS,
      },
    };
    return await ctx.sendRequest('client.register_capabilities', body);
  }
  async function tick() {
    if (busy) return;
    const now = Date.now();
    // Re-announce capabilities every 60s as a lightweight keep-alive so the
    // VM Gateway node presence never expires while Muse is hidden in the tray.
    const needsKeepAlive = registered && currentCtx && currentCtx.isReady && currentCtx.connectionState === 'connected' && (now - lastRegisterAt > 60000);
    if (registered && currentCtx && currentCtx.isReady && currentCtx.connectionState === 'connected' && !needsKeepAlive) return;
    busy = true;
    try {
      const ctx = findCtx();
      if (!ctx || !ctx.isReady || ctx.connectionState !== 'connected') {
        if (!ctx || ctx !== currentCtx) { registered = false; handlersAttached = false; currentCtx = null; window.__museGatewayCtx = null; }
        else { registered = false; }
        return;
      }
      if (ctx !== currentCtx) { currentCtx = ctx; registered = false; handlersAttached = false; attach(ctx); }
      if (!registered || needsKeepAlive) {
        const res = await register(ctx);
        registered = true;
        lastRegisterAt = Date.now();
        window.__museCuaRegistration = res;
      }
    } catch (e) {
      registered = false;
      window.__museCuaLastError = String((e && e.message) || e);
    } finally {
      busy = false;
    }
  }
  window.__museCuaTick = tick;
  setInterval(tick, 3000);
  tick();
})();`;

class Cua {
  constructor({ getWin, configDir, cuaSettings, filesSettings, agentCursor, getLocale, notifier }) {
    this.getWin = getWin;
    this.configDir = configDir;
    this.cuaSettings = cuaSettings;
    this.filesSettings = filesSettings;
    this.agentCursor = agentCursor;
    this.getLocale = getLocale;
    this.notifier = notifier;
    this.driver = new CuaDriver({ configDir });
    this.headless = new HeadlessCompositor();
    this.headlessDriver = new CuaHeadlessDriver({ headless: this.headless });
    this.filesDriver = new FilesDriver({ configDir, filesSettings });
    this.shellDriver = new ShellDriver({ configDir });
    this.systemTools = new SystemToolsDriver({ configDir, notifier, cuaSettings });
    this.nodeId = makeNodeId();
  }
  async approve(command, params) {
    const isFileCmd = command.startsWith('files.');
    const isShellCmd = command === 'shell.exec';
    const isSysTool = command === 'clipboard.read' || command === 'clipboard.write' || command === 'system.notify' || command === 'environment.describe';
    if (isSysTool) return true;
    const isNetSave = command === 'net.fetch' && params && typeof params.save_to === 'string' && params.save_to.trim();
    if (command === 'net.fetch' && !isNetSave) return true;
    const isFileRead = command === 'files.list' || command === 'files.search' || command === 'files.read';
    const action = params && typeof params.action === 'string' ? params.action.toLowerCase() : '';
    if (isShellCmd) {
      const row = this.cuaSettings && this.cuaSettings.rows.find((r) => r.id === 'system.run');
      const policy = row ? row.policy : 'ask';
      if (policy === 'alwaysAllow') return true;
      if (policy === 'alwaysDeny') return false;
      const w = this.getWin();
      const detail = 'shell.exec ' + String((params && params.command) || '').replace(/\s+/g, ' ').slice(0, 90);
      if (this.notifier) this.notifier.onApprovalAlert(detail);
      const choice = await showCuaApproval({
        parentWin: w && !w.isDestroyed() ? w : undefined,
        detail,
        locale: this.getLocale ? this.getLocale() : 'en_US',
      });
      if (choice === 'always') {
        if (row) { row.policy = 'alwaysAllow'; this.cuaSettings.persist(); this.cuaSettings.push(); }
        return true;
      }
      return choice === 'once';
    }
    if (isFileCmd || isNetSave) {
      const access = isFileRead ? 'read' : 'write';
      let policy = (this.filesSettings && this.filesSettings.hitl && this.filesSettings.hitl[access]) || (isFileRead ? 'allow' : 'ask');
      if (!isFileRead && policy === 'ask' && this.cuaSettings) {
        const fRow = this.cuaSettings.rows.find((r) => r.id === 'files');
        if (fRow && fRow.policy === 'alwaysAllow') policy = 'allow';
        else if (fRow && fRow.policy === 'alwaysDeny') policy = 'deny';
      }
      if (policy === 'allow') return true;
      if (policy === 'deny') return false;
      const w = this.getWin();
      const targetPath = (params && (params.path || params.to || params.save_to || params.from)) || '';
      const detail = command + (targetPath ? ' ' + String(targetPath).slice(0, 80) : '');
      if (this.notifier) this.notifier.onApprovalAlert(detail);
      const choice = await showCuaApproval({
        parentWin: w && !w.isDestroyed() ? w : undefined,
        detail,
        locale: this.getLocale ? this.getLocale() : 'en_US',
      });
      if (choice === 'always') {
        if (this.filesSettings) this.filesSettings.setHitl(access, 'allow', true);
        if (!isFileRead && this.cuaSettings) {
          const fRow = this.cuaSettings.rows.find((r) => r.id === 'files');
          if (fRow) { fRow.policy = 'alwaysAllow'; this.cuaSettings.persist(); this.cuaSettings.push(); }
        }
        return true;
      }
      return choice === 'once';
    }
    if (!this.cuaSettings) return true;
    const readOnly = command === 'computer.observe' || command === 'screen.snap' ||
      (command === 'computer.control' && (action === 'list_windows' || action === 'list_apps')) ||
      (command === 'computer.session' && action !== 'start');
    if (readOnly) return true;
    const row = this.cuaSettings.rows.find((r) => r.id === 'computer.control');
    const policy = row ? row.policy : 'ask';
    if (policy === 'alwaysAllow') return true;
    if (policy === 'alwaysDeny') return false;
    const w = this.getWin();
    const detail = command + (action ? ' ' + action : '');
    if (this.notifier) this.notifier.onApprovalAlert(detail);
    const choice = await showCuaApproval({
      parentWin: w && !w.isDestroyed() ? w : undefined,
      detail,
      locale: this.getLocale ? this.getLocale() : 'en_US',
    });
    if (choice === 'always') {
      if (row) { row.policy = 'alwaysAllow'; this.cuaSettings.persist(); this.cuaSettings.push(); }
      return true;
    }
    return choice === 'once';
  }
  async invoke(req) {
    try {
      const command = typeof req.command === 'string' ? req.command : '';
      const isFileCmd = command.startsWith('files.');
      const isShellCmd = command === 'shell.exec';
      const isSysTool = command === 'clipboard.read' || command === 'clipboard.write' || command === 'system.notify' || command === 'net.fetch' || command === 'environment.describe';
      if (!isFileCmd && !isShellCmd && !isSysTool && this.cuaSettings && !this.cuaSettings.enabled) {
        return { ok: false, error: { code: 'permission_denied', message: 'Computer use is off. Enable it in Muse settings first.' } };
      }
      if (!(await this.approve(command, req.params || {}))) {
        return { ok: false, error: { code: 'denied_by_user', message: 'The user denied this action.' } };
      }
      if (isSysTool) {
        return await this.systemTools.invoke(command, req.params || {});
      }
      if (isShellCmd) {
        return await this.shellDriver.invoke(command, req.params || {});
      }
      if (isFileCmd) {
        return await this.filesDriver.invoke(command, req.params || {});
      }
      const useHeadless = !!(this.cuaSettings && this.cuaSettings.backend === 'headless');
      if (useHeadless) {
        return await this.headlessDriver.invoke(command, req.params || {});
      }
      const action = req.params && typeof req.params.action === 'string' ? req.params.action.toLowerCase() : '';
      if (this.agentCursor) {
        if (command === 'computer.control' && action !== 'list_windows' && action !== 'list_apps') {
          const cursorOpts = { action: action || 'action' };
          if (action === 'key') {
            const mods = Array.isArray(req.params && req.params.modifiers)
              ? req.params.modifiers
              : (typeof (req.params && req.params.modifiers) === 'string' ? req.params.modifiers.split('+') : []);
            const norm = (k) => {
              const raw = String(k || '').trim();
              const m = { ctrl: 'Ctrl', control: 'Ctrl', alt: 'Alt', shift: 'Shift', super: 'Super', meta: 'Meta', cmd: 'Cmd', enter: 'Enter', tab: 'Tab', esc: 'Esc', escape: 'Esc', space: 'Space', backspace: 'Backspace', delete: 'Delete', up: '↑', down: '↓', left: '←', right: '→' };
              return m[raw.toLowerCase()] || raw;
            };
            cursorOpts.keys = [...mods, req.params && req.params.key].filter((k) => String(k || '').trim()).map(norm);
          } else if (action === 'type' || action === 'fill' || action === 'paste') {
            cursorOpts.text = req.params && req.params.text != null ? String(req.params.text) : '';
          }
          this.agentCursor.pulse(cursorOpts);
        } else if (command === 'computer.observe' || command === 'screen.snap') {
          this.agentCursor.pulse({ action: 'observe' });
        }
      }
      const out = await this.driver.invoke(command, req.params || {});
      return out;
    } catch (e) {
      console.log('[cua] ' + String(e.message || e).slice(0, 200));
      return { ok: false, error: { code: 'internal_error', message: String(e.message || e).slice(0, 300) } };
    }
  }
  injectScript() {
    const descriptors = Object.assign(
      {},
      this.driver.descriptorCommands(),
      fileDescriptorCommands(),
      shellDescriptorCommands(),
      systemToolDescriptorCommands()
    );
    const commands = Object.keys(descriptors);
    return PAGE_SCRIPT
      .replace('__NODE_ID__', JSON.stringify(this.nodeId))
      .replace('__COMMANDS__', JSON.stringify(commands))
      .replace('__DESCRIPTORS__', JSON.stringify(descriptors));
  }
  inject() {
    const w = this.getWin();
    if (!w || w.isDestroyed()) return Promise.resolve();
    return w.webContents.executeJavaScript(this.injectScript()).catch((e) => {
      console.log('[cua] inject failed: ' + String(e.message || e).slice(0, 200));
    });
  }
  async openHeadlessPreview() {
    return this.headless.openPreview();
  }
  stopHeadless() {
    this.headless.stop();
  }
  async status() {
    const w = this.getWin();
    if (!w || w.isDestroyed()) return null;
    return w.webContents.executeJavaScript('({registered: !!window.__museCuaRegistration, error: window.__museCuaLastError || null, result: window.__museCuaRegistration || null})').catch(() => null);
  }
}
module.exports = { Cua };
