'use strict';

var STARTUP_ARG = '--startup';
var STARTUP_NAME = '小账本';

function createStartupService(options) {
  options = options || {};
  var electronApp = options.app;
  var platform = options.platform || process.platform;
  var isPackaged = options.isPackaged === true;
  var execPath = options.execPath || process.execPath;

  function isSupported() {
    return platform === 'win32' && isPackaged && !!electronApp &&
      typeof electronApp.getLoginItemSettings === 'function' &&
      typeof electronApp.setLoginItemSettings === 'function';
  }

  function readState() {
    if (!isSupported()) return { supported: false, enabled: false, blocked: false };
    var settings = electronApp.getLoginItemSettings({
      path: execPath,
      args: [STARTUP_ARG]
    }) || {};
    var registered = settings.openAtLogin === true;
    var launchable = settings.executableWillLaunchAtLogin === true;
    return {
      supported: true,
      enabled: registered && launchable,
      blocked: registered && !launchable
    };
  }

  function setEnabled(enabled) {
    if (!isSupported()) {
      var unsupported = new Error('仅安装版支持开机自启');
      unsupported.code = 'UNSUPPORTED';
      throw unsupported;
    }
    var next = enabled === true;
    electronApp.setLoginItemSettings({
      openAtLogin: next,
      path: execPath,
      args: [STARTUP_ARG],
      enabled: next,
      name: STARTUP_NAME
    });
    var nextState = readState();
    if (nextState.enabled !== next) {
      var failed = new Error(next ? 'Windows 未能启用小账本开机启动' : 'Windows 未能关闭小账本开机启动');
      failed.code = nextState.blocked ? 'BLOCKED' : 'STATE_MISMATCH';
      throw failed;
    }
    return nextState;
  }

  return {
    getState: readState,
    setEnabled: setEnabled
  };
}

module.exports = {
  STARTUP_ARG: STARTUP_ARG,
  createStartupService: createStartupService
};
