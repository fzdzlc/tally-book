'use strict';

var common = require('./公共.js');
var senderAllowed = common.senderAllowed;
var requireSender = common.requireSender;

function register(options) {
  var ipcMain = options.ipcMain;
  var desktopShell = options.desktopShell;
  var startupService = options.startupService;
  var isAllowedSender = options.isAllowedSender;

  function requireMainWindow(event) {
    requireSender(event, isAllowedSender, '只允许桌面主窗口访问账本');
  }

  ipcMain.on('desktop:window-theme', function (event, theme) {
    if (!senderAllowed(event, isAllowedSender)) return;
    var normalized = desktopShell.normalizeWindowTheme(theme);
    if (!normalized) return;
    desktopShell.setWindowTheme(normalized);
  });

  ipcMain.handle('desktop:get-window-state', function (event) {
    if (!senderAllowed(event, isAllowedSender)) return { maximized: false, fullScreen: false };
    return desktopShell.getWindowState();
  });

  ipcMain.on('desktop:window-close', function (event) {
    if (!senderAllowed(event, isAllowedSender)) return;
    desktopShell.requestWindowClose();
  });

  ipcMain.on('desktop:window-to-tray', function (event, state) {
    if (!senderAllowed(event, isAllowedSender)) return;
    desktopShell.minimizeWindowToTray(state && typeof state === 'object' ? state : null);
  });

  ipcMain.on('desktop:set-release-memory', function (event, enabled) {
    if (!senderAllowed(event, isAllowedSender)) return;
    desktopShell.setReleaseMemory(enabled === true);
  });

  ipcMain.on('desktop:window-close-cancel', function (event) {
    if (!senderAllowed(event, isAllowedSender)) return;
    desktopShell.cancelWindowClose();
  });

  ipcMain.handle('desktop:get-startup-state', function (event) {
    requireMainWindow(event);
    return startupService.getState();
  });

  ipcMain.handle('desktop:set-startup-enabled', function (event, enabled) {
    requireMainWindow(event);
    if (typeof enabled !== 'boolean') {
      var error = new Error('开机启动参数无效');
      error.code = 'BAD_REQUEST';
      throw error;
    }
    return startupService.setEnabled(enabled);
  });
}

module.exports = {
  register: register
};
