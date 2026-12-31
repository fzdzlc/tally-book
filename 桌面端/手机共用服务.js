'use strict';

var http = require('node:http');
var path = require('node:path');

var HTTP = require('./手机共用HTTP.js');
var core = require('./账本核心.js');
var deviceIdentity = require('./设备身份.js');
var network = require('./手机共用网络.js');
var settingsModule = require('./手机共用设置.js');
var pairingModule = require('./手机共用配对.js');

var BOOK_VERSION = core.BOOK_VERSION;
var WRITE_VERSION_HEADER = 'x-tally-book-version';
var BOOK_WAIT_DEFAULT_MS = 6000;
var BOOK_WAIT_MIN_MS = 500;
var BOOK_WAIT_MAX_MS = 8000;
var BOOK_WAIT_MAX_WAITERS = 16;
var BOOK_WAIT_TICK_MS = 400;

function capabilities() {
  return {
    bookVersions: [BOOK_VERSION],
    writeBookVersions: [BOOK_VERSION],
    accountSync: true,
    writeHeader: 'X-Tally-Book-Version'
  };
}

function createShareService(options) {
  options = options || {};
  var store = options.store;
  if (!store || typeof store.read !== 'function') throw new Error('缺少账本存储');
  var settingsPath = path.resolve(String(options.settingsPath || ''));
  var appVersion = String(options.appVersion || '');
  var clock = typeof options.now === 'function' ? options.now : Date.now;
  var networkInterfaces = typeof options.networkInterfaces === 'function'
    ? options.networkInterfaces
    : null;
  var stateError = '';
  var settings;
  try {
    var settingsResult = settingsModule.readSettings(settingsPath);
    settings = settingsResult.settings;
    if (settingsResult.error) stateError = settingsResult.error;
  } catch (error) {
    settings = settingsModule.normalizeSettings(null);
    stateError = '手机共用设置读取失败：' + (error && error.message ? error.message : '未知错误');
  }
  var server = null;
  var starting = null;
  var startingGeneration = 0;
  var serverGeneration = 0;
  var bookChangedHandler = null;
  var bookWaiters = new Set();
  var bookWaitTick = null;

  function bookPayload(snapshot) {
    return {
      exists: true,
      bookVersion: BOOK_VERSION,
      capabilities: capabilities(),
      revision: snapshot.revision,
      updatedAt: snapshot.updatedAt,
      book: snapshot.book,
      deletedEntries: snapshot.deletedEntries || [],
      deletedPlans: snapshot.deletedPlans || [],
      deletedAccounts: snapshot.deletedAccounts || []
    };
  }

  // 写入成功后同样回带版本信息，手机端才能在响应后再校验一次；
  // 版本不匹配的客户端在 requireWriteVersion 就被挡在写盘之前，不会走到这里。
  function writeResultPayload(result) {
    return Object.assign({}, result, {
      bookVersion: BOOK_VERSION,
      capabilities: capabilities()
    });
  }

  // 客户端版本门禁：读写一律要求显式声明同一个账本版本。
  // 旧 APK 不会带这个头，因此连读取都会被挡在返回账本之前。
  function requireClientVersion(request, action) {
    var presented = String(request.headers[WRITE_VERSION_HEADER] || '').trim();
    if (presented === String(BOOK_VERSION)) return;
    throw clientOutdatedError('当前客户端不支持账本 v' + BOOK_VERSION + '，已拒绝' +
      (action || '访问') + '；请更新手机端后再试');
  }

  function clientOutdatedError(message) {
    var error = HTTP.createHttpError(409, 'CLIENT_OUTDATED', message);
    error.bookVersion = BOOK_VERSION;
    error.capabilities = capabilities();
    error.readOnly = true;
    return error;
  }

  // 电脑上万一还是旧账本，也不许把旧结构发给手机端
  function requireSnapshotVersion(snapshot) {
    if (snapshot && snapshot.book && Number(snapshot.book.v) === BOOK_VERSION) return snapshot;
    throw clientOutdatedError('电脑上的账本还不是 v' + BOOK_VERSION +
      '，已停止返回账本；请先在电脑端完成升级');
  }

  function requireBookSnapshot() {
    var snapshot = store.read();
    if (!snapshot.exists) throw HTTP.createHttpError(503, 'BOOK_MISSING', '电脑上还没有可共用的账本');
    return snapshot;
  }

  function stopBookWaitTick() {
    if (!bookWaitTick) return;
    clearInterval(bookWaitTick);
    bookWaitTick = null;
  }

  function releaseWaiter(waiter) {
    if (!waiter || waiter.settled) return;
    waiter.settled = true;
    bookWaiters.delete(waiter);
    if (waiter.timer) clearTimeout(waiter.timer);
    waiter.timer = null;
    if (!bookWaiters.size) stopBookWaitTick();
  }

  function settleWaiter(waiter, payload) {
    var response = waiter.response;
    releaseWaiter(waiter);
    if (response.writableEnded || response.destroyed) return;
    if (payload) HTTP.responseJson(response, 200, payload);
    else HTTP.responseEmpty(response, 204);
  }

  // 等待者只在存在时启用一个探测定时器；电脑端保存、手机端写入和外部替换账本文件都会走到这里。
  function flushBookWaiters() {
    if (!bookWaiters.size) {
      stopBookWaitTick();
      return;
    }
    var snapshot;
    try {
      snapshot = store.read();
    } catch (error) {
      return;
    }
    if (!snapshot.exists) return;
    var revision = Number(snapshot.revision) || 0;
    Array.from(bookWaiters).forEach(function (waiter) {
      if (waiter.since !== revision) settleWaiter(waiter, bookPayload(snapshot));
    });
  }

  function startBookWaitTick() {
    if (bookWaitTick) return;
    bookWaitTick = setInterval(flushBookWaiters, BOOK_WAIT_TICK_MS);
    if (typeof bookWaitTick.unref === 'function') bookWaitTick.unref();
  }

  function registerBookWaiter(since, waitMs, request, response) {
    if (bookWaiters.size >= BOOK_WAIT_MAX_WAITERS) {
      HTTP.responseEmpty(response, 204);
      return;
    }
    var waiter = { since: since, response: response, settled: false, timer: null };
    waiter.timer = setTimeout(function () {
      settleWaiter(waiter, null);
    }, waitMs);
    if (typeof waiter.timer.unref === 'function') waiter.timer.unref();
    bookWaiters.add(waiter);
    request.on('close', function () {
      releaseWaiter(waiter);
    });
    startBookWaitTick();
  }

  function releaseBookWaiters() {
    Array.from(bookWaiters).forEach(function (waiter) {
      settleWaiter(waiter, null);
    });
    bookWaiters = new Set();
    stopBookWaitTick();
  }

  function saveSettings() {
    settingsModule.writeSettings(settingsPath, settings);
  }

  var pairing = pairingModule.createPairingManager({
    settings: settings,
    clock: clock,
    saveSettings: saveSettings,
    appVersion: appVersion,
    serverName: network.hostName
  });

  function getState() {
    var urls = settings.enabled ? network.lanUrls(settings.port, networkInterfaces) : [];
    var codeState = pairing.getCodeState();
    var listening = !!(server && server.listening);
    return {
      enabled: !!settings.enabled,
      running: listening,
      port: settings.port,
      serverId: settings.serverId,
      urls: urls,
      recommendedUrl: urls.length ? urls[0].url : '',
      pairingCode: listening ? codeState.code : '',
      pairingCodeExpiresAt: listening ? codeState.expiresAt : 0,
      devices: settings.devices.map(function (device) {
        return { id: device.id, name: device.name, createdAt: device.createdAt };
      }),
      activeDevices: pairing.activeCount(),
      error: stateError
    };
  }

  async function handleRequest(request, response) {
    if (!network.isAllowedRemote(request.socket && request.socket.remoteAddress)) {
      HTTP.responseJson(response, 403, { error: 'REMOTE_NOT_ALLOWED', message: '只允许可信局域网访问' });
      return;
    }
    if (!network.isAllowedHost(request.headers.host)) {
      HTTP.responseJson(response, 403, { error: 'HOST_NOT_ALLOWED', message: '请求地址不被允许' });
      return;
    }

    var requestUrl;
    try {
      requestUrl = new URL(request.url || '/', 'http://localhost');
    } catch (error) {
      HTTP.responseJson(response, 400, { error: 'URL_INVALID', message: '请求地址不正确' });
      return;
    }
    var pathname = requestUrl.pathname;

    if (request.method === 'GET' && pathname === '/api/hello') {
      HTTP.responseJson(response, 200, {
        app: '小账本',
        serverId: settings.serverId,
        serverName: network.hostName(),
        version: appVersion,
        bookVersion: BOOK_VERSION,
        capabilities: capabilities()
      });
      return;
    }

    if (request.method === 'POST' && pathname === '/api/pair') {
      HTTP.requireJsonContentType(request);
      requireClientVersion(request, '配对');
      var pairBody = await HTTP.readJsonBody(request);
      var paired = pairing.pairDevice(pairBody, request.socket && request.socket.remoteAddress);
      paired.bookVersion = BOOK_VERSION;
      paired.capabilities = capabilities();
      HTTP.responseJson(response, 200, paired);
      return;
    }

    if (request.method === 'GET' && pathname === '/api/book') {
      pairing.requireAuthentication(request.headers.authorization);
      requireClientVersion(request, '读取账本');
      var snapshot = requireSnapshotVersion(requireBookSnapshot());
      var since = Number(requestUrl.searchParams.get('since'));
      if (isFinite(since) && since > 0 && since === snapshot.revision) {
        HTTP.responseEmpty(response, 204);
        return;
      }
      HTTP.responseJson(response, 200, bookPayload(snapshot));
      return;
    }

    // 长轮询：手机端挂起一次请求，账本一变就返回，超时回 204 让手机端重新挂起。
    if (request.method === 'GET' && pathname === '/api/book/wait') {
      pairing.requireAuthentication(request.headers.authorization);
      requireClientVersion(request, '读取账本');
      var waitSnapshot = requireSnapshotVersion(requireBookSnapshot());
      var waitSince = Number(requestUrl.searchParams.get('since'));
      if (!isFinite(waitSince) || waitSince !== waitSnapshot.revision) {
        HTTP.responseJson(response, 200, bookPayload(waitSnapshot));
        return;
      }
      var waitRaw = Number(requestUrl.searchParams.get('wait'));
      var waitMs = isFinite(waitRaw) ? Math.round(waitRaw) : BOOK_WAIT_DEFAULT_MS;
      if (waitMs < BOOK_WAIT_MIN_MS) waitMs = BOOK_WAIT_MIN_MS;
      if (waitMs > BOOK_WAIT_MAX_MS) waitMs = BOOK_WAIT_MAX_MS;
      registerBookWaiter(waitSince, waitMs, request, response);
      return;
    }

    if (request.method === 'POST' && pathname === '/api/book/apply') {
      pairing.requireAuthentication(request.headers.authorization);
      HTTP.requireJsonContentType(request);
      requireClientVersion(request, '写入');
      var patchBody = await HTTP.readJsonBody(request);
      pairing.requireAuthentication(request.headers.authorization);
      var result = store.applyPatch(patchBody.patch || patchBody, {
        expectedRevision: patchBody.expectedRevision
      });
      if (result.changed && typeof bookChangedHandler === 'function') {
        bookChangedHandler(result);
      }
      if (result.changed) flushBookWaiters();
      HTTP.responseJson(response, 200, writeResultPayload(result));
      return;
    }

    if (request.method === 'POST' && pathname === '/api/book/clear') {
      pairing.requireAuthentication(request.headers.authorization);
      HTTP.requireJsonContentType(request);
      requireClientVersion(request, '写入');
      var clearBody = await HTTP.readJsonBody(request);
      pairing.requireAuthentication(request.headers.authorization);
      var cleared = store.clear(clearBody.expectedRevision);
      if (cleared.changed && typeof bookChangedHandler === 'function') {
        bookChangedHandler(cleared);
      }
      if (cleared.changed) flushBookWaiters();
      HTTP.responseJson(response, 200, writeResultPayload(cleared));
      return;
    }

    HTTP.responseJson(response, 404, { error: 'NOT_FOUND', message: '没有这个接口' });
  }

  async function launch() {
    if (server && server.listening) return getState();
    if (starting) return starting;
    stateError = '';
    var generation = ++serverGeneration;
    startingGeneration = generation;
    starting = new Promise(function (resolve, reject) {
      var candidate = http.createServer(function (request, response) {
        handleRequest(request, response).catch(function (error) {
          HTTP.handleError(response, error);
        });
      });
      candidate.requestTimeout = 30000;
      candidate.headersTimeout = 15000;
      candidate.keepAliveTimeout = 5000;
      // 长轮询会复用同一条连接，放宽单连接请求数以免频繁重建。
      candidate.maxRequestsPerSocket = 1000;
      candidate.on('error', function (error) {
        candidate.removeAllListeners();
        if (generation === serverGeneration) {
          server = null;
          stateError = error && error.code === 'EADDRINUSE'
            ? '端口 ' + settings.port + ' 已被占用，请关闭占用它的程序后重试'
            : '手机共用服务启动失败：' + (error && error.message ? error.message : error);
        }
        if (startingGeneration === generation) starting = null;
        reject(error);
      });
      candidate.listen(settings.port, '0.0.0.0', function () {
        if (generation !== serverGeneration || !settings.enabled) {
          try { candidate.close(); } catch (ignored) {}
          try { candidate.closeAllConnections(); } catch (ignored) {}
          if (startingGeneration === generation) starting = null;
          resolve(getState());
          return;
        }
        server = candidate;
        if (startingGeneration === generation) starting = null;
        pairing.refreshPairingCode();
        resolve(getState());
      });
    }).catch(function (error) {
      if (startingGeneration === generation) starting = null;
      throw error;
    });
    return starting;
  }

  async function enable() {
    settings.enabled = true;
    try {
      await launch();
      try {
        saveSettings();
      } catch (error) {
        await stopServer().catch(function () {});
        stateError = '手机共用设置保存失败：' + (error && error.message ? error.message : '未知错误');
        throw error;
      }
      return getState();
    } catch (error) {
      settings.enabled = false;
      throw error;
    }
  }

  async function stopServer() {
    serverGeneration++;
    pairing.reset();
    releaseBookWaiters();
    if (!server) return;
    var target = server;
    server = null;
    await new Promise(function (resolve) {
      target.close(function () { resolve(); });
      try { target.closeAllConnections(); } catch (ignored) {}
    });
  }

  async function disable() {
    var wasEnabled = settings.enabled;
    settings.enabled = false;
    try {
      saveSettings();
    } catch (error) {
      settings.enabled = wasEnabled;
      stateError = '手机共用设置保存失败：' + (error && error.message ? error.message : '未知错误');
      throw error;
    }
    await stopServer();
    stateError = '';
    return getState();
  }

  async function startIfEnabled() {
    if (!settings.enabled) return getState();
    try {
      await launch();
    } catch (error) {
      // 保留 enabled，用户可在界面看到失败原因并重试。
    }
    return getState();
  }

  async function unpairAll() {
    var previousDevices = settings.devices;
    settings.devices = [];
    try {
      saveSettings();
    } catch (error) {
      settings.devices = previousDevices;
      throw error;
    }
    pairing.clearActiveDevices();
    return getState();
  }

  function setBookChangedHandler(handler) {
    bookChangedHandler = typeof handler === 'function' ? handler : null;
  }

  return {
    settingsPath: settingsPath,
    enable: enable,
    disable: disable,
    startIfEnabled: startIfEnabled,
    refreshPairingCode: pairing.refreshPairingCode,
    unpairAll: unpairAll,
    getState: getState,
    setBookChangedHandler: setBookChangedHandler,
    close: stopServer
  };
}

module.exports = {
  createShareService: createShareService,
  tokenHash: deviceIdentity.tokenHash,
  isPrivateIPv4: network.isPrivateIPv4,
  normalizeSettings: settingsModule.normalizeSettings
};
