'use strict';

var assert = require('assert');
var fs = require('node:fs');
var os = require('node:os');
var path = require('node:path');

var dataDirectory = require('../桌面端/数据目录.js');
var tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-book-data-path-'));

function write(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text, 'utf8');
}

try {
  var appData = path.join(tempRoot, 'appdata');
  var installDir = path.join(tempRoot, '小账本', 'tally-book');
  var oldStorage = path.join(appData, '小账本', 'Local Storage', 'leveldb', '000003.log');
  write(oldStorage, 'old-ledger');
  write(path.join(appData, '小账本', 'Local State'), 'local-state');
  fs.mkdirSync(installDir, { recursive: true });

  var first = dataDirectory.resolveUserDataPath({
    appData: appData,
    execPath: path.join(installDir, '小账本.exe'),
    isPackaged: true,
    isSmokeTest: false,
    smokePath: ''
  });
  assert.strictEqual(first.path, path.join(tempRoot, '小账本', '账本数据'));
  assert.strictEqual(first.migrated, true);
  assert.strictEqual(first.fallback, false);
  assert.strictEqual(
    fs.readFileSync(path.join(first.path, 'Local Storage', 'leveldb', '000003.log'), 'utf8'),
    'old-ledger'
  );
  assert.ok(fs.existsSync(oldStorage), '旧数据应继续保留');

  var second = dataDirectory.resolveUserDataPath({
    appData: appData,
    execPath: path.join(installDir, '小账本.exe'),
    isPackaged: true,
    isSmokeTest: false,
    smokePath: ''
  });
  assert.strictEqual(second.path, first.path);
  assert.strictEqual(second.migrated, false);

  var fallback = dataDirectory.resolveUserDataPath({
    appData: appData,
    execPath: path.join(tempRoot, '不存在', 'app', '小账本.exe'),
    isPackaged: true,
    isSmokeTest: false,
    smokePath: ''
  });
  assert.strictEqual(fallback.path, path.join(appData, '小账本'));
  assert.strictEqual(fallback.fallback, true);

  var brokenRoot = path.join(tempRoot, 'broken');
  var brokenAppData = path.join(brokenRoot, 'appdata');
  var brokenInstall = path.join(brokenRoot, '小账本', 'tally-book');
  write(path.join(brokenAppData, '小账本', 'Local Storage', 'leveldb', '000003.log'), 'old-ledger');
  fs.mkdirSync(path.join(brokenRoot, '小账本', '账本数据'), { recursive: true });
  fs.mkdirSync(brokenInstall, { recursive: true });
  var broken = dataDirectory.resolveUserDataPath({
    appData: brokenAppData,
    execPath: path.join(brokenInstall, '小账本.exe'),
    isPackaged: true,
    isSmokeTest: false,
    smokePath: ''
  });
  assert.strictEqual(broken.path, path.join(brokenAppData, '小账本'));
  assert.strictEqual(broken.fallback, true);

  console.log('✓ 数据目录：首次迁移到程序隔壁，旧数据保留，后续启动复用');
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
