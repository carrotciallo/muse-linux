// Diagnostic bundle export for openBugReport and submitHelpTicket.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { dialog, shell } = require('electron');

function collectDiagnostics(configDir) {
  const lines = [
    'Muse Linux Host Diagnostic Report',
    'Timestamp: ' + new Date().toISOString(),
    'Platform: ' + process.platform + ' ' + process.arch + ' (' + os.release() + ')',
    'Electron: ' + (process.versions.electron || 'unknown') + ' / Node: ' + process.versions.node,
    'Desktop: ' + (process.env.XDG_CURRENT_DESKTOP || 'unknown') + ' / Session: ' + (process.env.XDG_SESSION_TYPE || 'unknown'),
    '',
  ];
  for (const logFile of ['/tmp/muse-app.log']) {
    try {
      if (fs.existsSync(logFile)) {
        const raw = fs.readFileSync(logFile, 'utf8');
        const sanitized = raw
          .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]')
          .replace(/(hatch_sess=)[^;\s]+/gi, '$1[REDACTED]')
          .replace(/("vm_auth_token"\s*:\s*")[^"]+"/gi, '$1[REDACTED]"');
        const tail = sanitized.split('\n').slice(-200).join('\n');
        lines.push('--- ' + logFile + ' (last 200 lines) ---', tail);
      }
    } catch (e) { /* ignore */ }
  }
  return lines.join('\n');
}

async function openBugReport(win, configDir) {
  const report = collectDiagnostics(configDir);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const defaultPath = path.join(os.homedir(), 'muse-diagnostic-' + stamp + '.txt');
  const r = await dialog.showSaveDialog(win && !win.isDestroyed() ? win : undefined, {
    title: 'Save Muse Diagnostic Report',
    defaultPath,
    filters: [{ name: 'Text Files', extensions: ['txt', 'log'] }],
  });
  if (r.canceled || !r.filePath) return { ok: false, canceled: true };
  fs.writeFileSync(r.filePath, report, { mode: 0o600 });
  shell.showItemInFolder(r.filePath);
  return { ok: true, path: r.filePath };
}

module.exports = { collectDiagnostics, openBugReport };
