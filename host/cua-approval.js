// Official Muse WinUI-style approval modal dialog (Optimistic AI font,
// brand header, context-aware copy, monospace command box, light/dark tokens).
'use strict';
const fs = require('fs');
const path = require('path');
const { BrowserWindow, ipcMain, screen } = require('electron');
const { isHyprland } = require('./settings');
const { ensureFramelessFloatRule, placeFloating, getFocusedMonitorArea } = require('./hypr-layout');

const TITLE = 'Muse Approval';
function readB64Optional(...candidates) {
  for (const p of candidates) {
    try { return fs.readFileSync(p).toString('base64'); } catch (e) { /* next */ }
  }
  return '';
}
const FONT_B64 = readB64Optional(path.join(__dirname, 'fonts', 'OptimisticAIVF.woff2'));
const ICON_B64 = readB64Optional(path.join(__dirname, 'quickchat-avatar.png'), path.join(__dirname, 'icon.png'));

const STRINGS = {
  zh_CN: {
    shellTitle: '允许 Muse 运行终端命令？',
    shellSub: 'Muse 请求在你的电脑上执行以下本地命令：',
    fileTitle: '允许 Muse 修改本机文件？',
    fileSub: 'Muse 请求写入或修改以下路径：',
    appTitle: '允许 Muse 控制此电脑上的应用？',
    appSub: 'Muse 请求执行以下桌面操作：',
    allowOnce: '仅允许一次',
    alwaysAllow: '始终允许',
    deny: '拒绝',
  },
  zh_TW: {
    shellTitle: '允許 Muse 執行終端命令？',
    shellSub: 'Muse 請求在你的電腦上執行以下本機命令：',
    fileTitle: '允許 Muse 修改本機檔案？',
    fileSub: 'Muse 請求寫入或修改以下路徑：',
    appTitle: '允許 Muse 控制這部電腦上的應用程式？',
    appSub: 'Muse 請求執行以下桌面操作：',
    allowOnce: '僅允許一次',
    alwaysAllow: '一律允許',
    deny: '拒絕',
  },
  ja_JP: {
    shellTitle: 'Muse にターミナルコマンドの実行を許可しますか？',
    shellSub: 'Muse はこの PC で次のコマンドを実行しようとしています：',
    fileTitle: 'Muse にローカルファイルの変更を許可しますか？',
    fileSub: 'Muse は次のパスを変更しようとしています：',
    appTitle: 'Muse によるこの PC のアプリ操作を許可しますか？',
    appSub: 'Muse は次の操作を実行しようとしています：',
    allowOnce: '今回のみ許可',
    alwaysAllow: '常に許可',
    deny: '拒否',
  },
  ko_KR: {
    shellTitle: 'Muse가 터미널 명령을 실행하도록 허용할까요?',
    shellSub: 'Muse가 이 PC에서 다음 명령을 실행하려고 합니다:',
    fileTitle: 'Muse가 로컬 파일을 수정하도록 허용할까요?',
    fileSub: 'Muse가 다음 경로를 수정하려고 합니다:',
    appTitle: 'Muse가 이 PC의 앱을 제어하도록 허용할까요?',
    appSub: 'Muse가 다음 동작을 수행하려고 합니다:',
    allowOnce: '한 번만 허용',
    alwaysAllow: '항상 허용',
    deny: '거부',
  },
  en_US: {
    shellTitle: 'Allow Muse to run a terminal command?',
    shellSub: 'Muse wants to run the following command on this PC:',
    fileTitle: 'Allow Muse to modify local files?',
    fileSub: 'Muse wants to modify the following path:',
    appTitle: 'Allow Muse to control apps on this PC?',
    appSub: 'Muse wants to perform the following desktop action:',
    allowOnce: 'Allow once',
    alwaysAllow: 'Always allow',
    deny: 'Deny',
  },
};

function stringsFor(locale) {
  const raw = String(locale || 'en_US');
  if (STRINGS[raw]) return STRINGS[raw];
  if (/^zh/i.test(raw)) return /tw|hk|mo/i.test(raw) ? STRINGS.zh_TW : STRINGS.zh_CN;
  if (/^ja/i.test(raw)) return STRINGS.ja_JP;
  if (/^ko/i.test(raw)) return STRINGS.ko_KR;
  return STRINGS.en_US;
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let seq = 0;

function showCuaApproval({ parentWin, detail, locale }) {
  return new Promise((resolve) => {
    const id = ++seq;
    const t = stringsFor(locale);
    const raw = String(detail || '');
    const isShell = raw.startsWith('shell.');
    const isFile = raw.startsWith('files.');
    const heading = isShell ? t.shellTitle : (isFile ? t.fileTitle : t.appTitle);
    const subtitle = isShell ? t.shellSub : (isFile ? t.fileSub : t.appSub);
    const cmdBody = isShell ? raw.replace(/^shell\.exec\s+/, '') : raw;

    const width = 440;
    const height = 256;
    const area = (isHyprland() && getFocusedMonitorArea()) || screen.getPrimaryDisplay().workArea;
    const x = area.x + Math.floor((area.width - width) / 2);
    const y = area.y + Math.floor((area.height - height) / 2);
    const workspaceId = area.workspaceId || null;
    if (isHyprland()) ensureFramelessFloatRule('muse-approval', TITLE);

    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      @font-face { font-family:'Optimistic AI'; src:url(data:font/woff2;base64,${FONT_B64}) format('woff2'); font-weight:100 900; font-display:swap; }
      :root {
        --bg:#FCFCFC; --code-bg:#F3F4F5; --text:#111112; --muted:rgba(0,4,9,.58);
        --div:rgba(0,0,0,.10); --accent:#0064D4; --accent-h:#0057BC;
        --sec-bg:#F3F4F5; --sec-h:#E7E9EC; --sec-bd:rgba(0,0,0,.08);
        --deny-h:rgba(220,53,47,.10); --deny-t:#C01F37;
      }
      @media (prefers-color-scheme:dark) {
        :root {
          --bg:#181819; --code-bg:#232426; --text:#FFFFFF; --muted:rgba(242,247,255,.58);
          --div:rgba(255,255,255,.12); --accent:#4B93FF; --accent-h:#3B84F0;
          --sec-bg:#28292B; --sec-h:#323437; --sec-bd:rgba(255,255,255,.12);
          --deny-h:rgba(250,71,88,.14); --deny-t:#FF6B78;
        }
      }
      * { box-sizing:border-box; }
      html, body {
        margin:0; width:100%; height:100%; overflow:hidden;
        background:var(--bg); color:var(--text);
        font-family:'Optimistic AI',system-ui,-apple-system,'Noto Sans CJK SC',sans-serif;
        -webkit-font-smoothing:antialiased; user-select:none;
      }
      .wrap {
        height:100%; padding:20px 22px 18px;
        display:flex; flex-direction:column; justify-content:space-between;
      }
      .head { display:flex; align-items:center; gap:12px; -webkit-app-region:drag; }
      .logo {
        width:36px; height:36px; border-radius:50%; flex:0 0 auto;
        border:1px solid var(--div); overflow:hidden; background:#fff;
      }
      .logo img { width:100%; height:100%; object-fit:cover; display:block; }
      .titles { min-width:0; }
      h1 { margin:0; font-size:16px; line-height:22px; font-weight:600; color:var(--text); }
      .sub { margin:2px 0 0; font-size:12.5px; line-height:17px; color:var(--muted); }
      .codebox {
        margin:14px 0 0; padding:11px 13px; border-radius:12px;
        background:var(--code-bg); border:1px solid var(--div);
        font-family:'JetBrains Mono','Cascadia Code','Fira Code',ui-monospace,monospace;
        font-size:12.5px; line-height:18px; color:var(--text);
        word-break:break-all; overflow:hidden;
        display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical;
        user-select:text;
      }
      .actions {
        display:flex; align-items:center; justify-content:space-between;
        margin-top:16px; padding-top:12px; border-top:1px solid var(--div);
      }
      .right { display:flex; gap:8px; }
      button {
        border:1px solid transparent; border-radius:20px; height:36px; padding:0 16px;
        font-family:inherit; font-size:13px; font-weight:500; cursor:pointer;
        outline:none; transition:background .12s ease, border-color .12s ease, color .12s ease;
      }
      .deny { background:transparent; border-color:var(--sec-bd); color:var(--muted); }
      .deny:hover { background:var(--deny-h); border-color:transparent; color:var(--deny-t); }
      .always { background:var(--sec-bg); border-color:var(--sec-bd); color:var(--text); }
      .always:hover { background:var(--sec-h); }
      .once { background:var(--accent); color:#fff; padding:0 18px; }
      .once:hover { background:var(--accent-h); }
    </style></head><body><div class="wrap">
      <div>
        <div class="head">
          <div class="logo"><img alt="" src="data:image/png;base64,${ICON_B64}"></div>
          <div class="titles">
            <h1>${escapeHtml(heading)}</h1>
            <p class="sub">${escapeHtml(subtitle)}</p>
          </div>
        </div>
        <div class="codebox" title="${escapeHtml(cmdBody)}">${escapeHtml(cmdBody)}</div>
      </div>
      <div class="actions">
        <button class="deny" id="deny" type="button">${escapeHtml(t.deny)}</button>
        <div class="right">
          <button class="always" id="always" type="button">${escapeHtml(t.alwaysAllow)}</button>
          <button class="once" id="once" type="button">${escapeHtml(t.allowOnce)}</button>
        </div>
      </div>
    </div><script>
      const send = (c) => window.museOverlay && window.museOverlay.approvalReply(${id}, c);
      document.getElementById('once').onclick = () => send('once');
      document.getElementById('always').onclick = () => send('always');
      document.getElementById('deny').onclick = () => send('deny');
      window.addEventListener('keydown', (e) => { if (e.key === 'Escape') send('deny'); else if (e.key === 'Enter') send('once'); });
    </script></body></html>`;

    const win = new BrowserWindow({
      width, height, x, y,
      title: TITLE,
      frame: false,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      parent: parentWin && !parentWin.isDestroyed() ? parentWin : undefined,
      backgroundColor: '#FCFCFC',
      webPreferences: {
        preload: path.join(__dirname, 'overlay-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    let settled = false;
    const finish = (choice) => {
      if (settled) return;
      settled = true;
      ipcMain.removeListener('muse-cua-approval-reply', onReply);
      if (!win.isDestroyed()) win.destroy();
      resolve(choice);
    };
    const onReply = (_e, msg) => {
      if (msg && msg.id === id) finish(msg.choice || 'deny');
    };
    ipcMain.on('muse-cua-approval-reply', onReply);
    win.on('closed', () => finish('deny'));
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => finish('deny'));
    if (isHyprland()) {
      const place = (attempt = 0) => {
        if (win.isDestroyed()) return;
        const ok = placeFloating({ title: TITLE, width, height, x, y, workspaceId });
        if (!ok && attempt < 8) setTimeout(() => place(attempt + 1), 120);
      };
      setTimeout(() => place(0), 80);
    }
  });
}

module.exports = { showCuaApproval };
