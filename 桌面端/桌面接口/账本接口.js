'use strict';

var common = require('./公共.js');
var requireSender = common.requireSender;
var errorEnvelope = common.errorEnvelope;

function register(options) {
  var ipcMain = options.ipcMain;
  var bookStore = options.bookStore;
  var isAllowedSender = options.isAllowedSender;

  function requireMainWindow(event) {
    requireSender(event, isAllowedSender, '只允许桌面主窗口访问账本');
  }

  ipcMain.handle('desktop:book-read', function (event) {
    try {
      requireMainWindow(event);
      return Object.assign({ ok: true }, bookStore.read());
    } catch (error) {
      return errorEnvelope(error);
    }
  });

  ipcMain.handle('desktop:book-initialize', function (event, book) {
    try {
      requireMainWindow(event);
      return Object.assign({ ok: true }, bookStore.initialize(book));
    } catch (error) {
      return errorEnvelope(error);
    }
  });

  ipcMain.handle('desktop:book-apply', function (event, payload) {
    try {
      requireMainWindow(event);
      var result = bookStore.applyPatch(payload && payload.patch ? payload.patch : payload);
      // 保存结果已经随本次 invoke 一起返回，主窗口不需要再收一遍整本广播；
      // 只有手机端发起的改动才需要广播（见手机共用服务）。
      return Object.assign({ ok: true }, result);
    } catch (error) {
      return errorEnvelope(error);
    }
  });

  ipcMain.handle('desktop:book-clear', function (event, payload) {
    try {
      requireMainWindow(event);
      var result = bookStore.clear(payload && payload.expectedRevision);
      return Object.assign({ ok: true }, result);
    } catch (error) {
      return errorEnvelope(error);
    }
  });
}

module.exports = {
  register: register
};
