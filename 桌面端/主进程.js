'use strict';

var app = require('electron').app;
var BrowserWindow = require('electron').BrowserWindow;
var ipcMain = require('electron').ipcMain;
var Menu = require('electron').Menu;
var Tray = require('electron').Tray;
var nativeImage = require('electron').nativeImage;
var session = require('electron').session;
var dialog = require('electron').dialog;
var path = require('node:path');
var fs = require('node:fs');
var updater = require('./更新器.js');
var dataDirectory = require('./数据目录.js');
var bookStoreModule = require('./账本存储.js');
var shareServiceModule = require('./手机共用服务.js');
var startupModule = require('./开机启动.js');

var APP_ID = 'com.fzdzlc.tallybook';
var appRoot = path.resolve(__dirname, '..');
var pagePath = path.join(__dirname, '页面', '小账本.html');
var iconPath = path.join(__dirname, '图标.png');
var isCloseTest = !app.isPackaged && process.argv.indexOf('--close-test') !== -1;
var isSmokeTest = !app.isPackaged && (process.argv.indexOf('--smoke-test') !== -1 || isCloseTest);
var isStartupLaunch = process.argv.indexOf(startupModule.STARTUP_ARG) !== -1;
var smokeUserData = '';
var smokeDownloadDir = '';
var mainWindow = null;
var dataInfo = null;
var lastWindowTheme = null;
var WINDOW_TITLEBAR_HEIGHT = 56;
var allowMainWindowClose = false;
var closeRequestPending = false;
var mainWindowRendererReady = false;
var rendererRecoveryOpen = false;
var smokeCloseRequested = false;
var tray = null;
var bookStore = null;
var shareService = null;
var startupService = startupModule.createStartupService({
  app: app,
  platform: process.platform,
  isPackaged: app.isPackaged,
  execPath: process.execPath
});

process.argv.forEach(function (arg) {
  if (arg.indexOf('--smoke-user-data=') === 0) smokeUserData = arg.slice('--smoke-user-data='.length);
});

if (isSmokeTest) {
  app.disableHardwareAcceleration();
  dataInfo = dataDirectory.resolveUserDataPath({
    appData: app.getPath('appData'),
    execPath: process.execPath,
    isPackaged: app.isPackaged,
    isSmokeTest: true,
    smokePath: smokeUserData
  });
  if (smokeUserData) app.setPath('userData', dataInfo.path);
  smokeDownloadDir = path.join(app.getPath('userData'), 'downloads');
} else {
  dataInfo = dataDirectory.resolveUserDataPath({
    appData: app.getPath('appData'),
    execPath: process.execPath,
    isPackaged: app.isPackaged,
    isSmokeTest: false,
    smokePath: ''
  });
  app.setPath('userData', dataInfo.path);
}

function initializeBookServices() {
  var dataPath = app.getPath('userData');
  bookStore = bookStoreModule.createBookStore({
    filePath: path.join(dataPath, '账本.json')
  });
  shareService = shareServiceModule.createShareService({
    store: bookStore,
    settingsPath: path.join(dataPath, '手机共用设置.json'),
    appVersion: app.getVersion()
  });
  shareService.setBookChangedHandler(function (result) {
    broadcastBookChanged(result && result.revision, result && result.book);
  });
}

function broadcastBookChanged(revision, book) {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send('desktop:book-changed', {
    revision: Number(revision) || 0,
    book: book || null
  });
}

initializeBookServices();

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
      height: WINDOW_TITLEBAR_HEIGHT
    });
  } catch (error) {
    console.warn('窗口主题同步失败：' + (error && error.message ? error.message : error));
  }
}

function getWindowState(window) {
  return {
    maximized: !!(window && !window.isDestroyed() && window.isMaximized()),
    fullScreen: !!(window && !window.isDestroyed() && window.isFullScreen())
  };
}

function notifyWindowState(window) {
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return;
  window.webContents.send('desktop:window-state', getWindowState(window));
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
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
        allowMainWindowClose = true;
        app.quit();
      }
    }
  ]));
  tray.on('click', showMainWindow);
  tray.on('double-click', showMainWindow);
}

function isMainWindowSender(event) {
  return !!(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents);
}

ipcMain.on('desktop:window-theme', function (event, theme) {
  if (!isMainWindowSender(event)) return;
  var normalized = normalizeWindowTheme(theme);
  if (!normalized) return;
  lastWindowTheme = normalized;
  applyWindowTheme(mainWindow, normalized);
});

ipcMain.handle('desktop:get-window-state', function (event) {
  if (!isMainWindowSender(event)) return { maximized: false, fullScreen: false };
  return getWindowState(mainWindow);
});

ipcMain.on('desktop:window-close', function (event) {
  if (!isMainWindowSender(event)) return;
  closeRequestPending = false;
  if (isSmokeTest) {
    smokeCloseRequested = true;
    return;
  }
  allowMainWindowClose = true;
  mainWindow.close();
});

ipcMain.on('desktop:window-to-tray', function (event) {
  if (!isMainWindowSender(event)) return;
  closeRequestPending = false;
  mainWindow.hide();
});

ipcMain.on('desktop:window-close-cancel', function (event) {
  if (!isMainWindowSender(event)) return;
  closeRequestPending = false;
});

ipcMain.handle('desktop:get-startup-state', function (event) {
  requireMainWindow(event);
  return startupService.getState();
});

ipcMain.handle('desktop:set-startup-enabled', function (event, enabled) {
  requireMainWindow(event);
  if (typeof enabled !== 'boolean') {
    var error = new Error('开机启动参数无效');
    error.code = 'BAD_REQUEST';
    throw error;
  }
  return startupService.setEnabled(enabled);
});

function requireMainWindow(event) {
  if (!isMainWindowSender(event)) {
    var error = new Error('只允许桌面主窗口访问账本');
    error.code = 'FORBIDDEN';
    throw error;
  }
}

function errorEnvelope(error) {
  var payload = {
    ok: false,
    code: error && error.code ? error.code : 'INTERNAL',
    message: error && error.message ? error.message : '账本操作失败'
  };
  if (error && error.raw !== undefined) payload.raw = error.raw;
  if (error && error.revision !== undefined) payload.revision = error.revision;
  if (error && error.book !== undefined) payload.book = error.book;
  if (error && error.deletedEntries !== undefined) payload.deletedEntries = error.deletedEntries;
  if (error && error.deletedPlans !== undefined) payload.deletedPlans = error.deletedPlans;
  return payload;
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

function waitForLoad(contents) {
  return new Promise(function (resolve, reject) {
    function cleanup() {
      contents.removeListener('did-finish-load', onFinish);
      contents.removeListener('did-fail-load', onFail);
    }
    function onFinish() {
      cleanup();
      resolve();
    }
    function onFail(event, code, description) {
      cleanup();
      reject(new Error('页面加载失败：' + code + ' ' + description));
    }
    contents.once('did-finish-load', onFinish);
    contents.once('did-fail-load', onFail);
  });
}

function readBookSnapshot() {
  try {
    return bookStore.read();
  } catch (error) {
    return {
      exists: false,
      revision: 0,
      book: null,
      error: {
        code: error && error.code ? error.code : 'INTERNAL',
        message: error && error.message ? error.message : '账本读取失败'
      }
    };
  }
}

async function waitForBookSnapshot(check, timeoutMs, label) {
  var deadline = Date.now() + timeoutMs;
  var snapshot = null;
  while (Date.now() < deadline) {
    snapshot = readBookSnapshot();
    if (check(snapshot)) return snapshot;
    await new Promise(function (resolve) { setTimeout(resolve, 50); });
  }
  throw new Error(label + '超时：' + JSON.stringify(snapshot && snapshot.book ? {
    revision: snapshot.revision,
    entries: snapshot.book.entries.length,
    plans: snapshot.book.plans.length
  } : snapshot));
}

function localToday() {
  var date = new Date();
  function pad(value) { return value < 10 ? '0' + value : String(value); }
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
}

async function runSmokeTest(window) {
  var contents = window.webContents;

  try {
    var firstPass = await contents.executeJavaScript([
      '(async function () {',
      '  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }',
      '  for (var i = 0; i < 60 && !document.querySelector("#catPicker .cat-pick"); i++) await wait(50);',
      '  var category = document.querySelector("#catPicker .cat-pick");',
      '  if (!category) throw new Error("分类按钮未加载");',
      '  category.click();',
      '  var amount = document.querySelector("#entryAmount");',
      '  amount.value = "12+8-3";',
      '  amount.dispatchEvent(new Event("input", { bubbles: true }));',
      '  document.querySelector("#entryForm").requestSubmit();',
      '  for (var entryTry = 0; entryTry < 120 && !document.querySelector("#recordList [data-id]"); entryTry++) await wait(50);',
      '  document.querySelector("#navPlans").click();',
      '  var planInput = document.querySelector("#planInput");',
      '  planInput.value = "Windows 桌面冒烟测试";',
      '  document.querySelector("#planForm").requestSubmit();',
      '  for (var planTry = 0; planTry < 120 && !document.querySelector("#pendingPlanList .plan-text"); planTry++) await wait(50);',
      '  var overlay = navigator.windowControlsOverlay;',
      '  var overlayRect = overlay && overlay.getTitlebarAreaRect ? overlay.getTitlebarAreaRect() : null;',
      '  window.TallyTheme.set("dark");',
      '  await wait(120);',
      '  var darkApplied = document.documentElement.classList.contains("is-dark");',
      '  var darkBackground = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();',
      '  window.TallyTheme.set("light");',
      '  await wait(120);',
      '  var lightApplied = !document.documentElement.classList.contains("is-dark");',
      '  var scrollBefore = window.scrollY;',
      '  window.scrollBy(0, 120);',
      '  var rootScrolls = window.scrollY > scrollBefore;',
      '  window.scrollTo(0, scrollBefore);',
      '  return {',
      '    title: document.title,',
      '    plansViewVisible: !document.querySelector("#plansView").hidden,',
      '    planText: document.querySelector("#pendingPlanList .plan-text").textContent,',
      '    desktopBridge: !!(window.tallyDesktop && window.tallyDesktop.isDesktop),',
      '    storeNote: document.querySelector("#storeNote").textContent,',
      '    dataNote: document.querySelector("#dataNote").textContent,',
      '    desktopClass: document.documentElement.classList.contains("is-desktop"),',
      '    windowControlsOverlayVisible: !!(overlay && overlay.visible),',
      '    titlebarRect: overlayRect ? {',
      '      x: overlayRect.x, y: overlayRect.y, width: overlayRect.width, height: overlayRect.height',
      '    } : null,',
      '    topbarActionsRight: document.querySelector(".topbar-actions").getBoundingClientRect().right,',
      '    windowRadius: getComputedStyle(document.documentElement).getPropertyValue("--window-radius").trim(),',
      '    rootScrollbarHidden: getComputedStyle(document.documentElement).scrollbarWidth === "none",',
      '    rootScrollable: document.documentElement.scrollHeight > document.documentElement.clientHeight,',
      '    rootScrolls: rootScrolls,',
      '    darkApplied: darkApplied,',
      '    darkBackground: darkBackground,',
      '    lightApplied: lightApplied,',
      '    updateButtonVisible: !document.querySelector("#btnUpdate").hidden,',
      '    updateModalOpens: (function () {',
      '      document.querySelector("#btnUpdate").click();',
      '      return !document.querySelector("#updateModal").hidden;',
      '    })()',
      '  };',
      '})()'
    ].join('\n'), true);

    var firstBook = await waitForBookSnapshot(function (snapshot) {
      return snapshot.exists && snapshot.book &&
        snapshot.book.entries.length === 1 && snapshot.book.plans.length === 1;
    }, 10000, '桌面首次保存');
    if (firstBook.book.entries[0].amount !== 17) throw new Error('金额算式结果不正确');
    if (!firstBook.book.checkins.length) throw new Error('记账后未写入签到');
    if (!firstPass.plansViewVisible) throw new Error('计划视图未显示');
    if (firstPass.planText !== 'Windows 桌面冒烟测试') throw new Error('计划未显示');
    if (!firstPass.desktopBridge) throw new Error('桌面安全桥未加载');
    if (firstPass.storeNote.indexOf('这台电脑') === -1) throw new Error('桌面数据文案未切换');
    if (firstPass.dataNote.indexOf('账目') === -1) throw new Error('桌面数据说明未切换');
    if (!firstPass.desktopClass) throw new Error('桌面窗口样式类未加载');
    if (!firstPass.windowControlsOverlayVisible) throw new Error('窗口控件覆盖层未启用');
    if (!firstPass.titlebarRect || Math.abs(firstPass.titlebarRect.height - WINDOW_TITLEBAR_HEIGHT) > 1) {
      throw new Error('窗口控件区高度与顶栏不一致');
    }
    if (firstPass.topbarActionsRight > firstPass.titlebarRect.x + firstPass.titlebarRect.width - 2) {
      throw new Error('顶栏按钮侵入了窗口控件区');
    }
    if (firstPass.windowRadius !== '16px') throw new Error('桌面窗口圆角变量未生效');
    if (!firstPass.rootScrollbarHidden) throw new Error('桌面根滚动条未隐藏');
    if (!firstPass.rootScrollable || !firstPass.rootScrolls) throw new Error('桌面页面无法滚动');
    if (!firstPass.darkApplied || firstPass.darkBackground !== '#0b0b12') throw new Error('深色主题未生效');
    if (!firstPass.lightApplied) throw new Error('浅色主题未恢复');
    if (!lastWindowTheme || lastWindowTheme.dark || lastWindowTheme.background !== '#f2f2f7') {
      throw new Error('窗口标题栏主题未同步');
    }
    if (!firstPass.updateButtonVisible) throw new Error('更新入口未显示');
    if (!firstPass.updateModalOpens) throw new Error('更新窗口无法打开');
    await contents.executeJavaScript('document.querySelector("[data-update-close]").click()');

    var normalBounds = window.getBounds();
    window.setOpacity(0);
    window.setPosition(40, 40);
    window.showInactive();
    window.setSize(360, 640);
    await new Promise(function (resolve) { setTimeout(resolve, 300); });
    var compactPass = await contents.executeJavaScript([
      '(async function () {',
      '  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }',
      '  var overlay = navigator.windowControlsOverlay;',
      '  var overlayRect = overlay.getTitlebarAreaRect();',
      '  document.querySelector("#btnShare").click();',
      '  for (var i = 0; i < 80 && !document.querySelector("#shareModalActions button"); i++) await wait(50);',
      '  var shareCard = document.querySelector("#shareModal .modal-card");',
      '  var shareRect = shareCard.getBoundingClientRect();',
      '  var shareFits = !document.querySelector("#shareModal").hidden &&',
      '    shareRect.left >= -1 && shareRect.right <= window.innerWidth + 1 &&',
      '    document.documentElement.scrollWidth <= window.innerWidth;',
      '  var shareClose = document.querySelector("#shareModal [data-share-close]");',
      '  if (shareClose) shareClose.click();',
      '  return {',
      '    titlebarRight: overlayRect.x + overlayRect.width,',
      '    actionsRight: document.querySelector(".topbar-actions").getBoundingClientRect().right,',
      '    noteHidden: getComputedStyle(document.querySelector(".topbar-note")).display === "none",',
      '    themeTextHidden: getComputedStyle(document.querySelector("#btnTheme .theme-btn-text")).display === "none",',
      '    tabbarVisible: getComputedStyle(document.querySelector("#tabbar")).display !== "none",',
      '    brandTextHidden: getComputedStyle(document.querySelector(".mobile-brand .brand-text")).display === "none",',
      '    noHorizontalOverflow: document.documentElement.scrollWidth <= window.innerWidth,',
      '    shareFits: shareFits',
      '  };',
      '})()'
    ].join('\n'), true);
    if (!compactPass.noteHidden || !compactPass.themeTextHidden) {
      throw new Error('窄窗口未收起顶栏文字');
    }
    if (!compactPass.tabbarVisible || !compactPass.brandTextHidden) {
      throw new Error('窄窗口底部导航或品牌区未正确显示');
    }
    if (compactPass.actionsRight > compactPass.titlebarRight - 2) {
      throw new Error('窄窗口顶栏按钮侵入了窗口控件区：' + JSON.stringify(compactPass));
    }
    if (!compactPass.noHorizontalOverflow) throw new Error('窄窗口出现横向溢出');
    if (!compactPass.shareFits) throw new Error('窄窗口手机共用弹窗超出可视区域');
    window.maximize();
    await new Promise(function (resolve) { setTimeout(resolve, 300); });
    var maximizedClass = await contents.executeJavaScript(
      'document.documentElement.classList.contains("is-window-maximized")');
    if (!maximizedClass) throw new Error('最大化状态未同步到页面');
    window.unmaximize();
    await new Promise(function (resolve) { setTimeout(resolve, 300); });
    var restoredClass = await contents.executeJavaScript(
      'document.documentElement.classList.contains("is-window-maximized")');
    if (restoredClass) throw new Error('窗口还原后圆角状态未恢复');
    window.setOpacity(1);
    window.hide();
    window.setBounds(normalBounds);
    await new Promise(function (resolve) { setTimeout(resolve, 150); });

    await contents.executeJavaScript('document.querySelector("#btnExport").click()');
    var exportDeadline = Date.now() + 4000;
    var exportedFiles = [];
    while (Date.now() < exportDeadline) {
      exportedFiles = fs.existsSync(smokeDownloadDir)
        ? fs.readdirSync(smokeDownloadDir).filter(function (file) { return /\.json$/.test(file); })
        : [];
      if (exportedFiles.length) break;
      await new Promise(function (resolve) { setTimeout(resolve, 100); });
    }
    if (!exportedFiles.length) throw new Error('桌面导出没有生成备份文件');
    var exported = JSON.parse(fs.readFileSync(path.join(smokeDownloadDir, exportedFiles[0]), 'utf8'));
    if (exported.version !== 4 || exported.entries.length !== 1 || exported.plans.length !== 1) {
      throw new Error('桌面导出的备份内容不完整');
    }

    var reloaded = waitForLoad(contents);
    contents.reload();
    await reloaded;

    var secondPass = await contents.executeJavaScript([
      '(async function () {',
      '  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }',
      '  for (var i = 0; i < 60 && !document.querySelector("#navPlans"); i++) await wait(50);',
      '  document.querySelector("#navPlans").click();',
      '  for (var j = 0; j < 120; j++) {',
      '    var text = document.querySelector("#pendingPlanList .plan-text");',
      '    if (text && text.textContent === "Windows 桌面冒烟测试") break;',
      '    await wait(50);',
      '  }',
      '  return {',
      '    planText: document.querySelector("#pendingPlanList .plan-text") ?',
      '      document.querySelector("#pendingPlanList .plan-text").textContent : ""',
      '  };',
      '})()'
    ].join('\n'), true);

    var secondBook = readBookSnapshot();
    if (!secondBook.exists) throw new Error('重启页面后账本丢失');
    if (secondBook.book.entries.length !== 1) throw new Error('重启页面后记录未保留');
    if (secondBook.book.plans[0].text !== 'Windows 桌面冒烟测试') throw new Error('重启页面后计划未保留');
    if (secondPass.planText !== 'Windows 桌面冒烟测试') throw new Error('重启页面后计划未显示');

    var shareUi = await contents.executeJavaScript([
      '(async function () {',
      '  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }',
      '  var button = document.querySelector("#btnShare");',
      '  if (!button || button.hidden) throw new Error("手机共用入口未显示");',
      '  button.click();',
      '  for (var i = 0; i < 100 && document.querySelector("#shareModal").hidden; i++) await wait(50);',
      '  var enable = null;',
      '  for (var j = 0; j < 100; j++) {',
      '    enable = Array.prototype.slice.call(document.querySelectorAll("#shareModalActions button")).filter(function (item) {',
      '      return item.textContent === "开启手机共用";',
      '    })[0];',
      '    if (enable) break;',
      '    await wait(50);',
      '  }',
      '  if (enable) enable.click();',
      '  for (var k = 0; k < 160; k++) {',
      '    var result = await window.tallyDesktop.getShareState();',
      '    var body = document.querySelector("#shareModalBody");',
      '    var actions = Array.prototype.slice.call(document.querySelectorAll("#shareModalActions button"));',
      '    var refresh = actions.filter(function (item) { return item.textContent === "刷新地址"; })[0];',
      '    if (result && result.ok && result.state && result.state.running && result.state.pairingCode &&',
      '        body && body.textContent.indexOf("推荐地址") >= 0 && refresh) {',
      '      refresh.click();',
      '      for (var r = 0; r < 80; r++) {',
      '        await wait(50);',
      '        var current = Array.prototype.slice.call(document.querySelectorAll("#shareModalActions button")).filter(function (item) {',
      '          return item.textContent === "刷新地址";',
      '        })[0];',
      '        if (current && !current.disabled) break;',
      '      }',
      '      var finalState = await window.tallyDesktop.getShareState();',
      '      return {',
      '        state: finalState.state,',
      '        body: document.querySelector("#shareModalBody").textContent,',
      '        actions: Array.prototype.slice.call(document.querySelectorAll("#shareModalActions button")).map(function (item) {',
      '          return item.textContent;',
      '        })',
      '      };',
      '    }',
      '    await wait(50);',
      '  }',
      '  throw new Error("手机共用未能开启");',
      '})()'
    ].join('\n'), true);
    var shareState = shareUi.state;
    if (shareUi.body.indexOf('校园网限制一号一设备时') < 0) throw new Error('手机共用弹窗缺少热点说明');
    if (shareUi.actions.indexOf('刷新地址') < 0) throw new Error('手机共用弹窗缺少刷新地址入口');
    if (shareUi.actions.indexOf('正在刷新…') >= 0) throw new Error('刷新地址后按钮未恢复');

    var pairResponse = await fetch('http://127.0.0.1:' + shareState.port + '/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: shareState.pairingCode, deviceName: 'Electron 冒烟手机' })
    });
    if (pairResponse.status !== 200) throw new Error('手机配对失败：HTTP ' + pairResponse.status);
    var paired = await pairResponse.json();

    var phoneEntry = {
      id: 'smoke-phone-entry',
      amount: 42.5,
      merchant: '',
      date: localToday(),
      time: '',
      category: 'food',
      note: '手机共用冒烟测试',
      source: 'manual',
      edited: false,
      createdAt: Date.now()
    };
    var phoneApply = await fetch('http://127.0.0.1:' + shareState.port + '/api/book/apply', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + paired.token
      },
      body: JSON.stringify({
        patch: {
          entries: { add: [{ value: phoneEntry }], update: [], remove: [] },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    if (phoneApply.status !== 200) throw new Error('手机写入失败：HTTP ' + phoneApply.status);
    var phoneBook = await waitForBookSnapshot(function (snapshot) {
      return snapshot.exists && snapshot.book && snapshot.book.entries.some(function (entry) {
        return entry.id === 'smoke-phone-entry';
      });
    }, 10000, '手机写入账本');
    if (phoneBook.revision <= secondBook.revision) throw new Error('手机写入未增加账本修订号');

    var phoneVisible = await contents.executeJavaScript([
      '(async function () {',
      '  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }',
      '  for (var i = 0; i < 120; i++) {',
      '    var list = document.querySelector("#recordList");',
      '    if (list && list.textContent.indexOf("手机共用冒烟测试") >= 0) return true;',
      '    await wait(50);',
      '  }',
      '  return false;',
      '})()'
    ].join('\n'), true);
    if (!phoneVisible) throw new Error('电脑页面未自动显示手机新增记录');

    console.log('[smoke-ok] ' + JSON.stringify({
      title: firstPass.title,
      entries: phoneBook.book.entries.length,
      checkins: phoneBook.book.checkins.length,
      plans: phoneBook.book.plans.length,
      exported: true,
      persistedAfterReload: true,
      sharedPhoneWrite: true
    }));
    app.exit(0);
  } catch (error) {
    console.error('[smoke-fail] ' + (error && error.stack ? error.stack : error));
    app.exit(1);
  }
}

async function runCloseUiTest(window) {
  var contents = window.webContents;

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  async function capture(name) {
    var target = process.env[name];
    if (!target) return;
    var image = await contents.capturePage();
    fs.writeFileSync(target, image.toPNG());
  }

  try {
    window.showInactive();
    await wait(120);
    if (!tray) throw new Error('系统托盘图标未创建');
    var initial = await contents.executeJavaScript([
      '(function () {',
      '  return {',
      '    settingsVisible: !!document.querySelector("#btnSettings") && !document.querySelector("#btnSettings").hidden,',
      '    dialogHidden: document.querySelector("#closeConfirmModal").hidden,',
      '    promptChecked: document.querySelector("#settingClosePrompt").checked,',
      '    soundEnabled: document.querySelector("#settingSoundEnabled").checked,',
      '    soundPreset: document.querySelector("#soundPresets [aria-checked=\\"true\\"]").getAttribute("data-sound-preset"),',
      '    soundVolume: document.querySelector("#settingSoundVolume").value',
      '  };',
      '})()'
    ].join('\n'), true);
    if (!initial.settingsVisible) throw new Error('左下角设置入口未显示');
    if (!initial.dialogHidden) throw new Error('关闭确认框初始应收起');
    if (!initial.promptChecked) throw new Error('关闭确认初始应开启');
    if (!initial.soundEnabled || initial.soundPreset !== 'chime' || initial.soundVolume !== '60') {
      throw new Error('任务完成音效初始设置不正确');
    }
    var minimizedToTray = false;
    function onMinimizeHide() { minimizedToTray = true; }
    window.once('hide', onMinimizeHide);
    window.minimize();
    await wait(180);
    window.removeListener('hide', onMinimizeHide);
    if (!window.isMinimized()) throw new Error('标题栏最小化按钮未最小化窗口');
    if (minimizedToTray) throw new Error('最小化后窗口被隐藏，任务栏图标会消失');
    showMainWindow();
    await wait(180);
    if (window.isMinimized() || !window.isVisible()) throw new Error('最小化后无法恢复窗口');

    await contents.executeJavaScript('document.querySelector("#btnSettings").click()', true);
    await wait(160);
    var settingsPanel = await contents.executeJavaScript([
      '(function () {',
      '  var panel = document.querySelector("#settingsPop");',
      '  var rect = panel.getBoundingClientRect();',
      '  return {',
      '    hidden: panel.hidden,',
      '    width: rect.width,',
      '    height: rect.height,',
      '    left: rect.left,',
      '    right: rect.right,',
      '    top: rect.top,',
      '    bottom: rect.bottom,',
      '    viewport: window.innerHeight,',
      '    viewportWidth: window.innerWidth,',
      '    zIndex: getComputedStyle(panel).zIndex,',
      '    scrollable: panel.scrollHeight > panel.clientHeight,',
      '    startupDisabled: document.querySelector("#settingStartupEnabled").disabled,',
      '    startupHint: document.querySelector("#settingsStartupHint").textContent,',
      '    onTop: (function () {',
      '      var hit = document.elementFromPoint(rect.left + 16, rect.top + 16);',
      '      return !!hit && panel.contains(hit);',
      '    })()',
      '  };',
      '})()'
    ].join('\n'), true);
    if (settingsPanel.hidden || settingsPanel.width <= 0 || settingsPanel.height <= 0) {
      throw new Error('左下角设置弹层未显示：' + JSON.stringify(settingsPanel));
    }
    if (settingsPanel.top < 0 || settingsPanel.bottom > settingsPanel.viewport + 1) {
      throw new Error('左下角设置弹层超出窗口：' + JSON.stringify(settingsPanel));
    }
    if (settingsPanel.left < 0 || settingsPanel.right > settingsPanel.viewportWidth + 1) {
      throw new Error('左下角设置弹层横向超出窗口：' + JSON.stringify(settingsPanel));
    }
    if (!settingsPanel.onTop) throw new Error('左下角设置弹层被其他界面遮挡');
    if (!settingsPanel.startupDisabled) throw new Error('开发版开机自启开关应禁用');
    if (settingsPanel.startupHint.indexOf('仅安装版') === -1) {
      throw new Error('开发版开机自启说明不正确：' + settingsPanel.startupHint);
    }
    await capture('TALLY_SETTINGS_SCREENSHOT');
    await contents.executeJavaScript([
      '(function () {',
      '  var box = document.querySelector("#settingClosePrompt");',
      '  box.checked = false;',
      '  box.dispatchEvent(new Event("change", { bubbles: true }));',
      '  var volume = document.querySelector("#settingSoundVolume");',
      '  volume.value = "0";',
      '  volume.dispatchEvent(new Event("input", { bubbles: true }));',
      '  document.querySelector("[data-sound-preset=\\"star\\"]").click();',
      '  volume.value = "30";',
      '  volume.dispatchEvent(new Event("input", { bubbles: true }));',
      '  var soundBox = document.querySelector("#settingSoundEnabled");',
      '  soundBox.checked = false;',
      '  soundBox.dispatchEvent(new Event("change", { bubbles: true }));',
      '  document.querySelector("#btnSettings").click();',
      '})()'
    ].join('\n'), true);
    var disabled = await contents.executeJavaScript([
      '(function () {',
      '  var raw = localStorage.getItem(' + JSON.stringify('xiaozhangben.v1_desktop_close') + ');',
      '  var closeKey = ' + JSON.stringify('xiaozhangben.v1_desktop_close') + ';',
      '  var soundRaw = localStorage.getItem(closeKey.replace(/_desktop_close$/, "_sound"));',
      '  return {',
      '    pref: raw ? JSON.parse(raw) : null,',
      '    hint: document.querySelector("#settingsCloseHint").textContent,',
      '    soundPref: soundRaw ? JSON.parse(soundRaw) : null,',
      '    soundHint: document.querySelector("#settingsSoundHint").textContent,',
      '    volumeText: document.querySelector("#settingsSoundVolumeText").textContent',
      '  };',
      '})()'
    ].join('\n'), true);
    if (!disabled.pref || disabled.pref.prompt !== false || disabled.pref.action !== 'exit') {
      throw new Error('设置关闭确认后偏好未保存');
    }
    if (!disabled.soundPref || disabled.soundPref.enabled !== false ||
        disabled.soundPref.preset !== 'star' || disabled.soundPref.volume !== 30) {
      throw new Error('任务完成音效偏好未保存');
    }
    if (disabled.soundHint.indexOf('已关闭') === -1 || disabled.volumeText !== '30%') {
      throw new Error('任务完成音效设置提示未同步');
    }

    var audioProbe = await contents.executeJavaScript([
      '(function () {',
      '  var Ctor = window.AudioContext || window.webkitAudioContext;',
      '  if (!Ctor || !Ctor.prototype || typeof Ctor.prototype.createOscillator !== "function") {',
      '    return Promise.resolve({ available: false, count: 0 });',
      '  }',
      '  var original = Ctor.prototype.createOscillator;',
      '  var count = 0;',
      '  Ctor.prototype.createOscillator = function () {',
      '    count++;',
      '    return original.apply(this, arguments);',
      '  };',
      '  var volume = document.querySelector("#settingSoundVolume");',
      '  volume.value = "1";',
      '  volume.dispatchEvent(new Event("input", { bubbles: true }));',
      '  document.querySelector("#btnPreviewSound").click();',
      '  return new Promise(function (resolve) {',
      '    setTimeout(function () {',
      '      Ctor.prototype.createOscillator = original;',
      '      volume.value = "30";',
      '      volume.dispatchEvent(new Event("input", { bubbles: true }));',
      '      resolve({ available: true, count: count });',
      '    }, 300);',
      '  });',
      '})()'
    ].join('\n'), true);
    if (!audioProbe.available || audioProbe.count <= 0) {
      throw new Error('真实音频上下文未创建提示音：' + JSON.stringify(audioProbe));
    }

    var planFeedback = await contents.executeJavaScript([
      '(async function () {',
      '  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }',
      '  document.querySelector("#navPlans").click();',
      '  var input = document.querySelector("#planInput");',
      '  input.value = "任务完成动效测试";',
      '  document.querySelector("#planForm").requestSubmit();',
      '  var row = null;',
      '  for (var i = 0; i < 120; i++) {',
      '    row = document.querySelector("#pendingPlanList [data-plan-id]");',
      '    if (row) break;',
      '    await wait(50);',
      '  }',
      '  var toggle = row && row.querySelector("[data-plan-toggle]");',
      '  if (!toggle) return { ok: false, reason: "计划未保存" };',
      '  toggle.click();',
      '  var done = null;',
      '  for (var j = 0; j < 80; j++) {',
      '    done = document.querySelector("#donePlanList .plan-item.just-completed");',
      '    if (done) break;',
      '    await wait(30);',
      '  }',
      '  return {',
      '    ok: true,',
      '    animated: !!done,',
      '    text: done ? done.querySelector(".plan-text").textContent : ""',
      '  };',
      '})()'
    ].join('\n'), true);
    if (!planFeedback.ok || !planFeedback.animated || planFeedback.text !== '任务完成动效测试') {
      throw new Error('完成任务后未显示勾选动效');
    }
    await wait(1800);
    var animationCleared = await contents.executeJavaScript(
      'document.querySelectorAll("#donePlanList .plan-item.just-completed").length === 0', true);
    if (!animationCleared) throw new Error('任务完成动效未自动清除');

    smokeCloseRequested = false;
    window.close();
    await wait(180);
    if (!smokeCloseRequested) throw new Error('关闭确认关闭后未直接执行退出');

    await contents.executeJavaScript([
      '(function () {',
      '  document.querySelector("#btnSettings").click();',
      '  var box = document.querySelector("#settingClosePrompt");',
      '  box.checked = true;',
      '  box.dispatchEvent(new Event("change", { bubbles: true }));',
      '  document.querySelector("#btnSettings").click();',
      '})()'
    ].join('\n'), true);
    smokeCloseRequested = false;
    window.close();
    await wait(180);
    var prompted = await contents.executeJavaScript([
      '(function () {',
      '  var modal = document.querySelector("#closeConfirmModal");',
      '  var style = getComputedStyle(modal);',
      '  var rect = modal.getBoundingClientRect();',
      '  return {',
      '    visible: !modal.hidden,',
      '    display: style.display,',
      '    opacity: style.opacity,',
      '    zIndex: style.zIndex,',
      '    width: rect.width,',
      '    height: rect.height,',
      '    title: document.querySelector("#closeConfirmTitle").textContent,',
      '    minimizeText: document.querySelector("#btnCloseMinimize").textContent,',
      '    exitText: document.querySelector("#btnCloseExit").textContent,',
      '    settingsOpen: !document.querySelector("#settingsPop").hidden',
      '  };',
      '})()'
    ].join('\n'), true);
    if (!prompted.visible || prompted.settingsOpen) throw new Error('点关闭后未显示主题确认框');
    if (prompted.display === 'none' || prompted.opacity === '0' || prompted.width <= 0 || prompted.height <= 0) {
      throw new Error('关闭确认框不可见：' + JSON.stringify(prompted));
    }
    if (prompted.minimizeText !== '最小化到托盘' || prompted.exitText !== '直接退出') {
      throw new Error('关闭确认按钮文案不正确');
    }
    await wait(120);
    await capture('TALLY_CLOSE_SCREENSHOT');

    await contents.executeJavaScript('document.querySelector("[data-close-confirm]").click()', true);
    await wait(80);
    var cancelled = await contents.executeJavaScript('document.querySelector("#closeConfirmModal").hidden', true);
    if (!cancelled) throw new Error('关闭确认取消后仍然显示');

    smokeCloseRequested = false;
    window.close();
    await wait(180);
    await contents.executeJavaScript([
      '(function () {',
      '  document.querySelector("#closeRemember").checked = true;',
      '  document.querySelector("#btnCloseMinimize").click();',
      '})()'
    ].join('\n'), true);
    await wait(250);
    if (window.isVisible()) throw new Error('关闭确认选择最小化后窗口未隐藏到托盘');
    var savedMinimize = await contents.executeJavaScript([
      '(function () {',
      '  var raw = localStorage.getItem(' + JSON.stringify('xiaozhangben.v1_desktop_close') + ');',
      '  return { pref: raw ? JSON.parse(raw) : null, visible: !document.querySelector("#closeConfirmModal").hidden };',
      '})()'
    ].join('\n'), true);
    if (!savedMinimize.pref || savedMinimize.pref.prompt !== false ||
        savedMinimize.pref.action !== 'minimize' || savedMinimize.visible) {
      throw new Error('以后不再提示未记住最小化选择');
    }
    showMainWindow();
    await wait(180);
    if (!window.isVisible()) throw new Error('托盘恢复后窗口未显示');

    smokeCloseRequested = false;
    window.close();
    await wait(220);
    if (window.isVisible()) throw new Error('已记住的最小化动作未自动执行');
    showMainWindow();
    await wait(180);

    await contents.executeJavaScript([
      '(function () {',
      '  document.querySelector("#btnSettings").click();',
      '  var box = document.querySelector("#settingClosePrompt");',
      '  box.checked = true;',
      '  box.dispatchEvent(new Event("change", { bubbles: true }));',
      '  document.querySelector("#btnSettings").click();',
      '})()'
    ].join('\n'), true);
    smokeCloseRequested = false;
    window.close();
    await wait(180);
    if (smokeCloseRequested) throw new Error('恢复确认后仍直接退出');

    await contents.executeJavaScript('document.querySelector("[data-close-confirm]").click()', true);
    await wait(80);
    window.setSize(360, 640);
    await wait(350);
    await contents.executeJavaScript('document.querySelector("#btnSettings").click()', true);
    await wait(180);
    await capture('TALLY_COMPACT_SETTINGS_SCREENSHOT');
    var compactSettings = await contents.executeJavaScript([
      '(function () {',
      '  var panel = document.querySelector("#settingsPop");',
      '  var rect = panel.getBoundingClientRect();',
      '  return {',
      '    hidden: panel.hidden,',
      '    width: rect.width,',
      '    height: rect.height,',
      '    left: rect.left,',
      '    right: rect.right,',
      '    top: rect.top,',
      '    bottom: rect.bottom,',
      '    viewportWidth: window.innerWidth,',
      '    viewportHeight: window.innerHeight,',
      '    overflowX: document.documentElement.scrollWidth > window.innerWidth,',
      '    scrollable: panel.scrollHeight > panel.clientHeight,',
      '    onTop: (function () {',
      '      var hit = document.elementFromPoint(rect.left + 16, rect.top + 16);',
      '      return !!hit && panel.contains(hit);',
      '    })()',
      '  };',
      '})()'
    ].join('\n'), true);
    if (compactSettings.hidden || compactSettings.left < 0 ||
        compactSettings.right > compactSettings.viewportWidth + 1 ||
        compactSettings.top < 0 || compactSettings.bottom > compactSettings.viewportHeight + 1 ||
        compactSettings.overflowX || !compactSettings.onTop) {
      throw new Error('360px 窗口下设置弹层溢出：' + JSON.stringify(compactSettings));
    }
    await contents.executeJavaScript('document.querySelector("#btnSettings").click()', true);
    await wait(240);

    smokeCloseRequested = false;
    window.close();
    await wait(180);
    if (smokeCloseRequested) throw new Error('窄窗口恢复确认后仍直接退出');

    await contents.executeJavaScript([
      '(function () {',
      '  document.querySelector("#closeRemember").checked = true;',
      '  document.querySelector("#btnCloseExit").click();',
      '})()'
    ].join('\n'), true);
    await wait(180);
    if (!smokeCloseRequested) throw new Error('直接退出未触发关闭动作');

    console.log('[close-smoke-ok] 开机自启说明、设置、音效、完成动效、确认、取消、标题栏最小化保留任务栏、关闭后最小化到托盘、记住选择与恢复均通过');
    app.exit(0);
  } catch (error) {
    console.error('[close-smoke-fail] ' + (error && error.stack ? error.stack : error));
    app.exit(1);
  }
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
    return;
  }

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
      height: WINDOW_TITLEBAR_HEIGHT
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
      preload: path.join(__dirname, '预加载.js')
    }
  });

  mainWindow.removeMenu();
  protectWindow(mainWindow);
  mainWindowRendererReady = false;
  ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'].forEach(function (name) {
    mainWindow.on(name, function () {
      notifyWindowState(mainWindow);
    });
  });
  mainWindow.webContents.on('did-finish-load', function () {
    mainWindowRendererReady = true;
    notifyWindowState(mainWindow);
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
        allowMainWindowClose = true;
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
        allowMainWindowClose = true;
        app.quit();
      }
    }).catch(function () {
      rendererRecoveryOpen = false;
    });
  });

  mainWindow.once('ready-to-show', function () {
    if (!isSmokeTest && mainWindow && (!isStartupLaunch || !tray)) mainWindow.show();
    notifyWindowState(mainWindow);
  });
  mainWindow.on('close', function (event) {
    if (allowMainWindowClose || !mainWindowRendererReady) return;
    event.preventDefault();
    if (closeRequestPending) return;
    closeRequestPending = true;
    mainWindow.webContents.send('desktop:close-requested');
  });
  mainWindow.on('query-session-end', function () {
    allowMainWindowClose = true;
  });
  mainWindow.on('closed', function () {
    mainWindow = null;
  });
  createTray();

  mainWindow.loadFile(pagePath)
    .then(function () {
      if (isCloseTest && mainWindow) runCloseUiTest(mainWindow);
      else if (isSmokeTest && mainWindow) runSmokeTest(mainWindow);
    })
    .catch(function (error) {
      console.error('[load-fail] ' + (error && error.stack ? error.stack : error));
      if (isSmokeTest) app.exit(1);
    });
}

var hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', function () {
    if (!mainWindow) return;
    showMainWindow();
  });

  app.whenReady().then(function () {
    app.setAppUserModelId(APP_ID);
    Menu.setApplicationMenu(null);
    installSecurityPolicy();
    updater.register({
      getWindow: function () { return mainWindow; },
      prepareToClose: function () { allowMainWindowClose = true; },
      isAllowedSender: isMainWindowSender,
      smokeTest: isSmokeTest,
      dataInfo: dataInfo
    });
    shareService.startIfEnabled().catch(function () {});
    createWindow();
  }).catch(function (error) {
    console.error('[startup-fail] ' + (error && error.stack ? error.stack : error));
    app.exit(1);
  });

  app.on('before-quit', function () {
    allowMainWindowClose = true;
    if (shareService) shareService.close().catch(function () {});
  });
  app.on('before-quit-for-update', function () {
    allowMainWindowClose = true;
  });
  app.on('window-all-closed', function () {
    if (process.platform !== 'darwin') app.quit();
  });
}
