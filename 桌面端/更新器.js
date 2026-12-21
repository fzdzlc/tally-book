'use strict';

var electron = require('electron');
var app = electron.app;
var ipcMain = electron.ipcMain;
var shell = electron.shell;
var autoUpdater = require('electron-updater').autoUpdater;

var RELEASES_URL = 'https://github.com/fzdzlc/tally-book/releases/latest';
var AUTO_CHECK_DELAY = 5000;
var CHECK_INTERVAL = 5 * 60 * 1000;
var MAX_RELEASE_NOTES = 8000;

var getWindow = null;
var prepareToClose = null;
var isAllowedSender = null;
var supported = false;
var checking = false;
var downloading = false;
var scheduled = false;
var dataInfo = {};
var state = {
  status: 'idle',
  currentVersion: app.getVersion(),
  version: '',
  releaseName: '',
  releaseNotes: '',
  releaseDate: '',
  percent: 0,
  transferred: 0,
  total: 0,
  message: '',
  source: ''
};

function cleanReleaseNotes(value) {
  var text = '';
  if (Array.isArray(value)) {
    text = value.map(function (item) {
      if (typeof item === 'string') return item;
      if (item && typeof item.note === 'string') return item.note;
      return '';
    }).filter(Boolean).join('\n\n');
  } else if (typeof value === 'string') {
    text = value;
  }

  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return text.length > MAX_RELEASE_NOTES ? text.slice(0, MAX_RELEASE_NOTES) + '…' : text;
}

function snapshot() {
  return Object.assign({}, state);
}

function emit(patch) {
  state = Object.assign({}, state, patch, { currentVersion: app.getVersion() });
  var window = typeof getWindow === 'function' ? getWindow() : null;
  if (window && !window.isDestroyed()) {
    window.webContents.send('desktop:update-state', snapshot());
  }
  return snapshot();
}

function friendlyError(error) {
  var message = String((error && error.message) || error || '');
  if (/net::|ENOTFOUND|ECONN|ETIMEDOUT|ERR_INTERNET|ERR_CONNECTION/i.test(message)) {
    return '无法连接更新服务器，请检查网络后重试。';
  }
  if (/404|not found|latest\.yml/i.test(message)) {
    return '没有找到可用的更新发布，请稍后重试。';
  }
  return '检查更新失败，请稍后重试。';
}

function setError(error, source) {
  checking = false;
  downloading = false;
  return emit({
    status: 'error',
    percent: 0,
    transferred: 0,
    total: 0,
    message: friendlyError(error),
    source: source || state.source
  });
}

function checkForUpdates(source) {
  source = source === 'manual' ? 'manual' : 'auto';
  if (!supported) {
    return snapshot();
  }
  if (checking || downloading || state.status === 'downloaded') {
    return snapshot();
  }
  checking = true;
  emit({
    status: 'checking',
    version: '',
    releaseName: '',
    releaseNotes: '',
    releaseDate: '',
    percent: 0,
    transferred: 0,
    total: 0,
    message: '正在检查新版本…',
    source: source
  });
  try {
    autoUpdater.checkForUpdates().catch(function (error) {
      setError(error, source);
    });
  } catch (error) {
    setError(error, source);
  }
  return snapshot();
}

function downloadUpdate() {
  if (!supported || downloading || state.status !== 'available') {
    return snapshot();
  }
  downloading = true;
  emit({
    status: 'downloading',
    percent: 0,
    transferred: 0,
    total: 0,
    message: '正在下载新版本…'
  });
  try {
    autoUpdater.downloadUpdate().catch(function (error) {
      setError(error, state.source);
    });
  } catch (error) {
    setError(error, state.source);
  }
  return snapshot();
}

function installUpdate() {
  if (!supported || state.status !== 'downloaded') {
    return snapshot();
  }
  emit({ message: '正在重启并安装更新…' });
  setTimeout(function () {
    if (typeof prepareToClose === 'function') prepareToClose();
    autoUpdater.quitAndInstall(true, true);
  }, 80);
  return snapshot();
}

function register(options) {
  options = options || {};
  getWindow = options.getWindow;
  prepareToClose = options.prepareToClose;
  isAllowedSender = typeof options.isAllowedSender === 'function' ? options.isAllowedSender : null;
  dataInfo = options.dataInfo || {};

  function guardSender(event) {
    if (isAllowedSender && event !== undefined && !isAllowedSender(event)) {
      var error = new Error('只允许桌面主窗口操作更新');
      error.code = 'FORBIDDEN';
      throw error;
    }
  }
  supported = process.platform === 'win32' && app.isPackaged && !options.smokeTest;

  ipcMain.handle('desktop:get-info', function (event) {
    guardSender(event);
    return {
      isDesktop: true,
      version: app.getVersion(),
      dataPath: app.getPath('userData'),
      dataMigrated: !!dataInfo.migrated,
      dataFallback: !!dataInfo.fallback,
      originalDataPath: dataInfo.fallbackPath || '',
      update: snapshot()
    };
  });
  ipcMain.handle('desktop:check-updates', function (event) {
    guardSender(event);
    return checkForUpdates('manual');
  });
  ipcMain.handle('desktop:download-update', function (event) {
    guardSender(event);
    return downloadUpdate();
  });
  ipcMain.handle('desktop:install-update', function (event) {
    guardSender(event);
    return installUpdate();
  });
  ipcMain.handle('desktop:open-release-page', function (event) {
    guardSender(event);
    return shell.openExternal(RELEASES_URL);
  });

  if (!supported) {
    state.status = 'unsupported';
    state.message = '当前版本未启用自动更新。';
    return;
  }

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.autoRunAppAfterInstall = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.disableWebInstaller = true;

  autoUpdater.on('checking-for-update', function () {
    checking = true;
    emit({ status: 'checking', message: '正在检查新版本…' });
  });
  autoUpdater.on('update-available', function (info) {
    checking = false;
    emit({
      status: 'available',
      version: info && info.version ? String(info.version) : '',
      releaseName: info && info.releaseName ? String(info.releaseName) : '',
      releaseNotes: cleanReleaseNotes(info && info.releaseNotes),
      releaseDate: info && info.releaseDate ? String(info.releaseDate) : '',
      percent: 0,
      transferred: 0,
      total: 0,
      message: '发现新版本，下载前由你确认。'
    });
  });
  autoUpdater.on('update-not-available', function () {
    checking = false;
    emit({
      status: 'not-available',
      version: '',
      releaseName: '',
      releaseNotes: '',
      releaseDate: '',
      percent: 0,
      transferred: 0,
      total: 0,
      message: '当前已是最新版本。'
    });
  });
  autoUpdater.on('download-progress', function (progress) {
    downloading = true;
    emit({
      status: 'downloading',
      percent: Math.max(0, Math.min(100, Number(progress && progress.percent) || 0)),
      transferred: Number(progress && progress.transferred) || 0,
      total: Number(progress && progress.total) || 0,
      message: '正在下载新版本…'
    });
  });
  autoUpdater.on('update-downloaded', function (info) {
    checking = false;
    downloading = false;
    emit({
      status: 'downloaded',
      version: info && info.version ? String(info.version) : state.version,
      releaseName: info && info.releaseName ? String(info.releaseName) : state.releaseName,
      releaseNotes: info && info.releaseNotes ? cleanReleaseNotes(info.releaseNotes) : state.releaseNotes,
      releaseDate: info && info.releaseDate ? String(info.releaseDate) : state.releaseDate,
      percent: 100,
      message: '新版本已下载，重启后完成安装。'
    });
  });
  autoUpdater.on('error', function (error) {
    setError(error, state.source);
  });

  if (!scheduled) {
    scheduled = true;
    setTimeout(function () { checkForUpdates('auto'); }, AUTO_CHECK_DELAY);
    setInterval(function () { checkForUpdates('auto'); }, CHECK_INTERVAL);
  }
}

module.exports = {
  register: register,
  getState: snapshot,
  checkForUpdates: checkForUpdates,
  downloadUpdate: downloadUpdate,
  installUpdate: installUpdate
};
