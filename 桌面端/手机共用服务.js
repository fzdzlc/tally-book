'use strict';

var crypto = require('node:crypto');
var fs = require('node:fs');
var http = require('node:http');
var os = require('node:os');
var path = require('node:path');

var SETTINGS_VERSION = 1;
var DEFAULT_PORT = 47831;
var MAX_BODY_BYTES = 5 * 1024 * 1024;
var PAIR_CODE_TTL_MS = 5 * 60 * 1000;
var PAIR_ATTEMPT_WINDOW_MS = 60 * 1000;
var PAIR_ATTEMPT_LIMIT = 12;
var ACTIVE_DEVICE_MS = 12 * 1000;
var URL_KIND_ORDER = {
  computerHotspot: 0,
  wifi: 1,
  lan: 2,
  virtual: 3,
  linkLocal: 4
};

function nowMs() {
  return Date.now();
}

function padCode(value) {
  var text = String(value);
  while (text.length < 6) text = '0' + text;
  return text;
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function randomToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function cleanDeviceName(value) {
  return String(value == null ? '' : value).trim().slice(0, 80) || '手机小账本';
}

function isLoopback(address) {
  return address === '127.0.0.1' || address === '::1';
}

function isPrivateIPv4(address) {
  var parts = String(address || '').split('.').map(Number);
  if (parts.length !== 4 || parts.some(function (part) {
    return !isFinite(part) || part < 0 || part > 255;
  })) return false;
  return parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168) ||
    (parts[0] === 169 && parts[1] === 254);
}

function normalizeRemoteAddress(value) {
  var address = String(value || '');
  if (address.indexOf('::ffff:') === 0) address = address.slice(7);
  return address;
}

function isAllowedHost(value) {
  var host = String(value || '').trim().toLowerCase();
  if (!host) return false;
  if (host.charAt(0) === '[') {
    var end = host.indexOf(']');
    host = end > 0 ? host.slice(1, end) : '';
  } else {
    host = host.split(':')[0];
  }
  if (!host) return false;
  if (host === 'localhost') return true;
  return isLoopback(host) || isPrivateIPv4(host);
}

function isAllowedRemote(value) {
  var address = normalizeRemoteAddress(value);
  if (isLoopback(address)) return true;
  return isPrivateIPv4(address);
}

function classifyInterface(name, address) {
  var interfaceName = String(name || '');
  if (/^169\.254\./.test(address)) return 'linkLocal';
  if (address === '192.168.137.1' ||
      /hotspot|移动热点|wi-?fi\s+direct|无线直连|local area connection\s*\*|本地连接\s*\*/i.test(interfaceName)) {
    return 'computerHotspot';
  }
  if (/vethernet|hyper-?v|virtual|vmware|virtualbox|vbox|docker|wsl|tailscale|zero\s*tier|wireguard|openvpn|vpn|bluetooth|蓝牙|isatap|teredo|^tap\d*$|^tun\d*$/i.test(interfaceName)) {
    return 'virtual';
  }
  if (/(?:^|[^a-z])wlan(?:\s*\d+)?(?:[^a-z]|$)|wi-?fi|wireless|无线局域网|无线网络|无线连接/i.test(interfaceName)) {
    return 'wifi';
  }
  return 'lan';
}

function lanUrls(port, networkInterfaces) {
  var interfaces = (typeof networkInterfaces === 'function' ? networkInterfaces : os.networkInterfaces)();
  var urls = [];
  Object.keys(interfaces).forEach(function (name) {
    (interfaces[name] || []).forEach(function (item) {
      if (!item || item.family !== 'IPv4' || item.internal) return;
      if (!isPrivateIPv4(item.address)) return;
      var url = 'http://' + item.address + ':' + port;
      if (urls.every(function (existing) { return existing.url !== url; })) {
        urls.push({
          name: name,
          address: item.address,
          url: url,
          kind: classifyInterface(name, item.address)
        });
      }
    });
  });
  urls.sort(function (left, right) {
    return URL_KIND_ORDER[left.kind] - URL_KIND_ORDER[right.kind];
  });
  return urls;
}

function createHttpError(status, code, message) {
  var error = new Error(message || code);
  error.status = status;
  error.code = code;
  return error;
}

function normalizeSettings(raw) {
  var settings = {
    version: SETTINGS_VERSION,
    enabled: false,
    port: DEFAULT_PORT,
    serverId: crypto.randomBytes(12).toString('hex'),
    devices: []
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return settings;
  if (raw.enabled === true) settings.enabled = true;
  var port = Number(raw.port);
  if (isFinite(port) && port >= 1024 && port <= 65535) settings.port = Math.floor(port);
  if (typeof raw.serverId === 'string' && /^[a-f0-9]{16,64}$/i.test(raw.serverId)) {
    settings.serverId = raw.serverId;
  }
  var seen = Object.create(null);
  (Array.isArray(raw.devices) ? raw.devices : []).forEach(function (device) {
    if (!device || typeof device !== 'object' || Array.isArray(device)) return;
    var id = String(device.id || '').trim();
    var hash = String(device.tokenHash || '').trim();
    if (!id || id.length > 100 || !/^[a-f0-9]{64}$/i.test(hash) || seen[id]) return;
    seen[id] = true;
    settings.devices.push({
      id: id,
      name: cleanDeviceName(device.name),
      tokenHash: hash,
      createdAt: Math.max(0, Number(device.createdAt) || 0)
    });
  });
  return settings;
}

function readSettings(filePath) {
  var raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return { settings: normalizeSettings(null), error: '' };
    }
    throw error;
  }
  try {
    return { settings: normalizeSettings(JSON.parse(raw)), error: '' };
  } catch (error) {
    try { fs.copyFileSync(filePath, filePath + '.corrupt'); } catch (ignored) {}
    return {
      settings: normalizeSettings(null),
      error: '手机共用设置读取失败，损坏文件已保留为 ' + path.basename(filePath) + '.corrupt'
    };
  }
}

function writeSettings(filePath, settings) {
  var directory = path.dirname(filePath);
  var temporary = filePath + '.tmp-' + process.pid;
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(temporary, JSON.stringify(settings, null, 2), 'utf8');
  fs.renameSync(temporary, filePath);
}

function responseJson(response, status, payload) {
  var body = JSON.stringify(payload == null ? {} : payload);
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Length', Buffer.byteLength(body));
  response.end(body);
}

function responseEmpty(response, status) {
  response.statusCode = status;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.end();
}

function readJsonBody(request) {
  return new Promise(function (resolve, reject) {
    var chunks = [];
    var size = 0;
    var settled = false;

    function fail(error) {
      if (settled) return;
      settled = true;
      reject(error);
    }

    request.on('data', function (chunk) {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        fail(createHttpError(413, 'BODY_TOO_LARGE', '请求内容不能超过 5 MB'));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', function () {
      if (settled) return;
      settled = true;
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        var parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('JSON 对象格式不正确');
        }
        resolve(parsed);
      } catch (error) {
        reject(createHttpError(400, 'BODY_INVALID', error.message || '请求内容不是有效 JSON'));
      }
    });
    request.on('error', fail);
  });
}

function requireJsonContentType(request) {
  var type = String(request.headers['content-type'] || '').toLowerCase();
  if (type.indexOf('application/json') !== 0) {
    throw createHttpError(415, 'CONTENT_TYPE_REQUIRED', '请求必须是 application/json');
  }
}

function createShareService(options) {
  options = options || {};
  var store = options.store;
  if (!store || typeof store.read !== 'function') throw new Error('缺少账本存储');
  var settingsPath = path.resolve(String(options.settingsPath || ''));
  var appVersion = String(options.appVersion || '');
  var clock = typeof options.now === 'function' ? options.now : nowMs;
  var networkInterfaces = typeof options.networkInterfaces === 'function'
    ? options.networkInterfaces
    : os.networkInterfaces;
  var stateError = '';
  var settings;
  try {
    var settingsResult = readSettings(settingsPath);
    settings = settingsResult.settings;
    if (settingsResult.error) stateError = settingsResult.error;
  } catch (error) {
    settings = normalizeSettings(null);
    stateError = '手机共用设置读取失败：' + (error && error.message ? error.message : '未知错误');
  }
  var server = null;
  var starting = null;
  var startingGeneration = 0;
  var serverGeneration = 0;
  var pairingCode = '';
  var pairingExpiresAt = 0;
  var pairAttempts = Object.create(null);
  var activeDevices = Object.create(null);
  var bookChangedHandler = null;

  function saveSettings() {
    writeSettings(settingsPath, settings);
  }

  function pruneActive() {
    var cutoff = clock() - ACTIVE_DEVICE_MS;
    Object.keys(activeDevices).forEach(function (id) {
      if (activeDevices[id] < cutoff) delete activeDevices[id];
    });
  }

  function getState() {
    var urls = settings.enabled ? lanUrls(settings.port, networkInterfaces) : [];
    var activeCount = 0;
    var cutoff = clock() - ACTIVE_DEVICE_MS;
    Object.keys(activeDevices).forEach(function (id) {
      if (activeDevices[id] >= cutoff) activeCount++;
    });
    return {
      enabled: !!settings.enabled,
      running: !!(server && server.listening),
      port: settings.port,
      serverId: settings.serverId,
      urls: urls,
      recommendedUrl: urls.length ? urls[0].url : '',
      pairingCode: server && server.listening ? pairingCode : '',
      pairingCodeExpiresAt: server && server.listening ? pairingExpiresAt : 0,
      devices: settings.devices.map(function (device) {
        return { id: device.id, name: device.name, createdAt: device.createdAt };
      }),
      activeDevices: activeCount,
      error: stateError
    };
  }

  function refreshPairingCode() {
    pairingCode = padCode(crypto.randomInt(0, 1000000));
    pairingExpiresAt = clock() + PAIR_CODE_TTL_MS;
    pairAttempts = Object.create(null);
    return {
      code: pairingCode,
      expiresAt: pairingExpiresAt
    };
  }

  function validPairingCode(code, remoteAddress) {
    var now = clock();
    if (!pairingCode || now > pairingExpiresAt) return false;
    var key = normalizeRemoteAddress(remoteAddress) || 'unknown';
    var attempts = (pairAttempts[key] || []).filter(function (stamp) {
      return now - stamp < PAIR_ATTEMPT_WINDOW_MS;
    });
    if (attempts.length >= PAIR_ATTEMPT_LIMIT) {
      pairAttempts[key] = attempts;
      return false;
    }
    attempts.push(now);
    pairAttempts[key] = attempts;
    return String(code == null ? '' : code).trim() === pairingCode;
  }

  function authenticate(request) {
    var header = String(request.headers.authorization || '');
    var match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) return null;
    var hash = tokenHash(match[1].trim());
    var device = settings.devices.filter(function (item) {
      return item.tokenHash === hash;
    })[0];
    if (!device) return null;
    activeDevices[device.id] = clock();
    return device;
  }

  function requireAuth(request) {
    var device = authenticate(request);
    if (!device) throw createHttpError(401, 'UNAUTHORIZED', '需要先在电脑端配对');
    return device;
  }

  function pairDevice(body, remoteAddress) {
    if (!validPairingCode(body.code, remoteAddress)) {
      throw createHttpError(401, 'PAIR_CODE_INVALID', '配对码错误、已过期，或尝试次数过多');
    }
    var token = randomToken();
    var device = {
      id: crypto.randomBytes(12).toString('hex'),
      name: cleanDeviceName(body.deviceName),
      tokenHash: tokenHash(token),
      createdAt: clock()
    };
    settings.devices.push(device);
    try {
      saveSettings();
    } catch (error) {
      settings.devices = settings.devices.filter(function (item) { return item.id !== device.id; });
      throw error;
    }
    refreshPairingCode();
    return {
      token: token,
      serverId: settings.serverId,
      serverName: os.hostname(),
      version: appVersion,
      deviceId: device.id
    };
  }

  async function handleRequest(request, response) {
    if (!isAllowedRemote(request.socket && request.socket.remoteAddress)) {
      responseJson(response, 403, { error: 'REMOTE_NOT_ALLOWED', message: '只允许可信局域网访问' });
      return;
    }
    if (!isAllowedHost(request.headers.host)) {
      responseJson(response, 403, { error: 'HOST_NOT_ALLOWED', message: '请求地址不被允许' });
      return;
    }

    var requestUrl;
    try {
      requestUrl = new URL(request.url || '/', 'http://localhost');
    } catch (error) {
      responseJson(response, 400, { error: 'URL_INVALID', message: '请求地址不正确' });
      return;
    }
    var pathname = requestUrl.pathname;

    if (request.method === 'GET' && pathname === '/api/hello') {
      responseJson(response, 200, {
        app: '小账本',
        serverId: settings.serverId,
        serverName: os.hostname(),
        version: appVersion
      });
      return;
    }

    if (request.method === 'POST' && pathname === '/api/pair') {
      requireJsonContentType(request);
      var pairBody = await readJsonBody(request);
      responseJson(response, 200, pairDevice(pairBody, request.socket && request.socket.remoteAddress));
      return;
    }

    if (request.method === 'GET' && pathname === '/api/book') {
      requireAuth(request);
      var snapshot = store.read();
      if (!snapshot.exists) throw createHttpError(503, 'BOOK_MISSING', '电脑上还没有可共用的账本');
      var since = Number(requestUrl.searchParams.get('since'));
      if (isFinite(since) && since > 0 && since === snapshot.revision) {
        responseEmpty(response, 204);
        return;
      }
      responseJson(response, 200, {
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
      requireAuth(request);
      requireJsonContentType(request);
      var patchBody = await readJsonBody(request);
      requireAuth(request);
      var result = store.applyPatch(patchBody.patch || patchBody, {
        expectedRevision: patchBody.expectedRevision
      });
      if (result.changed && typeof bookChangedHandler === 'function') {
        bookChangedHandler(result);
      }
      responseJson(response, 200, result);
      return;
    }

    if (request.method === 'POST' && pathname === '/api/book/clear') {
      requireAuth(request);
      requireJsonContentType(request);
      var clearBody = await readJsonBody(request);
      requireAuth(request);
      var cleared = store.clear(clearBody.expectedRevision);
      if (cleared.changed && typeof bookChangedHandler === 'function') {
        bookChangedHandler(cleared);
      }
      responseJson(response, 200, cleared);
      return;
    }

    responseJson(response, 404, { error: 'NOT_FOUND', message: '没有这个接口' });
  }

  function handleError(response, error) {
    if (response.headersSent) {
      response.end();
      return;
    }
    var statusByCode = {
      PATCH_INVALID: 400,
      BOOK_INVALID: 400,
      BOOK_MISSING: 404,
      BOOK_STALE: 409,
      CLEAR_REVISION_REQUIRED: 400,
      BOOK_CORRUPT: 500
    };
    var code = error && error.code ? error.code : 'INTERNAL';
    var status = error && error.status ? error.status : (statusByCode[code] || 500);
    var known = !!(error && (error.status || statusByCode[code]));
    var payload = {
      error: code,
      message: known && error.message ? error.message : '服务异常'
    };
    if (code === 'BOOK_STALE') {
      payload.revision = error.revision;
      payload.book = error.book;
      payload.deletedEntries = error.deletedEntries || [];
      payload.deletedPlans = error.deletedPlans || [];
    }
    responseJson(response, status, payload);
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
          handleError(response, error);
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
          // 启动过程中用户已关闭共用：立即关闭候选服务，绝不让它在后台继续监听。
          try { candidate.close(); } catch (ignored) {}
          try { candidate.closeAllConnections(); } catch (ignored) {}
          if (startingGeneration === generation) starting = null;
          resolve(getState());
          return;
        }
        server = candidate;
        if (startingGeneration === generation) starting = null;
        refreshPairingCode();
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
    pairingCode = '';
    pairingExpiresAt = 0;
    pairAttempts = Object.create(null);
    activeDevices = Object.create(null);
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
    activeDevices = Object.create(null);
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
    refreshPairingCode: refreshPairingCode,
    unpairAll: unpairAll,
    getState: getState,
    setBookChangedHandler: setBookChangedHandler,
    close: stopServer
  };
}

module.exports = {
  createShareService: createShareService,
  tokenHash: tokenHash,
  isPrivateIPv4: isPrivateIPv4,
  normalizeSettings: normalizeSettings
};
