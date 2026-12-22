'use strict';

var fs = require('node:fs');
var path = require('node:path');

var deviceIdentity = require('./设备身份.js');

var SETTINGS_VERSION = 1;
var DEFAULT_PORT = 47831;

function normalizeSettings(raw) {
  var settings = {
    version: SETTINGS_VERSION,
    enabled: false,
    port: DEFAULT_PORT,
    serverId: deviceIdentity.randomDeviceId(),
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
      name: deviceIdentity.cleanDeviceName(device.name),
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

module.exports = {
  SETTINGS_VERSION: SETTINGS_VERSION,
  DEFAULT_PORT: DEFAULT_PORT,
  normalizeSettings: normalizeSettings,
  readSettings: readSettings,
  writeSettings: writeSettings
};
