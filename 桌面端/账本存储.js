'use strict';

var fs = require('node:fs');
var path = require('node:path');

var core = require('./账本核心.js');

var ENVELOPE_VERSION = 1;
var MAX_BOOK_BYTES = 50 * 1024 * 1024;
var BOOK_VERSION = core.BOOK_VERSION;
var MAX_IMPORT_ENTRIES = core.MAX_IMPORT_ENTRIES;
var MAX_TOMBSTONES = core.MAX_TOMBSTONES;
var isISODate = core.isISODate;
var makeError = core.makeError;
var normalizeEntry = core.normalizeEntry;
var normalizePlan = core.normalizePlan;
var checkinDates = core.checkinDates;
var makeBook = core.makeBook;
var normalizeBook = core.normalizeBook;
var normalizeDeletedIds = core.normalizeDeletedIds;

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
    return { add: [], update: [], remove: [] };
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
  operations.forEach(function (operation) {
    var current = map[operation.id];
    if (operation.type === 'add') {
      if (current) {
        result.duplicate.push({ kind: kind, id: operation.id });
        return;
      }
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
      for (var index = 0; index < target.length; index++) {
        if (target[index].id === operation.id) {
          target[index] = operation.value;
          break;
        }
      }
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
    for (var i = 0; i < target.length; i++) {
      if (target[i].id === operation.id) {
        target.splice(i, 1);
        break;
      }
    }
    delete map[operation.id];
    rememberDeleted(deleted, operation.id);
    result.removed.push({ kind: kind, id: operation.id });
    result.changed = true;
  });
}

function readEnvelope(filePath) {
  var stat;
  try {
    stat = fs.statSync(filePath);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
  if (stat.size > MAX_BOOK_BYTES) {
    throw makeError('BOOK_CORRUPT', '账本文件超过 ' + Math.floor(MAX_BOOK_BYTES / 1024 / 1024) + ' MB 上限');
  }
  var raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
  raw = raw.replace(/^\uFEFF/, '');
  var envelope;
  try {
    envelope = JSON.parse(raw);
  } catch (error) {
    throw makeError('BOOK_CORRUPT', '账本文件无法解析', { raw: raw });
  }
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw makeError('BOOK_CORRUPT', '账本文件结构不正确', { raw: raw });
  }
  if (envelope.version !== ENVELOPE_VERSION || !isFinite(Number(envelope.revision)) ||
      Number(envelope.revision) < 1) {
    throw makeError('BOOK_CORRUPT', '账本版本或修订号不正确', { raw: raw });
  }
  var book;
  var deletedEntries;
  var deletedPlans;
  try {
    if (!envelope.book || envelope.book.v !== BOOK_VERSION) {
      throw makeError('BOOK_INVALID', '账本版本不正确');
    }
    book = normalizeBook(envelope.book, { strict: true });
    deletedEntries = normalizeDeletedIds(envelope.deletedEntries, '已删除账目');
    deletedPlans = normalizeDeletedIds(envelope.deletedPlans, '已删除计划');
  } catch (error) {
    throw makeError('BOOK_CORRUPT', error.message || '账本内容损坏', { raw: raw });
  }
  return {
    version: ENVELOPE_VERSION,
    revision: Number(envelope.revision),
    updatedAt: String(envelope.updatedAt || ''),
    book: book,
    deletedEntries: deletedEntries,
    deletedPlans: deletedPlans,
    raw: raw
  };
}

function writeEnvelope(filePath, revision, book, deletedEntries, deletedPlans) {
  var directory = path.dirname(filePath);
  var temporary = filePath + '.tmp-' + process.pid;
  var backup = filePath + '.bak';
  var envelope = {
    version: ENVELOPE_VERSION,
    revision: Number(revision),
    updatedAt: new Date().toISOString(),
    book: book,
    deletedEntries: (deletedEntries || []).slice(),
    deletedPlans: (deletedPlans || []).slice()
  };
  fs.mkdirSync(directory, { recursive: true });
  var serialized = JSON.stringify(envelope);
  var fd = fs.openSync(temporary, 'w');
  try {
    fs.writeFileSync(fd, serialized, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    try { fs.closeSync(fd); } catch (ignored) {}
  }
  if (fs.existsSync(filePath)) {
    try {
      fs.copyFileSync(filePath, backup);
    } catch (error) {
      try { fs.unlinkSync(temporary); } catch (ignored) {}
      throw error;
    }
  }
  try {
    fs.renameSync(temporary, filePath);
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch (ignored) {}
    throw error;
  }
  envelope.raw = serialized;
  return envelope;
}

function createBookStore(options) {
  options = options || {};
  var filePath = path.resolve(String(options.filePath || ''));
  if (!filePath) throw new Error('账本文件路径不能为空');
  var cachedEnvelope = null;
  var cachedStamp = '';

  function fileStamp() {
    try {
      var stat = fs.statSync(filePath);
      return stat.size + ':' + stat.mtimeMs;
    } catch (error) {
      return 'missing';
    }
  }

  function remember(envelope) {
    cachedEnvelope = envelope;
    cachedStamp = fileStamp();
  }

  function snapshotOf(envelope, recoveredFromBackup) {
    return {
      exists: true,
      revision: envelope.revision,
      updatedAt: envelope.updatedAt,
      book: envelope.book,
      deletedEntries: envelope.deletedEntries,
      deletedPlans: envelope.deletedPlans,
      raw: envelope.raw,
      recoveredFromBackup: recoveredFromBackup
    };
  }

  function exists() {
    return fs.existsSync(filePath) || fs.existsSync(filePath + '.bak');
  }

  function read() {
    var stamp = fileStamp();
    if (cachedEnvelope && cachedStamp === stamp) return snapshotOf(cachedEnvelope, false);
    var envelope = readEnvelope(filePath);
    var recoveredFromBackup = false;
    if (!envelope) {
      var backupPath = filePath + '.bak';
      if (fs.existsSync(backupPath)) {
        var backupEnvelope = readEnvelope(backupPath);
        if (backupEnvelope) {
          // 主文件缺失但上一版备份完好：先恢复主文件，避免 initialize 误建空账本。
          try { fs.copyFileSync(backupPath, filePath); } catch (ignored) {}
          envelope = backupEnvelope;
          recoveredFromBackup = true;
        }
      }
    }
    if (envelope) remember(envelope);
    return envelope ? snapshotOf(envelope, recoveredFromBackup) : {
      exists: false,
      revision: 0,
      updatedAt: '',
      book: null,
      deletedEntries: [],
      deletedPlans: [],
      raw: '',
      recoveredFromBackup: false
    };
  }

  function initialize(rawBook) {
    var current = read();
    if (current.exists) return current;
    var book = normalizeBook(rawBook);
    var envelope = writeEnvelope(filePath, 1, book, [], []);
    remember(envelope);
    return snapshotOf(envelope, false);
  }

  function applyPatch(patch, options) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw makeError('PATCH_INVALID', '同步补丁格式不正确');
    }
    var current = read();
    if (!current.exists) throw makeError('BOOK_MISSING', '电脑上还没有可共用的账本');
    options = options || {};
    if (options.expectedRevision !== undefined && options.expectedRevision !== null) {
      var expected = Number(options.expectedRevision);
      if (!Number.isInteger(expected) || expected < 1 || expected !== current.revision) {
        throw makeError('BOOK_STALE', '另一台设备刚刚更新过账本', {
          revision: current.revision,
          book: current.book,
          deletedEntries: current.deletedEntries,
          deletedPlans: current.deletedPlans
        });
      }
    }
    var entries = current.book.entries.slice();
    var plans = current.book.plans.slice();
    var result = {
      changed: false,
      added: [],
      updated: [],
      removed: [],
      duplicate: [],
      missing: [],
      overwritten: []
    };
    var deletedEntries = current.deletedEntries.slice();
    var deletedPlans = current.deletedPlans.slice();
    applySideOperations(entries, readPatchSide(patch, 'entries', normalizeEntry), 'entry', result, deletedEntries);
    applySideOperations(plans, readPatchSide(patch, 'plans', normalizePlan), 'plan', result, deletedPlans);

    var book = makeBook(entries, plans);
    if (!result.changed) {
      return {
        ok: true,
        changed: false,
        revision: current.revision,
        book: book,
        deletedEntries: deletedEntries,
        deletedPlans: deletedPlans,
        effects: result
      };
    }
    var envelope = writeEnvelope(filePath, current.revision + 1, book, deletedEntries, deletedPlans);
    remember(envelope);
    return {
      ok: true,
      changed: true,
      revision: envelope.revision,
      updatedAt: envelope.updatedAt,
      book: envelope.book,
      deletedEntries: envelope.deletedEntries,
      deletedPlans: envelope.deletedPlans,
      effects: result
    };
  }

  function clear(expectedRevision) {
    var current = read();
    if (!current.exists) throw makeError('BOOK_MISSING', '电脑上还没有可共用的账本');
    var expected = Number(expectedRevision);
    if (!Number.isInteger(expected) || expected < 1) {
      throw makeError('CLEAR_REVISION_REQUIRED', '清空账本必须带上当前修订号');
    }
    if (expected !== current.revision) {
      throw makeError('BOOK_STALE', '另一台设备刚刚更新过账本', {
        revision: current.revision,
        book: current.book,
        deletedEntries: current.deletedEntries,
        deletedPlans: current.deletedPlans
      });
    }
    var deletedEntries = current.deletedEntries.slice();
    var deletedPlans = current.deletedPlans.slice();
    rememberDeletedMany(deletedEntries, current.book.entries);
    rememberDeletedMany(deletedPlans, current.book.plans);
    var empty = normalizeBook({ v: BOOK_VERSION, entries: [], plans: [] });
    var envelope = writeEnvelope(filePath, current.revision + 1, empty, deletedEntries, deletedPlans);
    remember(envelope);
    return {
      ok: true,
      changed: true,
      revision: envelope.revision,
      updatedAt: envelope.updatedAt,
      book: envelope.book,
      deletedEntries: envelope.deletedEntries,
      deletedPlans: envelope.deletedPlans
    };
  }

  return {
    filePath: filePath,
    exists: exists,
    read: read,
    initialize: initialize,
    applyPatch: applyPatch,
    clear: clear,
    fingerprint: fingerprint
  };
}

module.exports = {
  createBookStore: createBookStore,
  normalizeBook: normalizeBook,
  normalizeEntry: normalizeEntry,
  normalizePlan: normalizePlan,
  fingerprint: fingerprint,
  checkinDates: checkinDates,
  isISODate: isISODate
};
