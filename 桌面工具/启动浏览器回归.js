'use strict';

var childProcess = require('node:child_process');
var fs = require('node:fs');
var http = require('node:http');
var net = require('node:net');
var os = require('node:os');
var path = require('node:path');

var root = path.resolve(__dirname, '..');
var pagePath = path.join(root, '桌面端', '页面', '小账本.html');
var browserTest = path.join(__dirname, '浏览器回归测试.js');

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

async function main() {
  if (!fs.existsSync(pagePath)) throw new Error('未找到生成页，请先运行 npm run build:ui');
  if (!fs.existsSync(browserTest)) throw new Error('未找到浏览器回归测试脚本');
  var edge = findEdge();
  var port = await freePort();
  var profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-book-edge-'));
  var pageUrl = 'file:///' + pagePath.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
  var child = childProcess.spawn(edge, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--disable-extensions',
    '--disable-sync',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profile,
    pageUrl
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] });

  try {
    await waitForPage(port, 20000);
    await new Promise(function (resolve, reject) {
      var test = childProcess.spawn(process.execPath, [browserTest], {
        cwd: root,
        env: Object.assign({}, process.env, { TALLY_DEBUG_PORT: String(port) }),
        stdio: 'inherit',
        windowsHide: true
      });
      test.on('error', reject);
      test.on('exit', function (code) {
        if (code === 0) resolve();
        else reject(new Error('浏览器回归测试失败，退出码 ' + code));
      });
    });
  } finally {
    try { child.kill(); } catch (ignored) {}
    for (var i = 0; i < 5; i++) {
      try {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
        break;
      } catch (error) {
        await delay(200);
      }
    }
  }
}

main().then(function () {
  process.exit(0);
}, function (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});