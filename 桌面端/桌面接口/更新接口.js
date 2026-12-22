'use strict';

var common = require('./公共.js');
var requireSender = common.requireSender;

function register(options) {
  var ipcMain = options.ipcMain;
  var app = options.app;
  var shell = options.shell;
  var updater = options.updater;
  var dataInfo = options.dataInfo || {};
  var isAllowedSender = options.isAllowedSender;
  var releasesUrl = options.releasesUrl;

  function guardSender(event) {
    requireSender(event, isAllowedSender, '只允许桌面主窗口操作更新');
  }

  ipcMain.handle('desktop:get-info', function (event) {
    guardSender(event);
    return {
      isDesktop: true,
      version: app.getVersion(),
      dataPath: app.getPath('userData'),
      dataMigrated: !!dataInfo.migrated,
      dataFallback: !!dataInfo.fallback,
      originalDataPath: dataInfo.fallbackPath || '',
      update: updater.getState()
    };
  });
  ipcMain.handle('desktop:check-updates', function (event) {
    guardSender(event);
    return updater.checkForUpdates('manual');
  });
  ipcMain.handle('desktop:download-update', function (event) {
    guardSender(event);
    return updater.downloadUpdate();
  });
  ipcMain.handle('desktop:install-update', function (event) {
    guardSender(event);
    return updater.installUpdate();
  });
  ipcMain.handle('desktop:open-release-page', function (event) {
    guardSender(event);
    return shell.openExternal(releasesUrl);
  });
}

module.exports = {
  register: register
};
