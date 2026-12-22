'use strict';

var common = require('./公共.js');
var requireSender = common.requireSender;
var errorEnvelope = common.errorEnvelope;

function register(options) {
  var ipcMain = options.ipcMain;
  var bookStore = options.bookStore;
  var isAllowedSender = options.isAllowedSender;
  var broadcastBookChanged = options.broadcastBookChanged || function () {};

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
      if (result.changed) broadcastBookChanged(result.revision, result.book);
      return Object.assign({ ok: true }, result);
    } catch (error) {
      return errorEnvelope(error);
    }
  });

  ipcMain.handle('desktop:book-clear', function (event, payload) {
    try {
      requireMainWindow(event);
      var result = bookStore.clear(payload && payload.expectedRevision);
      if (result.changed) broadcastBookChanged(result.revision, result.book);
      return Object.assign({ ok: true }, result);
    } catch (error) {
      return errorEnvelope(error);
    }
  });
}

module.exports = {
  register: register
};
