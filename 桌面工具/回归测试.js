'use strict';

var assert = require('assert');
var EventEmitter = require('events');
var fs = require('fs');
var path = require('path');
var vm = require('vm');

var STORE_KEY = 'xiaozhangben.v1';
var SOUND_PREF_KEY = STORE_KEY + '_sound';
var startupModule = require(path.join(__dirname, '..', '桌面端', '开机启动.js'));
var coreSource = fs.readFileSync(path.join(__dirname, '..', '桌面端', '账本核心.js'), 'utf8');
var rulesSource = fs.readFileSync(path.join(
  __dirname, '..', '桌面端', '页面源码', '资源', '模块', '账本规则.js'), 'utf8');
var storageSource = fs.readFileSync(path.join(
  __dirname, '..', '桌面端', '页面源码', '资源', '模块', '存储适配器.js'), 'utf8');
var sessionSource = fs.readFileSync(path.join(
  __dirname, '..', '桌面端', '页面源码', '资源', '模块', '账本会话.js'), 'utf8');
var themePreferenceSource = fs.readFileSync(path.join(
  __dirname, '..', '桌面端', '页面源码', '资源', '模块', '主题偏好.js'), 'utf8');
var themeViewSource = fs.readFileSync(path.join(
  __dirname, '..', '桌面端', '页面源码', '资源', '模块', '主题界面.js'), 'utf8');
var pickerSource = fs.readFileSync(path.join(
  __dirname, '..', '桌面端', '页面源码', '资源', '模块', '选择器.js'), 'utf8');
var pageRules = require(path.join(
  __dirname, '..', '桌面端', '页面源码', '资源', '模块', '账本规则.js'));
var source = fs.readFileSync(path.join(__dirname, '..', '桌面端', '页面源码', '资源', '脚本.js'), 'utf8');
source = source.replace(/\}\)\(\);\s*$/, [
  '  globalThis.__test = {',
  '    save: save,',
  '    prepareImport: prepareImport,',
  '    runImport: runImport,',
  '    closeImport: closeImport,',
  '    addPlan: addPlan,',
  '    setPlanDone: setPlanDone,',
  '    removePlan: removePlan,',
  '    addPlanProgress: addPlanProgress,',
  '    removePlanProgress: removePlanProgress,',
  '    normalizePlan: normalizePlan,',
  '    normalizePlans: normalizePlans,',
  '    prepareLegacyBookForStorage: prepareLegacyBookForStorage,',
  '    buildFirstMergePreview: buildFirstMergePreview,',
  '    pendingPlanCount: pendingPlanCount,',
  '    monthBounds: monthBounds,',
  '    thisMonth: thisMonth,',
  '    takeGroupsWithinRows: takeGroupsWithinRows,',
  '    normalizeLocalEntries: normalizeLocalEntries,',
  '    clearRemoteCache: clearRemoteCache,',
  '    parseComputerShareInput: parseComputerShareInput,',
  '    loadClosePreference: loadClosePreference,',
  '    saveClosePreference: saveClosePreference,',
  '    loadSoundPreference: loadSoundPreference,',
  '    updateSoundPreference: updateSoundPreference,',
  '    playSoundPreset: playSoundPreset,',
  '    playCompletionSound: playCompletionSound,',
  '    parseEntryDate: parseEntryDate,',
  '    checkinDates: checkinDates,',
  '    compareAppVersions: compareAppVersions,',
  '    pickMobileApkAsset: pickMobileApkAsset,',
  '    state: state,',
  '    load: load,',
  '    loadLocalBook: loadLocalBook,',
  '    setRaw: function (raw) { bookSession.setRaw(raw); },',
  '    isLocked: function () { return bookLocked; },',
  '    hasPendingImport: function () { return !!pendingImport; }',
  '  };',
  '})();'
].join('\n'));

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

function createAudioStats() {
  var stats = { contexts: 0, oscillators: 0, started: 0 };
  function param() {
    return {
      value: 0,
      setValueAtTime: function () {},
      exponentialRampToValueAtTime: function () {}
    };
  }
  stats.AudioContext = function () {
    stats.contexts++;
    this.state = 'running';
    this.currentTime = 0;
    this.destination = {};
    this.createOscillator = function () {
      stats.oscillators++;
      return {
        type: 'sine',
        frequency: param(),
        connect: function () {},
        start: function () { stats.started++; },
        stop: function () {}
      };
    };
    this.createGain = function () {
      return { gain: param(), connect: function () {} };
    };
    this.resume = function () { return Promise.resolve(); };
  };
  return stats;
}

function boot(raw, options) {
  var values = {};
  var timers = [];
  if (raw !== undefined) values[STORE_KEY] = raw;
  var audio = options && options.audio ? createAudioStats() : null;
  var storage = {
    getItem: function (key) { return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null; },
    setItem: function (key, value) { values[key] = String(value); },
    removeItem: function (key) { delete values[key]; }
  };
  var context = {
    console: { warn: function () {}, error: function () {}, log: function () {} },
    localStorage: storage,
    document: { readyState: 'loading', addEventListener: function () {} },
    window: {
      addEventListener: function () {},
      AudioContext: audio ? audio.AudioContext : undefined
    },
    setTimeout: function (fn) {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout: function () {},
    setInterval: function () {},
    Date: Date,
    JSON: JSON,
    Math: Math,
    WeakMap: WeakMap,
    Map: Map,
    isFinite: isFinite
  };
  vm.createContext(context);
  vm.runInContext(coreSource, context);
  vm.runInContext(rulesSource, context);
  vm.runInContext(storageSource, context);
  vm.runInContext(sessionSource, context);
  vm.runInContext(themePreferenceSource, context);
  vm.runInContext(themeViewSource, context);
  vm.runInContext(pickerSource, context);
  vm.runInContext(source, context);
  context.__test.load();
  return { api: context.__test, values: values, audio: audio, flushTimers: function () {
    for (var guard = 0; guard < 100 && timers.length; guard++) timers.shift()();
  } };
}

function validEntry(id, amount) {
  return {
    id: id,
    amount: amount,
    type: 'expense',
    accountId: 'account-default',
    date: '2026-11-23',
    category: 'food',
    note: '测试',
    createdAt: 1
  };
}

function defaultAccount() {
  return { id: 'account-default', name: '默认账户', initialBalance: 0, createdAt: 1 };
}

function isoDay(offset) {
  var d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  var pad = function (n) { return n < 10 ? '0' + n : String(n); };
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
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
  var saved = JSON.parse(app.values[STORE_KEY]);
  assert.strictEqual(saved.v, 5);
  assert.strictEqual(saved.entries[0].type, 'expense');
  assert.strictEqual(saved.entries[0].accountId, 'account-default');
  assert.strictEqual(saved.accounts[0].name, '默认账户');
  assert.strictEqual(saved.entries.length, 1);
  assert.deepStrictEqual(saved.plans, []);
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
  vm.runInContext(coreSource, context);
  vm.runInContext(rulesSource, context);
  vm.runInContext(storageSource, context);
  vm.runInContext(sessionSource, context);
  vm.runInContext(themePreferenceSource, context);
  vm.runInContext(themeViewSource, context);
  vm.runInContext(pickerSource, context);
  vm.runInContext(source, context);
  context.__test.load();
  assert.strictEqual(context.__test.isLocked(), true);
  assert.strictEqual(context.__test.save(), false);
});

test('预览不写存储且处理重复、异常、超额与危险 ID', function () {  var app = boot(JSON.stringify({ v: 3, entries: [validEntry('existing', 8)], checkins: [] }));
  var original = app.values[STORE_KEY];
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
  assert.strictEqual(plan.report.addedCheckins, 0);
});

test('导入金额先按分取整且分类必须为字符串', function () {
  var app = boot(JSON.stringify({ v: 4, entries: [], checkins: [], plans: [] }));
  var incoming = [
    { id: 'sub-cent', amount: 0.004, date: '2026-11-23', category: 'food', createdAt: 1 },
    { id: 'array-cat', amount: 5, date: '2026-11-23', category: ['food'], createdAt: 1 }
  ];
  var plan = app.api.prepareImport({ entries: incoming, plans: [] }, incoming, []);
  assert.strictEqual(plan.report.added, 0, '不足一分与非法分类都不得计入新增');
  assert.strictEqual(plan.report.invalid, 2);
  assert.strictEqual(plan.entries.length, 0);
});

test('本月范围包含到月末且不混入下月记录', function () {
  var app = boot();
  var month = app.api.thisMonth();
  var bounds = app.api.monthBounds(month);
  var parts = month.split('-');
  var lastDay = new Date(Number(parts[0]), Number(parts[1]), 0).getDate();
  assert.strictEqual(bounds.from, month + '-01');
  assert.strictEqual(bounds.to, month + '-' + (lastDay < 10 ? '0' : '') + lastDay,
    '本月上界必须是当月最后一天，不能为空');
});

test('明细展开按整日分组增量截取', function () {
  var app = boot();
  var groups = [
    { date: '2026-12-20', items: [1, 2, 3], total: 6 },
    { date: '2026-12-19', items: [4, 5, 6], total: 15 },
    { date: '2026-12-18', items: [7, 8, 9], total: 24 }
  ];
  var first = app.api.takeGroupsWithinRows(groups, 5);
  assert.strictEqual(first.groups.length, 2, '不能把同一天拆成两段');
  assert.strictEqual(first.rows, 6);
  var all = app.api.takeGroupsWithinRows(groups, 100);
  assert.strictEqual(all.groups.length, 3);
  assert.strictEqual(all.rows, 9);
});

test('本地账本读取规范 ID、分类与金额并识别重复 ID', function () {
  var app = boot();
  var normalized = app.api.normalizeLocalEntries([
    { id: 7, amount: '5.004', category: 'unknown', date: '2026-11-23' }
  ]);
  assert.strictEqual(normalized.badIds, false);
  assert.strictEqual(normalized.changed, true);
  assert.strictEqual(normalized.entries[0].id, '7');
  assert.strictEqual(normalized.entries[0].amount, 5);
  assert.strictEqual(normalized.entries[0].category, 'other');
  var duplicate = app.api.normalizeLocalEntries([
    { id: 'a', amount: 1, category: 'food' },
    { id: 'a', amount: 2, category: 'food' }
  ]);
  assert.strictEqual(duplicate.badIds, true, '重复 ID 必须触发锁定而不是误编辑');
  var missing = app.api.normalizeLocalEntries([{ amount: 1, category: 'food' }]);
  assert.strictEqual(missing.badIds, true, '缺失 ID 必须触发锁定');
});

test('断开电脑时清空远端账本缓存', function () {
  var app = boot();
  app.values[STORE_KEY + '_computer_cache'] = JSON.stringify({
    revision: 3,
    book: { v: 4, entries: [], checkins: [], plans: [] },
    savedAt: 1
  });
  app.api.clearRemoteCache();
  assert.strictEqual(app.values[STORE_KEY + '_computer_cache'], undefined, '缓存必须被移除');
});

test('旧账本迁移金额先取整，低于一分拒绝并保留原始数据', function () {
  var app = boot();
  var message = '';
  try {
    app.api.prepareLegacyBookForStorage({
      v: 3,
      entries: [{ id: 'tiny', amount: 0.004, date: '2026-11-23', category: 'food', createdAt: 1 }],
      checkins: []
    });
  } catch (error) {
    message = error && error.message ? error.message : 'error';
  }
  assert.ok(message.indexOf('内容不完整') >= 0, '低于一分的旧记录必须明确报错，不能静默变成 0');
});

test('旧 v3 账本补 plans 并按账目日期识别签到', function () {
  var app = boot(JSON.stringify({ v: 3, entries: [validEntry('old', 8)], checkins: ['2026-11-23'] }));
  assert.strictEqual(app.api.state.plans.length, 0);
  assert.strictEqual(app.api.state.entries[0].id, 'old');
  assert.strictEqual(app.api.checkinDates().join(','), '2026-11-23');
  var saved = JSON.parse(app.values[STORE_KEY]);
  assert.strictEqual(saved.v, 5);
  assert.strictEqual(saved.entries[0].id, 'old');
  assert.deepStrictEqual(saved.checkins, ['2026-11-23']);
  assert.deepStrictEqual(saved.plans, []);
});

test('计划逐条校验、限长并跳过无效记录', function () {
  var longText = new Array(106).join('事');
  var app = boot(JSON.stringify({
    v: 4,
    entries: [],
    checkins: [],
    plans: [
      { id: 'ok', text: '  保留我  ', done: false, createdAt: 1, completedAt: null },
      { id: 'long', text: longText, done: false, createdAt: 2, completedAt: null },
      { id: 'bad-done', text: '需要完成时间', done: true, createdAt: 3, completedAt: null },
      { id: 'bad-time', text: '时间错误', done: false, createdAt: 0, completedAt: null },
      { id: 'ok', text: '重复 ID', done: false, createdAt: 4, completedAt: null }
    ]
  }));
  assert.strictEqual(app.api.state.plans.length, 2);
  assert.strictEqual(app.api.state.plans[0].text, '保留我');
  assert.strictEqual(app.api.state.plans[1].text.length, 100);
});

test('新增计划置顶、勾选写入完成时间、恢复与删除', function () {
  var app = boot(JSON.stringify({ v: 4, entries: [], checkins: [], plans: [] }));
  assert.strictEqual(app.api.addPlan('  第一件事  '), true);
  assert.strictEqual(app.api.addPlan('第二件事'), true);
  assert.strictEqual(app.api.state.plans[0].text, '第二件事');
  assert.strictEqual(app.api.state.plans[1].text, '第一件事');
  assert.strictEqual(app.api.pendingPlanCount(), 2);

  var id = app.api.state.plans[0].id;
  assert.strictEqual(app.api.setPlanDone(id, true), true);
  var donePlan = app.api.state.plans.filter(function (plan) { return plan.id === id; })[0];
  assert.strictEqual(donePlan.done, true);
  assert.ok(donePlan.completedAt > 0);
  var saved = JSON.parse(app.values[STORE_KEY]);
  assert.strictEqual(saved.v, 5);
  assert.strictEqual(saved.plans.filter(function (plan) { return plan.id === id; })[0].done, true);

  assert.strictEqual(app.api.setPlanDone(id, false), true);
  assert.strictEqual(app.api.state.plans.filter(function (plan) { return plan.id === id; })[0].completedAt, null);
  assert.strictEqual(app.api.removePlan(id), true);
  assert.strictEqual(app.api.state.plans.length, 1);
});

test('计划进度逐条追加、恢复计划后保留并按顺序删除', function () {
  var app = boot(JSON.stringify({ v: 4, entries: [], checkins: [], plans: [] }));
  assert.strictEqual(app.api.addPlan('写报告'), true);
  var plan = app.api.state.plans[0];
  assert.strictEqual(plan.progress.length, 0);

  assert.strictEqual(app.api.addPlanProgress(plan.id, '  收集资料  '), true);
  assert.strictEqual(app.api.addPlanProgress(plan.id, '整理提纲'), true);
  plan = app.api.state.plans[0];
  assert.strictEqual(plan.progress.map(function (entry) { return entry.text; }).join('|'),
    '收集资料|整理提纲');
  assert.ok(plan.progress[0].createdAt > 0);

  assert.strictEqual(app.api.setPlanDone(plan.id, true), true);
  assert.strictEqual(app.api.setPlanDone(plan.id, false), true);
  plan = app.api.state.plans[0];
  assert.strictEqual(plan.progress.length, 2, '完成和恢复计划都不应删除进度');

  var saved = JSON.parse(app.values[STORE_KEY]);
  assert.strictEqual(saved.plans[0].progress.length, 2, '进度记录应写入账本');
  assert.strictEqual(app.api.addPlanProgress(plan.id, '   '), false);
  assert.strictEqual(app.api.state.plans[0].progress.length, 2);

  var firstId = plan.progress[0].id;
  assert.strictEqual(app.api.removePlanProgress(plan.id, firstId), true);
  assert.strictEqual(app.api.state.plans[0].progress.map(function (entry) {
    return entry.text;
  }).join('|'), '整理提纲');
  assert.strictEqual(JSON.parse(app.values[STORE_KEY]).plans[0].progress.length, 1);
});

test('旧计划自动补空进度并校验、排序和限制单条进度内容', function () {
  var longProgress = new Array(206).join('进');
  var app = boot(JSON.stringify({
    v: 4,
    entries: [],
    checkins: [],
    plans: [
      {
        id: 'with-progress',
        text: '有进度',
        done: false,
        createdAt: 1,
        completedAt: null,
        progress: [
          { id: 'p2', text: '第二步', createdAt: 20 },
          { id: 'p1', text: '第一步', createdAt: 10 },
          { id: 'p1', text: '重复', createdAt: 11 },
          { id: 'bad-text', text: ' ', createdAt: 12 },
          { id: 'bad-time', text: '时间错误', createdAt: 0 },
          { id: 'huge-time', text: '巨大时间', createdAt: 1e20 },
          { id: 'long', text: longProgress, createdAt: 30 }
        ]
      },
      { id: 'without-progress', text: '旧计划', done: false, createdAt: 2, completedAt: null }
    ]
  }));
  var withProgress = app.api.state.plans.filter(function (plan) {
    return plan.id === 'with-progress';
  })[0];
  assert.strictEqual(withProgress.progress.map(function (entry) {
    return entry.id;
  }).join('|'), 'p1|p2|long');
  assert.strictEqual(withProgress.progress[2].text.length, 200);
  var withoutProgress = app.api.state.plans.filter(function (plan) {
    return plan.id === 'without-progress';
  })[0];
  assert.strictEqual(withoutProgress.progress.length, 0);
});

test('保存冲突时计划新增与勾选回滚且不写假数据', function () {
  var seeded = {
    v: 4,
    entries: [],
    checkins: [],
    plans: [{ id: 'keep', text: '原有计划', done: false, createdAt: 1, completedAt: null }]
  };
  var app = boot(JSON.stringify(seeded), { audio: true });
  app.values[STORE_KEY] = 'other-tab';
  assert.strictEqual(app.api.addPlan('不应保存'), false);
  assert.strictEqual(app.api.state.plans.length, 1);
  assert.strictEqual(app.api.setPlanDone('keep', true), false);
  assert.strictEqual(app.api.state.plans[0].done, false);
  assert.strictEqual(app.values[STORE_KEY], 'other-tab');
  assert.strictEqual(app.audio.started, 0);
});

test('导入按 ID 合并计划，统计新增、重复、异常并支持仅计划备份', function () {
  var app = boot(JSON.stringify({
    v: 4, entries: [], checkins: [],
    plans: [{ id: 'existing', text: '已有', done: false, createdAt: 1, completedAt: null }]
  }));
  var data = {
    plans: [
      { id: 'existing', text: '同名不覆盖', done: false, createdAt: 2, completedAt: null },
      { id: 'new-plan', text: '<img src=x onerror=alert(1)>', done: false, createdAt: 3, completedAt: null },
      { id: 'bad', text: '', done: false, createdAt: 4, completedAt: null }
    ]
  };
  var plan = app.api.prepareImport(data);
  assert.strictEqual(plan.report.added, 0);
  assert.strictEqual(plan.report.plansAdded, 1);
  assert.strictEqual(plan.report.plansDuplicate, 1);
  assert.strictEqual(plan.report.plansInvalid, 1);
  assert.strictEqual(plan.plans.length, 1);
  assert.strictEqual(plan.plans[0].text, '<img src=x onerror=alert(1)>');
});

test('原型键 ID 不会被误判为重复', function () {
  var app = boot(JSON.stringify({ v: 3, entries: [], checkins: [] }));
  var plan = app.api.prepareImport({ entries: [validEntry('__proto__', 5)] }, [validEntry('__proto__', 5)]);
  assert.strictEqual(plan.report.added, 1);
  assert.strictEqual(plan.report.duplicate, 0);
});

test('数字型 8 位日期按 YYYYMMDD 解析并校验合法性', function () {
  var app = boot();
  assert.strictEqual(app.api.parseEntryDate(20261017).date, '2026-10-17');
  assert.strictEqual(app.api.parseEntryDate('20261017').date, '2026-10-17');
  assert.strictEqual(app.api.parseEntryDate(20260231).reason, 'invalid');
  assert.strictEqual(app.api.parseEntryDate(1767225600).ok, true);
  assert.strictEqual(app.api.parseEntryDate(1767225600000).ok, true);
});

test('旧账本迁移前修正日期并拒绝无法识别的记录', function () {
  var app = boot();
  var prepared = app.api.prepareLegacyBookForStorage({
    v: 3,
    entries: [
      { id: 'numeric-date', amount: 12, date: 20261017, category: 'food', createdAt: 1 },
      { id: 'missing-date', amount: 8, date: '', category: 'unknown', createdAt: 1 }
    ],
    plans: []
  });
  assert.strictEqual(prepared.v, 5);
  assert.strictEqual(prepared.entries[0].date, '2026-10-17');
  assert.strictEqual(prepared.entries[1].date, app.api.parseEntryDate(Date.now()).date);
  assert.strictEqual(prepared.entries[1].category, 'other');
  assert.strictEqual(prepared.entries[0].source, 'manual');

  assert.throws(function () {
    app.api.prepareLegacyBookForStorage({
      v: 4,
      entries: [{ id: 'bad-date', amount: 1, date: '2026-02-31', createdAt: 1 }],
      plans: []
    });
  }, /日期无法识别/);
  assert.throws(function () {
    app.api.prepareLegacyBookForStorage({
      v: 4,
      entries: [
        { id: 'duplicate', amount: 1, date: '2026-11-23', createdAt: 1 },
        { id: 'duplicate', amount: 2, date: '2026-11-24', createdAt: 1 }
      ],
      plans: []
    });
  }, /ID 重复/);
});

test('首次合并跳过电脑已删除的记录并识别已落盘补丁', function () {
  var app = boot();
  var localEntry = validEntry('deleted-on-computer', 9);
  var localNew = validEntry('only-on-phone', 7);
  var preview = app.api.buildFirstMergePreview(
    { entries: [localEntry, localNew], plans: [], accounts: [defaultAccount()] },
    { entries: [], plans: [], accounts: [defaultAccount()] },
    ['deleted-on-computer'],
    []
  );
  assert.strictEqual(preview.entries.length, 1);
  assert.strictEqual(preview.entries[0].id, 'only-on-phone');
  assert.strictEqual(preview.report.deleted, 1);

  var patch = {
    entries: {
      add: [{ value: localNew }],
      update: [],
      remove: [{ id: 'deleted-on-computer' }]
    },
    plans: { add: [], update: [], remove: [] }
  };
  assert.strictEqual(pageRules.patchMatchesRemoteBook({
    entries: [localNew],
    plans: [],
    accounts: [defaultAccount()]
  }, patch), true);
  assert.strictEqual(pageRules.patchMatchesRemoteBook({
    entries: [localNew, localEntry],
    plans: [],
    accounts: [defaultAccount()]
  }, patch), false);
});

test('远端对账识别计划进度差异', function () {
  var app = boot();
  var plan = {
    id: 'progress-plan',
    text: '计划',
    done: false,
    createdAt: 1,
    completedAt: null,
    progress: [{ id: 'p1', text: '第一步', createdAt: 2 }]
  };
  var patch = {
    entries: { add: [], update: [], remove: [] },
    plans: {
      add: [],
      update: [{ id: plan.id, value: plan, baseHash: '' }],
      remove: []
    }
  };
  assert.strictEqual(pageRules.patchMatchesRemoteBook({ entries: [], plans: [plan] }, patch), true);
  assert.strictEqual(pageRules.patchMatchesRemoteBook({
    entries: [],
    plans: [{
      id: plan.id,
      text: plan.text,
      done: false,
      createdAt: plan.createdAt,
      completedAt: null,
      progress: [{ id: 'p1', text: '不同内容', createdAt: 2 }]
    }]
  }, patch), false);
});

test('断开电脑且本机无旧账本时清空远程内存数据', function () {
  var app = boot();
  app.api.state.entries.push(validEntry('remote-only', 12));
  app.api.loadLocalBook();
  assert.strictEqual(app.api.state.entries.length, 0);
  assert.strictEqual(app.api.isLocked(), false);
});

test('连接串能拆出电脑地址与配对码，非法地址不通过', function () {
  var app = boot();
  var tagged = app.api.parseComputerShareInput('http://192.168.1.23:47831#123456');
  assert.strictEqual(tagged.address, 'http://192.168.1.23:47831');
  assert.strictEqual(tagged.code, '123456');

  var queryCode = app.api.parseComputerShareInput('http://192.168.137.1:47831?code=654321');
  assert.strictEqual(queryCode.address, 'http://192.168.137.1:47831');
  assert.strictEqual(queryCode.code, '654321');

  var spaced = app.api.parseComputerShareInput('192.168.1.5:47831 123456');
  assert.strictEqual(spaced.address, 'http://192.168.1.5:47831');
  assert.strictEqual(spaced.code, '123456');

  var reversed = app.api.parseComputerShareInput('123456 192.168.1.5:47831');
  assert.strictEqual(reversed.address, 'http://192.168.1.5:47831');
  assert.strictEqual(reversed.code, '123456');

  var addressOnly = app.api.parseComputerShareInput('http://192.168.1.5:47831');
  assert.strictEqual(addressOnly.address, 'http://192.168.1.5:47831');
  assert.strictEqual(addressOnly.code, '');

  var codeOnly = app.api.parseComputerShareInput('123456');
  assert.strictEqual(codeOnly.address, '');
  assert.strictEqual(codeOnly.code, '123456');

  var publicAddress = app.api.parseComputerShareInput('http://8.8.8.8:47831#123456');
  assert.strictEqual(publicAddress.address, '', '公网地址必须拒绝');
  assert.strictEqual(publicAddress.code, '123456');

  var garbage = app.api.parseComputerShareInput('不是连接串');
  assert.strictEqual(garbage.address, '');
  assert.strictEqual(garbage.code, '');
});

test('导入未知与原型键分类统一归入其他', function () {
  var app = boot();
  var incoming = ['constructor', '__proto__', 'toString', 'unknown', 'food'].map(function (category, index) {
    var entry = validEntry('cat-' + index, 5);
    entry.category = category;
    return entry;
  });
  var plan = app.api.prepareImport({ entries: incoming }, incoming);
  assert.strictEqual(plan.report.added, 5);
  ['other', 'other', 'other', 'other', 'food'].forEach(function (category, index) {
    assert.strictEqual(plan.entries[index].category, category);
  });
});

test('确认后追加记录并自动签到，备份里的旧签到不采纳', function () {
  var app = boot(JSON.stringify({ v: 3, entries: [validEntry('old', 8)], checkins: [] }));
  var plan = app.api.prepareImport({ entries: [validEntry('new', 6)], checkins: ['2020-01-01'] }, [validEntry('new', 6)]);
  app.api.state.entries = app.api.state.entries.concat(plan.entries);
  assert.strictEqual(app.api.save(), true);
  var saved = JSON.parse(app.values[STORE_KEY]);
  assert.strictEqual(saved.entries.length, 2);
  assert.strictEqual(saved.entries[0].id, 'old');
  assert.deepStrictEqual(saved.checkins, ['2026-11-23']);
});

test('签到按账目日期自动识别，同一天多笔只算一次', function () {
  var app = boot(JSON.stringify({ v: 4, entries: [], checkins: [], plans: [] }));
  var earlier = isoDay(-3);
  var yesterday = isoDay(-1);
  var first = validEntry('same-day-a', 3);
  var second = validEntry('same-day-b', 4);
  var older = validEntry('older', 5);
  first.date = yesterday;
  second.date = yesterday;
  older.date = earlier;
  app.api.state.entries.push(first, second, older);
  assert.strictEqual(app.api.checkinDates().join(','), earlier + ',' + yesterday);
});

test('补记历史日期自动签到，删除后该天签到消失', function () {
  var app = boot(JSON.stringify({ v: 4, entries: [], checkins: [], plans: [] }));
  var day = isoDay(-2);
  var entry = validEntry('backdated', 6);
  entry.date = day;
  app.api.state.entries.push(entry);
  assert.strictEqual(app.api.save(), true);
  assert.deepStrictEqual(JSON.parse(app.values[STORE_KEY]).checkins, [day]);

  app.api.state.entries = [];
  assert.strictEqual(app.api.checkinDates().join(','), '');
  assert.strictEqual(app.api.save(), true);
  assert.deepStrictEqual(JSON.parse(app.values[STORE_KEY]).checkins, []);
});

test('未来日期与无法解析的日期不算签到', function () {
  var app = boot();
  var future = validEntry('future', 1);
  var broken = validEntry('broken', 2);
  future.date = isoDay(1);
  broken.date = '不是日期';
  app.api.state.entries.push(future, broken);
  assert.strictEqual(app.api.checkinDates().join(','), '');
});

test('旧账本里没有账目的签到日期会被重写掉', function () {
  var app = boot(JSON.stringify({
    v: 4,
    entries: [validEntry('only', 8)],
    checkins: ['2026-11-23', '2020-01-01'],
    plans: []
  }));
  assert.strictEqual(app.api.checkinDates().join(','), '2026-11-23');
  assert.deepStrictEqual(JSON.parse(app.values[STORE_KEY]).checkins, ['2026-11-23']);
});

test('导入预览按账目日期统计将新增的签到天数', function () {
  var app = boot(JSON.stringify({ v: 4, entries: [], checkins: [], plans: [] }));
  var day = isoDay(-4);
  var first = validEntry('import-a', 3);
  var second = validEntry('import-b', 4);
  first.date = day;
  second.date = day;
  var plan = app.api.prepareImport({ entries: [first, second], checkins: ['2020-01-01'] }, [first, second]);
  assert.strictEqual(plan.report.added, 2);
  assert.strictEqual(plan.report.addedCheckins, 1);
});

test('桌面关闭偏好独立保存，非法值回退到安全默认', function () {
  var app = boot(JSON.stringify({ v: 4, entries: [], checkins: [], plans: [] }));
  assert.strictEqual(JSON.stringify(app.api.loadClosePreference()), JSON.stringify({ prompt: true, action: 'exit' }));

  app.api.saveClosePreference(false, 'minimize');
  assert.strictEqual(JSON.stringify(app.api.loadClosePreference()), JSON.stringify({ prompt: false, action: 'minimize' }));
  assert.strictEqual(app.values[STORE_KEY + '_desktop_close'],
    JSON.stringify({ prompt: false, action: 'minimize' }));

  app.values[STORE_KEY + '_desktop_close'] = JSON.stringify({ prompt: false, action: 'invalid' });
  assert.strictEqual(JSON.stringify(app.api.loadClosePreference()), JSON.stringify({ prompt: false, action: 'exit' }));
  assert.ok(app.values[STORE_KEY], '关闭偏好不应覆盖账本数据');
});

test('任务完成音效默认开启，非法偏好回退并限制音量', function () {
  var book = JSON.stringify({ v: 5, entries: [], checkins: [], plans: [], accounts: [defaultAccount()] });
  var app = boot(book);
  assert.strictEqual(JSON.stringify(app.api.loadSoundPreference()),
    JSON.stringify({ enabled: true, preset: 'chime', volume: 60 }));

  app.values[SOUND_PREF_KEY] = '{broken';
  assert.strictEqual(JSON.stringify(app.api.loadSoundPreference()),
    JSON.stringify({ enabled: true, preset: 'chime', volume: 60 }));

  app.values[SOUND_PREF_KEY] = JSON.stringify({ enabled: false, preset: 'star', volume: 140.6 });
  assert.strictEqual(JSON.stringify(app.api.loadSoundPreference()),
    JSON.stringify({ enabled: false, preset: 'star', volume: 100 }));

  app.values[SOUND_PREF_KEY] = JSON.stringify({ enabled: 'yes', preset: 'constructor', volume: -4 });
  assert.strictEqual(JSON.stringify(app.api.loadSoundPreference()),
    JSON.stringify({ enabled: true, preset: 'chime', volume: 0 }));
  assert.strictEqual(app.values[STORE_KEY], book, '音效偏好不应改写账本');
  assert.strictEqual(app.api.playSoundPreset('chime', true), false);
});

test('任务音效偏好独立保存且不受账本改写影响', function () {
  var app = boot(JSON.stringify({ v: 4, entries: [], checkins: [], plans: [] }));
  app.api.updateSoundPreference({ enabled: false, preset: 'wood', volume: 35 });
  assert.strictEqual(app.values[SOUND_PREF_KEY],
    JSON.stringify({ enabled: false, preset: 'wood', volume: 35 }));
  assert.strictEqual(JSON.stringify(app.api.loadSoundPreference()),
    JSON.stringify({ enabled: false, preset: 'wood', volume: 35 }));

  app.api.updateSoundPreference({ volume: 0 });
  app.values[STORE_KEY] = JSON.stringify({ v: 4, entries: [], checkins: [], plans: [] });
  assert.strictEqual(JSON.stringify(app.api.loadSoundPreference()),
    JSON.stringify({ enabled: false, preset: 'wood', volume: 0 }));
});

test('仅成功完成计划时播放音效，恢复与关闭后不重复', function () {
  var app = boot(JSON.stringify({ v: 4, entries: [], checkins: [], plans: [] }), { audio: true });
  assert.strictEqual(app.api.addPlan('完成时听一声'), true);
  assert.strictEqual(app.audio.started, 0);

  var id = app.api.state.plans[0].id;
  assert.strictEqual(app.api.setPlanDone(id, true), true);
  app.flushTimers();
  assert.ok(app.audio.started > 0, '完成计划后应创建并启动提示音');
  var afterComplete = app.audio.started;

  assert.strictEqual(app.api.setPlanDone(id, false), true);
  assert.strictEqual(app.audio.started, afterComplete, '恢复待完成不应播放');

  app.api.updateSoundPreference({ enabled: false });
  assert.strictEqual(app.api.setPlanDone(id, true), true);
  assert.strictEqual(app.audio.started, afterComplete, '关闭音效后完成计划不应播放');
});

test('三种内置音色均可生成提示音', function () {
  var app = boot(JSON.stringify({ v: 4, entries: [], checkins: [], plans: [] }), { audio: true });
  ['chime', 'wood', 'star'].forEach(function (preset) {
    var before = app.audio.started;
    assert.strictEqual(app.api.playSoundPreset(preset, true), true);
    assert.ok(app.audio.started > before, preset + ' 应生成提示音');
  });
  assert.strictEqual(app.audio.contexts, 1, '多次播放应复用同一个音频上下文');
});

function createApprovalStore(initialState) {
  return {
    state: initialState || 'missing',
    calls: [],
    failEnable: false,
    read: function () {
      this.calls.push('read');
      return this.state;
    },
    enable: function () {
      this.calls.push('enable');
      if (this.failEnable) throw new Error('模拟写入失败');
      this.state = 'enabled';
    },
    clear: function () {
      this.calls.push('clear');
      this.state = 'missing';
    }
  };
}

test('开发版不写入系统开机启动项', function () {
  var calls = [];
  var approval = createApprovalStore('missing');
  var service = startupModule.createStartupService({
    app: {
      getLoginItemSettings: function () { calls.push('get'); return {}; },
      setLoginItemSettings: function () { calls.push('set'); }
    },
    platform: 'win32',
    isPackaged: false,
    execPath: 'C:\\Apps\\小账本.exe',
    approvalStore: approval
  });
  assert.deepStrictEqual(service.getState(), { supported: false, enabled: false, blocked: false });
  assert.throws(function () { service.setEnabled(true); }, function (error) {
    return error.code === 'UNSUPPORTED';
  });
  assert.deepStrictEqual(calls, [], '开发版不应访问系统启动项');
  assert.deepStrictEqual(approval.calls, [], '开发版不应访问启动审批标记');
});

test('安装版开机启动写入隐藏启动参数并同步开关状态', function () {
  var state = { openAtLogin: false, executableWillLaunchAtLogin: false };
  var writes = [];
  var approval = createApprovalStore('missing');
  var service = startupModule.createStartupService({
    app: {
      getLoginItemSettings: function () {
        return {
          openAtLogin: state.openAtLogin,
          executableWillLaunchAtLogin: state.executableWillLaunchAtLogin
        };
      },
      setLoginItemSettings: function (settings) {
        writes.push(settings);
        state.openAtLogin = settings.openAtLogin === true;
        state.executableWillLaunchAtLogin = state.openAtLogin && settings.enabled === true;
      }
    },
    platform: 'win32',
    isPackaged: true,
    execPath: 'C:\\Apps\\小账本.exe',
    approvalStore: approval
  });

  assert.deepStrictEqual(service.getState(), { supported: true, enabled: false, blocked: false });
  assert.deepStrictEqual(service.setEnabled(true), { supported: true, enabled: true, blocked: false });
  assert.strictEqual(writes[0].path, 'C:\\Apps\\小账本.exe');
  assert.deepStrictEqual(writes[0].args, ['--startup']);
  assert.strictEqual(writes[0].name, '小账本');
  assert.strictEqual(writes[0].enabled, true);
  assert.ok(approval.calls.indexOf('enable') !== -1, '缺少审批值时应写入启用标记');

  assert.deepStrictEqual(service.setEnabled(false), { supported: true, enabled: false, blocked: false });
  assert.strictEqual(writes[1].openAtLogin, false);
  assert.strictEqual(writes[1].enabled, false);
  assert.ok(approval.calls.indexOf('clear') !== -1, '关闭时应清理审批标记');
});

test('启动项已存在但审批值缺失时视为已启用', function () {
  var approval = createApprovalStore('missing');
  var service = startupModule.createStartupService({
    app: {
      getLoginItemSettings: function () {
        return { openAtLogin: true, executableWillLaunchAtLogin: false };
      },
      setLoginItemSettings: function () {}
    },
    platform: 'win32',
    isPackaged: true,
    execPath: 'C:\\Apps\\小账本.exe',
    approvalStore: approval
  });

  assert.deepStrictEqual(service.getState(), { supported: true, enabled: true, blocked: false });
});

test('启动列表已登记但 openAtLogin 未识别参数时仍视为已启用', function () {
  var approval = createApprovalStore('enabled');
  var service = startupModule.createStartupService({
    app: {
      getLoginItemSettings: function () {
        return {
          openAtLogin: false,
          executableWillLaunchAtLogin: true,
          launchItems: [{
            name: '小账本',
            path: 'C:\\Apps\\小账本.exe',
            args: [],
            enabled: true,
            scope: 'user'
          }]
        };
      },
      setLoginItemSettings: function () {}
    },
    platform: 'win32',
    isPackaged: true,
    execPath: 'C:\\Apps\\小账本.exe',
    approvalStore: approval
  });

  assert.deepStrictEqual(service.getState(), { supported: true, enabled: true, blocked: false });
});

test('Windows 禁用启动项时打开开关会直接恢复', function () {
  var approval = createApprovalStore('disabled');
  var settings = { openAtLogin: true, executableWillLaunchAtLogin: false };
  var service = startupModule.createStartupService({
    app: {
      getLoginItemSettings: function () {
        return {
          openAtLogin: settings.openAtLogin,
          executableWillLaunchAtLogin: settings.executableWillLaunchAtLogin
        };
      },
      setLoginItemSettings: function (next) {
        settings.openAtLogin = next.openAtLogin === true;
        settings.executableWillLaunchAtLogin = settings.openAtLogin && next.enabled === true;
      }
    },
    platform: 'win32',
    isPackaged: true,
    execPath: 'C:\\Apps\\小账本.exe',
    approvalStore: approval
  });

  assert.deepStrictEqual(service.getState(), { supported: true, enabled: false, blocked: true });
  assert.deepStrictEqual(service.setEnabled(true), { supported: true, enabled: true, blocked: false });
  assert.strictEqual(approval.state, 'enabled');
  assert.ok(approval.calls.indexOf('enable') !== -1);
});

test('Windows 阻止恢复启动项时返回 BLOCKED', function () {
  var approval = createApprovalStore('disabled');
  approval.failEnable = true;
  var service = startupModule.createStartupService({
    app: {
      getLoginItemSettings: function () {
        return { openAtLogin: true, executableWillLaunchAtLogin: false };
      },
      setLoginItemSettings: function () {}
    },
    platform: 'win32',
    isPackaged: true,
    execPath: 'C:\\Apps\\小账本.exe',
    approvalStore: approval
  });

  assert.deepStrictEqual(service.getState(), { supported: true, enabled: false, blocked: true });
  assert.throws(function () { service.setEnabled(true); }, function (error) {
    return error.code === 'BLOCKED';
  });
});

test('Windows 启动审批值可区分启用、禁用、缺失和编码', function () {
  var parse = startupModule.parseStartupApprovalOutput;
  assert.strictEqual(parse('小账本    REG_BINARY    020000000000000000000000'), 'enabled');
  assert.strictEqual(parse('小账本    REG_BINARY    030000001122334455667788'), 'disabled');
  assert.strictEqual(parse('错误: 系统找不到指定的注册表项或值。'), 'missing');
  assert.strictEqual(parse(Buffer.from('小账本    REG_BINARY    030000001122', 'utf16le')), 'disabled');
});

test('桌面关闭确认界面、设置入口与主进程握手完整', function () {
  var html = fs.readFileSync(path.join(__dirname, '..', '桌面端', '页面源码', '页面.html'), 'utf8');
  var main = fs.readFileSync(path.join(__dirname, '..', '桌面端', '主进程.js'), 'utf8');
  var shell = fs.readFileSync(path.join(__dirname, '..', '桌面端', '桌面外壳.js'), 'utf8');
  var windowInterface = fs.readFileSync(path.join(__dirname, '..', '桌面端', '桌面接口', '窗口接口.js'), 'utf8');
  var preload = fs.readFileSync(path.join(__dirname, '..', '桌面端', '预加载.js'), 'utf8');
  var pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

  assert.ok(html.indexOf('id="btnSettings"') !== -1);
  assert.ok(html.indexOf('id="sidebarDataLabel"') === -1);
  assert.ok(html.indexOf('id="sidebarDataHint"') === -1);
  assert.ok(source.indexOf('电脑本地数据') === -1);
  assert.ok(source.indexOf('账本与程序位于同一总目录') === -1);
  assert.ok(html.indexOf('id="closeConfirmModal"') !== -1);
  assert.ok(html.indexOf('id="closeRemember"') !== -1);
  assert.ok(html.indexOf('id="actionConfirmModal"') !== -1);
  assert.ok(html.indexOf('id="btnActionConfirmCancel"') !== -1);
  assert.ok(html.indexOf('id="settingSoundEnabled"') !== -1);
  assert.ok(html.indexOf('id="soundPresets"') !== -1);
  assert.ok(html.indexOf('id="settingSoundVolume"') !== -1);
  assert.ok(html.indexOf('id="btnPreviewSound"') !== -1);
  assert.ok(html.indexOf('id="settingStartupEnabled"') !== -1);
  assert.ok(html.indexOf('id="settingsStartupHint"') !== -1);
  assert.ok(html.indexOf('id="planProgressView"') !== -1);
  assert.ok(source.indexOf('playCompletionSound') !== -1);
  assert.ok(source.indexOf('getStartupState') !== -1);
  assert.ok(source.indexOf('打开开关会直接尝试恢复') !== -1);
  assert.ok(source.indexOf('请到“设置 > 应用 > 启动”中允许') === -1);
  assert.ok(shell.indexOf("'desktop:close-requested'") !== -1);
  assert.ok(windowInterface.indexOf("'desktop:window-to-tray'") !== -1);
  assert.ok(windowInterface.indexOf("'desktop:get-startup-state'") !== -1);
  assert.ok(windowInterface.indexOf("'desktop:set-startup-enabled'") !== -1);
  assert.ok(main.indexOf('isStartupLaunch') !== -1);
  assert.ok(shell.indexOf("new Tray(") !== -1);
  assert.ok(preload.indexOf('onCloseRequested') !== -1);
  assert.ok(preload.indexOf('getStartupState') !== -1);
  assert.ok(preload.indexOf('setStartupEnabled') !== -1);
  assert.ok(pkg.build.files.indexOf('桌面端/开机启动.js') !== -1, '安装包必须包含开机启动模块');
});

test('更新退出可放行主窗口关闭且不触发关闭确认', function () {
  var desktopShellModule = require(path.join(__dirname, '..', '桌面端', '桌面外壳.js'));
  var windowEvents = Object.create(null);
  var webContentsEvents = Object.create(null);
  var closePrevented = false;

  function FakeWindow() {
    this.webContents = new EventEmitter();
    this.webContents.isDestroyed = function () { return false; };
    this.webContents.setWindowOpenHandler = function () {};
    this.webContents.on = function (name, listener) {
      webContentsEvents[name] = listener;
      return this;
    };
    this.webContents.send = function () {};
    this.removeMenu = function () {};
    this.isDestroyed = function () { return false; };
    this.isMinimized = function () { return false; };
    this.isMaximized = function () { return false; };
    this.isFullScreen = function () { return false; };
    this.on = function (name, listener) {
      windowEvents[name] = listener;
      return this;
    };
    this.once = function () {};
    this.loadFile = function () { return Promise.resolve(); };
  }

  var shell = desktopShellModule.createDesktopShell({
    electron: {
      app: { isPackaged: false },
      BrowserWindow: FakeWindow,
      Menu: {},
      Tray: function () {},
      nativeImage: {},
      session: {},
      dialog: {}
    },
    app: { isPackaged: false },
    pagePath: path.join(__dirname, '..', '桌面端', '页面', '小账本.html'),
    iconPath: path.join(__dirname, '..', '桌面端', '图标.png'),
    isSmokeTest: true
  });

  assert.strictEqual(typeof shell.allowMainWindowClose, 'function');
  shell.createWindow();
  webContentsEvents['did-finish-load']();
  shell.allowMainWindowClose();
  windowEvents.close({ preventDefault: function () { closePrevented = true; } });
  assert.strictEqual(closePrevented, false);
});

test('生成 HTML 中转义记录 ID 且包含导入预览', function () {
  assert.ok(/data-id="' \+ escapeHTML\(e\.id\)/.test(source));
  assert.ok(/escapeHTML\(plan\.text\)/.test(source));
  assert.ok(/escapeHTML\(entry\.text\)/.test(source));
  assert.ok(/data-plan-id="' \+\s*escapeHTML\(plan\.id\)/.test(source));
  var dist = fs.readFileSync(path.join(__dirname, '..', '桌面端', '页面', '小账本.html'), 'utf8');
  assert.ok(dist.indexOf('id="planProgressView"') !== -1);
  assert.ok(dist.indexOf('id="importModal"') >= 0);
  assert.ok(dist.indexOf('这里只是预览，尚未修改账本') >= 0);
  assert.ok(dist.indexOf('id="plansView"') >= 0);
  assert.ok(dist.indexOf('新增计划') >= 0);
  assert.ok(dist.indexOf('id="settingSoundEnabled"') >= 0);
  assert.ok(dist.indexOf('id="btnPreviewSound"') >= 0);
  assert.ok(dist.indexOf('id="settingStartupEnabled"') >= 0);
  assert.ok(dist.indexOf('id="settingsStartupHint"') >= 0);
});

test('记录日期改动后签到立即跟着变且同一天只算一次', function () {
  var app = boot(JSON.stringify({
    v: 4,
    entries: [
      { id: 'a', amount: 1, date: '2026-11-01', category: 'food', note: '', createdAt: 1 },
      { id: 'b', amount: 2, date: '2026-11-02', category: 'food', note: '', createdAt: 2 }
    ],
    checkins: [],
    plans: []
  }));
  assert.strictEqual(app.api.checkinDates().join(','), '2026-11-01,2026-11-02');
  // 日期解析结果会按原始文本缓存，改过日期后必须拿到新结果
  app.api.state.entries[0].date = '2026-11-05';
  assert.strictEqual(app.api.checkinDates().join(','), '2026-11-02,2026-11-05');
  app.api.state.entries[1].date = '2026-11-05';
  assert.strictEqual(app.api.checkinDates().join(','), '2026-11-05', '同一天多笔只算一次签到');
  app.api.state.entries[0].date = '2026-11-05 12:30';
  assert.strictEqual(app.api.checkinDates().join(','), '2026-11-05', '带时间的日期仍归到同一天');
});

test('托盘释放页面后点托盘会重建窗口并重新加载', function () {
  var desktopShellModule = require(path.join(__dirname, '..', '桌面端', '桌面外壳.js'));
  var created = [];

  function FakeWindow() {
    var self = this;
    this.visible = true;
    this.destroyed = false;
    this.loaded = 0;
    this.webContents = new EventEmitter();
    this.webContents.isDestroyed = function () { return self.destroyed; };
    this.webContents.setWindowOpenHandler = function () {};
    this.webContents.on = function () { return this; };
    this.webContents.send = function () {};
    this.removeMenu = function () {};
    this.isDestroyed = function () { return self.destroyed; };
    this.isVisible = function () { return self.visible; };
    this.isMinimized = function () { return false; };
    this.isMaximized = function () { return false; };
    this.isFullScreen = function () { return false; };
    this.show = function () { self.visible = true; };
    this.hide = function () { self.visible = false; };
    this.focus = function () {};
    this.on = function () { return this; };
    this.once = function () { return this; };
    this.destroy = function () {
      self.destroyed = true;
      self.visible = false;
    };
    this.loadFile = function () {
      self.loaded++;
      return Promise.resolve();
    };
    created.push(this);
  }

  var shell = desktopShellModule.createDesktopShell({
    electron: {
      app: { isPackaged: false },
      BrowserWindow: FakeWindow,
      Menu: {},
      Tray: function () {},
      nativeImage: {},
      session: {},
      dialog: {}
    },
    app: { isPackaged: false },
    pagePath: path.join(__dirname, '..', '桌面端', '页面', '小账本.html'),
    iconPath: path.join(__dirname, '..', '桌面端', '图标.png'),
    isSmokeTest: true
  });

  shell.createWindow();
  var first = shell.getWindow();
  assert.ok(first, '首次应创建窗口');
  assert.strictEqual(first.loaded, 1);

  shell.setReleaseMemory(true);
  first.hide();
  shell.releaseMemoryNow();
  assert.strictEqual(shell.isMemoryReleased(), true);
  assert.strictEqual(shell.getWindow(), null, '释放后不应再持有窗口引用');
  assert.strictEqual(first.destroyed, true);

  shell.showMainWindow();
  var second = shell.getWindow();
  assert.ok(second && second !== first, '点托盘后应重建窗口');
  assert.strictEqual(second.loaded, 1, '重建后要重新加载页面');
  assert.strictEqual(shell.isMemoryReleased(), false);
});

test('手机版版本号与桌面版保持一致', function () {
  var pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  var parts = String(pkg.version).split('.').map(Number);
  var versionCode = parts[0] * 10000 + parts[1] * 100 + parts[2];
  var gradle = fs.readFileSync(path.join(__dirname, '..', 'android', 'app', 'build.gradle'), 'utf8');
  assert.ok(gradle.indexOf('versionName "' + pkg.version + '"') >= 0, '安卓 versionName 未对齐 package.json');
  assert.ok(gradle.indexOf('versionCode ' + versionCode) >= 0, '安卓 versionCode 未对齐 package.json');
  var mobile = fs.readFileSync(path.join(__dirname, '..', '手机端', '页面', 'index.html'), 'utf8');
  assert.ok(mobile.indexOf('"version":"' + pkg.version + '"') >= 0, '手机版页面未注入当前版本号');
  assert.ok(mobile.indexOf('api.github.com/repos/fzdzlc/tally-book/releases/latest') >= 0,
    '手机版页面缺少 GitHub 更新检查地址');
});

test('手机版能比较 GitHub 版本并找到 APK 下载包', function () {
  var app = boot(JSON.stringify({ v: 4, entries: [], checkins: [], plans: [] }));
  assert.strictEqual(app.api.compareAppVersions('v1.1.8', '1.1.7'), 1);
  assert.strictEqual(app.api.compareAppVersions('1.1.7', 'v1.1.8'), -1);
  assert.strictEqual(app.api.compareAppVersions('v1.1.7', '1.1.7'), 0);
  assert.strictEqual(app.api.compareAppVersions('', '1.1.7'), 0);

  var downloadUrl = app.api.pickMobileApkAsset({
    assets: [
      { name: '说明.txt', browser_download_url: 'https://example.com/readme.txt' },
      { name: 'tally-book-1.1.8.apk', browser_download_url: 'https://example.com/tally-book-1.1.8.apk' }
    ]
  });
  assert.strictEqual(downloadUrl, 'https://example.com/tally-book-1.1.8.apk');
  assert.strictEqual(app.api.pickMobileApkAsset({ assets: [] }), '');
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
