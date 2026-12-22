'use strict';

var common = require('./公共.js');
var requireSender = common.requireSender;
var errorEnvelope = common.errorEnvelope;

function register(options) {
  var ipcMain = options.ipcMain;
  var shareService = options.shareService;
  var isAllowedSender = options.isAllowedSender;

  function requireMainWindow(event) {
    requireSender(event, isAllowedSender, '只允许桌面主窗口访问账本');
  }

  ipcMain.handle('desktop:share-state', function (event) {
    try {
      requireMainWindow(event);
      return { ok: true, state: shareService.getState() };
    } catch (error) {
      return errorEnvelope(error);
    }
  });

  ipcMain.handle('desktop:share-enable', async function (event) {
    try {
      requireMainWindow(event);
      return { ok: true, state: await shareService.enable() };
    } catch (error) {
      return Object.assign(errorEnvelope(error), { state: shareService.getState() });
    }
  });

  ipcMain.handle('desktop:share-disable', async function (event) {
    try {
      requireMainWindow(event);
      return { ok: true, state: await shareService.disable() };
    } catch (error) {
      return Object.assign(errorEnvelope(error), { state: shareService.getState() });
    }
  });

  ipcMain.handle('desktop:share-refresh-code', function (event) {
    try {
      requireMainWindow(event);
      var code = shareService.refreshPairingCode();
      return {
        ok: true,
        code: code.code,
        expiresAt: code.expiresAt,
        state: shareService.getState()
      };
    } catch (error) {
      return Object.assign(errorEnvelope(error), { state: shareService.getState() });
    }
  });

  ipcMain.handle('desktop:share-unpair-all', async function (event) {
    try {
      requireMainWindow(event);
      return { ok: true, state: await shareService.unpairAll() };
    } catch (error) {
      return Object.assign(errorEnvelope(error), { state: shareService.getState() });
    }
  });
}

module.exports = {
  register: register
};
