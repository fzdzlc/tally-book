'use strict';

var electron = require('electron');
var contextBridge = electron.contextBridge;
var ipcRenderer = electron.ipcRenderer;

contextBridge.exposeInMainWorld('tallyDesktop', {
  isDesktop: true,
  getAppInfo: function () {
    return ipcRenderer.invoke('desktop:get-info');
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
  minimizeToTray: function () {
    ipcRenderer.send('desktop:window-to-tray');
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
