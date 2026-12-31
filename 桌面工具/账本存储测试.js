'use strict';

var assert = require('assert');
var fs = require('node:fs');
var os = require('node:os');
var path = require('node:path');

var bookStoreModule = require('../桌面端/账本存储.js');
var bookFileModule = require('../桌面端/账本文件.js');
var bookChanges = require('../桌面端/账本变更.js');
var core = require('../桌面端/账本核心.js');
var tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-book-store-'));

function entry(id, amount, note, type, accountId) {
  return {
    id: id,
    amount: amount,
    type: type || 'expense',
    accountId: accountId || core.DEFAULT_ACCOUNT_ID,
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

function account(id, name, initialBalance) {
  return {
    id: id,
    name: name,
    initialBalance: initialBalance,
    createdAt: 1
  };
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

  // ---- v4 -> v5：无损迁移、默认支出/账户、原子替换与原始文件备份 ----
  var migrationStore = storeAt('v4到v5');
  var legacyEntry = entry('legacy', 88.5, '旧备注');
  delete legacyEntry.type;
  delete legacyEntry.accountId;
  legacyEntry.merchant = '旧商户';
  legacyEntry.time = '08:15';
  legacyEntry.category = 'transport';
  legacyEntry.edited = true;
  var legacyPlan = plan('legacy-plan', '旧计划');
  legacyPlan.progress = [];
  var legacyRaw = JSON.stringify({
    version: 1,
    revision: 7,
    updatedAt: '2026-01-01T00:00:00.000Z',
    book: {
      v: 4,
      entries: [legacyEntry],
      checkins: ['2026-11-23'],
      plans: [legacyPlan]
    },
    deletedEntries: ['gone-entry'],
    deletedPlans: ['gone-plan']
  });
  fs.mkdirSync(path.dirname(migrationStore.filePath), { recursive: true });
  fs.writeFileSync(migrationStore.filePath, legacyRaw, 'utf8');
  var migrated = migrationStore.read();
  assert.strictEqual(migrated.book.v, 5);
  assert.strictEqual(migrated.revision, 8, '迁移后应提升修订号，让在线设备重新拉取');
  assert.strictEqual(migrated.migratedFromVersion, 4);
  assert.ok(migrated.migrationBackupPath && fs.existsSync(migrated.migrationBackupPath));
  assert.strictEqual(fs.readFileSync(migrated.migrationBackupPath, 'utf8'), legacyRaw,
    '迁移前备份必须与原始 v4 文件逐字节一致');
  assert.deepStrictEqual(migrated.book.accounts, [account(core.DEFAULT_ACCOUNT_ID, '默认账户', 0)]);
  assert.strictEqual(migrated.book.entries.length, 1);
  assert.strictEqual(migrated.book.entries[0].id, 'legacy');
  assert.strictEqual(migrated.book.entries[0].amount, 88.5);
  assert.strictEqual(migrated.book.entries[0].type, 'expense');
  assert.strictEqual(migrated.book.entries[0].accountId, core.DEFAULT_ACCOUNT_ID);
  ['merchant', 'date', 'time', 'category', 'note', 'source', 'edited', 'createdAt'].forEach(function (field) {
    assert.strictEqual(migrated.book.entries[0][field], legacyEntry[field], '迁移不能丢失 ' + field);
  });
  assert.deepStrictEqual(migrated.book.plans, [legacyPlan]);
  assert.deepStrictEqual(migrated.deletedEntries, ['gone-entry']);
  assert.deepStrictEqual(migrated.deletedPlans, ['gone-plan']);
  assert.strictEqual(JSON.parse(fs.readFileSync(migrationStore.filePath, 'utf8')).book.v, 5);

  // ---- 迁移失败：坏 v4 与备份写入失败都不能覆盖主文件 ----
  var failedMigration = storeAt('迁移失败');
  var invalidLegacyRaw = JSON.stringify({
    version: 1,
    revision: 3,
    book: {
      v: 4,
      entries: [{ id: 'bad-migration', amount: 0, date: '2026-11-23', category: 'food', createdAt: 1 }],
      checkins: [],
      plans: []
    },
    deletedEntries: [],
    deletedPlans: []
  });
  fs.mkdirSync(path.dirname(failedMigration.filePath), { recursive: true });
  fs.writeFileSync(failedMigration.filePath, invalidLegacyRaw, 'utf8');
  assert.throws(function () { failedMigration.read(); }, function (error) {
    return error && error.code === 'BOOK_CORRUPT';
  });
  assert.strictEqual(fs.readFileSync(failedMigration.filePath, 'utf8'), invalidLegacyRaw,
    '无法转换的 v4 原文件必须原样保留');
  assert.strictEqual(fs.existsSync(failedMigration.filePath + '.v4.bak'), false,
    '转换未通过前不应创建迁移备份或改动磁盘');

  var blockedBackup = storeAt('备份失败');
  var validLegacyRaw = JSON.stringify({
    version: 1,
    revision: 2,
    book: { v: 4, entries: [legacyEntry], checkins: [], plans: [] },
    deletedEntries: [],
    deletedPlans: []
  });
  fs.mkdirSync(path.dirname(blockedBackup.filePath), { recursive: true });
  fs.writeFileSync(blockedBackup.filePath, validLegacyRaw, 'utf8');
  fs.mkdirSync(blockedBackup.filePath + '.v4.bak');
  assert.throws(function () { blockedBackup.read(); }, function (error) {
    return error && error.code === 'MIGRATION_BACKUP_FAILED' &&
      error.retryable === true &&
      typeof error.raw === 'string' && error.raw.indexOf('"v":4') >= 0;
  }, '迁移备份写不出来必须是可重试的 MIGRATION_BACKUP_FAILED，而不是账本损坏');
  assert.strictEqual(fs.readFileSync(blockedBackup.filePath, 'utf8'), validLegacyRaw,
    '安全备份写不出来时必须保留原始 v4 主文件');
  assert.strictEqual(fs.existsSync(blockedBackup.filePath + '.v4.bak-1'), false,
    '备份失败不能留下半截文件');
  // 备份失败不是损坏：磁盘问题解决后重试必须能正常迁移，用户不需要导出再导入。
  fs.rmdirSync(blockedBackup.filePath + '.v4.bak');
  var retriedMigration = blockedBackup.read();
  assert.strictEqual(retriedMigration.book.v, 5, '重试后旧账本应迁移成功');
  assert.strictEqual(retriedMigration.migratedFromVersion, 4);
  assert.strictEqual(retriedMigration.book.entries.length, 1);
  assert.ok(fs.existsSync(retriedMigration.migrationBackupPath), '重试成功后仍要保留迁移备份');

  // 备份成功但 v5 写盘失败：同样不能判成损坏，原始 v4 账本必须还能重试。
  var failedWrite = storeAt('迁移写盘失败');
  fs.mkdirSync(path.dirname(failedWrite.filePath), { recursive: true });
  fs.writeFileSync(failedWrite.filePath, validLegacyRaw, 'utf8');
  fs.mkdirSync(failedWrite.filePath + '.tmp-' + process.pid);
  assert.throws(function () { failedWrite.read(); }, function (error) {
    return error && error.code === 'MIGRATION_WRITE_FAILED' && error.retryable === true;
  }, '迁移结果写盘失败必须是可重试的 MIGRATION_WRITE_FAILED');
  assert.strictEqual(fs.readFileSync(failedWrite.filePath, 'utf8'), validLegacyRaw,
    '迁移写盘失败时原始 v4 主文件不能被覆盖');
  fs.rmdirSync(failedWrite.filePath + '.tmp-' + process.pid);
  var retriedWrite = failedWrite.read();
  assert.strictEqual(retriedWrite.book.v, 5, '临时文件冲突解除后重试应成功');
  assert.strictEqual(retriedWrite.book.entries[0].id, 'legacy');

  // ---- v5 损坏、重复账户 ID 与缺少显式类型的旧补丁必须拒绝 ----
  var corruptV5 = storeAt('坏v5');
  var corruptV5Raw = JSON.stringify({
    version: 1,
    revision: 1,
    book: { v: 5, entries: [], checkins: [], plans: [] },
    deletedEntries: [],
    deletedPlans: [],
    deletedAccounts: []
  });
  fs.mkdirSync(path.dirname(corruptV5.filePath), { recursive: true });
  fs.writeFileSync(corruptV5.filePath, corruptV5Raw, 'utf8');
  assert.throws(function () { corruptV5.read(); }, function (error) {
    return error && error.code === 'BOOK_CORRUPT';
  });
  assert.strictEqual(fs.readFileSync(corruptV5.filePath, 'utf8'), corruptV5Raw);

  var duplicateAccountStore = storeAt('重复账户');
  var duplicateAccountRaw = JSON.stringify({
    version: 1,
    revision: 1,
    book: {
      v: 5,
      entries: [],
      checkins: [],
      plans: [],
      accounts: [account('same', '甲', 0), account('same', '乙', 0)]
    },
    deletedEntries: [],
    deletedPlans: [],
    deletedAccounts: []
  });
  fs.mkdirSync(path.dirname(duplicateAccountStore.filePath), { recursive: true });
  fs.writeFileSync(duplicateAccountStore.filePath, duplicateAccountRaw, 'utf8');
  assert.throws(function () { duplicateAccountStore.read(); }, function (error) {
    return error && error.code === 'BOOK_CORRUPT';
  });
  assert.strictEqual(fs.readFileSync(duplicateAccountStore.filePath, 'utf8'), duplicateAccountRaw);

  var oldPatchRaw = fs.readFileSync(store.filePath, 'utf8');
  var oldPatchRevision = store.read().revision;
  var oldEntry = entry('old-client', 5);
  delete oldEntry.type;
  delete oldEntry.accountId;
  assert.throws(function () {
    store.applyPatch({
      entries: { add: [{ value: oldEntry }], update: [], remove: [] },
      plans: { add: [], update: [], remove: [] }
    });
  }, function (error) {
    return error && error.code === 'PATCH_INVALID';
  });
  assert.strictEqual(store.read().revision, oldPatchRevision, '旧格式补丁不能改写 v5 账本');
  assert.strictEqual(fs.readFileSync(store.filePath, 'utf8'), oldPatchRaw);

  // ---- 收支统计、账户余额、改选账户、删除保护与账户墓碑 ----
  var accountStore = storeAt('账户同步');
  var accountBook = accountStore.initialize({
    v: 5,
    entries: [
      entry('income-a', 50, '收入', 'income', 'cash'),
      entry('expense-a', 20, '支出', 'expense', 'cash'),
      entry('income-b', 200, '工资', 'income', 'bank'),
      entry('expense-b', 30, '消费', 'expense', 'bank')
    ],
    checkins: [],
    plans: [],
    accounts: [
      account('cash', '现金', 100),
      account('bank', '银行卡', -20)
    ]
  });
  assert.deepStrictEqual(core.summarizeEntries(accountBook.book.entries), {
    income: 250,
    expense: 50,
    balance: 200
  });
  assert.strictEqual(core.calculateAccountBalance(accountBook.book.accounts[0], accountBook.book.entries), 130);
  assert.strictEqual(core.calculateAccountBalance(accountBook.book.accounts[1], accountBook.book.entries), 150);

  var renamedBank = account('bank', '工资卡', 10);
  renamedBank.createdAt = 1;
  var renamedResult = accountStore.applyPatch({
    accounts: {
      add: [],
      update: [{
        id: 'bank',
        value: renamedBank,
        baseHash: bookStoreModule.fingerprint(accountBook.book.accounts[1])
      }],
      remove: []
    }
  });
  assert.strictEqual(renamedResult.book.accounts.filter(function (item) {
    return item.id === 'bank';
  })[0].name, '工资卡');
  var addedAccount = accountStore.applyPatch({
    accounts: {
      add: [{ value: account('wallet', '零钱', 5) }],
      update: [],
      remove: []
    },
    entries: {
      add: [{ value: entry('wallet-entry', 8, '零钱消费', 'expense', 'wallet') }],
      update: [],
      remove: []
    }
  });
  assert.strictEqual(addedAccount.book.accounts.length, 3);
  assert.strictEqual(core.calculateAccountBalance(addedAccount.book.accounts[2], addedAccount.book.entries), -3);

  var beforeRefused = fs.readFileSync(accountStore.filePath, 'utf8');
  assert.throws(function () {
    accountStore.applyPatch({
      accounts: { add: [], update: [], remove: [{ id: 'wallet' }] }
    });
  }, function (error) {
    return error && error.code === 'ACCOUNT_IN_USE';
  });
  assert.strictEqual(fs.readFileSync(accountStore.filePath, 'utf8'), beforeRefused,
    '被引用账户删除失败时账本文件不能变化');

  var reassignedEntry = entry('wallet-entry', 8, '改选账户', 'expense', 'cash');
  var removedUnused = accountStore.applyPatch({
    accounts: {
      add: [],
      update: [],
      remove: [{ id: 'wallet', baseHash: bookStoreModule.fingerprint(addedAccount.book.accounts[2]) }]
    },
    entries: {
      add: [],
      update: [{ id: 'wallet-entry', value: reassignedEntry, baseHash: bookStoreModule.fingerprint(
        addedAccount.book.entries.filter(function (item) { return item.id === 'wallet-entry'; })[0]
      ) }],
      remove: []
    }
  });
  assert.strictEqual(removedUnused.book.entries.filter(function (item) {
    return item.id === 'wallet-entry';
  })[0].accountId, 'cash');
  assert.strictEqual(removedUnused.deletedAccounts.indexOf('wallet') >= 0, true);
  assert.throws(function () {
    accountStore.applyPatch({
      accounts: { add: [], update: [], remove: [{ id: 'cash' }, { id: 'bank' }] }
    });
  }, function (error) {
    return error && error.code === 'LAST_ACCOUNT';
  });

  var unusedDelete = accountStore.applyPatch({
    accounts: { add: [{ value: account('temporary', '临时', 0) }] }
  });
  var deletedUnused = accountStore.applyPatch({
    accounts: { add: [], update: [], remove: [{ id: 'temporary' }] }
  });
  assert.strictEqual(deletedUnused.deletedAccounts.indexOf('temporary') >= 0, true);
  var clearedAccounts = accountStore.clear(deletedUnused.revision);
  assert.strictEqual(clearedAccounts.book.entries.length, 0);
  assert.deepStrictEqual(clearedAccounts.book.accounts.map(function (item) { return item.id; }),
    ['cash', 'bank'], '清空记录后账户仍保留，避免初始余额和账户结构丢失');
  assert.ok(clearedAccounts.deletedAccounts.indexOf('wallet') >= 0);

  // ---- 极端迁移：主文件已经挪成 .bak、回滚也失败时不能静默覆盖或丢数据 ----
  var rollbackStore = storeAt('迁移回滚失败');
  var rollbackRaw = JSON.stringify({
    version: 1,
    revision: 4,
    book: {
      v: 4,
      entries: [entry('legacy-rollback', 12, '回滚测试')],
      checkins: [],
      plans: []
    },
    deletedEntries: [],
    deletedPlans: []
  });
  fs.mkdirSync(path.dirname(rollbackStore.filePath), { recursive: true });
  fs.writeFileSync(rollbackStore.filePath, rollbackRaw, 'utf8');
  var rollbackBackup = rollbackStore.filePath + '.bak';
  var rollbackMigrationBackup = rollbackStore.filePath + '.v4.bak';
  bookFileModule.setRenameForTesting(function (from, to) {
    var source = String(from);
    if (source.indexOf('.tmp-') >= 0) {
      var writeFailure = new Error('模拟新账本就位失败');
      writeFailure.code = 'EIO';
      throw writeFailure;
    }
    if (source === rollbackBackup) {
      var rollbackFailure = new Error('模拟回滚失败');
      rollbackFailure.code = 'EIO';
      throw rollbackFailure;
    }
    return fs.renameSync(from, to);
  });
  try {
    assert.throws(function () { rollbackStore.read(); }, function (error) {
      return error && error.code === 'MIGRATION_WRITE_FAILED' && error.retryable === true;
    }, '新账本就位失败必须报可重试的 MIGRATION_WRITE_FAILED，而不是账本损坏');
  } finally {
    bookFileModule.setRenameForTesting(null);
  }
  assert.strictEqual(fs.existsSync(rollbackStore.filePath), false,
    '回滚也失败时主文件名会短暂缺失，但数据必须都还在备份里');
  assert.strictEqual(fs.readFileSync(rollbackBackup, 'utf8'), rollbackRaw,
    '原始 v4 账本必须完整躺在 .bak 里');
  assert.strictEqual(fs.readFileSync(rollbackMigrationBackup, 'utf8'), rollbackRaw,
    '迁移备份 .v4.bak 必须同时保留');
  assert.strictEqual(fs.existsSync(rollbackStore.filePath + '.tmp-' + process.pid), false,
    '失败后不能留下半截临时文件');

  // 下一次打开必须能从 .bak 恢复并完成迁移，原有账目一条都不能少
  var recoveredRollback = rollbackStore.read();
  assert.strictEqual(recoveredRollback.exists, true);
  assert.strictEqual(recoveredRollback.recoveredFromBackup, true, '主文件缺失时必须走 .bak 恢复');
  assert.strictEqual(recoveredRollback.book.v, 5);
  assert.strictEqual(recoveredRollback.book.entries.length, 1);
  assert.strictEqual(recoveredRollback.book.entries[0].id, 'legacy-rollback');
  assert.strictEqual(recoveredRollback.book.entries[0].amount, 12);
  assert.ok(fs.existsSync(rollbackMigrationBackup), '恢复后迁移备份仍要保留');

  console.log('✓ 唯一账本：迁移、原子落盘、补丁合并、覆盖提示、删除防复活和清空冲突均通过');
  console.log('✓ 极端迁移：主文件挪成 .bak 且回滚失败时不丢数据，下次打开自动恢复并迁移');
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
