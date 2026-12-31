'use strict';

var core = require('./账本核心.js');

var BOOK_VERSION = core.BOOK_VERSION;
var MAX_IMPORT_ENTRIES = core.MAX_IMPORT_ENTRIES;
var MAX_TOMBSTONES = core.MAX_TOMBSTONES;
var makeError = core.makeError;
var normalizeEntry = core.normalizeEntry;
var normalizePlan = core.normalizePlan;
var normalizeAccount = core.normalizeAccount;
var makeBook = core.makeBook;
var normalizeBook = core.normalizeBook;
var migrateBookV4ToV5 = core.migrateBookV4ToV5;

function rememberDeleted(list, id) {
  var index = list.indexOf(id);
  if (index >= 0) list.splice(index, 1);
  list.push(id);
  if (list.length > MAX_TOMBSTONES) list.splice(0, list.length - MAX_TOMBSTONES);
  return index < 0;
}

function forgetDeleted(list, id) {
  var index = list.indexOf(id);
  if (index < 0) return false;
  list.splice(index, 1);
  return true;
}

function rememberDeletedMany(list, records) {
  var seen = Object.create(null);
  list.forEach(function (id) { seen[id] = true; });
  (Array.isArray(records) ? records : []).forEach(function (record) {
    var id = record && record.id !== undefined && record.id !== null ? String(record.id) : '';
    if (!id || seen[id]) return;
    seen[id] = true;
    list.push(id);
  });
  if (list.length > MAX_TOMBSTONES) list.splice(0, list.length - MAX_TOMBSTONES);
  return list;
}

function fingerprint(value) {
  return JSON.stringify(value);
}

function indexById(list) {
  var map = Object.create(null);
  (Array.isArray(list) ? list : []).forEach(function (item) {
    if (item && item.id !== undefined && item.id !== null) map[String(item.id)] = item;
  });
  return map;
}

function assertPatchList(list, name) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw makeError('PATCH_INVALID', name + ' 必须是数组');
  if (list.length > MAX_IMPORT_ENTRIES) {
    throw makeError('PATCH_INVALID', name + ' 超过 ' + MAX_IMPORT_ENTRIES + ' 项');
  }
  return list;
}

function readPatchSide(patch, side, normalize) {
  var value = patch && patch[side];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return [];
  }
  var add = assertPatchList(value.add, side + '.add');
  var update = assertPatchList(value.update, side + '.update');
  var remove = assertPatchList(value.remove, side + '.remove');
  var operations = [];
  var seen = Object.create(null);

  add.forEach(function (item) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw makeError('PATCH_INVALID', side + '.add 内容格式不正确');
    }
    var record = normalize(item.value);
    if (!record) throw makeError('PATCH_INVALID', side + '.add 内容不完整');
    if (seen[record.id]) throw makeError('PATCH_INVALID', side + ' 同一 ID 出现多次');
    seen[record.id] = true;
    operations.push({ type: 'add', id: record.id, value: record });
  });

  update.forEach(function (item) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw makeError('PATCH_INVALID', side + '.update 内容格式不正确');
    }
    var record = normalize(item.value);
    if (!record) throw makeError('PATCH_INVALID', side + '.update 内容不完整');
    if (seen[record.id]) throw makeError('PATCH_INVALID', side + ' 同一 ID 出现多次');
    seen[record.id] = true;
    operations.push({
      type: 'update',
      id: record.id,
      value: record,
      baseHash: item.baseHash === undefined ? '' : String(item.baseHash)
    });
  });

  remove.forEach(function (item) {
    var id = item && item.id !== undefined && item.id !== null ? String(item.id).trim() : '';
    if (!id || id.length > 200) throw makeError('PATCH_INVALID', side + '.remove 缺少 ID');
    if (seen[id]) throw makeError('PATCH_INVALID', side + ' 同一 ID 出现多次');
    seen[id] = true;
    operations.push({
      type: 'remove',
      id: id,
      baseHash: item.baseHash === undefined ? '' : String(item.baseHash)
    });
  });

  return operations;
}

function applySideOperations(target, operations, kind, result, deleted) {
  var map = indexById(target);
  // 记录每个 ID 在数组里的下标：批量导入时批量更新/删除不再逐条线性扫全表
  var positions = Object.create(null);
  for (var position = 0; position < target.length; position++) {
    var existing = target[position];
    if (existing && existing.id !== undefined && existing.id !== null) {
      positions[String(existing.id)] = position;
    }
  }
  var hasHoles = false;
  operations.forEach(function (operation) {
    var current = map[operation.id];
    if (operation.type === 'add') {
      if (current) {
        result.duplicate.push({ kind: kind, id: operation.id });
        return;
      }
      positions[operation.id] = target.length;
      target.push(operation.value);
      map[operation.id] = operation.value;
      forgetDeleted(deleted, operation.id);
      result.added.push({ kind: kind, id: operation.id });
      result.changed = true;
      return;
    }
    if (operation.type === 'update') {
      if (!current) {
        result.missing.push({ kind: kind, id: operation.id });
        return;
      }
      if (operation.baseHash && operation.baseHash !== fingerprint(current)) {
        result.overwritten.push({ kind: kind, id: operation.id });
      }
      var updatePosition = positions[operation.id];
      if (updatePosition !== undefined) target[updatePosition] = operation.value;
      map[operation.id] = operation.value;
      forgetDeleted(deleted, operation.id);
      result.updated.push({ kind: kind, id: operation.id });
      result.changed = true;
      return;
    }
    if (!current) {
      result.missing.push({ kind: kind, id: operation.id });
      if (rememberDeleted(deleted, operation.id)) result.changed = true;
      return;
    }
    if (operation.baseHash && operation.baseHash !== fingerprint(current)) {
      result.overwritten.push({ kind: kind, id: operation.id });
    }
    var removePosition = positions[operation.id];
    if (removePosition !== undefined) {
      target[removePosition] = null;
      hasHoles = true;
    }
    delete positions[operation.id];
    delete map[operation.id];
    rememberDeleted(deleted, operation.id);
    result.removed.push({ kind: kind, id: operation.id });
    result.changed = true;
  });
  if (hasHoles) {
    var writeIndex = 0;
    for (var readIndex = 0; readIndex < target.length; readIndex++) {
      if (target[readIndex]) target[writeIndex++] = target[readIndex];
    }
    target.length = writeIndex;
  }
}

function assertCurrentRevision(current, expectedRevision, message) {
  var expected = Number(expectedRevision);
  if (!Number.isInteger(expected) || expected < 1 || expected !== current.revision) {
    throw makeError('BOOK_STALE', message, {
      revision: current.revision,
      book: current.book,
      deletedEntries: current.deletedEntries,
      deletedPlans: current.deletedPlans,
      deletedAccounts: current.deletedAccounts || []
    });
  }
}

function accountIsUsed(entries, accountId) {
  return (Array.isArray(entries) ? entries : []).some(function (entry) {
    return entry && entry.accountId === accountId;
  });
}

function applyPatchToBook(current, patch, options) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw makeError('PATCH_INVALID', '同步补丁格式不正确');
  }
  if (!current || !current.book) throw makeError('BOOK_MISSING', '电脑上还没有可共用的账本');
  options = options || {};
  if (options.expectedRevision !== undefined && options.expectedRevision !== null) {
    assertCurrentRevision(current, options.expectedRevision, '另一台设备刚刚更新过账本');
  }

  var currentBook = current.book.v === BOOK_VERSION
    ? current.book
    : migrateBookV4ToV5(current.book, { strict: true });
  var entries = currentBook.entries.slice();
  var plans = currentBook.plans.slice();
  var accounts = currentBook.accounts.slice();
  var result = {
    changed: false,
    added: [],
    updated: [],
    removed: [],
    duplicate: [],
    missing: [],
    overwritten: []
  };
  var deletedEntries = (current.deletedEntries || []).slice();
  var deletedPlans = (current.deletedPlans || []).slice();
  var deletedAccounts = (current.deletedAccounts || []).slice();
  var accountOperations = readPatchSide(patch, 'accounts', normalizeAccount);
  var accountWrites = accountOperations.filter(function (operation) {
    return operation.type !== 'remove';
  });
  var accountRemovals = accountOperations.filter(function (operation) {
    return operation.type === 'remove';
  });
  applySideOperations(accounts, accountWrites, 'account', result, deletedAccounts);
  applySideOperations(entries, readPatchSide(patch, 'entries', normalizeEntry), 'entry', result, deletedEntries);
  applySideOperations(plans, readPatchSide(patch, 'plans', normalizePlan), 'plan', result, deletedPlans);

  var accountMap = indexById(accounts);
  entries.forEach(function (entry) {
    if (!accountMap[entry.accountId]) {
      throw makeError('ACCOUNT_MISSING', '账目引用的账户不存在');
    }
  });
  if (accountRemovals.length) {
    var removing = accountRemovals.filter(function (operation) {
      return !!accountMap[operation.id];
    });
    if (accounts.length - removing.length < 1) {
      throw makeError('LAST_ACCOUNT', '账本至少需要保留一个账户');
    }
    removing.forEach(function (operation) {
      if (accountIsUsed(entries, operation.id)) {
        throw makeError('ACCOUNT_IN_USE', '这个账户还有账目，请先改选其他账户');
      }
    });
    applySideOperations(accounts, accountRemovals, 'account', result, deletedAccounts);
  }

  return {
    changed: result.changed,
    book: makeBook(entries, plans, accounts),
    deletedEntries: deletedEntries,
    deletedPlans: deletedPlans,
    deletedAccounts: deletedAccounts,
    effects: result
  };
}

function clearBook(current, expectedRevision) {
  if (!current || !current.book) throw makeError('BOOK_MISSING', '电脑上还没有可共用的账本');
  var expected = Number(expectedRevision);
  if (!Number.isInteger(expected) || expected < 1) {
    throw makeError('CLEAR_REVISION_REQUIRED', '清空账本必须带上当前修订号');
  }
  assertCurrentRevision(current, expected, '另一台设备刚刚更新过账本');
  var currentBook = current.book.v === BOOK_VERSION
    ? current.book
    : migrateBookV4ToV5(current.book, { strict: true });
  var deletedEntries = (current.deletedEntries || []).slice();
  var deletedPlans = (current.deletedPlans || []).slice();
  var deletedAccounts = (current.deletedAccounts || []).slice();
  rememberDeletedMany(deletedEntries, currentBook.entries);
  rememberDeletedMany(deletedPlans, currentBook.plans);
  return {
    book: normalizeBook({
      v: BOOK_VERSION,
      entries: [],
      plans: [],
      accounts: currentBook.accounts.slice()
    }, { strict: true }),
    deletedEntries: deletedEntries,
    deletedPlans: deletedPlans,
    deletedAccounts: deletedAccounts
  };
}

module.exports = {
  rememberDeleted: rememberDeleted,
  forgetDeleted: forgetDeleted,
  rememberDeletedMany: rememberDeletedMany,
  fingerprint: fingerprint,
  applyPatchToBook: applyPatchToBook,
  clearBook: clearBook
};
