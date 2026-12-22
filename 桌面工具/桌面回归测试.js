'use strict';

require('./Electron测试启动.js').run({
  label: '桌面',
  flag: '--smoke-test',
  marker: '[smoke-ok]',
  tempPrefix: 'desktop',
  isolateSharePort: true,
  timeoutMs: 60000,
  successMessage: '桌面测试通过：记账、计划、导出备份、电脑唯一账本、手机共用与自动刷新均正常。'
});
