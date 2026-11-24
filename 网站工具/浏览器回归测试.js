'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var http = require('http');

var STORE_KEY = 'xiaozhangben.v1';
var debugPort = Number(process.env.TALLY_DEBUG_PORT || 9223);
var pageUrl = 'file:///' + path.join(__dirname, '..', '网站成品', '小账本.html')
  .replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');

function getJson(url) {
  return new Promise(function (resolve, reject) {
    http.get(url, function (response) {
      var body = '';
      response.on('data', function (chunk) { body += chunk; });
      response.on('end', function () {
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    }).on('error', reject);
  });
}

function delay(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

async function main() {
  var pages = await getJson('http://127.0.0.1:' + debugPort + '/json/list');
  var page = pages.filter(function (item) { return item.type === 'page' && item.url === 'about:blank'; })[0];
  if (!page) throw new Error('未找到隔离 Edge 的空白测试页');
  var socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(function (resolve, reject) {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  var nextId = 0;
  var pending = new Map();
  socket.addEventListener('message', function (event) {
    var message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    var handlers = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) handlers.reject(new Error(message.error.message));
    else handlers.resolve(message.result);
  });
  function send(method, params) {
    return new Promise(function (resolve, reject) {
      var id = ++nextId;
      pending.set(id, { resolve: resolve, reject: reject });
      socket.send(JSON.stringify({ id: id, method: method, params: params || {} }));
    });
  }
  async function evaluate(expression) {
    var result = await send('Runtime.evaluate', {
      expression: expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  }
  async function navigate() {
    await send('Page.navigate', { url: pageUrl });
    for (var i = 0; i < 50; i++) {
      await delay(100);
      if (await evaluate('document.readyState === "complete" && !!document.querySelector("#entryForm")')) return;
    }
    throw new Error('页面加载超时');
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await navigate();
  var original = JSON.stringify({ v: 3, entries: [{
    id: 'old', amount: 8, date: '2026-11-23', category: 'food', note: '旧记录', createdAt: 1
  }], checkins: [] });
  await evaluate('localStorage.clear(); localStorage.setItem(' + JSON.stringify(STORE_KEY) + ', ' + JSON.stringify(original) + ');');
  await navigate();

  var attackId = '\"><img src=x onerror="window.__pwned=1">';
  var backup = { entries: [
    { id: 'old', amount: 8, date: '2026-11-23' },
    { id: attackId, amount: 12.34, date: '2026-11-23', note: '安全测试', category: 'food' },
    { id: 'bad', amount: 1000000.01, date: '2026-11-23' }
  ], checkins: ['2026-11-23'] };
  await evaluate('(function () {' +
    'var file = new File([' + JSON.stringify(JSON.stringify(backup)) + '], "测试备份.json", { type: "application/json" });' +
    'var transfer = new DataTransfer(); transfer.items.add(file);' +
    'var input = document.querySelector("#importInput"); input.files = transfer.files;' +
    'input.dispatchEvent(new Event("change", { bubbles: true }));' +
  '})()');
  await delay(250);
  assert.strictEqual(await evaluate('!document.querySelector("#importModal").hidden'), true);
  assert.strictEqual(await evaluate('localStorage.getItem(' + JSON.stringify(STORE_KEY) + ') === ' + JSON.stringify(original)), true);
  assert.strictEqual(await evaluate('document.querySelector("#importModalBody").textContent.includes("新增记录")'), true);
  await evaluate('document.querySelector("[data-import-close]").click()');
  assert.strictEqual(await evaluate('localStorage.getItem(' + JSON.stringify(STORE_KEY) + ') === ' + JSON.stringify(original)), true);
  console.log('✓ 选择文件只预览，取消不修改原账本');

  await evaluate('(function () {' +
    'var file = new File([' + JSON.stringify(JSON.stringify(backup)) + '], "测试备份.json", { type: "application/json" });' +
    'var transfer = new DataTransfer(); transfer.items.add(file);' +
    'var input = document.querySelector("#importInput"); input.files = transfer.files;' +
    'input.dispatchEvent(new Event("change", { bubbles: true }));' +
  '})()');
  await delay(250);
  await evaluate('document.querySelector("#importRun").click()');
  var merged = await evaluate('JSON.parse(localStorage.getItem(' + JSON.stringify(STORE_KEY) + '))');
  assert.strictEqual(merged.entries.length, 2);
  assert.strictEqual(merged.entries[0].id, 'old');
  assert.deepStrictEqual(merged.checkins, ['2026-11-23']);
  assert.strictEqual(await evaluate('document.querySelector("#recordList img") === null'), true);
  assert.strictEqual(await evaluate('window.__pwned === undefined'), true);
  console.log('✓ 确认后合并，恶意 ID 不生成元素或执行脚本');

  await evaluate('localStorage.setItem(' + JSON.stringify(STORE_KEY) + ', "{broken")');
  await navigate();
  assert.strictEqual(await evaluate('document.querySelector("#storeNote").textContent.includes("已锁定保存")'), true);
  await evaluate('document.querySelector("#entryAmount").value = "15";' +
    'document.querySelector("[data-cat=food]").click();' +
    'document.querySelector("#entryForm").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));');
  assert.strictEqual(await evaluate('localStorage.getItem(' + JSON.stringify(STORE_KEY) + ')'), '{broken');
  assert.strictEqual(await evaluate('localStorage.getItem(' + JSON.stringify(STORE_KEY + '_recovery') + ')'), '{broken');
  console.log('✓ 损坏账本锁定保存，原始数据与恢复副本均保留');

  socket.close();
  console.log('\n浏览器回归测试通过：3/3 项');
}

main().catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
