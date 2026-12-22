'use strict';

var crypto = require('node:crypto');

function tokenHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function randomToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function randomDeviceId() {
  return crypto.randomBytes(12).toString('hex');
}

function padCode(value) {
  var text = String(value);
  while (text.length < 6) text = '0' + text;
  return text;
}

function randomPairingCode() {
  return padCode(crypto.randomInt(0, 1000000));
}

function cleanDeviceName(value) {
  return String(value == null ? '' : value).trim().slice(0, 80) || '手机小账本';
}

module.exports = {
  tokenHash: tokenHash,
  randomToken: randomToken,
  randomDeviceId: randomDeviceId,
  randomPairingCode: randomPairingCode,
  cleanDeviceName: cleanDeviceName
};
