'use strict';

var assert = require('assert');
var fs = require('node:fs');
var http = require('node:http');
var net = require('node:net');
var os = require('node:os');
var path = require('node:path');

var bookStoreModule = require('../桌面端/账本存储.js');
var shareCore = require('../桌面端/账本核心.js');
var shareModule = require('../桌面端/手机共用服务.js');
var deviceIdentity = require('../桌面端/设备身份.js');
var shareHttp = require('../桌面端/手机共用HTTP.js');
var shareNetwork = require('../桌面端/手机共用网络.js');
var sharePairing = require('../桌面端/手机共用配对.js');
var shareSettings = require('../桌面端/手机共用设置.js');
var tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-book-share-'));

function entry(id, amount) {
  return {
    id: id,
    amount: amount,
    type: 'expense',
    accountId: 'account-default',
    merchant: '',
    date: '2026-11-23',
    time: '',
    category: 'food',
    note: '测试',
    source: 'manual',
    edited: false,
    createdAt: 1
  };
}

function account(id, name, initialBalance) {
  return {
    id: id,
    name: name,
    initialBalance: initialBalance,
    createdAt: 1
  };
}

function writeHeaders(authentication) {
  return Object.assign({
    'Content-Type': 'application/json',
    'X-Tally-Book-Version': String(shareCore.BOOK_VERSION)
  }, authentication);
}

function freePort() {
  return new Promise(function (resolve, reject) {
    var probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', function () {
      var port = probe.address().port;
      probe.close(function () { resolve(port); });
    });
  });
}

// ---- 边界直测：网络、设置、HTTP 与配对状态可脱离服务器单独使用 ----
assert.strictEqual(shareNetwork.isPrivateIPv4('192.168.1.20'), true);
assert.strictEqual(shareNetwork.isPrivateIPv4('8.8.8.8'), false);
assert.strictEqual(shareNetwork.isAllowedHost('127.0.0.1:47831'), true);
assert.strictEqual(shareNetwork.isAllowedHost('evil.example:47831'), false);
var directSettings = shareSettings.normalizeSettings({
  enabled: true,
  port: 49000,
  serverId: '0123456789abcdef01234567',
  devices: []
});
var directSettingsPath = path.join(tempRoot, '直接边界', 'settings.json');
var directNow = 1000;
var directPairing = sharePairing.createPairingManager({
  settings: directSettings,
  clock: function () { return directNow; },
  saveSettings: function () { shareSettings.writeSettings(directSettingsPath, directSettings); },
  appVersion: '1.2.0',
  serverName: function () { return '测试电脑'; }
});
var directCode = directPairing.refreshPairingCode();
var directPaired = directPairing.pairDevice({
  code: directCode.code,
  deviceName: '边界测试手机'
}, '192.168.1.9');
assert.strictEqual(directPaired.serverName, '测试电脑');
assert.strictEqual(directPairing.requireAuthentication('Bearer ' + directPaired.token).name, '边界测试手机');
assert.strictEqual(directPairing.activeCount(), 1);
assert.strictEqual(deviceIdentity.tokenHash(directPaired.token), directSettings.devices[0].tokenHash);
assert.strictEqual(shareModule.tokenHash(directPaired.token), directSettings.devices[0].tokenHash);
assert.throws(function () {
  directPairing.requireAuthentication('Bearer invalid');
}, function (error) {
  return error && error.code === 'UNAUTHORIZED' && error.status === undefined;
});
directPairing.reset();
assert.strictEqual(directPairing.activeCount(), 0);
assert.strictEqual(directPairing.getCodeState().code, '');
var httpError = shareHttp.createHttpError(413, 'BODY_TOO_LARGE', '测试错误');
assert.strictEqual(httpError.status, 413);
assert.strictEqual(httpError.code, 'BODY_TOO_LARGE');

(async function () {
  try {
    var port = await freePort();
    var settingsPath = path.join(tempRoot, '账本数据', '手机共用设置.json');
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify({
      version: 1,
      enabled: false,
      port: port,
      serverId: '0123456789abcdef01234567',
      devices: []
    }), 'utf8');

    var store = bookStoreModule.createBookStore({
      filePath: path.join(tempRoot, '账本数据', '账本.json')
    });
    store.initialize({
      v: shareCore.BOOK_VERSION,
      entries: [entry('seed', 8)],
      checkins: [],
      plans: [],
      accounts: [account('account-default', '默认账户', 0)]
    });
    var changedRevisions = [];
    var legacyBookFlag = false;
    // 包一层只读视图：模拟"电脑上还放着旧版本账本"的极端情况
    var storeView = {
      filePath: store.filePath,
      read: function () {
        var snapshot = store.read();
        if (legacyBookFlag && snapshot && snapshot.book) {
          snapshot.book = Object.assign({}, snapshot.book, { v: 4 });
        }
        return snapshot;
      },
      applyPatch: function (patch, options) { return store.applyPatch(patch, options); },
      clear: function (revision) { return store.clear(revision); }
    };
    var currentInterfaces = {
      '以太网': [{ address: '10.34.128.32', family: 'IPv4', internal: false }],
      'WLAN': [{ address: '192.168.43.88', family: 'IPv4', internal: false }],
      'vEthernet (MyApps vSwitch)': [{ address: '172.17.80.1', family: 'IPv4', internal: false }],
      '蓝牙网络连接': [{ address: '169.254.10.2', family: 'IPv4', internal: false }]
    };
    var service = shareModule.createShareService({
      store: storeView,
      settingsPath: settingsPath,
      appVersion: '1.2.0',
      networkInterfaces: function () { return currentInterfaces; }
    });
    service.setBookChangedHandler(function (result) {
      changedRevisions.push(result.revision);
    });

    var initial = await service.enable();
    assert.strictEqual(initial.enabled, true);
    assert.strictEqual(initial.running, true);
    assert.ok(/^\d{6}$/.test(initial.pairingCode));
    assert.ok(initial.pairingCodeExpiresAt > Date.now());
    assert.deepStrictEqual(initial.urls.map(function (item) { return item.kind; }),
      ['wifi', 'lan', 'virtual', 'linkLocal']);
    assert.strictEqual(initial.urls[0].name, 'WLAN');
    assert.strictEqual(initial.recommendedUrl, 'http://192.168.43.88:' + port);

    currentInterfaces = {
      '以太网': [{ address: '10.34.128.32', family: 'IPv4', internal: false }],
      '本地连接* 12': [{ address: '192.168.137.1', family: 'IPv4', internal: false }],
      'vEthernet (MyApps vSwitch)': [{ address: '172.17.80.1', family: 'IPv4', internal: false }]
    };
    var hotspotState = service.getState();
    assert.deepStrictEqual(hotspotState.urls.map(function (item) { return item.kind; }),
      ['computerHotspot', 'lan', 'virtual']);
    assert.strictEqual(hotspotState.urls[0].name, '本地连接* 12');
    assert.strictEqual(hotspotState.recommendedUrl, 'http://192.168.137.1:' + port);

    currentInterfaces = {
      '以太网': [{ address: '10.34.128.32', family: 'IPv4', internal: false }],
      '移动热点': [{ address: '192.168.42.1', family: 'IPv4', internal: false }]
    };
    var namedHotspotState = service.getState();
    assert.deepStrictEqual(namedHotspotState.urls.map(function (item) { return item.kind; }),
      ['computerHotspot', 'lan']);
    assert.strictEqual(namedHotspotState.recommendedUrl, 'http://192.168.42.1:' + port);

    currentInterfaces = {
      '蓝牙网络连接': [{ address: '169.254.10.2', family: 'IPv4', internal: false }]
    };
    var linkLocalState = service.getState();
    assert.deepStrictEqual(linkLocalState.urls.map(function (item) { return item.kind; }),
      ['linkLocal']);
    assert.strictEqual(linkLocalState.recommendedUrl, 'http://169.254.10.2:' + port);

    currentInterfaces = {};
    var noAddressState = service.getState();
    assert.deepStrictEqual(noAddressState.urls, []);
    assert.strictEqual(noAddressState.recommendedUrl, '');

    currentInterfaces = {
      '以太网': [{ address: '10.34.128.32', family: 'IPv4', internal: false }],
      'WLAN': [{ address: '192.168.43.88', family: 'IPv4', internal: false }],
      'vEthernet (MyApps vSwitch)': [{ address: '172.17.80.1', family: 'IPv4', internal: false }],
      '蓝牙网络连接': [{ address: '169.254.10.2', family: 'IPv4', internal: false }]
    };

    var baseUrl = 'http://127.0.0.1:' + port;
    var hello = await fetch(baseUrl + '/api/hello');
    assert.strictEqual(hello.status, 200);
    var helloBody = await hello.json();
    assert.strictEqual(helloBody.app, '小账本');
    assert.strictEqual(helloBody.bookVersion, 5);
    assert.deepStrictEqual(helloBody.capabilities.bookVersions, [5]);
    assert.deepStrictEqual(helloBody.capabilities.writeBookVersions, [5]);
    assert.strictEqual(helloBody.capabilities.accountSync, true);

    var unauthorized = await fetch(baseUrl + '/api/book');
    assert.strictEqual(unauthorized.status, 401);

    var badHostStatus = await new Promise(function (resolve, reject) {
      var request = http.request({
        hostname: '127.0.0.1',
        port: port,
        path: '/api/hello',
        headers: { Host: 'evil.example.com' }
      }, function (response) {
        response.resume();
        resolve(response.statusCode);
      });
      request.on('error', reject);
      request.end();
    });
    assert.strictEqual(badHostStatus, 403, '非 IP/localhost 的 Host 必须拒绝');

    var wrongContentType = await fetch(baseUrl + '/api/pair', {
      method: 'POST',
      body: JSON.stringify({ code: '000000', deviceName: '测试手机' })
    });
    assert.strictEqual(wrongContentType.status, 415, '非 JSON 请求必须拒绝');

    var badPair = await fetch(baseUrl + '/api/pair', {
      method: 'POST',
      headers: writeHeaders(),
      body: JSON.stringify({ code: '000000', deviceName: '测试手机' })
    });
    assert.strictEqual(badPair.status, 401);

    // 旧 APK 连配对都不给：没有版本头的配对请求直接得到升级提示
    var outdatedPair = await fetch(baseUrl + '/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: initial.pairingCode, deviceName: '旧版手机' })
    });
    assert.strictEqual(outdatedPair.status, 409);
    var outdatedPairBody = await outdatedPair.json();
    assert.strictEqual(outdatedPairBody.error, 'CLIENT_OUTDATED');
    assert.strictEqual(outdatedPairBody.bookVersion, 5);
    assert.strictEqual(outdatedPairBody.readOnly, true);
    assert.deepStrictEqual(outdatedPairBody.capabilities.bookVersions, [5]);
    assert.strictEqual(service.getState().devices.length, 0, '旧 APK 不能配对成功');

    var pair = await fetch(baseUrl + '/api/pair', {
      method: 'POST',
      headers: writeHeaders(),
      body: JSON.stringify({ code: initial.pairingCode, deviceName: '测试手机' })
    });
    assert.strictEqual(pair.status, 200);
    var paired = await pair.json();
    assert.ok(paired.token && paired.token.length > 20);
    assert.strictEqual(paired.serverId, initial.serverId);
    assert.strictEqual(paired.bookVersion, 5);
    assert.deepStrictEqual(paired.capabilities.writeBookVersions, [5]);
    assert.strictEqual(service.getState().devices.length, 1);
    var savedSettings = fs.readFileSync(settingsPath, 'utf8');
    assert.ok(savedSettings.indexOf(paired.token) < 0, '设置文件不能保存明文令牌');
    assert.ok(savedSettings.indexOf('tokenHash') >= 0);

    // 新协议：读写都必须带版本头；legacyHeaders 专门模拟没有这个头的旧 APK
    var legacyHeaders = { Authorization: 'Bearer ' + paired.token };
    var headers = Object.assign({
      'X-Tally-Book-Version': String(shareCore.BOOK_VERSION)
    }, legacyHeaders);
    var firstBook = await fetch(baseUrl + '/api/book', { headers: headers });
    assert.strictEqual(firstBook.status, 200);
    var firstSnapshot = await firstBook.json();
    assert.strictEqual(firstSnapshot.bookVersion, 5);
    assert.strictEqual(firstSnapshot.book.v, 5);
    assert.strictEqual(firstSnapshot.capabilities.accountSync, true);
    assert.strictEqual(firstSnapshot.revision, 1);
    assert.strictEqual(firstSnapshot.book.entries.length, 1);
    assert.strictEqual(firstSnapshot.book.accounts.length, 1);
    assert.deepStrictEqual(firstSnapshot.deletedEntries, []);
    assert.deepStrictEqual(firstSnapshot.deletedPlans, []);
    assert.deepStrictEqual(firstSnapshot.deletedAccounts, []);

    // hello 只做版本发现：任何客户端都能问，但拿不到账本内容
    assert.strictEqual(helloBody.book, undefined, 'hello 不能返回账本内容');
    assert.strictEqual(helloBody.revision, undefined);

    // 旧 APK 的读请求同样被挡住：没有版本头就读不到任何账本内容
    var legacyRead = await fetch(baseUrl + '/api/book', { headers: legacyHeaders });
    assert.strictEqual(legacyRead.status, 409);
    var legacyReadBody = await legacyRead.json();
    assert.strictEqual(legacyReadBody.error, 'CLIENT_OUTDATED');
    assert.strictEqual(legacyReadBody.bookVersion, 5);
    assert.strictEqual(legacyReadBody.readOnly, true);
    assert.deepStrictEqual(legacyReadBody.capabilities.bookVersions, [5]);
    assert.strictEqual(legacyReadBody.book, undefined, '旧 APK 必须读不到账本内容');

    var oldHeaderRead = await fetch(baseUrl + '/api/book', {
      headers: Object.assign({ 'X-Tally-Book-Version': '4' }, legacyHeaders)
    });
    assert.strictEqual(oldHeaderRead.status, 409);
    assert.strictEqual((await oldHeaderRead.json()).error, 'CLIENT_OUTDATED');

    var legacyReadWait = await fetch(baseUrl + '/api/book/wait?since=0&wait=500', {
      headers: legacyHeaders
    });
    assert.strictEqual(legacyReadWait.status, 409);
    assert.strictEqual((await legacyReadWait.json()).error, 'CLIENT_OUTDATED');
    assert.strictEqual(store.read().revision, 1, '被拒的读请求不能改动账本');

    // 电脑上万一还是 v4 账本，读接口也不能把旧结构发出去
    legacyBookFlag = true;
    var legacyBookRead = await fetch(baseUrl + '/api/book', { headers: headers });
    assert.strictEqual(legacyBookRead.status, 409);
    var legacyBookBody = await legacyBookRead.json();
    assert.strictEqual(legacyBookBody.error, 'CLIENT_OUTDATED');
    assert.strictEqual(legacyBookBody.book, undefined, '旧账本结构不能返回给手机端');
    legacyBookFlag = false;
    var restoredRead = await (await fetch(baseUrl + '/api/book', { headers: headers })).json();
    assert.strictEqual(restoredRead.book.v, 5, '账本恢复 v5 后必须能正常读取');

    // 旧协议客户端不带版本头，即使补丁本身符合 v5，也不能写入或清空账本。
    var rawBeforeOldClient = fs.readFileSync(store.filePath, 'utf8');
    var legacyApply = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, legacyHeaders),
      body: JSON.stringify({
        patch: {
          entries: { add: [{ value: entry('legacy-overwrite', 99) }], update: [], remove: [] },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    assert.strictEqual(legacyApply.status, 409);
    var legacyApplyBody = await legacyApply.json();
    assert.strictEqual(legacyApplyBody.error, 'CLIENT_OUTDATED');
    assert.strictEqual(legacyApplyBody.readOnly, true);
    assert.strictEqual(legacyApplyBody.bookVersion, 5);
    assert.deepStrictEqual(legacyApplyBody.capabilities.writeBookVersions, [5]);
    assert.strictEqual(fs.readFileSync(store.filePath, 'utf8'), rawBeforeOldClient,
      '旧客户端写入失败不能改动 v5 原文件');

    var oldVersionHeader = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: Object.assign({
        'Content-Type': 'application/json',
        'X-Tally-Book-Version': '4'
      }, legacyHeaders),
      body: JSON.stringify({
        patch: {
          entries: { add: [{ value: entry('old-header-overwrite', 88) }], update: [], remove: [] },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    assert.strictEqual(oldVersionHeader.status, 409);
    assert.strictEqual((await oldVersionHeader.json()).error, 'CLIENT_OUTDATED');

    var legacyClear = await fetch(baseUrl + '/api/book/clear', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, legacyHeaders),
      body: JSON.stringify({ expectedRevision: 1 })
    });
    assert.strictEqual(legacyClear.status, 409);
    assert.strictEqual((await legacyClear.json()).error, 'CLIENT_OUTDATED');
    assert.strictEqual(fs.readFileSync(store.filePath, 'utf8'), rawBeforeOldClient,
      '旧客户端清空失败不能改动 v5 原文件');
    assert.strictEqual(store.read().revision, 1);

    // 缺版本头的清空即使修订号也过期，也必须先得到升级提示，不能报成 BOOK_STALE。
    var legacyStaleClear = await fetch(baseUrl + '/api/book/clear', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, legacyHeaders),
      body: JSON.stringify({ expectedRevision: 999 })
    });
    assert.strictEqual(legacyStaleClear.status, 409);
    var legacyStaleClearBody = await legacyStaleClear.json();
    assert.strictEqual(legacyStaleClearBody.error, 'CLIENT_OUTDATED',
      '旧客户端的清空请求必须先被版本校验拦住，不能被报成 BOOK_STALE');
    assert.strictEqual(legacyStaleClearBody.bookVersion, 5);
    assert.strictEqual(legacyStaleClearBody.readOnly, true);
    assert.strictEqual(fs.readFileSync(store.filePath, 'utf8'), rawBeforeOldClient,
      '版本不匹配的清空请求不能改动 v5 原文件');

    var oldHeaderStaleClear = await fetch(baseUrl + '/api/book/clear', {
      method: 'POST',
      headers: Object.assign({
        'Content-Type': 'application/json',
        'X-Tally-Book-Version': '4'
      }, legacyHeaders),
      body: JSON.stringify({ expectedRevision: 999 })
    });
    assert.strictEqual(oldHeaderStaleClear.status, 409);
    assert.strictEqual((await oldHeaderStaleClear.json()).error, 'CLIENT_OUTDATED',
      '版本头过旧的清空请求同样先报升级提示');
    assert.strictEqual(store.read().revision, 1);

    var notModified = await fetch(baseUrl + '/api/book?since=1', { headers: headers });
    assert.strictEqual(notModified.status, 204);

    var patch = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: writeHeaders(headers),
      body: JSON.stringify({
        patch: {
          entries: {
            add: [{ value: entry('phone', 12) }],
            update: [],
            remove: []
          },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    assert.strictEqual(patch.status, 200);
    var patched = await patch.json();
    assert.strictEqual(patched.revision, 2);
    assert.strictEqual(patched.book.entries.length, 2);
    assert.strictEqual(patched.bookVersion, 5, '写入成功的响应也要回带账本版本');
    assert.deepStrictEqual(patched.capabilities.writeBookVersions, [5]);
    assert.deepStrictEqual(changedRevisions, [2]);

    var staleApply = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: writeHeaders(headers),
      body: JSON.stringify({
        expectedRevision: 1,
        patch: {
          entries: { add: [{ value: entry('stale-merge', 3) }], update: [], remove: [] },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    assert.strictEqual(staleApply.status, 409);
    var staleApplyBody = await staleApply.json();
    assert.strictEqual(staleApplyBody.error, 'BOOK_STALE');
    assert.strictEqual(staleApplyBody.revision, 2);
    assert.strictEqual(staleApplyBody.book.entries.length, 2);

    var phoneRecord = patched.book.entries.filter(function (item) { return item.id === 'phone'; })[0];
    var phoneHash = bookStoreModule.fingerprint(phoneRecord);
    var updated = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: writeHeaders(headers),
      body: JSON.stringify({
        patch: {
          entries: {
            add: [],
            update: [{ id: 'phone', value: entry('phone', 18), baseHash: phoneHash }],
            remove: []
          },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    assert.strictEqual(updated.status, 200);
    var updatedBook = await updated.json();
    assert.strictEqual(updatedBook.revision, 3);
    assert.strictEqual(updatedBook.book.entries.filter(function (item) {
      return item.id === 'phone';
    })[0].amount, 18);

    store.applyPatch({
      entries: {
        add: [{ value: entry('desktop-side', 6) }],
        update: [],
        remove: []
      },
      plans: { add: [], update: [], remove: [] }
    });
    var merged = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: writeHeaders(headers),
      body: JSON.stringify({
        patch: {
          entries: {
            add: [{ value: entry('phone-second', 9) }],
            update: [],
            remove: []
          },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    assert.strictEqual(merged.status, 200);
    var mergedBook = await merged.json();
    assert.strictEqual(mergedBook.revision, 5);
    assert.strictEqual(mergedBook.book.entries.length, 4, '两端新增的不同记录应一起保留');

    var phoneHashBeforeDelete = bookStoreModule.fingerprint(mergedBook.book.entries.filter(function (item) {
      return item.id === 'phone';
    })[0]);
    store.applyPatch({
      entries: {
        add: [],
        update: [],
        remove: [{ id: 'phone', baseHash: phoneHashBeforeDelete }]
      },
      plans: { add: [], update: [], remove: [] }
    });
    var updateAfterDelete = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: writeHeaders(headers),
      body: JSON.stringify({
        patch: {
          entries: {
            add: [],
            update: [{ id: 'phone', value: entry('phone', 20), baseHash: phoneHashBeforeDelete }],
            remove: []
          },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    assert.strictEqual(updateAfterDelete.status, 200);
    var afterDelete = await updateAfterDelete.json();
    assert.strictEqual(afterDelete.revision, 6);
    assert.strictEqual(afterDelete.effects.missing.length, 1);
    assert.strictEqual(afterDelete.book.entries.some(function (item) {
      return item.id === 'phone';
    }), false, '已删除记录不能被手机编辑复活');
    assert.ok(afterDelete.deletedEntries.indexOf('phone') >= 0, '删除记录应留下墓碑');

    var clearWithoutRevision = await fetch(baseUrl + '/api/book/clear', {
      method: 'POST',
      headers: writeHeaders(headers)
    });
    assert.strictEqual(clearWithoutRevision.status, 400);
    assert.strictEqual((await clearWithoutRevision.json()).error, 'CLEAR_REVISION_REQUIRED');

    var staleClear = await fetch(baseUrl + '/api/book/clear', {
      method: 'POST',
      headers: writeHeaders(headers),
      body: JSON.stringify({ expectedRevision: 1 })
    });
    assert.strictEqual(staleClear.status, 409);
    assert.strictEqual((await staleClear.json()).error, 'BOOK_STALE');

    var cleared = await fetch(baseUrl + '/api/book/clear', {
      method: 'POST',
      headers: writeHeaders(headers),
      body: JSON.stringify({ expectedRevision: 6 })
    });
    assert.strictEqual(cleared.status, 200);
    var clearedBook = await cleared.json();
    assert.strictEqual(clearedBook.revision, 7);
    assert.strictEqual(clearedBook.bookVersion, 5, '清空成功的响应也要回带账本版本');
    assert.deepStrictEqual(clearedBook.capabilities.bookVersions, [5]);
    assert.ok(clearedBook.deletedEntries.indexOf('desktop-side') >= 0);
    assert.ok(clearedBook.deletedEntries.indexOf('phone-second') >= 0);

    // ---- 长轮询：落后立即返回、变更唤醒、超时 204、鉴权与关闭释放 ----
    function waitUrl(since, wait) {
      return baseUrl + '/api/book/wait?since=' + encodeURIComponent(since) +
        '&wait=' + encodeURIComponent(wait);
    }

    var behind = await fetch(waitUrl(3, 500), { headers: headers });
    assert.strictEqual(behind.status, 200, '落后的 since 应立即拿到最新账本');
    assert.strictEqual((await behind.json()).revision, 7);

    var phoneWakeStarted = Date.now();
    var phoneWait = fetch(waitUrl(7, 5000), { headers: headers });
    await new Promise(function (resolve) { setTimeout(resolve, 120); });
    var wakePatch = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: writeHeaders(headers),
      body: JSON.stringify({
        patch: {
          entries: { add: [{ value: entry('wait-wake', 5) }], update: [], remove: [] },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    assert.strictEqual(wakePatch.status, 200);
    var phoneWoken = await phoneWait;
    assert.strictEqual(phoneWoken.status, 200, '手机写入后挂起请求必须被唤醒');
    var phoneWokenBody = await phoneWoken.json();
    assert.strictEqual(phoneWokenBody.revision, 8);
    assert.ok(Date.now() - phoneWakeStarted < 2000, '唤醒延迟应在一个轮询节拍内');

    var desktopWakeStarted = Date.now();
    var desktopWait = fetch(waitUrl(8, 5000), { headers: headers });
    await new Promise(function (resolve) { setTimeout(resolve, 120); });
    store.applyPatch({
      entries: { add: [{ value: entry('desktop-wake', 7) }], update: [], remove: [] },
      plans: { add: [], update: [], remove: [] }
    });
    var desktopWoken = await desktopWait;
    assert.strictEqual(desktopWoken.status, 200, '电脑端记账后挂起请求必须被唤醒');
    assert.strictEqual((await desktopWoken.json()).revision, 9);
    assert.ok(Date.now() - desktopWakeStarted < 2000, '电脑端写入同样应在一个节拍内唤醒');

    var timeoutStarted = Date.now();
    var timedOut = await fetch(waitUrl(9, 500), { headers: headers });
    assert.strictEqual(timedOut.status, 204, '没有变化时超时必须返回 204');
    assert.ok(Date.now() - timeoutStarted >= 400, '长轮询不能立刻返回，否则会自旋');

    var waitUnauthorized = await fetch(waitUrl(9, 500));
    assert.strictEqual(waitUnauthorized.status, 401);
    var waitWrongMethod = await fetch(baseUrl + '/api/book/wait', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    assert.strictEqual(waitWrongMethod.status, 404);

    var closingWait = fetch(waitUrl(9, 5000), { headers: headers });
    await new Promise(function (resolve) { setTimeout(resolve, 150); });
    await service.close();
    var releasedByClose = await closingWait;
    assert.strictEqual(releasedByClose.status, 204, '关闭共用时挂起的请求必须被释放');
    await service.enable();

    // 等待者上限：超过 16 个并发等待立即 204，不会无限堆积
    var capControllers = [];
    var capPending = [];
    for (var capIndex = 0; capIndex < 16; capIndex++) {
      var capController = new AbortController();
      capControllers.push(capController);
      capPending.push(fetch(waitUrl(9, 4000), {
        headers: headers,
        signal: capController.signal
      }).catch(function () { return null; }));
    }
    await new Promise(function (resolve) { setTimeout(resolve, 250); });
    var overflow = await fetch(waitUrl(9, 4000), { headers: headers });
    assert.strictEqual(overflow.status, 204, '超出的等待者必须立即 204');
    capControllers.forEach(function (controller) { controller.abort(); });
    await Promise.all(capPending);

    // ---- 账户同步：引用中的账户不能删，删除后留下墓碑并随冲突返回 ----
    var accountChangesStartRevision = store.read().revision;
    var temporaryAccount = account('acct-protocol-test', '协议测试账户', 50);
    var addAccountResponse = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: writeHeaders(headers),
      body: JSON.stringify({
        patch: {
          accounts: { add: [{ value: temporaryAccount }], update: [], remove: [] },
          entries: { add: [], update: [], remove: [] },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    assert.strictEqual(addAccountResponse.status, 200);
    var addAccountBody = await addAccountResponse.json();
    assert.ok(addAccountBody.book.accounts.some(function (item) {
      return item.id === temporaryAccount.id && item.initialBalance === 50;
    }), '账户应随 v5 账本同步');

    var accountEntry = entry('account-entry', 12);
    accountEntry.type = 'income';
    accountEntry.accountId = temporaryAccount.id;
    var addAccountEntryResponse = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: writeHeaders(headers),
      body: JSON.stringify({
        patch: {
          accounts: { add: [], update: [], remove: [] },
          entries: { add: [{ value: accountEntry }], update: [], remove: [] },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    assert.strictEqual(addAccountEntryResponse.status, 200);
    var addAccountEntryBody = await addAccountEntryResponse.json();
    var savedAccountEntry = addAccountEntryBody.book.entries.filter(function (item) {
      return item.id === accountEntry.id;
    })[0];
    assert.strictEqual(savedAccountEntry.type, 'income');
    assert.strictEqual(savedAccountEntry.accountId, temporaryAccount.id);

    var accountInUseResponse = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: writeHeaders(headers),
      body: JSON.stringify({
        patch: {
          accounts: {
            add: [],
            update: [],
            remove: [{ id: temporaryAccount.id, baseHash: bookStoreModule.fingerprint(temporaryAccount) }]
          },
          entries: { add: [], update: [], remove: [] },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    assert.strictEqual(accountInUseResponse.status, 409);
    assert.strictEqual((await accountInUseResponse.json()).error, 'ACCOUNT_IN_USE');

    var removeAccountEntryResponse = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: writeHeaders(headers),
      body: JSON.stringify({
        patch: {
          accounts: { add: [], update: [], remove: [] },
          entries: {
            add: [],
            update: [],
            remove: [{ id: savedAccountEntry.id, baseHash: bookStoreModule.fingerprint(savedAccountEntry) }]
          },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    assert.strictEqual(removeAccountEntryResponse.status, 200);

    var removeAccountResponse = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: writeHeaders(headers),
      body: JSON.stringify({
        patch: {
          accounts: {
            add: [],
            update: [],
            remove: [{ id: temporaryAccount.id, baseHash: bookStoreModule.fingerprint(temporaryAccount) }]
          },
          entries: { add: [], update: [], remove: [] },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    assert.strictEqual(removeAccountResponse.status, 200);
    var removeAccountBody = await removeAccountResponse.json();
    assert.ok(removeAccountBody.deletedAccounts.indexOf(temporaryAccount.id) >= 0,
      '删除账户必须留下墓碑');
    assert.strictEqual(removeAccountBody.book.accounts.some(function (item) {
      return item.id === temporaryAccount.id;
    }), false);

    var staleWithAccounts = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: writeHeaders(headers),
      body: JSON.stringify({
        expectedRevision: accountChangesStartRevision,
        patch: {
          entries: { add: [{ value: entry('stale-after-account', 1) }], update: [], remove: [] },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    assert.strictEqual(staleWithAccounts.status, 409);
    var staleWithAccountsBody = await staleWithAccounts.json();
    assert.strictEqual(staleWithAccountsBody.error, 'BOOK_STALE');
    assert.ok(staleWithAccountsBody.deletedAccounts.indexOf(temporaryAccount.id) >= 0,
      '过期冲突响应必须带回账户墓碑');

    var readableAfterAccountDelete = await fetch(baseUrl + '/api/book', { headers: headers });
    var readableAfterAccountDeleteBody = await readableAfterAccountDelete.json();
    assert.strictEqual(readableAfterAccountDelete.status, 200);
    assert.strictEqual(readableAfterAccountDeleteBody.bookVersion, 5);
    assert.ok(readableAfterAccountDeleteBody.deletedAccounts.indexOf(temporaryAccount.id) >= 0);

    // 没有账本时等待接口与 /api/book 一样回 503
    var emptyStore = bookStoreModule.createBookStore({
      filePath: path.join(tempRoot, '空账本', '账本.json')
    });
    var emptyPort = await freePort();
    var emptySettingsPath = path.join(tempRoot, '空账本', 'settings.json');
    fs.mkdirSync(path.dirname(emptySettingsPath), { recursive: true });
    fs.writeFileSync(emptySettingsPath, JSON.stringify({
      version: 1,
      enabled: false,
      port: emptyPort,
      serverId: 'emptyserver0123456789abcdef',
      devices: []
    }), 'utf8');
    var emptyService = shareModule.createShareService({
      store: emptyStore,
      settingsPath: emptySettingsPath,
      appVersion: '1.9.0',
      networkInterfaces: function () { return {}; }
    });
    var emptyState = await emptyService.enable();
    var emptyBaseUrl = 'http://127.0.0.1:' + emptyPort;
    var emptyPair = await fetch(emptyBaseUrl + '/api/pair', {
      method: 'POST',
      headers: writeHeaders(),
      body: JSON.stringify({ code: emptyState.pairingCode, deviceName: '空账本手机' })
    });
    var emptyPaired = await emptyPair.json();
    var emptyWait = await fetch(emptyBaseUrl + '/api/book/wait?since=0&wait=500', {
      headers: { Authorization: 'Bearer ' + emptyPaired.token, 'X-Tally-Book-Version': '5' }
    });
    assert.strictEqual(emptyWait.status, 503, '没有账本时等待接口必须回 503');
    await emptyService.close();

    // 迁移备份写不出来：共用接口要回 503 与真实原因，而不是 500「服务异常」或账本损坏；
    // 磁盘问题解决后同一个服务不用重启就能读到迁移好的 v5 账本。
    var migrationDir = path.join(tempRoot, '迁移失败共用');
    var migrationFilePath = path.join(migrationDir, '账本.json');
    fs.mkdirSync(migrationDir, { recursive: true });
    fs.writeFileSync(migrationFilePath, JSON.stringify({
      version: 1,
      revision: 2,
      updatedAt: '2026-01-01T00:00:00.000Z',
      book: {
        v: 4,
        entries: [entry('legacy-share', 6)],
        checkins: [],
        plans: []
      },
      deletedEntries: [],
      deletedPlans: []
    }), 'utf8');
    fs.mkdirSync(migrationFilePath + '.v4.bak');
    var migrationPort = await freePort();
    var migrationSettingsPath = path.join(migrationDir, 'settings.json');
    fs.writeFileSync(migrationSettingsPath, JSON.stringify({
      version: 1,
      enabled: false,
      port: migrationPort,
      serverId: 'migrationserver0123456789ab',
      devices: []
    }), 'utf8');
    var migrationStore = bookStoreModule.createBookStore({ filePath: migrationFilePath });
    var migrationService = shareModule.createShareService({
      store: migrationStore,
      settingsPath: migrationSettingsPath,
      appVersion: '2.0.0',
      networkInterfaces: function () { return {}; }
    });
    var migrationState = await migrationService.enable();
    var migrationBaseUrl = 'http://127.0.0.1:' + migrationPort;
    var migrationPairResponse = await fetch(migrationBaseUrl + '/api/pair', {
      method: 'POST',
      headers: writeHeaders(),
      body: JSON.stringify({ code: migrationState.pairingCode, deviceName: '迁移测试手机' })
    });
    var migrationPaired = await migrationPairResponse.json();
    var migrationHeaders = {
      Authorization: 'Bearer ' + migrationPaired.token,
      'X-Tally-Book-Version': '5'
    };
    var blockedMigrationRead = await fetch(migrationBaseUrl + '/api/book', {
      headers: migrationHeaders
    });
    assert.strictEqual(blockedMigrationRead.status, 503, '迁移备份失败必须回 503，不能报成账本损坏');
    var blockedMigrationBody = await blockedMigrationRead.json();
    assert.strictEqual(blockedMigrationBody.error, 'MIGRATION_BACKUP_FAILED');
    assert.ok(blockedMigrationBody.message.indexOf('迁移备份写入失败') >= 0,
      '迁移失败要透出真实原因，手机端才能提示可重试');

    fs.rmdirSync(migrationFilePath + '.v4.bak');
    var retriedMigrationRead = await fetch(migrationBaseUrl + '/api/book', {
      headers: migrationHeaders
    });
    assert.strictEqual(retriedMigrationRead.status, 200, '磁盘问题解决后重试必须能读到迁移好的账本');
    var retriedMigrationBody = await retriedMigrationRead.json();
    assert.strictEqual(retriedMigrationBody.book.v, 5);
    assert.strictEqual(retriedMigrationBody.bookVersion, 5);
    assert.strictEqual(retriedMigrationBody.book.entries.length, 1);
    await migrationService.close();

    await service.unpairAll();
    var revoked = await fetch(baseUrl + '/api/book', { headers: headers });
    assert.strictEqual(revoked.status, 401);

    await service.disable();
    assert.strictEqual(service.getState().enabled, false);
    assert.strictEqual(service.getState().running, false);

    // 启动过程中立即关闭：候选服务不能留在后台监听，配对码也必须清空。
    var racePort = await freePort();
    var raceSettingsPath = path.join(tempRoot, '账本数据', 'race-settings.json');
    fs.writeFileSync(raceSettingsPath, JSON.stringify({
      version: 1,
      enabled: false,
      port: racePort,
      serverId: 'race-server-0123456789abcdef',
      devices: []
    }), 'utf8');
    var raceService = shareModule.createShareService({
      store: store,
      settingsPath: raceSettingsPath,
      appVersion: '1.2.0',
      networkInterfaces: function () { return {}; }
    });
    var raceEnable = raceService.enable();
    var raceDisable = raceService.disable();
    await Promise.all([
      raceEnable.catch(function () { return null; }),
      raceDisable.catch(function () { return null; })
    ]);
    await new Promise(function (resolve) { setTimeout(resolve, 80); });
    var raceState = raceService.getState();
    assert.strictEqual(raceState.enabled, false, '关闭后 enabled 必须为 false');
    assert.strictEqual(raceState.running, false, '启动中关闭后不能留下监听中的服务');
    assert.strictEqual(raceState.pairingCode, '', '关闭后配对码必须清空');
    await raceService.close();

    var restarted = shareModule.createShareService({
      store: store,
      settingsPath: settingsPath,
      appVersion: '1.2.0'
    });
    assert.strictEqual(restarted.getState().enabled, false);
    await restarted.startIfEnabled();
    assert.strictEqual(restarted.getState().running, false);
    await restarted.close();

    var corruptSettingsPath = path.join(tempRoot, '账本数据', 'corrupt-settings.json');
    fs.writeFileSync(corruptSettingsPath, '{坏设置', 'utf8');
    var corruptService = shareModule.createShareService({
      store: store,
      settingsPath: corruptSettingsPath,
      appVersion: '1.2.0'
    });
    assert.ok(corruptService.getState().error.indexOf('损坏文件已保留') >= 0, '损坏设置文件必须提示并保留副本');
    assert.ok(fs.existsSync(corruptSettingsPath + '.corrupt'), '损坏设置文件应保留 .corrupt 副本');
    await corruptService.close();

    console.log('✓ 手机共用：地址排序、配对、鉴权、修订轮询、长轮询唤醒与释放、补丁通知、过期清空和解除配对均通过');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
})().catch(function (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
