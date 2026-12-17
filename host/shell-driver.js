// Local Linux shell.exec device command for direct terminal execution via Muse Gateway.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { isPathBlocked } = require('./files');

const MAX_OUTPUT_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_MS = 600000;

function shellDescriptorCommands() {
  return {
    'shell.exec': {
      description: 'Run a bash shell command directly on this Linux PC and return stdout, stderr, exit_code, timed_out, and duration_ms. For long-running jobs (>10 min), pass background=true to start detached and get pid + log_path immediately.',
      required: {
        command: { type: 1, description: 'Bash command string to execute via /bin/bash -lc.' },
      },
      optional: {
        cwd: { type: 1, description: 'Working directory (default ~; ~ expands to home directory).' },
        timeout_ms: { type: 2, description: 'Timeout in milliseconds (default 30000, max 600000).' },
        background: { type: 4, description: 'When true, run detached in the background and return {ok, background:true, pid, log_path, cwd} immediately.' },
      },
      permissions: ['accessibility'],
      timeout_ms: 605000,
    },
  };
}

function expandDir(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return os.homedir();
  let p = raw.trim();
  if (p === '~') p = os.homedir();
  else if (p.startsWith('~/')) p = path.join(os.homedir(), p.slice(2));
  return path.resolve(p);
}

class ShellDriver {
  constructor({ configDir }) {
    this.configDir = configDir;
  }

  async invoke(command, params = {}) {
    if (command !== 'shell.exec') {
      return { ok: false, error: { code: 'unknown_command', message: 'Unsupported shell command: ' + command } };
    }
    const cmd = typeof params.command === 'string' ? params.command : '';
    if (!cmd.trim()) {
      return { ok: false, error: { code: 'invalid_params', message: 'command must be a non-empty string.' } };
    }
    const cwd = expandDir(params.cwd);
    if (!fs.existsSync(cwd)) {
      return { ok: false, error: { code: 'not_found', message: 'Working directory does not exist: ' + cwd } };
    }
    if (isPathBlocked(cwd, this.configDir)) {
      return { ok: false, error: { code: 'permission_denied', message: 'Working directory is in blocked folders.' } };
    }
    if (params.background === true) {
      const logPath = path.join(os.tmpdir(), 'muse-shell-' + Date.now() + '-' + process.pid + '.log');
      const fd = fs.openSync(logPath, 'w', 0o600);
      const env = Object.assign({}, process.env);
      delete env.ELECTRON_RUN_AS_NODE;
      try {
        const child = spawn('/bin/bash', ['-lc', cmd], {
          cwd,
          env,
          detached: true,
          stdio: ['ignore', fd, fd],
        });
        child.unref();
        fs.closeSync(fd);
        return { ok: true, payload: { ok: true, background: true, pid: child.pid, log_path: logPath, cwd } };
      } catch (e) {
        try { fs.closeSync(fd); } catch (_) {}
        return { ok: false, error: { code: 'exec_failed', message: String(e && e.message || e) } };
      }
    }
    const timeoutMs = Math.max(1000, Math.min(MAX_TIMEOUT_MS, Number(params.timeout_ms) || DEFAULT_TIMEOUT_MS));
    const startedAt = Date.now();

    return new Promise((resolve) => {
      const env = Object.assign({}, process.env);
      delete env.ELECTRON_RUN_AS_NODE;
      const child = spawn('/bin/bash', ['-lc', cmd], {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const outChunks = [];
      const errChunks = [];
      let outBytes = 0;
      let errBytes = 0;
      let truncated = false;
      let timedOut = false;
      let settled = false;

      const finish = (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        const stdout = Buffer.concat(outChunks).toString('utf8');
        const stderr = Buffer.concat(errChunks).toString('utf8');
        const exitCode = typeof code === 'number' ? code : (timedOut ? 124 : -1);
        resolve({
          ok: true,
          payload: {
            ok: exitCode === 0 && !timedOut,
            exit_code: exitCode,
            signal: signal || null,
            stdout,
            stderr,
            timed_out: timedOut,
            truncated,
            cwd,
            duration_ms: Date.now() - startedAt,
          },
        });
      };

      let killTimer = null;
      const timer = setTimeout(() => {
        timedOut = true;
        try { child.kill('SIGTERM'); } catch (e) { /* ignore */ }
        killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) { /* ignore */ } }, 1500);
      }, timeoutMs);

      child.stdout.on('data', (chunk) => {
        if (outBytes >= MAX_OUTPUT_BYTES) { truncated = true; return; }
        const remain = MAX_OUTPUT_BYTES - outBytes;
        const slice = chunk.length > remain ? chunk.subarray(0, remain) : chunk;
        if (chunk.length > remain) truncated = true;
        outChunks.push(slice);
        outBytes += slice.length;
      });
      child.stderr.on('data', (chunk) => {
        if (errBytes >= MAX_OUTPUT_BYTES) { truncated = true; return; }
        const remain = MAX_OUTPUT_BYTES - errBytes;
        const slice = chunk.length > remain ? chunk.subarray(0, remain) : chunk;
        if (chunk.length > remain) truncated = true;
        errChunks.push(slice);
        errBytes += slice.length;
      });
      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, error: { code: 'exec_failed', message: String(err && err.message || err) } });
      });
      child.on('close', (code, signal) => finish(code, signal));
    });
  }
}

module.exports = { ShellDriver, shellDescriptorCommands };
