'use strict';

var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var spawn = require('child_process').spawn;

var root = path.resolve(__dirname, '..');
var electronPath = require('electron');
var pagePath = path.join(root, '桌面端', '页面', '小账本.html');
var smokeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-book-desktop-'));
var output = '';
var child = null;

function cleanup() {
  if (!smokeDir.startsWith(path.join(os.tmpdir(), 'tally-book-desktop-'))) return;
  try {
    fs.rmSync(smokeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  } catch (error) {
    console.warn('未能清理桌面测试数据：' + error.message);
  }
}

function fail(message) {
  cleanup();
  console.error(message);
  process.exit(1);
}

if (!fs.existsSync(pagePath)) {
  fail('未找到桌面端/页面/小账本.html，请先运行 npm run build:ui');
}

console.log('启动 Electron 桌面冒烟测试…');

child = spawn(electronPath, [root, '--smoke-test', '--smoke-user-data=' + smokeDir], {
  cwd: root,
  windowsHide: true,
  env: Object.assign({}, process.env, {
    ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
  }),
  stdio: ['ignore', 'pipe', 'pipe']
});

child.stdout.on('data', function (chunk) {
  var text = chunk.toString();
  output += text;
  process.stdout.write(text);
});

child.stderr.on('data', function (chunk) {
  var text = chunk.toString();
  output += text;
  process.stderr.write(text);
});

var timeout = setTimeout(function () {
  if (child && !child.killed) child.kill();
  fail('桌面冒烟测试超过 60 秒，已终止');
}, 60000);

child.on('error', function (error) {
  clearTimeout(timeout);
  fail('无法启动 Electron：' + error.message);
});

child.on('exit', function (code, signal) {
  clearTimeout(timeout);
  cleanup();

  try {
    assert.strictEqual(signal, null, 'Electron 测试进程被信号终止：' + signal);
    assert.strictEqual(code, 0, 'Electron 退出码为 ' + code);
    assert.ok(output.indexOf('[smoke-ok]') !== -1, '未收到桌面测试成功标记');
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }

  console.log('桌面测试通过：记账、计划、导出备份、电脑唯一账本、手机共用与自动刷新均正常。');
});
