'use strict';

var assert = require('assert');
var fs = require('node:fs');
var http = require('node:http');
var net = require('node:net');
var os = require('node:os');
var path = require('node:path');

var bookStoreModule = require('../桌面端/账本存储.js');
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
    store.initialize({ v: 4, entries: [entry('seed', 8)], checkins: [], plans: [] });
    var changedRevisions = [];
    var currentInterfaces = {
      '以太网': [{ address: '10.34.128.32', family: 'IPv4', internal: false }],
      'WLAN': [{ address: '192.168.43.88', family: 'IPv4', internal: false }],
      'vEthernet (MyApps vSwitch)': [{ address: '172.17.80.1', family: 'IPv4', internal: false }],
      '蓝牙网络连接': [{ address: '169.254.10.2', family: 'IPv4', internal: false }]
    };
    var service = shareModule.createShareService({
      store: store,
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
    assert.strictEqual((await hello.json()).app, '小账本');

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
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '000000', deviceName: '测试手机' })
    });
    assert.strictEqual(badPair.status, 401);

    var pair = await fetch(baseUrl + '/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: initial.pairingCode, deviceName: '测试手机' })
    });
    assert.strictEqual(pair.status, 200);
    var paired = await pair.json();
    assert.ok(paired.token && paired.token.length > 20);
    assert.strictEqual(paired.serverId, initial.serverId);
    assert.strictEqual(service.getState().devices.length, 1);
    var savedSettings = fs.readFileSync(settingsPath, 'utf8');
    assert.ok(savedSettings.indexOf(paired.token) < 0, '设置文件不能保存明文令牌');
    assert.ok(savedSettings.indexOf('tokenHash') >= 0);

    var headers = { Authorization: 'Bearer ' + paired.token };
    var firstBook = await fetch(baseUrl + '/api/book', { headers: headers });
    assert.strictEqual(firstBook.status, 200);
    var firstSnapshot = await firstBook.json();
    assert.strictEqual(firstSnapshot.revision, 1);
    assert.strictEqual(firstSnapshot.book.entries.length, 1);
    assert.deepStrictEqual(firstSnapshot.deletedEntries, []);
    assert.deepStrictEqual(firstSnapshot.deletedPlans, []);

    var notModified = await fetch(baseUrl + '/api/book?since=1', { headers: headers });
    assert.strictEqual(notModified.status, 204);

    var patch = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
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
    assert.deepStrictEqual(changedRevisions, [2]);

    var staleApply = await fetch(baseUrl + '/api/book/apply', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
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
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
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
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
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
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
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
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers)
    });
    assert.strictEqual(clearWithoutRevision.status, 400);
    assert.strictEqual((await clearWithoutRevision.json()).error, 'CLEAR_REVISION_REQUIRED');

    var staleClear = await fetch(baseUrl + '/api/book/clear', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
      body: JSON.stringify({ expectedRevision: 1 })
    });
    assert.strictEqual(staleClear.status, 409);
    assert.strictEqual((await staleClear.json()).error, 'BOOK_STALE');

    var cleared = await fetch(baseUrl + '/api/book/clear', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
      body: JSON.stringify({ expectedRevision: 6 })
    });
    assert.strictEqual(cleared.status, 200);
    var clearedBook = await cleared.json();
    assert.strictEqual(clearedBook.revision, 7);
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
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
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
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: emptyState.pairingCode, deviceName: '空账本手机' })
    });
    var emptyPaired = await emptyPair.json();
    var emptyWait = await fetch(emptyBaseUrl + '/api/book/wait?since=0&wait=500', {
      headers: { Authorization: 'Bearer ' + emptyPaired.token }
    });
    assert.strictEqual(emptyWait.status, 503, '没有账本时等待接口必须回 503');
    await emptyService.close();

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
