'use strict';

var assert = require('assert');
var EventEmitter = require('events');
var updaterModule = require('../桌面端/更新器.js');
var updateInterface = require('../桌面端/桌面接口/更新接口.js');

var unregisteredState = updaterModule.getState();
assert.ok(unregisteredState);
assert.strictEqual(unregisteredState.status, 'idle');
assert.strictEqual(unregisteredState.currentVersion, '');
assert.deepStrictEqual(updaterModule.checkForUpdates('manual'), unregisteredState);
assert.deepStrictEqual(updaterModule.downloadUpdate(), unregisteredState);
assert.deepStrictEqual(updaterModule.installUpdate(), unregisteredState);

var fakeApp = {
  isPackaged: true,
  getVersion: function () { return '1.1.1'; },
  getPath: function () { return 'C:\\Users\\test\\AppData\\Roaming\\小账本'; }
};
var handlers = Object.create(null);
var fakeIpcMain = {
  handle: function (channel, handler) { handlers[channel] = handler; }
};
var fakeShell = {
  openedUrl: '',
  openExternal: function (url) {
    this.openedUrl = url;
    return Promise.resolve();
  }
};
var fakeAutoUpdater = new EventEmitter();
var checked = 0;
var downloaded = 0;
var installed = false;
var preparedToClose = false;
var intervalMs = 0;
var timeouts = [];
var intervals = [];
var observedStates = [];
var nextTimerId = 0;

fakeAutoUpdater.checkForUpdates = function () {
  checked++;
  return Promise.resolve(null);
};
fakeAutoUpdater.downloadUpdate = function () {
  downloaded++;
  return Promise.resolve([]);
};
fakeAutoUpdater.quitAndInstall = function (silent, forceRun) {
  installed = true;
  assert.strictEqual(silent, true);
  assert.strictEqual(forceRun, true);
};

var updater = updaterModule.createUpdater({
  app: fakeApp,
  autoUpdater: fakeAutoUpdater,
  platform: 'win32',
  smokeTest: false,
  setTimeout: function (callback, delay) {
    var timer = { id: ++nextTimerId, callback: callback, delay: delay, cleared: false };
    timeouts.push(timer);
    return timer.id;
  },
  clearTimeout: function (id) {
    timeouts.forEach(function (timer) { if (timer.id === id) timer.cleared = true; });
  },
  setInterval: function (callback, delay) {
    var timer = { id: ++nextTimerId, callback: callback, delay: delay, cleared: false };
    intervals.push(timer);
    intervalMs = delay;
    return timer.id;
  },
  clearInterval: function (id) {
    intervals.forEach(function (timer) { if (timer.id === id) timer.cleared = true; });
  },
  notify: function (state) {
    observedStates.push(state);
  },
  prepareToClose: function () {
    preparedToClose = true;
  }
});
assert.strictEqual(updater.getState().status, 'idle');
assert.strictEqual(updater.getState().currentVersion, '1.1.1');

updateInterface.register({
  ipcMain: fakeIpcMain,
  app: fakeApp,
  shell: fakeShell,
  updater: updater,
  dataInfo: { migrated: true },
  isAllowedSender: function (event) { return event.sender === 'main'; },
  releasesUrl: updaterModule.RELEASES_URL
});
updater.start();

assert.strictEqual(fakeAutoUpdater.autoDownload, false);
assert.strictEqual(fakeAutoUpdater.autoInstallOnAppQuit, false);
assert.strictEqual(fakeAutoUpdater.disableWebInstaller, true);
assert.strictEqual(intervalMs, 5 * 60 * 1000);
assert.ok(handlers['desktop:get-info']);
var info = handlers['desktop:get-info']({ sender: 'main' });
assert.strictEqual(info.version, '1.1.1');
assert.strictEqual(info.dataMigrated, true);

updater.checkForUpdates('manual');
assert.strictEqual(checked, 1);
assert.strictEqual(updater.getState().status, 'checking');
assert.throws(function () {
  handlers['desktop:check-updates']({ sender: 'other' });
}, function (error) { return error.code === 'FORBIDDEN'; });

fakeAutoUpdater.emit('update-available', {
  version: '1.1.2',
  releaseName: '小账本 1.1.2',
  releaseNotes: '<p>修复更新流程</p><p>保留本地账本</p>'
});
var available = updater.getState();
assert.strictEqual(available.status, 'available');
assert.strictEqual(available.version, '1.1.2');
assert.strictEqual(available.releaseNotes, '修复更新流程\n保留本地账本');

updater.downloadUpdate();
assert.strictEqual(downloaded, 1);
assert.strictEqual(updater.getState().status, 'downloading');

fakeAutoUpdater.emit('download-progress', {
  percent: 42.5,
  transferred: 512,
  total: 1024
});
assert.strictEqual(updater.getState().percent, 42.5);

fakeAutoUpdater.emit('update-downloaded', {
  version: '1.1.2',
  releaseNotes: '下载完成'
});
assert.strictEqual(updater.getState().status, 'downloaded');

updater.installUpdate();
var installTimer = timeouts[timeouts.length - 1];
assert.strictEqual(installTimer.delay, 80);
installTimer.callback();
assert.strictEqual(preparedToClose, true);
assert.strictEqual(installed, true);

fakeAutoUpdater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'));
assert.strictEqual(updater.getState().status, 'error');
assert.strictEqual(updater.getState().message, '无法连接更新服务器，请检查网络后重试。');

fakeAutoUpdater.emit('update-not-available');
assert.strictEqual(updater.getState().status, 'not-available');

handlers['desktop:open-release-page']({ sender: 'main' });
assert.strictEqual(fakeShell.openedUrl, updaterModule.RELEASES_URL);
assert.ok(observedStates.length >= 5);

updater.dispose();
assert.strictEqual(timeouts[0].cleared, true);
assert.strictEqual(intervals[0].cleared, true);
assert.strictEqual(fakeAutoUpdater.listenerCount('update-available'), 0);

var unsupported = updaterModule.createUpdater({
  app: { isPackaged: true, getVersion: function () { return '1.0.0'; } },
  autoUpdater: new EventEmitter(),
  platform: 'linux'
});
assert.strictEqual(unsupported.getState().status, 'unsupported');

var deniedUpdateHandlers = Object.create(null);
updateInterface.register({
  ipcMain: {
    handle: function (channel, handler) { deniedUpdateHandlers[channel] = handler; }
  },
  app: fakeApp,
  shell: fakeShell,
  updater: updater
});
assert.throws(function () {
  deniedUpdateHandlers['desktop:get-info']({ sender: 'main' });
}, function (error) { return error.code === 'FORBIDDEN'; });

var legacyAutoUpdater = new EventEmitter();
var injectedInterface = null;
var legacyIntervals = [];
var legacyTimerId = 0;
var legacy = updaterModule.register({
  electron: {
    app: fakeApp,
    ipcMain: fakeIpcMain,
    shell: fakeShell
  },
  autoUpdater: legacyAutoUpdater,
  registerIpc: function (options) {
    injectedInterface = options;
  },
  platform: 'win32',
  smokeTest: false,
  setTimeout: function () { return ++legacyTimerId; },
  clearTimeout: function () {},
  setInterval: function (callback, delay) {
    var timer = { id: ++legacyTimerId, delay: delay };
    legacyIntervals.push(timer);
    return timer.id;
  },
  clearInterval: function () {}
});
assert.ok(injectedInterface);
assert.strictEqual(injectedInterface.updater, legacy);
assert.strictEqual(injectedInterface.releasesUrl, updaterModule.RELEASES_URL);
assert.strictEqual(legacy.getState().status, 'idle');
assert.strictEqual(legacyIntervals[0].delay, 5 * 60 * 1000);
legacy.dispose();

console.log('✓ 更新器状态：检查、发现、下载、进度、完成、错误与不自动下载');
