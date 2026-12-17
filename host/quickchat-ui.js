// Injected official WinUI QuickChat chrome (header, fade, avatar, composer).
'use strict';
const fs = require('fs');
const path = require('path');
function readB64Optional(...candidates) {
  for (const p of candidates) {
    try { return fs.readFileSync(p).toString('base64'); } catch (e) { /* try next */ }
  }
  return '';
}
const AVATAR_B64 = readB64Optional(path.join(__dirname, 'quickchat-avatar.png'), path.join(__dirname, 'icon.png'));
const FONT_B64 = readB64Optional(path.join(__dirname, 'fonts', 'OptimisticAIVF.woff2'));

const SCRIPT = `(() => {
  if (window.__museQuickChatInstalled) return true;
  window.__museQuickChatInstalled = true;
  const rawLocale = (window.__endoBoot && window.__endoBoot.locale) || document.documentElement.lang || navigator.language || 'zh-CN';
  const loc = String(rawLocale).replace('-', '_').toLowerCase();
  const STR = {
    zh_cn: {
      close: '关闭快速聊天', call: '呼叫助手', cancelCall: '取消通话', expand: '展开快速聊天',
      send: '发送', stop: '停止回复', message: '消息', dictate: '语音输入', attach: '附加文件',
      escHint: '按 Esc 键即可关闭', replying: '正在回复', replyingTo: '正在回复{0}',
      lockTitle: '你暂时无法发送消息', lockBody: '我们的系统检测到{0}的回复可能违反了我们的政策。这可能是误判。',
      stopDictation: '停止语音输入', switching: '请等待切换完成，然后再次发送。',
      removeAttachment: '移除附件', dictationError: '语音输入不可用',
      notSent: '你的消息未发送，已退回消息框。',
      notSentToMain: '你在快速聊天中的消息未发送，已退回至消息输入框。',
      offline: '离线', connecting: '正在连接…', attachLimit: '最多附加 10 个文件（总计不超过 8MB）'
    },
    zh_tw: {
      close: '關閉快速聊天', call: '呼叫助手', cancelCall: '取消通話', expand: '展開快速聊天',
      send: '傳送', stop: '停止回覆', message: '訊息', dictate: '語音輸入', attach: '附加檔案',
      escHint: '按 Esc 鍵即可關閉', replying: '正在回覆', replyingTo: '正在回覆{0}',
      lockTitle: '你暫時無法傳送訊息', lockBody: '我們的系統偵測到{0}的回覆可能違反了我們的政策。這可能是誤判。',
      stopDictation: '停止語音輸入', switching: '請等待切換完成，然後再次傳送。',
      removeAttachment: '移除附件', dictationError: '語音輸入無法使用',
      notSent: '你的訊息未傳送，已退回訊息框。',
      notSentToMain: '你在快速聊天中的訊息未傳送，已退回至訊息輸入框。',
      offline: '離線', connecting: '正在連線…', attachLimit: '最多附加 10 個檔案（總計不超過 8MB）'
    },
    ja_jp: {
      close: 'クイックチャットを閉じる', call: 'アシスタントに発信', cancelCall: '通話をキャンセル', expand: 'クイックチャットを展開',
      send: '送信', stop: '応答を停止', message: 'メッセージ', dictate: '音声入力', attach: 'ファイルを添付',
      escHint: 'Esc キーで閉じます', replying: '返信中', replyingTo: '{0} が返信中',
      lockTitle: '現在メッセージを送信できません', lockBody: 'システムにより、{0} の応答がポリシーに違反する可能性があると検出されました。誤検出の可能性があります。',
      stopDictation: '音声入力を停止', switching: '切り替えが完了してから、もう一度送信してください。',
      removeAttachment: '添付ファイルを削除', dictationError: '音声入力は利用できません',
      notSent: 'メッセージは送信されず、入力欄に戻されました。',
      notSentToMain: 'クイックチャットのメッセージは送信されず、入力欄に戻されました。',
      offline: 'オフライン', connecting: '接続中…', attachLimit: '添付は最大10件（合計8MBまで）です'
    },
    ko_kr: {
      close: '빠른 채팅 닫기', call: '어시스턴트에게 전화', cancelCall: '통화 취소', expand: '빠른 채팅 펼치기',
      send: '보내기', stop: '응답 중지', message: '메시지', dictate: '음성 입력', attach: '파일 첨부',
      escHint: 'Esc 키로 닫기', replying: '답장 중', replyingTo: '{0} 답장 중',
      lockTitle: '지금은 메시지를 보낼 수 없습니다', lockBody: '시스템에서 {0}의 답장이 정책을 위반할 수 있다고 감지했습니다. 오탐일 수 있습니다.',
      stopDictation: '음성 입력 중지', switching: '전환이 완료된 후 다시 보내세요.',
      removeAttachment: '첨부 파일 제거', dictationError: '음성 입력을 사용할 수 없습니다',
      notSent: '메시지가 전송되지 않아 메시지 상자로 돌아갔습니다.',
      notSentToMain: '빠른 채팅의 메시지가 전송되지 않아 메시지 입력 상자로 돌아갔습니다.',
      offline: '오프라인', connecting: '연결 중…', attachLimit: '최대 10개 파일(총 8MB)까지 첨부할 수 있습니다'
    },
    en_us: {
      close: 'Close Quick Chat', call: 'Call assistant', cancelCall: 'Cancel call', expand: 'Expand Quick Chat',
      send: 'Send', stop: 'Stop response', message: 'Message', dictate: 'Dictate', attach: 'Attach file',
      escHint: 'Press Esc to close', replying: 'Replying', replyingTo: 'Replying to {0}',
      lockTitle: "You can't send messages right now", lockBody: 'Our system detected that a reply from {0} may violate our policies. This may be a mistake.',
      stopDictation: 'Stop dictation', switching: 'Wait for the switch to finish, then send again.',
      removeAttachment: 'Remove attachment', dictationError: 'Dictation is unavailable',
      notSent: "Your message wasn't sent and was returned to the message box.",
      notSentToMain: "Your Quick Chat message wasn't sent and was returned to the message input box.",
      offline: 'Offline', connecting: 'Connecting…', attachLimit: 'Up to 10 files (8MB total) allowed'
    }
  };
  let t = STR.en_us;
  if (loc.startsWith('zh')) t = loc.includes('tw') || loc.includes('hk') || loc.includes('mo') ? STR.zh_tw : STR.zh_cn;
  else if (loc.startsWith('ja')) t = STR.ja_jp;
  else if (loc.startsWith('ko')) t = STR.ko_kr;
  if (loc.startsWith('en') || !/^zh|^ja|^ko/.test(loc)) t = STR.en_us;
  if (window.__museQcLang && window.__museQcLang !== rawLocale) {
    window.__museQcLang = rawLocale;
  }

  const style = document.createElement('style');
  style.id = 'muse-qc-style';
  style.textContent = \`
    @font-face {
      font-family: 'Optimistic AI';
      src: url(data:font/woff2;base64,${FONT_B64}) format('woff2');
      font-weight: 100 900;
      font-style: normal;
      font-display: swap;
    }
    :root {
      --qc-bg-primary: #FCFCFC;
      --qc-fill-primary: #FFFFFF;
      --qc-fill-divider: rgba(0,0,0,.102);
      --qc-text-primary: #111112;
      --qc-text-secondary: rgba(0,4,9,.588);
      --qc-icon-primary: #111112;
      --qc-fill-blue: #0064D4;
      --qc-on-accent: #FFFFFF;
      --qc-send: #CBE5FF;
      --qc-on-send: #111112;
      --qc-elevated-hover: rgba(0,0,0,.06);
      --qc-raised: #FFFFFF;
      --qc-tint: rgba(0,0,0,.051);
      --qc-font: 'Optimistic AI', 'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system, sans-serif;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --qc-bg-primary: #181819;
        --qc-fill-primary: #28292B;
        --qc-fill-divider: rgba(255,255,255,.122);
        --qc-text-primary: #FFFFFF;
        --qc-text-secondary: rgba(242,247,255,.529);
        --qc-icon-primary: #FFFFFF;
        --qc-fill-blue: #1793FF;
        --qc-on-accent: #FFFFFF;
        --qc-send: #0074E8;
        --qc-on-send: #FFFFFF;
        --qc-elevated-hover: rgba(255,255,255,.064);
        --qc-raised: #28292B;
        --qc-tint: rgba(255,255,255,.122);
      }
    }
    html.dark {
      --qc-bg-primary: #181819;
      --qc-fill-primary: #28292B;
      --qc-fill-divider: rgba(255,255,255,.122);
      --qc-text-primary: #FFFFFF;
      --qc-text-secondary: rgba(242,247,255,.529);
      --qc-icon-primary: #FFFFFF;
      --qc-fill-blue: #1793FF;
      --qc-send: #0074E8;
      --qc-on-send: #FFFFFF;
      --qc-elevated-hover: rgba(255,255,255,.064);
      --qc-raised: #28292B;
      --qc-tint: rgba(255,255,255,.122);
    }
    html, body {
      background: var(--qc-bg-primary) !important;
      margin: 0;
      height: 100%;
      overflow: hidden !important;
    }
    body > :not(#muse-qc-root) {
      position: fixed !important;
      top: 0 !important;
      left: 0 !important;
      right: 0 !important;
      bottom: 0 !important;
      width: auto !important;
      height: auto !important;
      border-radius: 0 !important;
      overflow: hidden !important;
      background: var(--qc-bg-primary) !important;
      transform: translateZ(0);
    }
    #muse-qc-root {
      position: fixed;
      inset: 0;
      z-index: 2147483000;
      pointer-events: none;
      font-family: var(--qc-font);
      color: var(--qc-text-primary);
      -webkit-font-smoothing: antialiased;
      box-sizing: border-box;
    }
    #muse-qc-root *, #muse-qc-root *::before, #muse-qc-root *::after { box-sizing: border-box; }
    .qc-surface {
      position: absolute;
      inset: 0;
      border-radius: 0;
      border: 0;
      pointer-events: none;
      z-index: 2;
    }
    .qc-avatar {
      position: absolute;
      top: 8px; left: 50%;
      width: 64px; height: 64px;
      margin-left: -32px;
      border-radius: 50%;
      border: 1px solid var(--qc-fill-divider);
      overflow: hidden;
      background: #fff;
      z-index: 10;
      pointer-events: auto;
      -webkit-app-region: drag;
      app-region: drag;
      cursor: grab;
      user-select: none;
    }
    .qc-avatar:active { cursor: grabbing; }
    .qc-avatar img { width: 100%; height: 100%; object-fit: cover; display: block; pointer-events: none; -webkit-user-drag: none; }
    .qc-avatar video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; pointer-events: none; }
    .qc-avatar video[hidden] { display: none; }
    .qc-fade {
      position: absolute;
      top: 0; left: 0; right: 0;
      height: 86px;
      border-radius: 0;
      background: linear-gradient(to bottom,
        rgba(252,252,252,1) 0%,
        rgba(252,252,252,.96) 55%,
        rgba(252,252,252,.35) 82%,
        rgba(252,252,252,0) 100%);
      pointer-events: none;
      z-index: 3;
    }
    @media (prefers-color-scheme: dark) {
      .qc-fade {
        background: linear-gradient(to bottom,
          rgba(24,24,25,.98) 0%,
          rgba(24,24,25,.74) 45%,
          rgba(24,24,25,.08) 70%,
          rgba(24,24,25,0) 100%);
      }
    }
    html.dark .qc-fade {
      background: linear-gradient(to bottom,
        rgba(24,24,25,.98) 0%,
        rgba(24,24,25,.74) 45%,
        rgba(24,24,25,.08) 70%,
        rgba(24,24,25,0) 100%);
    }
    .qc-drag {
      position: absolute;
      top: 0; left: 0; right: 0;
      height: 78px;
      border-radius: 0;
      z-index: 5;
      pointer-events: auto;
      -webkit-app-region: drag;
      app-region: drag;
      cursor: grab;
      user-select: none;
    }
    .qc-drag:active { cursor: grabbing; }
    .qc-header {
      position: absolute;
      top: 24px; left: 13px; right: 13px;
      height: 32px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      z-index: 6;
      pointer-events: auto;
      -webkit-app-region: drag;
      app-region: drag;
      cursor: grab;
      user-select: none;
    }
    .qc-header:active { cursor: grabbing; }
    .qc-header-right { display: flex; align-items: center; gap: 10px; -webkit-app-region: no-drag; app-region: no-drag; }
    .qc-btn {
      width: 32px; height: 32px;
      min-width: 0; min-height: 0;
      padding: 0;
      border-radius: 50%;
      border: 1px solid var(--qc-fill-divider);
      background: var(--qc-fill-primary);
      color: var(--qc-icon-primary);
      display: flex; align-items: center; justify-content: center;
      cursor: pointer;
      pointer-events: auto;
      -webkit-app-region: no-drag;
      app-region: no-drag;
      transition: opacity .1s ease;
      outline: none;
    }
    .qc-btn:hover { opacity: .9; }
    .qc-btn:active { opacity: .75; }
    .qc-btn:disabled { opacity: .5; cursor: default; }
    .qc-btn svg { display: block; pointer-events: none; }
    .qc-composer {
      position: absolute;
      left: 13px; right: 13px; bottom: 13px;
      z-index: 7;
      background: var(--qc-fill-primary);
      border: 1px solid var(--qc-fill-divider);
      border-radius: 20px;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 16px;
      pointer-events: auto;
      -webkit-app-region: no-drag;
    }
    .qc-input {
      width: 100%;
      min-height: 32px;
      max-height: 200px;
      margin: 4px 0 0 0;
      padding: 5px 8px;
      border: 0;
      outline: none;
      resize: none;
      background: transparent;
      color: var(--qc-text-primary);
      font-family: var(--qc-font);
      font-size: 16px;
      line-height: 22px;
      font-weight: 400;
      overflow-y: auto;
      display: block;
      caret-color: var(--qc-text-primary);
    }
    .qc-input::placeholder { color: var(--qc-text-secondary); opacity: 1; }
    .qc-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      height: 32px;
    }
    .qc-actions-right { display: flex; align-items: center; gap: 8px; }
    .qc-attachments { display: none; align-items: flex-end; gap: 8px; overflow-x: auto; overflow-y: hidden;
      margin: 0 0 -8px 0; padding: 0; scrollbar-width: thin; }
    .qc-attachments.show { display: flex; }
    .qc-att-wrap { position: relative; width: 100px; height: 100px; flex: 0 0 auto; }
    .qc-att-img { position: absolute; left: 0; top: 10px; width: 90px; height: 90px;
      border-radius: 8px; background: var(--qc-tint); object-fit: cover; display: block; }
    .qc-att-remove { position: absolute; right: 0; top: 0; width: 20px; height: 20px; padding: 0;
      border-radius: 50%; border: 1px solid var(--qc-fill-divider); background: var(--qc-raised);
      color: var(--qc-icon-primary); display: flex; align-items: center; justify-content: center;
      cursor: pointer; opacity: 0; transition: opacity .1s ease; outline: none; pointer-events: auto; }
    .qc-att-wrap:hover .qc-att-remove, .qc-att-remove:focus { opacity: 1; }
    .qc-att-chip { display: flex; align-items: center; gap: 4px; padding: 4px 4px 4px 10px;
      border-radius: 8px; background: var(--qc-tint); color: var(--qc-text-primary);
      font-size: 12px; line-height: 16px; height: 32px; box-sizing: border-box;
      max-width: 220px; flex: 0 0 auto; align-self: flex-end; }
    .qc-att-name { max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .qc-att-chip .qc-att-remove { position: static; width: 24px; height: 24px; border: 0;
      background: transparent; opacity: 1; }
    .qc-record { display: none; width: 80px; height: 32px; padding: 0; border: 0; border-radius: 16px;
      background: var(--qc-fill-blue); color: rgba(255,255,255,.9);
      align-items: center; cursor: pointer; pointer-events: auto; outline: none; }
    .qc-record.show { display: flex; }
    .qc-bars { display: flex; align-items: center; gap: 1.5px; margin-left: 22.75px; height: 32px; }
    .qc-bar { width: 1.5px; border-radius: .75px; height: 1.5px; background: currentColor; }
    .qc-flat.hide { display: none; }
    .qc-flat { width: 32px; height: 32px; padding: 0; border: 0; border-radius: 50%;
      background: transparent; color: var(--qc-icon-primary);
      display: flex; align-items: center; justify-content: center; cursor: pointer;
      pointer-events: auto; outline: none; transition: opacity .1s ease; }
    .qc-flat:hover { opacity: .9; }
    .qc-flat:active { opacity: .75; }
    .qc-flat:disabled { opacity: .5; cursor: default; }
    .qc-flat svg { display: block; pointer-events: none; }
    .qc-send {
      width: 32px; height: 32px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: var(--qc-send);
      color: var(--qc-on-send);
      display: flex; align-items: center; justify-content: center;
      cursor: pointer;
      pointer-events: auto;
      outline: none;
      transition: opacity .1s ease;
    }
    .qc-send:hover { opacity: .9; }
    .qc-send:active { opacity: .75; }
    .qc-send:disabled { opacity: .5; cursor: default; }
    .qc-send svg { display: block; pointer-events: none; }
    .qc-badge {
      position: absolute;
      top: 82px; left: 50%;
      transform: translateX(-50%);
      width: 160px;
      padding: 6px 10px;
      border-radius: 999px;
      border: 1px solid var(--qc-fill-divider);
      background: var(--qc-raised);
      color: var(--qc-text-secondary);
      font-family: var(--qc-font);
      font-size: 11px;
      font-weight: 500;
      text-align: center;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      display: none;
      z-index: 11;
    }
    .qc-toast {
      position: absolute;
      left: 50%; bottom: 140px;
      transform: translateX(-50%);
      z-index: 12;
      background: rgba(20,20,22,.92);
      color: #fff;
      font-family: var(--qc-font);
      font-size: 12px;
      line-height: 16px;
      padding: 6px 10px;
      border-radius: 8px;
      opacity: 0;
      pointer-events: none;
      transition: opacity .18s ease;
      max-width: 80%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .qc-toast.show { opacity: 1; }
  \`;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.id = 'muse-qc-root';
  root.innerHTML = \`
    <div class="qc-badge" id="qc-badge"></div>
    <div class="qc-surface"></div>
    <div class="qc-fade"></div>
    <div class="qc-drag" id="qc-drag"></div>
    <div class="qc-avatar" id="qc-avatar"><img alt="" src="data:image/png;base64,${AVATAR_B64}"><video id="qc-avatar-video" muted autoplay loop playsinline hidden></video></div>
    <div class="qc-header" id="qc-header">
      <button class="qc-btn" id="qc-close" type="button" aria-label=""></button>
      <div class="qc-header-right">
        <button class="qc-btn" id="qc-call" type="button" aria-label=""></button>
        <button class="qc-btn" id="qc-expand" type="button" aria-label=""></button>
      </div>
    </div>
    <div class="qc-composer" id="qc-composer">
      <div class="qc-attachments" id="qc-attachments"></div>
      <textarea class="qc-input" id="qc-input" rows="1" spellcheck="false"></textarea>
      <div class="qc-actions">
        <button class="qc-flat" id="qc-attach" type="button" aria-label=""></button>
        <div class="qc-actions-right">
          <button class="qc-flat" id="qc-mic" type="button" aria-label=""></button>
          <button class="qc-record" id="qc-record" type="button" aria-label=""><span class="qc-bars" id="qc-bars"></span></button>
          <button class="qc-send" id="qc-send" type="button" aria-label=""></button>
        </div>
      </div>
    </div>
    <div class="qc-toast" id="qc-toast"></div>
  \`;
  document.body.appendChild(root);

  // Official Segoe Fluent Icons equivalents (E711 Cancel, E717 Phone, E740 FullScreen,
  // E710 Add, E720 Microphone, E74A Up, E71A Stop square).
  const ICONS = {
    close: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M1.25 1.25L10.75 10.75M10.75 1.25L1.25 10.75" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
    call: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.1 2.2c.5-.5 1.3-.5 1.8 0l1.7 1.7c.5.5.5 1.3 0 1.8l-.8.8c-.2.2-.2.5-.1.7.9 1.6 2.2 2.9 3.8 3.8.2.1.5.1.7-.1l.8-.8c.5-.5 1.3-.5 1.8 0l1.7 1.7c.5.5.5 1.3 0 1.8l-.9.9c-.8.8-2 1.1-3.1.7-4.1-1.4-7.4-4.7-8.8-8.8-.4-1.1-.1-2.3.7-3.1l.9-.9Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
    expand: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M7.2 1.4h3.4v3.4M10.4 1.6 6.2 5.8M4.8 10.6H1.4V7.2M1.6 10.4l4.2-4.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    add: '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M9 3.2v11.6M3.2 9h11.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    mic: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="5.6" y="1.5" width="4.8" height="8.4" rx="2.4" stroke="currentColor" stroke-width="1.3"/><path d="M3.4 7.8a4.6 4.6 0 0 0 9.2 0M8 12.4v2.1M5.7 14.5h4.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
    up: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7 11.6V2.5M2.9 6.3 7 2.2l4.1 4.1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    stop: '<svg width="11" height="11" viewBox="0 0 11 11" fill="currentColor" aria-hidden="true"><rect x="0" y="0" width="11" height="11" rx="2"/></svg>',
    file: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M3 1.2h4.2L9.5 3.5v7.3H3V1.2Z" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/><path d="M7 1.4v2.3h2.3" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/></svg>',
    remove: '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M1.5 1.5 8.5 8.5M8.5 1.5 1.5 8.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>'
  };
  const $ = (id) => document.getElementById(id);
  const input = $('qc-input');
  const sendBtn = $('qc-send');
  const composer = $('qc-composer');
  const toast = $('qc-toast');
  const badge = $('qc-badge');
  input.placeholder = t.message;
  input.setAttribute('aria-label', t.message);
  document.title = 'Muse Quick Chat';
  const closeBtn = $('qc-close'), callBtn = $('qc-call'), expandBtn = $('qc-expand'), attachBtn = $('qc-attach'), micBtn = $('qc-mic');
  closeBtn.innerHTML = ICONS.close; closeBtn.title = t.close; closeBtn.setAttribute('aria-label', t.close);
  callBtn.innerHTML = ICONS.call; callBtn.title = t.call; callBtn.setAttribute('aria-label', t.call);
  expandBtn.innerHTML = ICONS.expand; expandBtn.title = t.expand; expandBtn.setAttribute('aria-label', t.expand);
  attachBtn.innerHTML = ICONS.add; attachBtn.title = t.attach; attachBtn.setAttribute('aria-label', t.attach);
  micBtn.innerHTML = ICONS.mic; micBtn.title = t.dictate; micBtn.setAttribute('aria-label', t.dictate);
  sendBtn.innerHTML = ICONS.up; sendBtn.title = t.send; sendBtn.setAttribute('aria-label', t.send);
  let sending = false;
  let lastText = '';
  let lastAttachments = [];
  let pendingAttachments = [];
  let attachSeq = 0;
  let toastTimer = null;
  let dictating = false;
  let dictationBase = '';
  let dictationPartial = '';
  const attachmentsEl = $('qc-attachments');
  const recordBtn = $('qc-record');
  const barsEl = $('qc-bars');
  for (let i = 0; i < 10; i++) {
    const bar = document.createElement('span');
    bar.className = 'qc-bar';
    barsEl.appendChild(bar);
  }
  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
  }
  let lastInset = -1;
  let insetRaf = 0;
  function syncInset() {
    if (insetRaf) return;
    insetRaf = requestAnimationFrame(() => {
      insetRaf = 0;
      try {
        const h = Math.ceil(composer.getBoundingClientRect().height) + 24;
        if (h === lastInset) return;
        lastInset = h;
        if (window.endoHatch && typeof window.endoHatch.setComposerInset === 'function') window.endoHatch.setComposerInset(h);
      } catch (e) {}
    });
  }
  let lastInputHeight = 32;
  function autoresize() {
    input.style.height = 'auto';
    const next = Math.min(200, Math.max(32, input.scrollHeight + 10));
    input.style.height = next + 'px';
    if (next !== lastInputHeight) {
      lastInputHeight = next;
      syncInset();
    }
  }
  function updateSend() {
    sendBtn.disabled = sending || (input.value.trim().length === 0 && pendingAttachments.length === 0);
    sendBtn.innerHTML = sending ? ICONS.stop : ICONS.up;
    sendBtn.title = sending ? t.stop : t.send;
    sendBtn.setAttribute('aria-label', sending ? t.stop : t.send);
  }
  function removeAttachment(id) {
    pendingAttachments = pendingAttachments.filter((a) => a.id !== id);
    renderAttachments();
    updateSend();
  }
  function renderAttachments() {
    attachmentsEl.textContent = '';
    if (pendingAttachments.length === 0) {
      attachmentsEl.classList.remove('show');
      syncInset();
      return;
    }
    attachmentsEl.classList.add('show');
    for (const att of pendingAttachments) {
      const isImg = att.category === 'image' && att.mimeType !== 'image/heic' && att.mimeType !== 'image/heif';
      let wrap;
      if (isImg) {
        wrap = document.createElement('div');
        wrap.className = 'qc-att-wrap';
        const img = document.createElement('img');
        img.className = 'qc-att-img';
        img.alt = att.filename;
        img.src = 'data:' + att.mimeType + ';base64,' + att.dataBase64;
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'qc-att-remove';
        rm.innerHTML = ICONS.remove;
        rm.title = t.removeAttachment;
        rm.setAttribute('aria-label', t.removeAttachment);
        rm.addEventListener('click', () => removeAttachment(att.id));
        wrap.appendChild(img);
        wrap.appendChild(rm);
      } else {
        wrap = document.createElement('div');
        wrap.className = 'qc-att-chip';
        const ic = document.createElement('span');
        ic.innerHTML = ICONS.file;
        ic.style.display = 'flex';
        ic.style.flex = '0 0 auto';
        const nm = document.createElement('span');
        nm.className = 'qc-att-name';
        nm.textContent = att.filename;
        nm.title = att.filename;
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'qc-att-remove';
        rm.innerHTML = ICONS.remove;
        rm.title = t.removeAttachment;
        rm.setAttribute('aria-label', t.removeAttachment);
        rm.addEventListener('click', () => removeAttachment(att.id));
        wrap.appendChild(ic);
        wrap.appendChild(nm);
        wrap.appendChild(rm);
      }
      attachmentsEl.appendChild(wrap);
    }
    syncInset();
  }
  async function pickAttachments() {
    if (!window.museHost || typeof window.museHost.quickChatPickAttachments !== 'function') {
      showToast(t.attach);
      return;
    }
    attachBtn.disabled = true;
    try {
      const existingBytes = pendingAttachments.reduce((n, a) => n + (a.size || 0), 0);
      const result = await window.museHost.quickChatPickAttachments({ count: pendingAttachments.length, bytes: existingBytes });
      if (result && Array.isArray(result.attachments)) {
        for (const a of result.attachments) {
          if (!a || typeof a.filename !== 'string' || typeof a.dataBase64 !== 'string') continue;
          pendingAttachments.push({
            id: ++attachSeq,
            filename: a.filename,
            mimeType: typeof a.mimeType === 'string' ? a.mimeType : 'application/octet-stream',
            category: typeof a.category === 'string' ? a.category : 'document',
            dataBase64: a.dataBase64,
            size: Number(a.size) || 0,
          });
        }
      }
      if (result && Array.isArray(result.errors) && result.errors.length) showToast(result.errors[0]);
      renderAttachments();
      updateSend();
      input.focus();
    } catch (e) {
      showToast(String((e && e.message) || e));
    } finally {
      attachBtn.disabled = false;
    }
  }
  function attachmentPayload(list) {
    return list.map((a) => ({ filename: a.filename, mimeType: a.mimeType, category: a.category, dataBase64: a.dataBase64 }));
  }
  function joinText(base, extra) {
    if (!base) return extra;
    if (!extra) return base;
    return base.replace(/\s+$/, '') + ' ' + extra;
  }
  function restoreDraft(text, atts) {
    if (!input.value && text) input.value = text;
    if (pendingAttachments.length === 0 && atts && atts.length) {
      pendingAttachments = atts.slice();
      renderAttachments();
    }
    autoresize();
    updateSend();
  }
  function doSend() {
    const text = input.value.trim();
    if (!text && pendingAttachments.length === 0) return;
    if (sending) {
      try {
        if (window.endoHatch && typeof window.endoHatch.stop === 'function') window.endoHatch.stop();
        else if (window.endoHatch && typeof window.endoHatch.cancelTurn === 'function') window.endoHatch.cancelTurn();
      } catch (e) {}
      return;
    }
    if (!window.endoHatch || typeof window.endoHatch.send !== 'function') {
      showToast(t.notSent);
      return;
    }
    sending = true;
    lastText = text;
    lastAttachments = pendingAttachments.slice();
    const payload = attachmentPayload(lastAttachments);
    pendingAttachments = [];
    renderAttachments();
    input.value = '';
    autoresize();
    updateSend();
    const sendId = Date.now();
    try {
      window.endoHatch.send(text, payload, sendId, null, {});
    } catch (e) {
      sending = false;
      restoreDraft(text, lastAttachments);
      showToast(t.notSent);
      return;
    }
    setTimeout(() => {
      if (sending) {
        sending = false;
        restoreDraft(lastText, lastAttachments);
        updateSend();
        showToast(t.notSent);
      }
    }, 15000);
  }
  window.__museQcAvatar = (payload) => {
    const img = root.querySelector('.qc-avatar img');
    const video = root.querySelector('.qc-avatar video');
    if (!img || !video) return;
    if (!window.__museQcAvatarDefault) window.__museQcAvatarDefault = img.src;
    const norm = typeof payload === 'string' ? { src: payload, videoSrc: '' } : (payload && typeof payload === 'object' ? payload : {});
    const src = typeof norm.src === 'string' ? norm.src : '';
    const videoSrc = typeof norm.videoSrc === 'string' ? norm.videoSrc : '';
    img.src = src || window.__museQcAvatarDefault;
    if (videoSrc) {
      if (window.__museQcAvatarVideoSrc !== videoSrc) {
        window.__museQcAvatarVideoSrc = videoSrc;
        video.src = videoSrc;
      }
      video.hidden = false;
      try { video.currentTime = 0; const p = video.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
    } else {
      window.__museQcAvatarVideoSrc = '';
      video.hidden = true;
      video.removeAttribute('src');
    }
  };
  window.__museQcSendResult = (ok, reason) => {
    if (!sending) return;
    sending = false;
    if (!ok) {
      showToast(t.notSent);
      restoreDraft(lastText, lastAttachments);
    } else {
      lastAttachments = [];
    }
    updateSend();
    input.focus();
  };
  window.__museQcStatus = (state) => {
    if (state === 'disconnected') {
      badge.style.display = 'block';
      badge.textContent = t.offline;
    } else if (state === 'connecting') {
      badge.style.display = 'block';
      badge.textContent = t.connecting;
    } else {
      badge.style.display = 'none';
    }
  };
  function setBars(level) {
    const env = [0.3, 0.7, 1.0, 0.8, 0.6, 0.4, 0.2];
    const lv = Math.max(0, Math.min(1, Number(level) || 0));
    const bars = barsEl.children;
    for (let i = 0; i < bars.length; i++) {
      const h = 1.5 + 12.5 * Math.min(1, lv * env[i % env.length] * 2.5);
      bars[i].style.height = h.toFixed(2) + 'px';
    }
  }
  function setDictating(active) {
    dictating = !!active;
    micBtn.classList.toggle('hide', dictating);
    recordBtn.classList.toggle('show', dictating);
    if (dictating) {
      micBtn.setAttribute('aria-hidden', 'true');
      recordBtn.title = t.stopDictation;
      recordBtn.setAttribute('aria-label', t.stopDictation);
    } else {
      micBtn.removeAttribute('aria-hidden');
      input.placeholder = t.message;
      dictationPartial = '';
      setBars(0);
    }
    syncInset();
  }
  function beginDictation() {
    if (dictating) return;
    dictationBase = input.value;
    dictationPartial = '';
    setDictating(true);
    setBars(0);
  }
  function onDictationEvent(evt) {
    if (!evt || typeof evt.phase !== 'string') return;
    switch (evt.phase) {
      case 'accepted':
      case 'preparing':
        beginDictation();
        setBars(0);
        break;
      case 'recording':
        beginDictation();
        setBars(evt.audioLevel);
        break;
      case 'partial':
        beginDictation();
        dictationPartial = String(evt.transcript || evt.text || '');
        input.placeholder = dictationPartial || t.message;
        break;
      case 'finishing':
        setBars(0);
        break;
      case 'final': {
        const transcript = String(evt.transcript || '').trim();
        const base = input.value;
        setDictating(false);
        if (transcript) input.value = joinText(base, transcript);
        autoresize();
        updateSend();
        input.focus();
        break;
      }
      case 'cancelled':
        setDictating(false);
        break;
      case 'error':
        setDictating(false);
        showToast(t.dictationError);
        break;
      default:
        break;
    }
  }
  window.__museQcDictation = (active) => {
    if (active) beginDictation();
    else setDictating(false);
  };
  if (window.museHost && typeof window.museHost.onQuickChatDictation === 'function') {
    try { window.museHost.onQuickChatDictation((evt) => onDictationEvent(evt)); } catch (e) {}
  }
  async function ingestBrowserFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => f && f.size > 0);
    if (!files.length) return;
    let totalBytes = pendingAttachments.reduce((n, a) => n + (a.size || 0), 0);
    for (const file of files) {
      if (pendingAttachments.length >= 10 || totalBytes + file.size > 8 * 1024 * 1024) {
        showToast(t.attachLimit);
        break;
      }
      const b64 = await new Promise((resolve) => {
        const rd = new FileReader();
        rd.onload = () => {
          const res = String(rd.result || '');
          const idx = res.indexOf(',');
          resolve(idx >= 0 ? res.slice(idx + 1) : '');
        };
        rd.onerror = () => resolve('');
        rd.readAsDataURL(file);
      });
      if (!b64) continue;
      const mime = file.type || 'application/octet-stream';
      const ext = mime.startsWith('image/') ? '.' + (mime.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') : '';
      const name = file.name || ('pasted-' + Date.now() + ext);
      pendingAttachments.push({
        id: ++attachSeq,
        filename: name,
        mimeType: mime,
        category: mime.startsWith('image/') ? 'image' : 'document',
        dataBase64: b64,
        size: file.size,
      });
      totalBytes += file.size;
    }
    renderAttachments();
    updateSend();
  }
  input.addEventListener('paste', (e) => {
    const items = e.clipboardData && e.clipboardData.files;
    if (items && items.length > 0) {
      e.preventDefault();
      ingestBrowserFiles(items);
    }
  });
  composer.addEventListener('dragover', (e) => {
    if (e.dataTransfer && e.dataTransfer.types && Array.from(e.dataTransfer.types).includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });
  composer.addEventListener('drop', (e) => {
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length > 0) {
      e.preventDefault();
      ingestBrowserFiles(files);
    }
  });
  sendBtn.addEventListener('click', doSend);
  input.addEventListener('input', () => {
    autoresize(); updateSend();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); doSend(); }
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      window.museHost && window.museHost.quickChatControl && window.museHost.quickChatControl('close');
    }
  });
  closeBtn.addEventListener('click', () => window.museHost && window.museHost.quickChatControl && window.museHost.quickChatControl('close'));
  expandBtn.addEventListener('click', () => window.museHost && window.museHost.quickChatControl && window.museHost.quickChatControl('expand'));
  callBtn.addEventListener('click', () => window.museHost && window.museHost.quickChatControl && window.museHost.quickChatControl('call'));
  attachBtn.addEventListener('click', () => { pickAttachments(); });
  micBtn.addEventListener('click', () => window.museHost && window.museHost.quickChatControl && window.museHost.quickChatControl('dictate'));
  recordBtn.addEventListener('click', () => window.museHost && window.museHost.quickChatControl && window.museHost.quickChatControl('dictate'));
  let dragArmed = false;
  let dragStarted = false;
  function endDrag() {
    if (!dragArmed && !dragStarted) return;
    dragArmed = false;
    if (dragStarted) {
      dragStarted = false;
      window.museHost && window.museHost.quickChatDrag && window.museHost.quickChatDrag('end');
    }
  }
  for (const el of [$('qc-drag'), $('qc-header'), $('qc-avatar')]) {
    if (!el) continue;
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest('button')) return;
      dragArmed = true;
      dragStarted = false;
    });
  }
  window.addEventListener('mousemove', (e) => {
    if (!dragArmed) return;
    if ((e.buttons & 1) === 0) { endDrag(); return; }
    if (!dragStarted) {
      dragStarted = true;
      window.museHost && window.museHost.quickChatDrag && window.museHost.quickChatDrag('start');
    }
    window.museHost && window.museHost.quickChatDrag && window.museHost.quickChatDrag('move');
  });
  window.addEventListener('mouseup', endDrag);
  window.addEventListener('blur', endDrag);
  window.addEventListener('resize', syncInset);
  if (window.ResizeObserver) new ResizeObserver(syncInset).observe(composer);
  autoresize(); updateSend();
  setTimeout(() => { input.focus(); syncInset(); }, 80);
  return true;
})()`;
module.exports = { SCRIPT };
