'use strict';

var fs = require('node:fs');
var path = require('node:path');

function createDesktopShell(options) {
  options = options || {};
  var electron = options.electron || require('electron');
  var app = electron.app;
  var BrowserWindow = electron.BrowserWindow;
  var Menu = electron.Menu;
  var Tray = electron.Tray;
  var nativeImage = electron.nativeImage;
  var session = electron.session;
  var dialog = electron.dialog;
  var pagePath = options.pagePath;
  var iconPath = options.iconPath;
  var preloadPath = path.join(__dirname, '预加载.js');
  var titlebarHeight = Number(options.titlebarHeight) || 56;
  var isSmokeTest = !!options.isSmokeTest;
  var isCloseTest = !!options.isCloseTest;
  var isStartupLaunch = !!options.isStartupLaunch;
  var smokeDownloadDir = options.smokeDownloadDir || '';
  var onLoaded = typeof options.onLoaded === 'function' ? options.onLoaded : function () {};
  var mainWindow = null;
  var tray = null;
  var lastWindowTheme = null;
  var allowMainWindowCloseRequested = false;
  var closeRequestPending = false;
  var mainWindowRendererReady = false;
  var rendererRecoveryOpen = false;
  var smokeCloseRequested = false;
  var releaseDelayMs = Number(options.releaseDelayMs) > 0 ? Number(options.releaseDelayMs) : 5 * 60 * 1000;
  var releaseMemoryEnabled = false;
  var releaseTimer = null;
  var memoryReleased = false;
  var forceShowNextWindow = false;
  var hideContext = { draft: false, busy: false };

  function denyPermission(requestingWebContents, permission, callback) {
    callback(false);
  }

  function installSecurityPolicy() {
    var appSession = session.defaultSession;
    appSession.webRequest.onHeadersReceived(function (details, callback) {
      var headers = details.responseHeaders || {};
      if (details.url && details.url.indexOf('file:') === 0) {
        headers['Content-Security-Policy'] = [
          "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
          "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' http: https:; " +
          "object-src 'none'; base-uri 'none'; form-action 'none'"
        ];
      }
      callback({ responseHeaders: headers });
    });
    appSession.setPermissionRequestHandler(denyPermission);
    appSession.setPermissionCheckHandler(function () { return false; });
    appSession.on('will-download', function (event, item) {
      if (isSmokeTest) {
        fs.mkdirSync(smokeDownloadDir, { recursive: true });
        item.setSavePath(path.join(smokeDownloadDir, item.getFilename()));
        return;
      }
      item.setSaveDialogOptions({
        title: '保存小账本备份',
        defaultPath: path.join(app.getPath('documents'), item.getFilename())
      });
    });
  }

  function protectWindow(window) {
    var contents = window.webContents;
    contents.setWindowOpenHandler(function () {
      return { action: 'deny' };
    });
    contents.on('will-navigate', function (event, url) {
      if (url !== contents.getURL()) event.preventDefault();
    });
    contents.on('will-redirect', function (event, url) {
      if (url !== contents.getURL()) event.preventDefault();
    });
    contents.on('will-frame-navigate', function (event, details) {
      var target = details && details.url ? details.url : '';
      if (target && target !== contents.getURL()) event.preventDefault();
    });
    contents.on('will-attach-webview', function (event) {
      event.preventDefault();
    });
  }

  function normalizeWindowTheme(theme) {
    if (!theme || typeof theme.dark !== 'boolean') return null;
    var background = String(theme.background || '').trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(background)) return null;
    return { dark: theme.dark, background: background.toLowerCase() };
  }

  function applyWindowTheme(window, theme) {
    if (!window || window.isDestroyed()) return;
    var symbolColor = theme.dark ? '#f5f5f7' : '#1c1c1e';
    try {
      window.setBackgroundColor(theme.background);
      window.setTitleBarOverlay({
        color: 'rgba(0, 0, 0, 0)',
        symbolColor: symbolColor,
        height: titlebarHeight
      });
    } catch (error) {
      console.warn('窗口主题同步失败：' + (error && error.message ? error.message : error));
    }
  }

  function getWindowState() {
    return {
      maximized: !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()),
      fullScreen: !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen())
    };
  }

  function sendToRenderer(channel, payload) {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return false;
    mainWindow.webContents.send(channel, payload);
    return true;
  }

  function notifyWindowState() {
    sendToRenderer('desktop:window-state', getWindowState());
  }

  function showMainWindow() {
    if (!mainWindow || mainWindow.isDestroyed()) {
      // 页面已经被释放：重新创建一个并直接显示（开机自启的静默逻辑不再生效）
      forceShowNextWindow = true;
      createWindow();
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }

  function allowMainWindowClose() {
    allowMainWindowCloseRequested = true;
  }

  function createTray() {
    if (tray || (isSmokeTest && !isCloseTest)) return;
    var trayIcon = nativeImage.createFromPath(iconPath);
    if (trayIcon.isEmpty()) {
      console.warn('托盘图标加载失败：' + iconPath);
      return;
    }
    tray = new Tray(trayIcon.resize({ width: 16, height: 16 }));
    tray.setToolTip('小账本');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开小账本', click: showMainWindow },
      { type: 'separator' },
      {
        label: '退出小账本',
        click: function () {
          allowMainWindowCloseRequested = true;
          app.quit();
        }
      }
    ]));
    tray.on('click', showMainWindow);
    tray.on('double-click', showMainWindow);
  }

  function isMainWindowSender(event) {
    return !!(mainWindow && !mainWindow.isDestroyed() && event && event.sender === mainWindow.webContents);
  }

  function setWindowTheme(theme) {
    lastWindowTheme = theme;
    applyWindowTheme(mainWindow, theme);
  }

  function requestWindowClose() {
    closeRequestPending = false;
    if (isSmokeTest) {
      smokeCloseRequested = true;
      return;
    }
    allowMainWindowCloseRequested = true;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  }

  function minimizeWindowToTray(context) {
    closeRequestPending = false;
    hideContext = {
      draft: !!(context && context.draft),
      busy: !!(context && context.busy)
    };
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
  }

  function cancelMemoryRelease() {
    if (!releaseTimer) return;
    clearTimeout(releaseTimer);
    releaseTimer = null;
  }

  function releaseMemoryNow() {
    releaseTimer = null;
    var window = mainWindow;
    if (!releaseMemoryEnabled || !window || window.isDestroyed()) return;
    if (window.isVisible()) return;
    // 有没保存的输入或正在下载更新时不动它，避免把用户正在做的事丢掉
    if (hideContext.draft || hideContext.busy) return;
    memoryReleased = true;
    mainWindow = null;
    try {
      window.destroy();
    } catch (error) {
      memoryReleased = false;
      mainWindow = window;
      console.warn('释放页面内存失败：' + (error && error.message ? error.message : error));
    }
  }

  function scheduleMemoryRelease() {
    cancelMemoryRelease();
    if (!releaseMemoryEnabled) return;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    releaseTimer = setTimeout(releaseMemoryNow, releaseDelayMs);
    if (releaseTimer && typeof releaseTimer.unref === 'function') releaseTimer.unref();
  }

  function setReleaseMemory(enabled) {
    releaseMemoryEnabled = enabled === true;
    if (!releaseMemoryEnabled) {
      cancelMemoryRelease();
      return;
    }
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) scheduleMemoryRelease();
  }

  function cancelWindowClose() {
    closeRequestPending = false;
  }

  function createWindow() {
    if (!fs.existsSync(pagePath)) {
      var message = '未找到应用页面：' + pagePath + '\n请先运行 npm run build:ui。';
      if (isSmokeTest) {
        console.error('[smoke-fail] ' + message);
        app.exit(1);
      } else {
        dialog.showErrorBox('小账本无法启动', message);
        app.quit();
      }
      return null;
    }

    memoryReleased = false;
    mainWindow = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 360,
      minHeight: 640,
      show: false,
      backgroundColor: '#f2f2f7',
      autoHideMenuBar: true,
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: 'rgba(0, 0, 0, 0)',
        symbolColor: '#1c1c1e',
        height: titlebarHeight
      },
      roundedCorners: true,
      thickFrame: true,
      icon: iconPath,
      title: '小账本',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        navigateOnDragDrop: false,
        devTools: !app.isPackaged,
        preload: preloadPath
      }
    });

    mainWindow.removeMenu();
    protectWindow(mainWindow);
    mainWindowRendererReady = false;
    ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'].forEach(function (name) {
      mainWindow.on(name, function () {
        notifyWindowState();
      });
    });
    mainWindow.webContents.on('did-finish-load', function () {
      mainWindowRendererReady = true;
      notifyWindowState();
    });

    mainWindow.webContents.on('render-process-gone', function (event, details) {
      mainWindowRendererReady = false;
      closeRequestPending = false;
      if (isSmokeTest || rendererRecoveryOpen) return;
      rendererRecoveryOpen = true;
      var reason = details && details.reason ? details.reason : 'unknown';
      dialog.showMessageBox(mainWindow, {
        type: 'error',
        message: '小账本页面进程异常退出',
        detail: '原因：' + reason + '。账本保存在磁盘上，重新加载不会清空数据。',
        buttons: ['重新加载', '退出'],
        defaultId: 0,
        cancelId: 0
      }).then(function (result) {
        rendererRecoveryOpen = false;
        if (result.response === 0 && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.reload();
        } else {
          allowMainWindowCloseRequested = true;
          app.quit();
        }
      }).catch(function () {
        rendererRecoveryOpen = false;
      });
    });

    mainWindow.webContents.on('unresponsive', function () {
      if (isSmokeTest || rendererRecoveryOpen) return;
      rendererRecoveryOpen = true;
      dialog.showMessageBox(mainWindow, {
        type: 'warning',
        message: '小账本页面暂时没有响应',
        detail: '可以继续等待，或重新加载页面；已保存的数据不会丢失。',
        buttons: ['继续等待', '重新加载', '退出'],
        defaultId: 0,
        cancelId: 0
      }).then(function (result) {
        rendererRecoveryOpen = false;
        if (result.response === 1 && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.reload();
        } else if (result.response === 2) {
          allowMainWindowCloseRequested = true;
          app.quit();
        }
      }).catch(function () {
        rendererRecoveryOpen = false;
      });
    });

    mainWindow.once('ready-to-show', function () {
      if (!isSmokeTest && mainWindow && (forceShowNextWindow || !isStartupLaunch || !tray)) mainWindow.show();
      forceShowNextWindow = false;
      notifyWindowState();
    });
    mainWindow.on('close', function (event) {
      if (allowMainWindowCloseRequested || !mainWindowRendererReady) return;
      event.preventDefault();
      if (closeRequestPending) return;
      closeRequestPending = true;
      mainWindow.webContents.send('desktop:close-requested');
    });
    mainWindow.on('query-session-end', function () {
      allowMainWindowCloseRequested = true;
    });
    mainWindow.on('closed', function () {
      mainWindow = null;
    });
    mainWindow.on('hide', function () {
      scheduleMemoryRelease();
    });
    mainWindow.on('show', function () {
      cancelMemoryRelease();
    });
    mainWindow.on('focus', function () {
      cancelMemoryRelease();
    });
    createTray();

    mainWindow.loadFile(pagePath)
      .then(function () {
        if (mainWindow) onLoaded(mainWindow);
      })
      .catch(function (error) {
        console.error('[load-fail] ' + (error && error.stack ? error.stack : error));
        if (isSmokeTest) app.exit(1);
      });
    return mainWindow;
  }

  return {
    installSecurityPolicy: installSecurityPolicy,
    createWindow: createWindow,
    showMainWindow: showMainWindow,
    allowMainWindowClose: allowMainWindowClose,
    isMainWindowSender: isMainWindowSender,
    getWindow: function () { return mainWindow; },
    getTray: function () { return tray; },
    getWindowState: getWindowState,
    getLastWindowTheme: function () { return lastWindowTheme; },
    normalizeWindowTheme: normalizeWindowTheme,
    setWindowTheme: setWindowTheme,
    sendToRenderer: sendToRenderer,
    requestWindowClose: requestWindowClose,
    minimizeWindowToTray: minimizeWindowToTray,
    cancelWindowClose: cancelWindowClose,
    getSmokeCloseRequested: function () { return smokeCloseRequested; },
    setSmokeCloseRequested: function (value) { smokeCloseRequested = value === true; },
    setReleaseMemory: setReleaseMemory,
    releaseMemoryNow: releaseMemoryNow,
    isMemoryReleased: function () { return memoryReleased; },
    shouldKeepTrayAlive: function () { return memoryReleased && !!tray; },
    titlebarHeight: titlebarHeight
  };
}

module.exports = {
  createDesktopShell: createDesktopShell
};
