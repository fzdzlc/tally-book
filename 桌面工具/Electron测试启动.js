'use strict';

var assert = require('assert');
var fs = require('fs');
var net = require('net');
var os = require('os');
var path = require('path');
var spawn = require('child_process').spawn;

var root = path.resolve(__dirname, '..');
var electronPath = require('electron');
var pagePath = path.join(root, '桌面端', '页面', '小账本.html');

function findFreePort() {
  return new Promise(function (resolve, reject) {
    var server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', function () {
      var port = server.address().port;
      server.close(function (error) {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

function run(config) {
  var smokeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-book-' + config.tempPrefix + '-'));
  var output = '';
  var child = null;

  function cleanup() {
    if (!smokeDir.startsWith(path.join(os.tmpdir(), 'tally-book-' + config.tempPrefix + '-'))) return;
    try {
      fs.rmSync(smokeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
    } catch (error) {
      console.warn('未能清理' + config.label + '测试数据：' + error.message);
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

  function launch() {
    console.log('启动 Electron ' + config.label + '测试…');

    child = spawn(electronPath, [root, config.flag, '--smoke-user-data=' + smokeDir], {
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
      fail(config.label + '测试超过 ' + Math.round(config.timeoutMs / 1000) + ' 秒，已终止');
    }, config.timeoutMs);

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
        assert.ok(output.indexOf(config.marker) !== -1, '未收到' + config.label + '测试成功标记');
      } catch (error) {
        console.error(error.message);
        process.exit(1);
      }

      console.log(config.successMessage);
    });
  }

  if (!config.isolateSharePort) {
    launch();
    return;
  }

  findFreePort().then(function (port) {
    fs.writeFileSync(path.join(smokeDir, '手机共用设置.json'), JSON.stringify({
      version: 1,
      enabled: false,
      port: port,
      devices: []
    }, null, 2), 'utf8');
    launch();
  }).catch(function (error) {
    fail('无法为桌面测试分配手机共用端口：' + error.message);
  });
}

module.exports = { run: run };
