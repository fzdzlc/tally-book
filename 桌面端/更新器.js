'use strict';

var RELEASES_URL = 'https://github.com/fzdzlc/tally-book/releases/latest';
var AUTO_CHECK_DELAY = 5000;
var CHECK_INTERVAL = 5 * 60 * 1000;
var MAX_RELEASE_NOTES = 8000;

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

function createInitialState(currentVersion, supported) {
  return {
    status: supported ? 'idle' : 'unsupported',
    currentVersion: String(currentVersion || ''),
    version: '',
    releaseName: '',
    releaseNotes: '',
    releaseDate: '',
    percent: 0,
    transferred: 0,
    total: 0,
    message: supported ? '' : '当前版本未启用自动更新。',
    source: ''
  };
}

function createUpdater(options) {
  options = options || {};
  var electron = options.electron || (options.app ? null : require('electron'));
  var app = options.app || electron.app;
  var autoUpdater = options.autoUpdater || require('electron-updater').autoUpdater;
  var platform = options.platform || process.platform;
  var setTimeoutFn = options.setTimeout || setTimeout;
  var clearTimeoutFn = options.clearTimeout || clearTimeout;
  var setIntervalFn = options.setInterval || setInterval;
  var clearIntervalFn = options.clearInterval || clearInterval;
  var notify = typeof options.notify === 'function' ? options.notify : function () {};
  var prepareToClose = typeof options.prepareToClose === 'function' ? options.prepareToClose : null;
  var supported = platform === 'win32' && app.isPackaged && !options.smokeTest;
  var checking = false;
  var downloading = false;
  var started = false;
  var disposed = false;
  var initialTimer = null;
  var intervalTimer = null;
  var state = createInitialState(app.getVersion(), supported);

  function snapshot() {
    return Object.assign({}, state);
  }

  function emit(patch) {
    state = Object.assign({}, state, patch, { currentVersion: app.getVersion() });
    var current = snapshot();
    notify(current);
    return current;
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
    if (!supported) return snapshot();
    if (checking || downloading || state.status === 'downloaded') return snapshot();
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
      Promise.resolve(autoUpdater.checkForUpdates()).catch(function (error) {
        setError(error, source);
      });
    } catch (error) {
      setError(error, source);
    }
    return snapshot();
  }

  function downloadUpdate() {
    if (!supported || downloading || state.status !== 'available') return snapshot();
    downloading = true;
    emit({
      status: 'downloading',
      percent: 0,
      transferred: 0,
      total: 0,
      message: '正在下载新版本…'
    });
    try {
      Promise.resolve(autoUpdater.downloadUpdate()).catch(function (error) {
        setError(error, state.source);
      });
    } catch (error) {
      setError(error, state.source);
    }
    return snapshot();
  }

  function installUpdate() {
    if (!supported || state.status !== 'downloaded') return snapshot();
    emit({ message: '正在重启并安装更新…' });
    setTimeoutFn(function () {
      if (prepareToClose) prepareToClose();
      autoUpdater.quitAndInstall(true, true);
    }, 80);
    return snapshot();
  }

  var listeners = {
    'checking-for-update': function () {
      checking = true;
      emit({ status: 'checking', message: '正在检查新版本…' });
    },
    'update-available': function (info) {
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
    },
    'update-not-available': function () {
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
    },
    'download-progress': function (progress) {
      downloading = true;
      emit({
        status: 'downloading',
        percent: Math.max(0, Math.min(100, Number(progress && progress.percent) || 0)),
        transferred: Number(progress && progress.transferred) || 0,
        total: Number(progress && progress.total) || 0,
        message: '正在下载新版本…'
      });
    },
    'update-downloaded': function (info) {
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
    },
    'error': function (error) {
      setError(error, state.source);
    }
  };

  function start() {
    if (started || disposed || !supported) return snapshot();
    started = true;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.autoRunAppAfterInstall = true;
    autoUpdater.allowPrerelease = false;
    autoUpdater.disableWebInstaller = true;
    Object.keys(listeners).forEach(function (name) {
      autoUpdater.on(name, listeners[name]);
    });
    initialTimer = setTimeoutFn(function () { checkForUpdates('auto'); }, AUTO_CHECK_DELAY);
    intervalTimer = setIntervalFn(function () { checkForUpdates('auto'); }, CHECK_INTERVAL);
    return snapshot();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    started = false;
    if (initialTimer !== null) clearTimeoutFn(initialTimer);
    if (intervalTimer !== null) clearIntervalFn(intervalTimer);
    initialTimer = null;
    intervalTimer = null;
    if (typeof autoUpdater.removeListener === 'function') {
      Object.keys(listeners).forEach(function (name) {
        autoUpdater.removeListener(name, listeners[name]);
      });
    }
  }

  return {
    start: start,
    dispose: dispose,
    getState: snapshot,
    checkForUpdates: checkForUpdates,
    downloadUpdate: downloadUpdate,
    installUpdate: installUpdate
  };
}

var legacyUpdater = null;
var legacyInitialState = createInitialState('', true);

function register(options) {
  options = options || {};
  var electron = options.electron || require('electron');
  if (legacyUpdater) legacyUpdater.dispose();
  legacyUpdater = createUpdater({
    electron: electron,
    app: options.app,
    autoUpdater: options.autoUpdater || require('electron-updater').autoUpdater,
    prepareToClose: options.prepareToClose,
    smokeTest: options.smokeTest,
    platform: options.platform,
    setTimeout: options.setTimeout,
    clearTimeout: options.clearTimeout,
    setInterval: options.setInterval,
    clearInterval: options.clearInterval,
    notify: function (state) {
      var window = typeof options.getWindow === 'function' ? options.getWindow() : null;
      if (window && !window.isDestroyed()) {
        window.webContents.send('desktop:update-state', state);
      }
    }
  });
  if (typeof options.registerIpc === 'function') {
    options.registerIpc({
      ipcMain: electron.ipcMain,
      app: electron.app,
      shell: electron.shell,
      updater: legacyUpdater,
      dataInfo: options.dataInfo,
      isAllowedSender: options.isAllowedSender,
      releasesUrl: RELEASES_URL
    });
  }
  legacyUpdater.start();
  return legacyUpdater;
}

function legacySnapshot() {
  return legacyUpdater ? legacyUpdater.getState() : Object.assign({}, legacyInitialState);
}

module.exports = {
  RELEASES_URL: RELEASES_URL,
  cleanReleaseNotes: cleanReleaseNotes,
  createInitialState: createInitialState,
  createUpdater: createUpdater,
  register: register,
  getState: legacySnapshot,
  checkForUpdates: function (source) {
    return legacyUpdater ? legacyUpdater.checkForUpdates(source) : legacySnapshot();
  },
  downloadUpdate: function () {
    return legacyUpdater ? legacyUpdater.downloadUpdate() : legacySnapshot();
  },
  installUpdate: function () {
    return legacyUpdater ? legacyUpdater.installUpdate() : legacySnapshot();
  }
};
