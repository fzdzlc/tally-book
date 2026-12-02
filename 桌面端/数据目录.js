'use strict';

var fs = require('node:fs');
var path = require('node:path');

var SKIP_NAMES = {
  'SingletonLock': true,
  'SingletonCookie': true,
  'SingletonSocket': true,
  'Cache': true,
  'Code Cache': true,
  'GPUCache': true,
  'GPUPersistentCache': true,
  'DawnGraphiteCache': true,
  'DawnWebGPUCache': true,
  'GrShaderCache': true,
  'ShaderCache': true,
  'Crashpad': true,
  'blob_storage': true
};

function copyTree(source, destination) {
  fs.mkdirSync(destination, { recursive: true });
  fs.readdirSync(source, { withFileTypes: true }).forEach(function (entry) {
    if (SKIP_NAMES[entry.name] || entry.isSymbolicLink()) return;
    var from = path.join(source, entry.name);
    var to = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      copyTree(from, to);
    } else if (entry.isFile() && !fs.existsSync(to)) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
  });
}

function canWrite(directory) {
  var probe = path.join(directory, '.tally-write-test-' + process.pid);
  try {
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return true;
  } catch (error) {
    try { fs.unlinkSync(probe); } catch (ignored) {}
    return false;
  }
}

function resolveUserDataPath(options) {
  var appData = options.appData;
  var fallbackPath = path.join(appData, '小账本');
  var result = {
    path: fallbackPath,
    fallbackPath: fallbackPath,
    migrated: false,
    fallback: true
  };

  if (options.isSmokeTest && options.smokePath) {
    result.path = path.resolve(options.smokePath);
    result.fallback = false;
    return result;
  }
  if (!options.isPackaged) return result;

  var installDir = path.dirname(options.execPath);
  var parentDir = path.dirname(installDir);
  var dataPath = path.join(parentDir, '账本数据');
  result.path = dataPath;
  result.fallback = false;

  if (!fs.existsSync(parentDir)) {
    result.path = fallbackPath;
    result.fallback = true;
    return result;
  }
  if (!canWrite(parentDir)) {
    result.path = fallbackPath;
    result.fallback = true;
    return result;
  }
  var oldStorage = path.join(fallbackPath, 'Local Storage');
  if (fs.existsSync(dataPath)) {
    if (fs.existsSync(path.join(dataPath, 'Local Storage')) || !fs.existsSync(oldStorage)) {
      return result;
    }
    result.path = fallbackPath;
    result.fallback = true;
    return result;
  }
  if (!fs.existsSync(oldStorage)) return result;

  var staging = path.join(parentDir, '.账本数据迁移-' + process.pid);
  try {
    fs.rmSync(staging, { recursive: true, force: true });
    copyTree(fallbackPath, staging);
    fs.renameSync(staging, dataPath);
    result.migrated = true;
  } catch (error) {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch (ignored) {}
    result.path = fallbackPath;
    result.fallback = true;
  }
  return result;
}

module.exports = {
  resolveUserDataPath: resolveUserDataPath,
  copyTree: copyTree
};
