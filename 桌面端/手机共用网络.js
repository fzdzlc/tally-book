'use strict';

var os = require('node:os');

var URL_KIND_ORDER = {
  computerHotspot: 0,
  wifi: 1,
  lan: 2,
  virtual: 3,
  linkLocal: 4
};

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

function hostName() {
  return os.hostname();
}

module.exports = {
  isLoopback: isLoopback,
  isPrivateIPv4: isPrivateIPv4,
  normalizeRemoteAddress: normalizeRemoteAddress,
  isAllowedHost: isAllowedHost,
  isAllowedRemote: isAllowedRemote,
  classifyInterface: classifyInterface,
  lanUrls: lanUrls,
  hostName: hostName
};
