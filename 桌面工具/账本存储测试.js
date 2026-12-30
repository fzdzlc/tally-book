'use strict';

var assert = require('assert');
var fs = require('node:fs');
var os = require('node:os');
var path = require('node:path');

var bookStoreModule = require('../桌面端/账本存储.js');
var bookChanges = require('../桌面端/账本变更.js');
var tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-book-store-'));

function entry(id, amount, note) {
  return {
    id: id,
    amount: amount,
    merchant: '',
    date: '2026-11-23',
    time: '12:30',
    category: 'food',
    note: note || '测试',
    source: 'manual',
    edited: false,
    createdAt: 1
  };
}

function plan(id, text) {
  return { id: id, text: text, done: false, createdAt: 1, completedAt: null };
}

function storeAt(name) {
  return bookStoreModule.createBookStore({ filePath: path.join(tempRoot, name, '账本.json') });
}

try {
  var store = storeAt('基础');
  assert.strictEqual(store.read().exists, false);
  var initialized = store.initialize({
    v: 4,
    entries: [entry('old', 8)],
    checkins: [],
    plans: [plan('plan-old', '旧计划')]
  });
  assert.strictEqual(initialized.revision, 1);
  assert.deepStrictEqual(initialized.book.checkins, ['2026-11-23']);
  assert.deepStrictEqual(initialized.deletedEntries, []);
  assert.deepStrictEqual(initialized.deletedPlans, []);
  assert.ok(fs.existsSync(store.filePath + '.bak') === false, '首次建库不应产生无意义的旧版备份');

  var untouched = store.initialize({
    v: 4,
    entries: [],
    checkins: [],
    plans: []
  });
  assert.strictEqual(untouched.revision, 1);
  assert.strictEqual(untouched.book.entries.length, 1, '已有账本不能被再次初始化覆盖');

  var added = store.applyPatch({
    entries: {
      add: [{ value: entry('a', 10, '手机新增') }],
      update: [],
      remove: []
    },
    plans: {
      add: [{ value: plan('plan-a', '手机计划') }],
      update: [],
      remove: []
    }
  });
  assert.strictEqual(added.changed, true);
  assert.strictEqual(added.revision, 2);
  assert.strictEqual(added.effects.added.length, 2);
  assert.strictEqual(added.book.entries.length, 2);
  assert.strictEqual(added.book.plans.length, 2);
  assert.ok(fs.existsSync(store.filePath + '.bak'), '变更后应保留上一版备份');

  var baseA = bookStoreModule.fingerprint(added.book.entries.filter(function (item) {
    return item.id === 'a';
  })[0]);
  var concurrent = store.applyPatch({
    entries: {
      add: [{ value: entry('b', 20, '电脑新增') }],
      update: [],
      remove: []
    },
    plans: { add: [], update: [], remove: [] }
  });
  assert.strictEqual(concurrent.revision, 3);
  assert.strictEqual(concurrent.book.entries.length, 3, '两端新增的不同记录应一起保留');

  var overwritten = store.applyPatch({
    entries: {
      add: [],
      update: [{ id: 'a', value: entry('a', 99, '最后保存'), baseHash: '旧指纹' }],
      remove: []
    },
    plans: { add: [], update: [], remove: [] }
  });
  assert.strictEqual(overwritten.book.entries.filter(function (item) {
    return item.id === 'a';
  })[0].amount, 99);
  assert.strictEqual(overwritten.effects.overwritten.length, 1, '同一记录被远端改过时应报告覆盖');
  assert.notStrictEqual(baseA, '旧指纹');

  var missingEdit = store.applyPatch({
    entries: {
      add: [],
      update: [{ id: 'does-not-exist', value: entry('does-not-exist', 5), baseHash: '' }],
      remove: []
    },
    plans: { add: [], update: [], remove: [] }
  });
  assert.strictEqual(missingEdit.changed, false);
  assert.strictEqual(missingEdit.effects.missing.length, 1);
  assert.strictEqual(missingEdit.book.entries.length, 3, '编辑已删除记录不能让它复活');

  var duplicate = store.applyPatch({
    entries: {
      add: [{ value: entry('a', 1, '重复新增') }],
      update: [],
      remove: []
    },
    plans: { add: [], update: [], remove: [] }
  });
  assert.strictEqual(duplicate.changed, false);
  assert.strictEqual(duplicate.effects.duplicate.length, 1);

  var removed = store.applyPatch({
    entries: {
      add: [],
      update: [],
      remove: [{ id: 'b', baseHash: '' }]
    },
    plans: { add: [], update: [], remove: [] }
  });
  assert.strictEqual(removed.book.entries.some(function (item) { return item.id === 'b'; }), false);
  assert.strictEqual(removed.revision, 5);
  assert.ok(removed.deletedEntries.indexOf('b') >= 0, '删除记录应留下墓碑');

  var stalePatch = false;
  try {
    store.applyPatch({
      entries: { add: [{ value: entry('stale', 1) }], update: [], remove: [] },
      plans: { add: [], update: [], remove: [] }
    }, { expectedRevision: 1 });
  } catch (error) {
    stalePatch = error.code === 'BOOK_STALE';
  }
  assert.strictEqual(stalePatch, true, '带修订号的补丁必须拒绝过期修改');

  var stale = false;
  try {
    store.clear(1);
  } catch (error) {
    stale = error.code === 'BOOK_STALE';
  }
  assert.strictEqual(stale, true, '清空必须拒绝过期修订号');
  var revisionRequired = false;
  try {
    store.clear();
  } catch (error) {
    revisionRequired = error.code === 'CLEAR_REVISION_REQUIRED';
  }
  assert.strictEqual(revisionRequired, true, '清空必须要求明确修订号');
  var cleared = store.clear(removed.revision);
  assert.strictEqual(cleared.revision, 6);
  assert.strictEqual(cleared.book.entries.length, 0);
  assert.strictEqual(cleared.book.plans.length, 0);
  ['a', 'b'].forEach(function (id) {
    assert.ok(cleared.deletedEntries.indexOf(id) >= 0, '清空前已有的记录应变成墓碑');
  });

  var broken = storeAt('损坏');
  fs.mkdirSync(path.dirname(broken.filePath), { recursive: true });
  fs.writeFileSync(broken.filePath, '{坏数据', 'utf8');
  var corrupError = null;
  try {
    broken.read();
  } catch (error) {
    corrupError = error;
  }
  assert.ok(corrupError && corrupError.code === 'BOOK_CORRUPT');
  assert.strictEqual(corrupError.raw, '{坏数据');

  var malformed = storeAt('坏记录');
  fs.mkdirSync(path.dirname(malformed.filePath), { recursive: true });
  fs.writeFileSync(malformed.filePath, JSON.stringify({
    version: 1,
    revision: 1,
    book: {
      v: 4,
      entries: [
        { id: 'bad', amount: -1, date: '2026-11-23', createdAt: 1 },
        { id: 'bad', amount: 1, date: '2026-11-23', createdAt: 1 }
      ],
      plans: []
    }
  }), 'utf8');
  var recordError = null;
  try {
    malformed.read();
  } catch (error) {
    recordError = error;
  }
  assert.ok(recordError && recordError.code === 'BOOK_CORRUPT', '坏记录不能被静默过滤');
  assert.ok(recordError.raw.indexOf('"bad"') >= 0);

  var invalidPatch = false;
  try {
    store.applyPatch({
      entries: { add: [{ value: entry('bad', -1) }], update: [], remove: [] },
      plans: { add: [], update: [], remove: [] }
    });
  } catch (error) {
    invalidPatch = error.code === 'PATCH_INVALID';
  }
  assert.strictEqual(invalidPatch, true);

  var roundedToZeroRejected = false;
  try {
    store.applyPatch({
      entries: { add: [{ value: entry('tiny', 0.004) }], update: [], remove: [] },
      plans: { add: [], update: [], remove: [] }
    });
  } catch (error) {
    roundedToZeroRejected = error.code === 'PATCH_INVALID';
  }
  assert.strictEqual(roundedToZeroRejected, true, '四舍五入后为 0 的金额必须拒绝');

  var badDate = entry('bad-date', 2);
  badDate.date = ['2026-11-24'];
  var badDateRejected = false;
  try {
    store.applyPatch({
      entries: { add: [{ value: badDate }], update: [], remove: [] },
      plans: { add: [], update: [], remove: [] }
    });
  } catch (error) {
    badDateRejected = error.code === 'PATCH_INVALID';
  }
  assert.strictEqual(badDateRejected, true, '非字符串日期必须拒绝');

  var badCategory = entry('bad-category', 2);
  badCategory.category = ['food'];
  var badCategoryRejected = false;
  try {
    store.applyPatch({
      entries: { add: [{ value: badCategory }], update: [], remove: [] },
      plans: { add: [], update: [], remove: [] }
    });
  } catch (error) {
    badCategoryRejected = error.code === 'PATCH_INVALID';
  }
  assert.strictEqual(badCategoryRejected, true, '非字符串分类必须拒绝');

  var progressStore = storeAt('计划进度');
  var progressBook = progressStore.initialize({
    v: 4,
    entries: [],
    checkins: [],
    plans: [{
      id: 'progress-plan',
      text: '带进度的计划',
      done: false,
      createdAt: 1,
      completedAt: null,
      progress: [
        { id: 'p2', text: '第二步', createdAt: 20 },
        { id: 'p1', text: '第一步', createdAt: 10 },
        { id: 'p1', text: '重复', createdAt: 11 },
        { id: 'bad', text: ' ', createdAt: 12 }
      ]
    }]
  });
  assert.deepStrictEqual(progressBook.book.plans[0].progress.map(function (item) {
    return item.id;
  }), ['p1', 'p2']);
  var progressPlan = progressBook.book.plans[0];
  var progressUpdated = progressStore.applyPatch({
    entries: { add: [], update: [], remove: [] },
    plans: {
      add: [],
      update: [{
        id: progressPlan.id,
        baseHash: bookStoreModule.fingerprint(progressPlan),
        value: {
          id: progressPlan.id,
          text: progressPlan.text,
          done: true,
          createdAt: progressPlan.createdAt,
          completedAt: 30,
          progress: progressPlan.progress.concat({ id: 'p3', text: '第三步', createdAt: 30 })
        }
      }],
      remove: []
    }
  });
  assert.strictEqual(progressUpdated.changed, true);
  assert.deepStrictEqual(progressUpdated.book.plans[0].progress.map(function (item) {
    return item.id;
  }), ['p1', 'p2', 'p3']);
  assert.strictEqual(progressUpdated.book.plans[0].done, true);

  // ---- 备份恢复：主文件缺失但 .bak 完好时不得静默建空账本 ----
  var backupStore = storeAt('备份恢复');
  backupStore.initialize({ v: 4, entries: [entry('keep', 9)], checkins: [], plans: [] });
  backupStore.applyPatch({
    entries: { add: [{ value: entry('newer', 4) }], update: [], remove: [] },
    plans: { add: [], update: [], remove: [] }
  });
  assert.ok(fs.existsSync(backupStore.filePath + '.bak'), '变更后应保留上一版备份');
  fs.unlinkSync(backupStore.filePath);
  var recovered = backupStore.read();
  assert.strictEqual(recovered.exists, true, '主文件缺失但备份存在时应可读取');
  assert.strictEqual(recovered.recoveredFromBackup, true, '应标记为从备份恢复');
  assert.strictEqual(recovered.revision, 1);
  assert.strictEqual(recovered.book.entries.length, 1);
  assert.strictEqual(recovered.book.entries[0].id, 'keep');
  assert.ok(fs.existsSync(backupStore.filePath), '读取时应恢复主文件');
  var reinitialized = backupStore.initialize({ v: 4, entries: [], checkins: [], plans: [] });
  assert.strictEqual(reinitialized.book.entries.length, 1, '有备份时 initialize 不得写入空账本');

  // ---- 主文件损坏但 .bak 完好：保持锁定，不自动覆盖损坏原件 ----
  var corruptBackupStore = storeAt('坏主文件有备份');
  corruptBackupStore.initialize({ v: 4, entries: [entry('old', 1)], checkins: [], plans: [] });
  corruptBackupStore.applyPatch({
    entries: { add: [{ value: entry('second', 2) }], update: [], remove: [] },
    plans: { add: [], update: [], remove: [] }
  });
  fs.writeFileSync(corruptBackupStore.filePath, '{坏数据', 'utf8');
  var corruptBackupError = null;
  try {
    corruptBackupStore.read();
  } catch (error) {
    corruptBackupError = error;
  }
  assert.ok(corruptBackupError && corruptBackupError.code === 'BOOK_CORRUPT', '主文件损坏时必须保持锁定');
  assert.strictEqual(fs.readFileSync(corruptBackupStore.filePath, 'utf8'), '{坏数据', '损坏原件不得被自动覆盖');

  // ---- 带 BOM 的账本应能读取 ----
  var bomStore = storeAt('BOM');
  fs.mkdirSync(path.dirname(bomStore.filePath), { recursive: true });
  fs.writeFileSync(bomStore.filePath, '﻿' + JSON.stringify({
    version: 1,
    revision: 1,
    book: { v: 4, entries: [entry('bom', 3)], checkins: [], plans: [] },
    deletedEntries: [],
    deletedPlans: []
  }), 'utf8');
  var bomBook = bomStore.read();
  assert.strictEqual(bomBook.exists, true);
  assert.strictEqual(bomBook.book.entries[0].id, 'bom');

  // ---- thumb 与计划进度上限 ----
  var capStore = storeAt('内容上限');
  var longThumb = new Array(300 * 1024 + 1).join('x');
  var manyProgress = [];
  for (var progressIndex = 0; progressIndex < 600; progressIndex++) {
    manyProgress.push({ id: 'p' + progressIndex, text: '步骤' + progressIndex, createdAt: progressIndex + 1 });
  }
  var capped = capStore.initialize({
    v: 4,
    entries: [{ id: 'thumb', amount: 1, date: '2026-11-23', category: 'food', createdAt: 1, thumb: longThumb }],
    checkins: [],
    plans: [{ id: 'plan-cap', text: '上限', done: false, createdAt: 1, completedAt: null, progress: manyProgress }]
  });
  assert.strictEqual(capped.book.entries[0].thumb.length, 256 * 1024, 'thumb 应截断到上限');
  assert.strictEqual(capped.book.plans[0].progress.length, 500, '计划进度应限制为 500 条');

  // ---- 墓碑容量必须覆盖一次最大导入 ----
  var tombEntries = [];
  for (var tombIndex = 0; tombIndex < 5001; tombIndex++) {
    tombEntries.push(entry('t' + tombIndex, 1));
  }
  var tombStore = storeAt('墓碑容量');
  var tombInit = tombStore.initialize({ v: 4, entries: tombEntries, checkins: [], plans: [] });
  var tombCleared = tombStore.clear(tombInit.revision);
  assert.strictEqual(tombCleared.deletedEntries.length, 5001, '清空 5001 条后墓碑不得被截断到 5000');
  assert.ok(tombCleared.deletedEntries.indexOf('t0') >= 0, '最早的被删记录也应保留墓碑');

  // ---- 纯变更层：无需文件系统即可应用补丁、校验修订号并维护墓碑 ----
  var pureEntry = entry('pure', 12, '纯规则');
  var pureCurrent = {
    exists: true,
    revision: 7,
    book: {
      v: 4,
      entries: [pureEntry],
      checkins: ['2026-11-23'],
      plans: []
    },
    deletedEntries: [],
    deletedPlans: []
  };
  var purePatch = bookChanges.applyPatchToBook(pureCurrent, {
    entries: {
      add: [{ value: entry('pure-new', 3) }],
      update: [],
      remove: [{ id: 'pure', baseHash: bookChanges.fingerprint(pureEntry) }]
    },
    plans: { add: [], update: [], remove: [] }
  }, { expectedRevision: 7 });
  assert.strictEqual(purePatch.changed, true);
  assert.deepStrictEqual(purePatch.book.entries.map(function (item) { return item.id; }), ['pure-new']);
  assert.deepStrictEqual(purePatch.deletedEntries, ['pure']);
  assert.strictEqual(pureCurrent.book.entries.length, 1, '纯变更计算不得修改传入快照');
  assert.deepStrictEqual(pureCurrent.deletedEntries, [], '纯变更计算不得修改传入墓碑');
  assert.throws(function () {
    bookChanges.applyPatchToBook(pureCurrent, purePatch, { expectedRevision: 6 });
  }, function (error) {
    return error && error.code === 'BOOK_STALE' && error.revision === 7;
  });
  var pureClear = bookChanges.clearBook(pureCurrent, 7);
  assert.strictEqual(pureClear.book.entries.length, 0);
  assert.deepStrictEqual(pureClear.deletedEntries, ['pure']);

  // 批量更新+删除：一次性改多条时下标必须跟着数组走，不能错位或漏删
  var bulkEntries = ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'].map(function (id, index) {
    return entry(id, index + 1, '批量 ' + id);
  });
  var bulkCurrent = {
    revision: 3,
    book: { v: 4, entries: bulkEntries, checkins: [], plans: [] },
    deletedEntries: [],
    deletedPlans: []
  };
  var bulkPatch = bookChanges.applyPatchToBook(bulkCurrent, {
    entries: {
      add: [{ value: entry('b7', 7, '批量新增') }],
      update: [
        { id: 'b2', value: entry('b2', 22, '改过的 b2') },
        { id: 'b5', value: entry('b5', 55, '改过的 b5') }
      ],
      remove: [{ id: 'b1' }, { id: 'b4' }]
    },
    plans: { add: [], update: [], remove: [] }
  }, { expectedRevision: 3 });
  assert.strictEqual(bulkPatch.changed, true);
  assert.deepStrictEqual(
    bulkPatch.book.entries.map(function (item) { return item.id + ':' + item.amount; }),
    ['b2:22', 'b3:3', 'b5:55', 'b6:6', 'b7:7'],
    '批量更新与删除后顺序和内容都要正确'
  );
  assert.deepStrictEqual(bulkPatch.deletedEntries, ['b1', 'b4']);
  assert.strictEqual(bulkCurrent.book.entries.length, 6, '批量补丁不得改动传入快照');

  console.log('✓ 唯一账本：迁移、原子落盘、补丁合并、覆盖提示、删除防复活和清空冲突均通过');
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
