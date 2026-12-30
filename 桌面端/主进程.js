'use strict';

var electron = require('electron');
var app = electron.app;
var ipcMain = electron.ipcMain;
var Menu = electron.Menu;
var path = require('node:path');
var updaterModule = require('./更新器.js');
var dataDirectory = require('./数据目录.js');
var bookStoreModule = require('./账本存储.js');
var shareServiceModule = require('./手机共用服务.js');
var startupModule = require('./开机启动.js');
var desktopShellModule = require('./桌面外壳.js');
var windowInterface = require('./桌面接口/窗口接口.js');
var bookInterface = require('./桌面接口/账本接口.js');
var shareInterface = require('./桌面接口/共用接口.js');
var updateInterface = require('./桌面接口/更新接口.js');

var APP_ID = 'com.fzdzlc.tallybook';
var appRoot = path.resolve(__dirname, '..');
var pagePath = path.join(__dirname, '页面', '小账本.html');
var iconPath = path.join(__dirname, '图标.png');
var isCloseTest = !app.isPackaged && process.argv.indexOf('--close-test') !== -1;
var isSmokeTest = !app.isPackaged && (process.argv.indexOf('--smoke-test') !== -1 || isCloseTest);
var isStartupLaunch = process.argv.indexOf(startupModule.STARTUP_ARG) !== -1;
var testDriverStarted = false;
var smokeUserData = '';
var smokeDownloadDir = '';
var dataInfo = null;
var bookStore = null;
var shareService = null;
var desktopShell = null;
var updater = null;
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

function broadcastBookChanged(revision, book) {
  if (!desktopShell) return;
  desktopShell.sendToRenderer('desktop:book-changed', {
    revision: Number(revision) || 0,
    book: book || null
  });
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

function runDesktopTestDriver(window, driver) {
  var context = {
    app: app,
    bookStore: bookStore,
    desktopShell: desktopShell,
    titlebarHeight: desktopShell.titlebarHeight,
    smokeDownloadDir: smokeDownloadDir
  };
  if (isCloseTest) driver.runCloseUiTest(window, context);
  else driver.runSmokeTest(window, context);
}

function handleWindowLoaded(window) {
  if (app.isPackaged || (!isSmokeTest && !isCloseTest)) return;
  // 测试驱动只跑一次：托盘释放内存后重建的窗口不应该再触发一轮测试
  if (testDriverStarted) return;
  testDriverStarted = true;
  runDesktopTestDriver(window, require(path.join(appRoot, '桌面工具', '桌面测试驱动.js')));
}

initializeBookServices();
desktopShell = desktopShellModule.createDesktopShell({
  electron: electron,
  app: app,
  pagePath: pagePath,
  iconPath: iconPath,
  isSmokeTest: isSmokeTest,
  isCloseTest: isCloseTest,
  isStartupLaunch: isStartupLaunch,
  smokeDownloadDir: smokeDownloadDir,
  onLoaded: handleWindowLoaded
});

windowInterface.register({
  ipcMain: ipcMain,
  desktopShell: desktopShell,
  startupService: startupService,
  isAllowedSender: desktopShell.isMainWindowSender
});
bookInterface.register({
  ipcMain: ipcMain,
  bookStore: bookStore,
  isAllowedSender: desktopShell.isMainWindowSender
});
shareInterface.register({
  ipcMain: ipcMain,
  shareService: shareService,
  isAllowedSender: desktopShell.isMainWindowSender
});

updater = updaterModule.createUpdater({
  electron: electron,
  app: app,
  smokeTest: isSmokeTest,
  notify: function (state) {
    desktopShell.sendToRenderer('desktop:update-state', state);
  },
  prepareToClose: function () {
    desktopShell.allowMainWindowClose();
  }
});
updateInterface.register({
  ipcMain: ipcMain,
  app: app,
  shell: electron.shell,
  updater: updater,
  dataInfo: dataInfo,
  isAllowedSender: desktopShell.isMainWindowSender,
  releasesUrl: updaterModule.RELEASES_URL
});

var hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', function () {
    desktopShell.showMainWindow();
  });

  app.whenReady().then(function () {
    app.setAppUserModelId(APP_ID);
    Menu.setApplicationMenu(null);
    desktopShell.installSecurityPolicy();
    updater.start();
    shareService.startIfEnabled().catch(function () {});
    desktopShell.createWindow();
  }).catch(function (error) {
    console.error('[startup-fail] ' + (error && error.stack ? error.stack : error));
    app.exit(1);
  });

  app.on('before-quit', function () {
    desktopShell.allowMainWindowClose();
    if (shareService) shareService.close().catch(function () {});
  });
  app.on('before-quit-for-update', function () {
    desktopShell.allowMainWindowClose();
  });
  app.on('window-all-closed', function () {
    // 托盘里释放页面后窗口会被销毁，这时不能顺手把整个应用退掉
    if (process.platform !== 'darwin' && !desktopShell.shouldKeepTrayAlive()) app.quit();
  });
}
