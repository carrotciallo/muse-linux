// VM recovery flow: a disabled VM held for its recovery screen can fetch
// recovery content, re-check the VM list, and reconnect (enable_vm).
'use strict';

function vmState(v) {
  return (v && (v.vm_state || v.state)) || null;
}
function vmIdOf(v) {
  return (v && (v.vm_id || v.vm_name)) || null;
}
function listFrom(body) {
  return body && typeof body === 'object' && Array.isArray(body.vm_list) ? body.vm_list : [];
}
function codeFor(status, body) {
  const type = body && typeof body === 'object' && typeof body.type === 'string' ? body.type : null;
  if (status === 400) return 'invalid_request';
  if (status === 401) return 'authentication_required';
  if (status === 403) return type === 'vm_recovery_not_allowed' ? 'recovery_not_allowed' : (type === 'account_recovery_required' ? 'account_recovery_required' : 'access_denied');
  if (status === 404) return type === 'enable_vm_not_found' ? 'not_found' : 'unavailable';
  if (status === 409) return type === 'enable_vm_conflict' ? 'conflict' : 'unavailable';
  if (status === 429) return 'rate_limited';
  return 'unavailable';
}

class VmRecovery {
  constructor({ getTokens, tokenFile, accountCall, onEnabled }) {
    this.getTokens = getTokens;
    this.tokenFile = tokenFile;
    this.accountCall = accountCall;
    this.onEnabled = onEnabled;
    this.active = false;
    this.vmId = null;
  }

  observe(lease) {
    const list = (lease && Array.isArray(lease.vm_list)) ? lease.vm_list : [];
    const selected = list.find((v) => v.default) || list[0];
    if (selected && vmState(selected) === 'DISABLED') {
      this.active = true;
      this.vmId = vmIdOf(selected);
    } else if (this.active && !list.some((v) => vmIdOf(v) === this.vmId && vmState(v) === 'DISABLED')) {
      this.active = false;
      this.vmId = null;
    }
  }

  async refreshList() {
    const r = await this.accountCall(this.getTokens(), this.tokenFile, 'GET', '/hatch/fetch_vms?notary_token=false');
    return { status: r.status, body: r.body };
  }

  async handle(msg, locale) {
    if (!this.active || !this.vmId || msg.envId !== this.vmId) return { ok: false, error: 'VM recovery unavailable' };
    const kind = msg.kind;
    if (kind === 'recheck') {
      try {
        const r = await this.refreshList();
        const list = r.status === 200 ? listFrom(r.body) : [];
        const disabled = list.some((v) => vmIdOf(v) === this.vmId && vmState(v) === 'DISABLED');
        const omitted = list.length > 0 && !list.some((v) => vmIdOf(v) === this.vmId);
        if (r.status === 200 && (!disabled || omitted)) {
          this.active = false;
          this.vmId = null;
          this.onEnabled('recheck');
        }
        return { ok: true, status: 200, body: null };
      } catch (e) {
        console.error('[vm-recovery] recheck failed: ' + e.message);
        return { ok: true, status: 200, body: null };
      }
    }
    if (kind === 'content') {
      const loc = typeof locale === 'string' && /^[a-z]{2}_[A-Z]{2}$/.test(locale) ? locale : 'en_US';
      try {
        const r = await this.accountCall(this.getTokens(), this.tokenFile, 'GET', '/hatch/content/enable?env_id=' + encodeURIComponent(this.vmId) + '&locale=' + encodeURIComponent(loc));
        if (r.status === 0) return { ok: true, status: 503, body: null };
        return { ok: true, status: r.status, body: r.body };
      } catch (e) {
        console.error('[vm-recovery] content failed: ' + e.message);
        return { ok: true, status: 503, body: null };
      }
    }
    if (kind === 'enable') {
      let status = 0;
      let body = null;
      try {
        const r = await this.accountCall(this.getTokens(), this.tokenFile, 'POST', '/hatch/enable_vm', { env_id: this.vmId });
        status = r.status;
        body = r.body;
      } catch (e) {
        console.error('[vm-recovery] enable failed: ' + e.message);
      }
      let success = status === 204;
      if (!success) {
        try {
          const r = await this.refreshList();
          success = r.status === 200 && listFrom(r.body).some((v) => vmIdOf(v) === this.vmId && vmState(v) !== 'DISABLED');
        } catch (e) { /* leave failed */ }
      }
      let code = null;
      if (!success) code = (status >= 200 && status < 300) ? null : codeFor(status, body);
      if (success) {
        this.active = false;
        this.vmId = null;
        this.onEnabled('enable');
      }
      return { ok: true, status: 200, body: { success, code } };
    }
    return { ok: false, error: 'VM recovery unavailable' };
  }
}

module.exports = { VmRecovery };
