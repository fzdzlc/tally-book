'use strict';

require('./Electron测试启动.js').run({
  label: '关闭确认',
  flag: '--close-test',
  marker: '[close-smoke-ok]',
  tempPrefix: 'close',
  timeoutMs: 45000,
  successMessage: '关闭确认测试通过：开机自启说明、设置、音效、完成动效、取消、标题栏最小化保留任务栏、关闭后最小化到托盘、记住选择与恢复均正常。'
});