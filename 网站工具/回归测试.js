'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');

var STORE_KEY = 'xiaozhangben.v1';
var source = fs.readFileSync(path.join(__dirname, '..', '网站源码', '资源', '脚本.js'), 'utf8');
source = source.replace(/\}\)\(\);\s*$/, [
  '  globalThis.__test = {',
  '    save: save,',
  '    prepareImport: prepareImport,',
  '    runImport: runImport,',
  '    closeImport: closeImport,',
  '    state: state,',
  '    load: load,',
  '    setRaw: function (raw) { lastSavedRaw = raw; },',
  '    isLocked: function () { return bookLocked; },',
  '    hasPendingImport: function () { return !!pendingImport; }',
  '  };',
  '})();'
].join('\n'));

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

function boot(raw) {
  var values = {};
  if (raw !== undefined) values[STORE_KEY] = raw;
  var storage = {
    getItem: function (key) { return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null; },
    setItem: function (key, value) { values[key] = String(value); },
    removeItem: function (key) { delete values[key]; }
  };
  var context = {
    console: { warn: function () {}, error: function () {}, log: function () {} },
    localStorage: storage,
    document: { readyState: 'loading', addEventListener: function () {} },
    window: { addEventListener: function () {} },
    setTimeout: function () {},
    clearTimeout: function () {},
    setInterval: function () {},
    Date: Date,
    JSON: JSON,
    Math: Math,
    WeakMap: WeakMap,
    isFinite: isFinite
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  context.__test.load();
  return { api: context.__test, values: values };
}

function validEntry(id, amount) {
  return { id: id, amount: amount, date: '2026-11-23', category: 'food', note: '测试', createdAt: 1 };
}

test('损坏账本禁止覆盖并保留原始数据', function () {
  var app = boot('{broken');
  assert.strictEqual(app.api.isLocked(), true);
  assert.strictEqual(app.api.save(), false);
  assert.strictEqual(app.values[STORE_KEY], '{broken');
  assert.strictEqual(app.values[STORE_KEY + '_recovery'], '{broken');
});

test('合法账本仍可正常保存', function () {
  var app = boot(JSON.stringify({ v: 3, entries: [], checkins: [] }));
  app.api.state.entries.push(validEntry('normal', 12));
  assert.strictEqual(app.api.save(), true);
  assert.strictEqual(JSON.parse(app.values[STORE_KEY]).entries.length, 1);
});

test('存储读取失败时禁止后续写入', function () {
  var context = {
    console: { warn: function () {}, error: function () {} },
    localStorage: {
      getItem: function () { throw new Error('denied'); },
      setItem: function () { throw new Error('不应写入'); }
    },
    document: { readyState: 'loading', addEventListener: function () {} },
    window: { addEventListener: function () {} },
    setTimeout: function () {}, clearTimeout: function () {}, setInterval: function () {},
    Date: Date, JSON: JSON, Math: Math, WeakMap: WeakMap, isFinite: isFinite
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  context.__test.load();
  assert.strictEqual(context.__test.isLocked(), true);
  assert.strictEqual(context.__test.save(), false);
});

test('预览不写存储且处理重复、异常、超额与危险 ID', function () {
  var original = JSON.stringify({ v: 3, entries: [validEntry('existing', 8)], checkins: [] });
  var app = boot(original);
  var attackId = '\"><img src=x onerror="globalThis.pwned=1">';
  var plan = app.api.prepareImport({ entries: [
    validEntry('existing', 8),
    validEntry(attackId, 12.34),
    validEntry('too-big', 1000000.01),
    validEntry('negative', -1),
    { id: 'bad-date', amount: 2, date: '2026-02-31' }
  ], checkins: ['2026-11-23'] }, [
    validEntry('existing', 8),
    validEntry(attackId, 12.34),
    validEntry('too-big', 1000000.01),
    validEntry('negative', -1),
    { id: 'bad-date', amount: 2, date: '2026-02-31' }
  ]);
  assert.strictEqual(app.values[STORE_KEY], original);
  assert.strictEqual(app.api.state.entries.length, 1);
  assert.strictEqual(plan.report.added, 1);
  assert.strictEqual(plan.report.duplicate, 1);
  assert.strictEqual(plan.report.invalid, 3);
  assert.strictEqual(plan.report.mergedCheckins, 1);
});

test('原型键 ID 不会被误判为重复', function () {
  var app = boot(JSON.stringify({ v: 3, entries: [], checkins: [] }));
  var plan = app.api.prepareImport({ entries: [validEntry('__proto__', 5)] }, [validEntry('__proto__', 5)]);
  assert.strictEqual(plan.report.added, 1);
  assert.strictEqual(plan.report.duplicate, 0);
});

test('确认后追加记录与签到，重复 ID 不覆盖旧记录', function () {
  var app = boot(JSON.stringify({ v: 3, entries: [validEntry('old', 8)], checkins: [] }));
  var plan = app.api.prepareImport({ entries: [validEntry('new', 6)], checkins: ['2026-11-23'] }, [validEntry('new', 6)]);
  app.api.state.entries = app.api.state.entries.concat(plan.entries);
  app.api.state.checkins = plan.checkins;
  assert.strictEqual(app.api.save(), true);
  var saved = JSON.parse(app.values[STORE_KEY]);
  assert.strictEqual(saved.entries.length, 2);
  assert.strictEqual(saved.entries[0].id, 'old');
  assert.deepStrictEqual(saved.checkins, ['2026-11-23']);
});

test('生成 HTML 中转义记录 ID 且包含导入预览', function () {
  assert.ok(/data-id="' \+ escapeHTML\(e\.id\)/.test(source));
  var dist = fs.readFileSync(path.join(__dirname, '..', '网站成品', '小账本.html'), 'utf8');
  assert.ok(dist.indexOf('id="importModal"') >= 0);
  assert.ok(dist.indexOf('这里只是预览，尚未修改账本') >= 0);
});

var passed = 0;
tests.forEach(function (item) {
  try {
    item.fn();
    passed++;
    console.log('✓ ' + item.name);
  } catch (error) {
    console.error('✗ ' + item.name);
    throw error;
  }
});
console.log('\n通过 ' + passed + '/' + tests.length + ' 项回归测试');
