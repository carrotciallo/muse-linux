// Localized system tray icon and menu for Muse.
'use strict';
const path = require('path');
const { Tray, Menu, nativeImage } = require('electron');

const STRINGS = {
  zh_CN: { show: '显示 Muse', hide: '隐藏 Muse', quickChat: '快速聊天', voiceCall: '语音通话', showPill: '显示浮动按钮', keepAwake: '保持屏幕唤醒', cuaHeadless: 'CUA 无头沙箱模式', cuaPreview: '查看 CUA 无头画面', quit: '退出 Muse' },
  zh_TW: { show: '顯示 Muse', hide: '隱藏 Muse', quickChat: '快速聊天', voiceCall: '語音通話', showPill: '顯示浮動按鈕', keepAwake: '保持螢幕喚醒', cuaHeadless: 'CUA 無頭沙盒模式', cuaPreview: '查看 CUA 無頭畫面', quit: '結束 Muse' },
  ja_JP: { show: 'Muse を表示', hide: 'Muse を隠す', quickChat: 'クイックチャット', voiceCall: '音声通話', showPill: 'フローティングボタンを表示', keepAwake: 'スリープを防止', cuaHeadless: 'CUA ヘッドレスモード', cuaPreview: 'CUA ヘッドレス画面を表示', quit: 'Muse を終了' },
  ko_KR: { show: 'Muse 표시', hide: 'Muse 숨기기', quickChat: '빠른 채팅', voiceCall: '음성 통화', showPill: '플로팅 버튼 표시', keepAwake: '화면 켜짐 유지', cuaHeadless: 'CUA 헤드리스 샌드박스', cuaPreview: 'CUA 헤드리스 화면 보기', quit: 'Muse 종료' },
  en_US: { show: 'Show Muse', hide: 'Hide Muse', quickChat: 'Quick Chat', voiceCall: 'Voice Call', showPill: 'Show Floating Button', keepAwake: 'Keep Awake', cuaHeadless: 'CUA Headless Sandbox', cuaPreview: 'Preview CUA Headless', quit: 'Quit Muse' },
};

function stringsFor(locale) {
  const raw = String(locale || 'en_US');
  if (STRINGS[raw]) return STRINGS[raw];
  if (/^zh/i.test(raw)) return /tw|hk|mo/i.test(raw) ? STRINGS.zh_TW : STRINGS.zh_CN;
  if (/^ja/i.test(raw)) return STRINGS.ja_JP;
  if (/^ko/i.test(raw)) return STRINGS.ko_KR;
  return STRINGS.en_US;
}

class MuseTray {
  constructor({ getWin, getLocale, appBehavior, cuaSettings, onQuickChat, onVoiceCall, onToggleHeadless, onPreviewHeadless, onQuit }) {
    this.getWin = getWin;
    this.getLocale = getLocale;
    this.appBehavior = appBehavior;
    this.cuaSettings = cuaSettings || null;
    this.onQuickChat = onQuickChat || (() => {});
    this.onVoiceCall = onVoiceCall || (() => {});
    this.onToggleHeadless = onToggleHeadless || (() => {});
    this.onPreviewHeadless = onPreviewHeadless || (() => {});
    this.onQuit = onQuit || (() => {});
    this.tray = null;
  }

  ensure() {
    if (this.tray) return this.tray;
    const icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
    this.tray = new Tray(icon.resize({ width: 22, height: 22 }));
    this.tray.setToolTip('Muse');
    this.refreshMenu();
    this.tray.on('click', () => {
      const win = this.getWin();
      if (!win || win.isDestroyed()) return;
      if (win.isVisible() && win.isFocused()) win.hide();
      else { win.show(); win.focus(); }
    });
    return this.tray;
  }

  refreshMenu() {
    if (!this.tray) return;
    const t = stringsFor(this.getLocale ? this.getLocale() : 'en_US');
    const show = () => {
      const win = this.getWin();
      if (!win || win.isDestroyed()) return;
      win.show();
      win.focus();
    };
    const menu = Menu.buildFromTemplate([
      { label: t.show, click: show },
      { label: t.hide, click: () => { const w = this.getWin(); if (w && !w.isDestroyed()) w.hide(); } },
      { type: 'separator' },
      { label: t.quickChat, click: () => this.onQuickChat() },
      { label: t.voiceCall, click: () => this.onVoiceCall() },
      {
        label: t.showPill,
        type: 'checkbox',
        checked: this.appBehavior.snapshot().showFloatingButton === true,
        click: () => {
          this.appBehavior.setShowFloatingButton(!(this.appBehavior.snapshot().showFloatingButton === true));
          this.appBehavior.push();
          this.refreshMenu();
        },
      },
      { type: 'separator' },
      {
        label: t.keepAwake,
        type: 'checkbox',
        checked: this.appBehavior.snapshot().keepAwake === true,
        click: () => {
          this.appBehavior.setKeepAwake(!(this.appBehavior.snapshot().keepAwake === true));
          this.appBehavior.push();
          this.refreshMenu();
        },
      },
      {
        label: t.cuaHeadless,
        type: 'checkbox',
        checked: !!(this.cuaSettings && this.cuaSettings.backend === 'headless'),
        click: () => {
          const next = !(this.cuaSettings && this.cuaSettings.backend === 'headless');
          this.onToggleHeadless(next);
          this.refreshMenu();
        },
      },
      {
        label: t.cuaPreview,
        enabled: !!(this.cuaSettings && this.cuaSettings.backend === 'headless'),
        click: () => this.onPreviewHeadless(),
      },
      { type: 'separator' },
      { label: t.quit, click: () => this.onQuit() },
    ]);
    this.tray.setContextMenu(menu);
  }

  setToolTip(text) {
    const next = String(text || 'Muse');
    if (next === this.lastToolTip) return;
    this.lastToolTip = next;
    if (this.tray) this.tray.setToolTip(next);
  }

  destroy() {
    if (this.tray) {
      try { this.tray.destroy(); } catch (e) { /* ignore */ }
      this.tray = null;
    }
  }
}

module.exports = { MuseTray };
