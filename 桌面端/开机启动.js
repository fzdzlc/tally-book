'use strict';

var childProcess = require('node:child_process');
var path = require('node:path');

var STARTUP_ARG = '--startup';
var STARTUP_NAME = '小账本';
var STARTUP_APPROVAL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
var STARTUP_APPROVAL_ENABLED = '020000000000000000000000';

function parseStartupApprovalOutput(output) {
  var buffer = Buffer.isBuffer(output) ? output : Buffer.from(String(output || ''), 'utf8');
  var text = buffer.toString('latin1') + '\n' + buffer.toString('utf16le');
  var match = /REG_BINARY\s+([0-9a-f]+)/i.exec(text);
  if (!match) return 'missing';
  return match[1].slice(0, 2) === '03' ? 'disabled' : 'enabled';
}

function createWindowsApprovalStore() {
  var regPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');

  function run(args) {
    return childProcess.spawnSync(regPath, args, {
      windowsHide: true,
      timeout: 5000
    });
  }

  function failure(message, result) {
    var error = new Error(message);
    error.code = 'BLOCKED';
    if (result && result.error) error.cause = result.error;
    return error;
  }

  return {
    read: function () {
      var result = run(['query', STARTUP_APPROVAL_KEY, '/v', STARTUP_NAME]);
      if (result.error) return 'unknown';
      if (result.status !== 0) return 'missing';
      return parseStartupApprovalOutput(result.stdout);
    },
    enable: function () {
      var result = run([
        'add',
        STARTUP_APPROVAL_KEY,
        '/v', STARTUP_NAME,
        '/t', 'REG_BINARY',
        '/d', STARTUP_APPROVAL_ENABLED,
        '/f'
      ]);
      if (result.error || result.status !== 0) {
        throw failure('Windows 未能启用小账本开机启动', result);
      }
    },
    clear: function () {
      var result = run(['delete', STARTUP_APPROVAL_KEY, '/v', STARTUP_NAME, '/f']);
      if (result.error || result.status !== 0) {
        throw failure('Windows 未能清理小账本开机启动标记', result);
      }
    }
  };
}

function normalizeExecutablePath(value) {
  return String(value || '').trim().replace(/^"(.*)"$/, '$1').toLowerCase();
}

function createStartupService(options) {
  options = options || {};
  var electronApp = options.app;
  var platform = options.platform || process.platform;
  var isPackaged = options.isPackaged === true;
  var execPath = options.execPath || process.execPath;
  var approvalStore = options.approvalStore || createWindowsApprovalStore();

  function isSupported() {
    return platform === 'win32' && isPackaged && !!electronApp &&
      typeof electronApp.getLoginItemSettings === 'function' &&
      typeof electronApp.setLoginItemSettings === 'function';
  }

  function readApproval() {
    try {
      return approvalStore.read();
    } catch (error) {
      return 'unknown';
    }
  }

  function hasStartupItem(launchItems) {
    var expectedPath = normalizeExecutablePath(execPath);
    return Array.isArray(launchItems) && launchItems.some(function (item) {
      return !!item && item.name === STARTUP_NAME &&
        normalizeExecutablePath(item.path) === expectedPath;
    });
  }

  function readState() {
    if (!isSupported()) return { supported: false, enabled: false, blocked: false };
    var settings = electronApp.getLoginItemSettings({
      path: execPath,
      args: [STARTUP_ARG]
    }) || {};
    var registered = settings.openAtLogin === true || hasStartupItem(settings.launchItems);
    var launchable = settings.executableWillLaunchAtLogin === true;
    var approval = registered ? readApproval() : 'missing';
    var enabled = false;
    var blocked = false;
    if (registered) {
      if (approval === 'disabled') {
        blocked = true;
      } else if (approval === 'unknown') {
        enabled = launchable;
        blocked = !enabled;
      } else {
        enabled = true;
      }
    }
    return {
      supported: true,
      enabled: enabled,
      blocked: blocked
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
    if (next) {
      if (readApproval() !== 'enabled') {
        try {
          approvalStore.enable();
        } catch (error) {
          var blocked = new Error('Windows 未能启用小账本开机启动');
          blocked.code = 'BLOCKED';
          throw blocked;
        }
      }
    } else {
      try {
        approvalStore.clear();
      } catch (error) {
      }
    }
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
  createStartupService: createStartupService,
  parseStartupApprovalOutput: parseStartupApprovalOutput
};
