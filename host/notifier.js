// Desktop notifications (FreeDesktop / Electron Notification) for background
// unread updates and approval alerts.
'use strict';
const path = require('path');
const { Notification, nativeImage } = require('electron');

const STRINGS = {
  zh_CN: { title: 'Muse', unreadOne: '你有一条新消息', unreadMany: '你有 {n} 条未读消息', approvalTitle: 'Muse 请求确认' },
  zh_TW: { title: 'Muse', unreadOne: '你有一則新訊息', unreadMany: '你有 {n} 則未讀訊息', approvalTitle: 'Muse 請求確認' },
  ja_JP: { title: 'Muse', unreadOne: '新しいメッセージがあります', unreadMany: '{n} 件の未読メッセージがあります', approvalTitle: 'Muse からの確認' },
  ko_KR: { title: 'Muse', unreadOne: '새 메시지가 있습니다', unreadMany: '읽지 않은 메시지 {n}개', approvalTitle: 'Muse 확인 요청' },
  en_US: { title: 'Muse', unreadOne: 'You have a new message', unreadMany: 'You have {n} unread messages', approvalTitle: 'Muse needs approval' },
};

function stringsFor(locale) {
  const raw = String(locale || 'en_US');
  if (STRINGS[raw]) return STRINGS[raw];
  if (/^zh/i.test(raw)) return /tw|hk|mo/i.test(raw) ? STRINGS.zh_TW : STRINGS.zh_CN;
  if (/^ja/i.test(raw)) return STRINGS.ja_JP;
  if (/^ko/i.test(raw)) return STRINGS.ko_KR;
  return STRINGS.en_US;
}

class MuseNotifier {
  constructor({ getWin, getQuickChat, getLocale, appBehavior }) {
    this.getWin = getWin;
    this.getQuickChat = getQuickChat;
    this.getLocale = getLocale;
    this.appBehavior = appBehavior;
    this.lastUnread = 0;
    this.lastSentAt = 0;
    this.icon = null;
  }

  canNotify() {
    if (!Notification.isSupported()) return false;
    if (this.appBehavior && this.appBehavior.snapshot().notificationPermission !== 'granted') return false;
    return true;
  }

  isUserLooking() {
    const win = this.getWin();
    if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) return true;
    const qc = this.getQuickChat && this.getQuickChat();
    if (qc && qc.visible() && qc.focused()) return true;
    return false;
  }

  show({ title, body, force = false, onClick = null }) {
    if (!this.canNotify()) return false;
    if (!force && this.isUserLooking()) return false;
    try {
      if (!this.icon) this.icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
      const n = new Notification({ title: title || 'Muse', body: String(body || ''), icon: this.icon });
      n.on('click', () => {
        if (onClick) { onClick(); return; }
        const win = this.getWin();
        if (win && !win.isDestroyed()) { win.show(); win.focus(); }
      });
      n.show();
      return true;
    } catch (e) {
      console.log('[notifier] show failed: ' + e.message);
      return false;
    }
  }

  onUnreadCount(count) {
    const n = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
    const prev = this.lastUnread;
    this.lastUnread = n;
    if (n > prev && n > 0 && Date.now() - this.lastSentAt > 4000) {
      const t = stringsFor(this.getLocale ? this.getLocale() : 'en_US');
      const body = n === 1 ? t.unreadOne : t.unreadMany.replace('{n}', String(n));
      if (this.show({ title: t.title, body })) this.lastSentAt = Date.now();
    }
  }

  onApprovalAlert(detail) {
    const t = stringsFor(this.getLocale ? this.getLocale() : 'en_US');
    this.show({ title: t.approvalTitle, body: String(detail || ''), force: false });
  }
}

module.exports = { MuseNotifier };
