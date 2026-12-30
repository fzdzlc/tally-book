'use strict';

/* 界面性能基准：用隔离的 headless Edge 打开生成页，量首屏、搜索、展开明细、
   保存一笔和切页的耗时与长任务，输出可对比的 JSON。
   用法：node 桌面工具/性能基准界面.js [--counts=0,2000,10000] [--idle]
   说明：只在临时用户目录里跑，不会碰真实账本；需要先 npm run build:ui。 */

var childProcess = require('node:child_process');
var fs = require('node:fs');
var http = require('node:http');
var net = require('node:net');
var os = require('node:os');
var path = require('node:path');

var root = path.resolve(__dirname, '..');
var pagePath = process.env.TALLY_PAGE
  ? path.resolve(process.env.TALLY_PAGE)
  : path.join(root, '桌面端', '页面', '小账本.html');

var EDGE_CANDIDATES = [
  process.env.TALLY_EDGE_PATH || '',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
];

function findEdge() {
  for (var i = 0; i < EDGE_CANDIDATES.length; i++) {
    if (EDGE_CANDIDATES[i] && fs.existsSync(EDGE_CANDIDATES[i])) return EDGE_CANDIDATES[i];
  }
  throw new Error('未找到 Edge，可设置 TALLY_EDGE_PATH 指向 msedge.exe');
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

function delay(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

async function waitForPage(port, timeoutMs) {
  var deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      var pages = await getJson('http://127.0.0.1:' + port + '/json/list');
      var page = pages.filter(function (item) { return item.type === 'page'; })[0];
      if (page) return page;
    } catch (error) { /* Edge 尚未就绪 */ }
    await delay(200);
  }
  throw new Error('Edge 调试端口未就绪：' + port);
}

function createClient(webSocketDebuggerUrl) {
  return new Promise(function (resolve, reject) {
    var socket = new WebSocket(webSocketDebuggerUrl);
    var pending = new Map();
    var nextId = 0;
    socket.onerror = function (error) { reject(error); };
    socket.onmessage = function (event) {
      var message = JSON.parse(event.data);
      if (!message.id || !pending.has(message.id)) return;
      var entry = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
      else entry.resolve(message.result);
    };
    socket.onopen = function () {
      resolve({
        send: function (method, params) {
          return new Promise(function (res, rej) {
            var id = ++nextId;
            pending.set(id, { resolve: res, reject: rej });
            socket.send(JSON.stringify({ id: id, method: method, params: params || {} }));
          });
        },
        evaluate: async function (expression) {
          var result = await this.send('Runtime.evaluate', {
            expression: expression,
            awaitPromise: true,
            returnByValue: true
          });
          if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
          return result.result.value;
        },
        close: function () { try { socket.close(); } catch (error) {} }
      });
    };
  });
}

var SEED_SCRIPT = [
  '(function (count) {',
  '  var keys = Object.keys(localStorage);',
  '  var key = "";',
  '  var book = null;',
  '  for (var i = 0; i < keys.length; i++) {',
  '    try {',
  '      var candidate = JSON.parse(localStorage.getItem(keys[i]));',
  '      if (candidate && Array.isArray(candidate.entries)) { key = keys[i]; book = candidate; break; }',
  '    } catch (error) {}',
  '  }',
  '  if (!key) return { error: "no-book-key" };',
  '  book.entries = [];',
  '  var base = Date.now();',
  '  for (var n = 0; n < count; n++) {',
  '    var day = new Date(base - (n % 28) * 86400000 - (n % 720) * 60000);',
  '    var iso = day.getFullYear() + "-" + String(day.getMonth() + 1).padStart(2, "0") + "-" +',
  '      String(day.getDate()).padStart(2, "0");',
  '    book.entries.push({',
  '      id: "bench-" + n,',
  '      amount: 1 + (n % 100),',
  '      merchant: "商户" + (n % 37),',
  '      date: iso,',
  '      time: "12:30",',
  '      category: ["food", "transport", "shopping", "fun", "other"][n % 5],',
  '      note: "基准记录 " + n,',
  '      source: "manual",',
  '      edited: false,',
  '      createdAt: base - n',
  '    });',
  '  }',
  '  var raw = JSON.stringify(book);',
  '  localStorage.setItem(key, raw);',
  '  return { key: key, entries: book.entries.length, bytes: raw.length };',
  '})'
].join('\n');

var OBSERVE_SCRIPT = 'window.__benchLongTasks = [];' +
  'try {' +
  '  new PerformanceObserver(function (list) {' +
  '    list.getEntries().forEach(function (entry) { window.__benchLongTasks.push(entry.duration); });' +
  '  }).observe({ type: "longtask", buffered: false });' +
  '} catch (error) {}';

function takeLongTasks(client) {
  return client.evaluate('(function () {' +
    'var list = window.__benchLongTasks || [];' +
    'window.__benchLongTasks = [];' +
    'return {' +
      'n: list.length,' +
      'ms: +list.reduce(function (a, b) { return a + b; }, 0).toFixed(1),' +
      'max: +(list.length ? Math.max.apply(null, list) : 0).toFixed(1)' +
    '};' +
  '})()');
}

async function measureRun(client, entryCount, options) {
  var result = { entries: entryCount };
  if (entryCount > 0) {
    await client.evaluate('(function () {' +
      'var pick = document.querySelector(".cat-pick");' +
      'if (pick) pick.click();' +
      'var amount = document.getElementById("entryAmount");' +
      'if (amount) { amount.value = "12.5"; amount.dispatchEvent(new Event("input", { bubbles: true })); }' +
      'var save = document.getElementById("btnSaveEntry");' +
      'if (save) save.click();' +
      'return true;' +
    '})()');
    await delay(700);
    var seed = await client.evaluate(SEED_SCRIPT + '(' + entryCount + ')');
    result.seed = seed;
    if (!seed || seed.error) return result;
    var startedAt = Date.now();
    await client.send('Page.reload', { ignoreCache: true });
    await delay(300);
    for (var i = 0; i < 300; i++) {
      var ready = await client.evaluate('(function () {' +
        'return document.readyState === "complete" && !!document.getElementById("recordList");' +
      '})()').catch(function () { return false; });
      if (ready) break;
      await delay(50);
    }
    result.reloadWallMs = Date.now() - startedAt;
    await delay(1200);
    result.navigation = await client.evaluate('(function () {' +
      'var nav = performance.getEntriesByType("navigation")[0] || {};' +
      'return {' +
        'dcl: Math.round(nav.domContentLoadedEventEnd || 0),' +
        'load: Math.round(nav.loadEventEnd || 0)' +
      '};' +
    '})()');
  }

  await client.evaluate(OBSERVE_SCRIPT);
  result.dom = await client.evaluate('(function () {' +
    'var animations = document.getAnimations();' +
    'var infinite = 0;' +
    'animations.forEach(function (animation) {' +
    '  try { if (animation.effect.getTiming().iterations === Infinity) infinite++; } catch (error) {}' +
    '});' +
    'var blurred = 0;' +
    'Array.prototype.forEach.call(document.querySelectorAll("*"), function (node) {' +
    '  var style = getComputedStyle(node);' +
    '  if (style.backdropFilter && style.backdropFilter !== "none") blurred++;' +
    '});' +
    'return {' +
      'nodes: document.querySelectorAll("*").length,' +
      'rows: document.querySelectorAll("#recordList li.row").length,' +
      'animations: animations.length,' +
      'infinite: infinite,' +
      'blurred: blurred,' +
      'heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null' +
    '};' +
  '})()');
  await delay(1500);
  result.idleLongTasks = await takeLongTasks(client);

  result.search = await client.evaluate('(function () {' +
    'var input = document.getElementById("searchInput");' +
    'if (!input) return { skip: true };' +
    'var samples = [];' +
    '["a", "ab", "abc", "abcd", "abcde", "测试", "测", "1", "12", "12.", "12.5", ""].forEach(function (value) {' +
    '  var started = performance.now();' +
    '  input.value = value;' +
    '  input.dispatchEvent(new Event("input", { bubbles: true }));' +
    '  document.body.getBoundingClientRect();' +
    '  samples.push(+(performance.now() - started).toFixed(1));' +
    '});' +
    'return samples;' +
  '})()');
  await delay(400);
  result.searchLongTasks = await takeLongTasks(client);

  result.expand = await client.evaluate('(function () {' +
    'var button = document.querySelector("[data-toggle-list]");' +
    'if (!button) return { skip: true };' +
    'var started = performance.now();' +
    'button.click();' +
    'document.body.getBoundingClientRect();' +
    'return +(performance.now() - started).toFixed(1);' +
  '})()');
  await delay(400);
  result.expandLongTasks = await takeLongTasks(client);

  result.save = await client.evaluate('(function () {' +
    'var pick = document.querySelector(".cat-pick");' +
    'if (pick) pick.click();' +
    'var amount = document.getElementById("entryAmount");' +
    'if (!amount) return { skip: true };' +
    'amount.value = "9.9";' +
    'amount.dispatchEvent(new Event("input", { bubbles: true }));' +
    'var started = performance.now();' +
    'document.getElementById("btnSaveEntry").click();' +
    'document.body.getBoundingClientRect();' +
    'return +(performance.now() - started).toFixed(1);' +
  '})()');
  await delay(600);
  result.saveLongTasks = await takeLongTasks(client);

  result.viewSwitch = await client.evaluate('(function () {' +
    'var tabs = document.querySelectorAll(".tab-item");' +
    'if (tabs.length < 2) return { skip: true };' +
    'var started = performance.now();' +
    'tabs[1].click();' +
    'document.body.getBoundingClientRect();' +
    'var toPlans = performance.now();' +
    'tabs[0].click();' +
    'document.body.getBoundingClientRect();' +
    'var back = performance.now();' +
    'return { toPlans: +(toPlans - started).toFixed(1), backToLedger: +(back - toPlans).toFixed(1) };' +
  '})()');
  await delay(500);
  result.viewLongTasks = await takeLongTasks(client);

  if (options.idle) {
    await client.evaluate('(function () {' +
      'document.documentElement.classList.remove("fx-idle");' +
      'return true;' +
    '})()');
    await delay(9000);
    var idleState = await client.evaluate('(function () {' +
      'var running = document.getAnimations().filter(function (animation) {' +
      '  return animation.playState === "running";' +
      '});' +
      'return {' +
        'idleClass: document.documentElement.classList.contains("fx-idle"),' +
        'running: running.length' +
      '};' +
    '})()');
    await client.evaluate('(function () {' +
      'document.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 10, clientY: 10 }));' +
      'return true;' +
    '})()');
    await delay(120);
    idleState.wokeUp = await client.evaluate(
      '(function () { return document.documentElement.classList.contains("fx-idle") === false; })()');
    result.idle = idleState;
  }

  return result;
}

async function main() {
  var counts = [0, 2000, 10000];
  var options = { idle: false };
  process.argv.slice(2).forEach(function (arg) {
    if (arg.indexOf('--counts=') === 0) {
      counts = arg.slice('--counts='.length).split(',').map(Number).filter(function (value) {
        return isFinite(value) && value >= 0;
      });
    } else if (arg === '--idle') {
      options.idle = true;
    }
  });
  if (!fs.existsSync(pagePath)) throw new Error('未找到生成页，请先运行 npm run build:ui');

  var edge = findEdge();
  var port = await freePort();
  var profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-book-bench-ui-'));
  var pageUrl = 'file:///' + pagePath.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
  var child = childProcess.spawn(edge, [
    '--headless=new',
    '--no-first-run',
    '--disable-extensions',
    '--disable-sync',
    '--enable-precise-memory-info',
    '--window-size=1280,860',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profile,
    pageUrl
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] });

  var results = [];
  try {
    await waitForPage(port, 20000);
    var page = null;
    for (var attempt = 0; attempt < 25 && !page; attempt++) {
      var pages = await getJson('http://127.0.0.1:' + port + '/json/list');
      page = pages.filter(function (item) { return item.type === 'page'; })[0];
      if (!page) await delay(200);
    }
    if (!page) throw new Error('没有找到可调试的页面');
    var client = await createClient(page.webSocketDebuggerUrl);
    try {
      await client.send('Runtime.enable');
      await client.send('Page.enable');
      await client.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
      });
      await delay(1000);
      for (var index = 0; index < counts.length; index++) {
        results.push(await measureRun(client, counts[index], options));
      }
    } finally {
      client.close();
    }
  } finally {
    try { child.kill(); } catch (ignored) {}
    await delay(300);
    for (var retry = 0; retry < 4; retry++) {
      try {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 2, retryDelay: 120 });
        break;
      } catch (error) {
        await delay(200);
      }
    }
  }

  console.log(JSON.stringify({
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: process.platform + ' ' + process.arch,
    note: 'headless Edge（无 GPU 加速）；用于改动前后对比，不代表真机绝对值。' +
      '浏览器模式的保存包含整本 localStorage 写盘，桌面版走 IPC + 增量文件，耗时会明显更低。',
    results: results
  }, null, 2));
}

main().then(function () {
  process.exit(0);
}, function (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
