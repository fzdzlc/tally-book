'use strict';

var assert = require('assert');
var windowInterface = require('../桌面端/桌面接口/窗口接口.js');
var bookInterface = require('../桌面端/桌面接口/账本接口.js');
var shareInterface = require('../桌面端/桌面接口/共用接口.js');

function createFakeIpc() {
  var handlers = Object.create(null);
  var listeners = Object.create(null);
  return {
    handlers: handlers,
    listeners: listeners,
    handle: function (channel, handler) { handlers[channel] = handler; },
    on: function (channel, handler) { listeners[channel] = handler; }
  };
}

var mainEvent = { sender: 'main' };
var otherEvent = { sender: 'other' };
var ipc = createFakeIpc();
var theme = null;
var closeAction = '';
var startupEnabled = false;
var desktopShell = {
  normalizeWindowTheme: function (value) {
    return value && value.dark === true ? value : null;
  },
  setWindowTheme: function (value) { theme = value; },
  getWindowState: function () { return { maximized: true, fullScreen: false }; },
  requestWindowClose: function () { closeAction = 'close'; },
  minimizeWindowToTray: function () { closeAction = 'tray'; },
  cancelWindowClose: function () { closeAction = 'cancel'; }
};
var startupService = {
  getState: function () { return { supported: true, enabled: startupEnabled }; },
  setEnabled: function (value) {
    startupEnabled = value;
    return { supported: true, enabled: startupEnabled };
  }
};
windowInterface.register({
  ipcMain: ipc,
  desktopShell: desktopShell,
  startupService: startupService,
  isAllowedSender: function (event) { return event === mainEvent; }
});

ipc.listeners['desktop:window-theme'](mainEvent, { dark: true, background: '#000000' });
assert.deepStrictEqual(theme, { dark: true, background: '#000000' });
ipc.listeners['desktop:window-theme'](otherEvent, { dark: true, background: '#111111' });
assert.deepStrictEqual(theme, { dark: true, background: '#000000' });
assert.deepStrictEqual(ipc.handlers['desktop:get-window-state'](mainEvent), {
  maximized: true,
  fullScreen: false
});
assert.deepStrictEqual(ipc.handlers['desktop:get-window-state'](otherEvent), {
  maximized: false,
  fullScreen: false
});
ipc.listeners['desktop:window-close'](mainEvent);
assert.strictEqual(closeAction, 'close');
ipc.listeners['desktop:window-to-tray'](mainEvent);
assert.strictEqual(closeAction, 'tray');
ipc.listeners['desktop:window-close-cancel'](mainEvent);
assert.strictEqual(closeAction, 'cancel');
assert.strictEqual(ipc.handlers['desktop:get-startup-state'](mainEvent).supported, true);
assert.strictEqual(ipc.handlers['desktop:set-startup-enabled'](mainEvent, true).enabled, true);
assert.throws(function () {
  ipc.handlers['desktop:set-startup-enabled'](mainEvent, 'yes');
}, function (error) { return error.code === 'BAD_REQUEST'; });

var bookIpc = createFakeIpc();
var bookStore = {
  read: function () { return { exists: true, revision: 1, book: { entries: [] } }; },
  initialize: function () { return { exists: true, revision: 1, book: {} }; },
  applyPatch: function () {
    return { changed: true, revision: 2, book: { entries: ['entry'] } };
  },
  clear: function () { return { changed: false, revision: 2, book: { entries: [] } }; }
};
bookInterface.register({
  ipcMain: bookIpc,
  bookStore: bookStore,
  isAllowedSender: function (event) { return event === mainEvent; }
});
assert.strictEqual(bookIpc.handlers['desktop:book-read'](mainEvent).revision, 1);
assert.strictEqual(bookIpc.handlers['desktop:book-read'](otherEvent).code, 'FORBIDDEN');
var applied = bookIpc.handlers['desktop:book-apply'](mainEvent, { patch: {} });
assert.strictEqual(applied.revision, 2);
assert.deepStrictEqual(applied.book, { entries: ['entry'] });
assert.strictEqual(bookIpc.handlers['desktop:book-clear'](mainEvent, { expectedRevision: 2 }).revision, 2);

// 迁移备份/写盘失败是环境问题，必须带着可重试标记和原始数据回到页面，不能变成「账本损坏」。
var migrationIpc = createFakeIpc();
bookInterface.register({
  ipcMain: migrationIpc,
  bookStore: {
    read: function () {
      var error = new Error('旧账本迁移备份写入失败：EISDIR；原始 v4 账本文件未被覆盖，可以稍后重试');
      error.code = 'MIGRATION_BACKUP_FAILED';
      error.retryable = true;
      error.raw = '{"version":1,"book":{"v":4}}';
      throw error;
    },
    initialize: function () { return {}; },
    applyPatch: function () { return {}; },
    clear: function () { return {}; }
  },
  isAllowedSender: function (event) { return event === mainEvent; }
});
var migrationRead = migrationIpc.handlers['desktop:book-read'](mainEvent);
assert.strictEqual(migrationRead.ok, false);
assert.strictEqual(migrationRead.code, 'MIGRATION_BACKUP_FAILED');
assert.strictEqual(migrationRead.retryable, true, '迁移失败必须标记为可重试');
assert.strictEqual(migrationRead.raw, '{"version":1,"book":{"v":4}}', '迁移失败也要能把原始数据导出');

var shareIpc = createFakeIpc();
var shareState = { enabled: false, running: false };
var shareService = {
  getState: function () { return Object.assign({}, shareState); },
  enable: async function () { shareState = { enabled: true, running: true }; return shareService.getState(); },
  disable: async function () { shareState = { enabled: false, running: false }; return shareService.getState(); },
  refreshPairingCode: function () {
    return { code: '123456', expiresAt: 999 };
  },
  unpairAll: async function () { return shareService.getState(); }
};
shareInterface.register({
  ipcMain: shareIpc,
  shareService: shareService,
  isAllowedSender: function (event) { return event === mainEvent; }
});
assert.strictEqual(shareIpc.handlers['desktop:share-state'](mainEvent).ok, true);
assert.strictEqual(shareIpc.handlers['desktop:share-refresh-code'](mainEvent).code, '123456');
assert.strictEqual(shareIpc.handlers['desktop:share-state'](otherEvent).code, 'FORBIDDEN');

var deniedIpc = createFakeIpc();
var deniedTheme = null;
windowInterface.register({
  ipcMain: deniedIpc,
  desktopShell: {
    normalizeWindowTheme: function (value) { return value; },
    setWindowTheme: function (value) { deniedTheme = value; },
    getWindowState: function () { return { maximized: false, fullScreen: false }; },
    requestWindowClose: function () {},
    minimizeWindowToTray: function () {},
    cancelWindowClose: function () {}
  },
  startupService: startupService
});
deniedIpc.listeners['desktop:window-theme'](mainEvent, { dark: true });
assert.strictEqual(deniedTheme, null);
assert.deepStrictEqual(deniedIpc.handlers['desktop:get-window-state'](mainEvent), {
  maximized: false,
  fullScreen: false
});
assert.throws(function () {
  deniedIpc.handlers['desktop:get-startup-state'](mainEvent);
}, function (error) { return error.code === 'FORBIDDEN'; });

var deniedBookIpc = createFakeIpc();
bookInterface.register({ ipcMain: deniedBookIpc, bookStore: bookStore });
assert.strictEqual(deniedBookIpc.handlers['desktop:book-read'](mainEvent).code, 'FORBIDDEN');

var deniedShareIpc = createFakeIpc();
shareInterface.register({ ipcMain: deniedShareIpc, shareService: shareService });
assert.strictEqual(deniedShareIpc.handlers['desktop:share-state'](mainEvent).code, 'FORBIDDEN');

Promise.all([
  shareIpc.handlers['desktop:share-enable'](mainEvent),
  shareIpc.handlers['desktop:share-disable'](mainEvent)
]).then(function () {
  console.log('✓ 桌面接口：窗口、账本与共用通道保持发送方校验和原响应格式');
}).catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
