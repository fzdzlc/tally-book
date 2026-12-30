'use strict';

var electron = require('electron');
var contextBridge = electron.contextBridge;
var ipcRenderer = electron.ipcRenderer;

contextBridge.exposeInMainWorld('tallyDesktop', {
  isDesktop: true,
  getAppInfo: function () {
    return ipcRenderer.invoke('desktop:get-info');
  },
  getBook: function () {
    return ipcRenderer.invoke('desktop:book-read');
  },
  initializeBook: function (book) {
    return ipcRenderer.invoke('desktop:book-initialize', book);
  },
  applyBookPatch: function (patch) {
    return ipcRenderer.invoke('desktop:book-apply', { patch: patch });
  },
  clearBook: function (expectedRevision) {
    return ipcRenderer.invoke('desktop:book-clear', { expectedRevision: expectedRevision });
  },
  getShareState: function () {
    return ipcRenderer.invoke('desktop:share-state');
  },
  enableShare: function () {
    return ipcRenderer.invoke('desktop:share-enable');
  },
  disableShare: function () {
    return ipcRenderer.invoke('desktop:share-disable');
  },
  refreshPairingCode: function () {
    return ipcRenderer.invoke('desktop:share-refresh-code');
  },
  unpairAll: function () {
    return ipcRenderer.invoke('desktop:share-unpair-all');
  },
  onBookChanged: function (callback) {
    if (typeof callback !== 'function') return function () {};
    var listener = function (event, state) {
      callback(state);
    };
    ipcRenderer.on('desktop:book-changed', listener);
    return function () {
      ipcRenderer.removeListener('desktop:book-changed', listener);
    };
  },
  checkForUpdates: function () {
    return ipcRenderer.invoke('desktop:check-updates');
  },
  downloadUpdate: function () {
    return ipcRenderer.invoke('desktop:download-update');
  },
  installUpdate: function () {
    return ipcRenderer.invoke('desktop:install-update');
  },
  openReleasePage: function () {
    return ipcRenderer.invoke('desktop:open-release-page');
  },
  setWindowTheme: function (theme) {
    if (!theme || typeof theme !== 'object') return;
    ipcRenderer.send('desktop:window-theme', {
      dark: !!theme.dark,
      background: String(theme.background || '')
    });
  },
  getWindowState: function () {
    return ipcRenderer.invoke('desktop:get-window-state');
  },
  closeWindow: function () {
    ipcRenderer.send('desktop:window-close');
  },
  minimizeToTray: function (state) {
    ipcRenderer.send('desktop:window-to-tray', state && typeof state === 'object' ? state : null);
  },
  setReleaseMemory: function (enabled) {
    ipcRenderer.send('desktop:set-release-memory', enabled === true);
  },
  getStartupState: function () {
    return ipcRenderer.invoke('desktop:get-startup-state');
  },
  setStartupEnabled: function (enabled) {
    return ipcRenderer.invoke('desktop:set-startup-enabled', enabled === true);
  },
  cancelCloseWindow: function () {
    ipcRenderer.send('desktop:window-close-cancel');
  },
  onCloseRequested: function (callback) {
    if (typeof callback !== 'function') return function () {};
    var listener = function () {
      callback();
    };
    ipcRenderer.on('desktop:close-requested', listener);
    return function () {
      ipcRenderer.removeListener('desktop:close-requested', listener);
    };
  },
  onWindowState: function (callback) {
    if (typeof callback !== 'function') return function () {};
    var listener = function (event, state) {
      callback(state);
    };
    ipcRenderer.on('desktop:window-state', listener);
    return function () {
      ipcRenderer.removeListener('desktop:window-state', listener);
    };
  },
  onUpdateState: function (callback) {
    if (typeof callback !== 'function') return function () {};
    var listener = function (event, state) {
      callback(state);
    };
    ipcRenderer.on('desktop:update-state', listener);
    return function () {
      ipcRenderer.removeListener('desktop:update-state', listener);
    };
  }
});
