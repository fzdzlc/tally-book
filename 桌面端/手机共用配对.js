'use strict';

var deviceIdentity = require('./设备身份.js');
var errors = require('./手机共用错误.js');
var network = require('./手机共用网络.js');

var PAIR_CODE_TTL_MS = 5 * 60 * 1000;
var PAIR_ATTEMPT_WINDOW_MS = 60 * 1000;
var PAIR_ATTEMPT_LIMIT = 12;
var ACTIVE_DEVICE_MS = 12 * 1000;

function createPairingManager(options) {
  options = options || {};
  var settings = options.settings;
  if (!settings) throw new Error('缺少共用设置');
  var clock = typeof options.clock === 'function' ? options.clock : Date.now;
  var saveSettings = typeof options.saveSettings === 'function' ? options.saveSettings : function () {};
  var appVersion = String(options.appVersion || '');
  var serverName = typeof options.serverName === 'function' ? options.serverName : function () { return ''; };
  var pairingCode = '';
  var pairingExpiresAt = 0;
  var pairAttempts = Object.create(null);
  var activeDevices = Object.create(null);

  function refreshPairingCode() {
    pairingCode = deviceIdentity.randomPairingCode();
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
    var key = network.normalizeRemoteAddress(remoteAddress) || 'unknown';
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

  function pairDevice(body, remoteAddress) {
    if (!validPairingCode(body.code, remoteAddress)) {
      throw errors.makeServiceError('PAIR_CODE_INVALID', '配对码错误、已过期，或尝试次数过多');
    }
    var token = deviceIdentity.randomToken();
    var device = {
      id: deviceIdentity.randomDeviceId(),
      name: deviceIdentity.cleanDeviceName(body.deviceName),
      tokenHash: deviceIdentity.tokenHash(token),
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
      serverName: serverName(),
      version: appVersion,
      deviceId: device.id
    };
  }

  function authenticate(authorization) {
    var header = String(authorization || '');
    var match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) return null;
    var hash = deviceIdentity.tokenHash(match[1].trim());
    var device = settings.devices.filter(function (item) {
      return item.tokenHash === hash;
    })[0];
    if (!device) return null;
    activeDevices[device.id] = clock();
    return device;
  }

  function requireAuthentication(authorization) {
    var device = authenticate(authorization);
    if (!device) throw errors.makeServiceError('UNAUTHORIZED', '需要先在电脑端配对');
    return device;
  }

  function activeCount() {
    var cutoff = clock() - ACTIVE_DEVICE_MS;
    var count = 0;
    Object.keys(activeDevices).forEach(function (id) {
      if (activeDevices[id] >= cutoff) count++;
    });
    return count;
  }

  function clearActiveDevices() {
    activeDevices = Object.create(null);
  }

  function reset() {
    pairingCode = '';
    pairingExpiresAt = 0;
    pairAttempts = Object.create(null);
    activeDevices = Object.create(null);
  }

  function getCodeState() {
    return {
      code: pairingCode,
      expiresAt: pairingExpiresAt
    };
  }

  return {
    refreshPairingCode: refreshPairingCode,
    pairDevice: pairDevice,
    authenticate: authenticate,
    requireAuthentication: requireAuthentication,
    activeCount: activeCount,
    clearActiveDevices: clearActiveDevices,
    reset: reset,
    getCodeState: getCodeState
  };
}

module.exports = {
  createPairingManager: createPairingManager
};
