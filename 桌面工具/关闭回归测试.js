'use strict';

var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var spawn = require('child_process').spawn;

var root = path.resolve(__dirname, '..');
var electronPath = require('electron');
var pagePath = path.join(root, '桌面端', '页面', '小账本.html');
var smokeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-book-close-'));
var output = '';
var child = null;

function cleanup() {
  if (!smokeDir.startsWith(path.join(os.tmpdir(), 'tally-book-close-'))) return;
  try {
    fs.rmSync(smokeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  } catch (error) {
    console.warn('未能清理关闭测试数据：' + error.message);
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

console.log('启动 Electron 关闭确认测试…');

child = spawn(electronPath, [root, '--close-test', '--smoke-user-data=' + smokeDir], {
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
  fail('关闭确认测试超过 45 秒，已终止');
}, 45000);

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
    assert.ok(output.indexOf('[close-smoke-ok]') !== -1, '未收到关闭测试成功标记');
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }

  console.log('关闭确认测试通过：开机自启说明、设置、音效、完成动效、取消、标题栏最小化保留任务栏、关闭后最小化到托盘、记住选择与恢复均正常。');
});
