'use strict';

var http = require('node:http');
var path = require('node:path');

var HTTP = require('./手机共用HTTP.js');
var deviceIdentity = require('./设备身份.js');
var network = require('./手机共用网络.js');
var settingsModule = require('./手机共用设置.js');
var pairingModule = require('./手机共用配对.js');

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
        version: appVersion
      });
      return;
    }

    if (request.method === 'POST' && pathname === '/api/pair') {
      HTTP.requireJsonContentType(request);
      var pairBody = await HTTP.readJsonBody(request);
      HTTP.responseJson(
        response,
        200,
        pairing.pairDevice(pairBody, request.socket && request.socket.remoteAddress)
      );
      return;
    }

    if (request.method === 'GET' && pathname === '/api/book') {
      pairing.requireAuthentication(request.headers.authorization);
      var snapshot = store.read();
      if (!snapshot.exists) throw HTTP.createHttpError(503, 'BOOK_MISSING', '电脑上还没有可共用的账本');
      var since = Number(requestUrl.searchParams.get('since'));
      if (isFinite(since) && since > 0 && since === snapshot.revision) {
        HTTP.responseEmpty(response, 204);
        return;
      }
      HTTP.responseJson(response, 200, {
        exists: true,
        revision: snapshot.revision,
        updatedAt: snapshot.updatedAt,
        book: snapshot.book,
        deletedEntries: snapshot.deletedEntries || [],
        deletedPlans: snapshot.deletedPlans || []
      });
      return;
    }

    if (request.method === 'POST' && pathname === '/api/book/apply') {
      pairing.requireAuthentication(request.headers.authorization);
      HTTP.requireJsonContentType(request);
      var patchBody = await HTTP.readJsonBody(request);
      pairing.requireAuthentication(request.headers.authorization);
      var result = store.applyPatch(patchBody.patch || patchBody, {
        expectedRevision: patchBody.expectedRevision
      });
      if (result.changed && typeof bookChangedHandler === 'function') {
        bookChangedHandler(result);
      }
      HTTP.responseJson(response, 200, result);
      return;
    }

    if (request.method === 'POST' && pathname === '/api/book/clear') {
      pairing.requireAuthentication(request.headers.authorization);
      HTTP.requireJsonContentType(request);
      var clearBody = await HTTP.readJsonBody(request);
      pairing.requireAuthentication(request.headers.authorization);
      var cleared = store.clear(clearBody.expectedRevision);
      if (cleared.changed && typeof bookChangedHandler === 'function') {
        bookChangedHandler(cleared);
      }
      HTTP.responseJson(response, 200, cleared);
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
      candidate.maxRequestsPerSocket = 100;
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
