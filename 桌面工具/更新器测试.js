'use strict';

var assert = require('assert');
var EventEmitter = require('events');
var Module = require('module');
var path = require('path');

var fakeApp = {
  isPackaged: true,
  getVersion: function () { return '1.1.1'; },
  getPath: function () { return 'C:\\Users\\test\\AppData\\Roaming\\小账本'; }
};
var handlers = Object.create(null);
var fakeIpcMain = {
  handle: function (channel, handler) { handlers[channel] = handler; }
};
var fakeAutoUpdater = new EventEmitter();
var checked = 0;
var downloaded = 0;
var installed = false;
var preparedToClose = false;
var intervalMs = 0;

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

var realLoad = Module._load;
var realSetTimeout = global.setTimeout;
var realSetInterval = global.setInterval;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: fakeApp,
      ipcMain: fakeIpcMain,
      shell: { openExternal: function () { return Promise.resolve(); } }
    };
  }
  if (request === 'electron-updater') {
    return { autoUpdater: fakeAutoUpdater };
  }
  return realLoad.apply(this, arguments);
};
global.setTimeout = function () { return 1; };
global.setInterval = function (callback, delay) {
  intervalMs = delay;
  return 2;
};

var updaterPath = path.join(__dirname, '..', '桌面端', '更新器.js');
delete require.cache[updaterPath];
var updater = require(updaterPath);

updater.register({
  getWindow: function () { return null; },
  prepareToClose: function () { preparedToClose = true; },
  smokeTest: false
});

global.setTimeout = realSetTimeout;
global.setInterval = realSetInterval;
Module._load = realLoad;

assert.strictEqual(fakeAutoUpdater.autoDownload, false);
assert.strictEqual(fakeAutoUpdater.autoInstallOnAppQuit, false);
assert.strictEqual(fakeAutoUpdater.disableWebInstaller, true);
assert.strictEqual(intervalMs, 5 * 60 * 1000);
assert.ok(handlers['desktop:get-info']);
assert.strictEqual(handlers['desktop:get-info']().version, '1.1.1');

updater.checkForUpdates('manual');
assert.strictEqual(checked, 1);
assert.strictEqual(updater.getState().status, 'checking');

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

global.setTimeout = function (callback) { callback(); return 1; };
updater.installUpdate();
global.setTimeout = realSetTimeout;
assert.strictEqual(preparedToClose, true);
assert.strictEqual(installed, true);

fakeAutoUpdater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'));
assert.strictEqual(updater.getState().status, 'error');
assert.strictEqual(updater.getState().message, '无法连接更新服务器，请检查网络后重试。');

fakeAutoUpdater.emit('update-not-available');
assert.strictEqual(updater.getState().status, 'not-available');

console.log('✓ 更新器状态：检查、发现、下载、进度、完成、错误与不自动下载');
