'use strict';

var fs = require('node:fs');
var path = require('node:path');

var ENVELOPE_VERSION = 1;
var BOOK_VERSION = 4;
var MAX_IMPORT_ENTRIES = 50000;
var MAX_TOMBSTONES = 5000;
var MAX_PLAN_TEXT = 100;
var MAX_PLAN_PROGRESS_TEXT = 200;
var CATEGORY_IDS = {
  food: true,
  transport: true,
  shopping: true,
  daily: true,
  fun: true,
  medical: true,
  home: true,
  comm: true,
  study: true,
  gift: true,
  other: true
};

function pad2(value) {
  return value < 10 ? '0' + value : String(value);
}

function todayISO() {
  var date = new Date();
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
}

function isISODate(value) {
  var text = String(value || '');
  var match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  var date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.getFullYear() === Number(match[1]) &&
    date.getMonth() === Number(match[2]) - 1 &&
    date.getDate() === Number(match[3]);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function makeError(code, message, data) {
  var error = new Error(message || code);
  error.code = code;
  if (data && typeof data === 'object') {
    Object.keys(data).forEach(function (key) { error[key] = data[key]; });
  }
  return error;
}

function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  var id = raw.id === undefined || raw.id === null ? '' : String(raw.id).trim();
  var amount = Math.round(Number(raw.amount) * 100) / 100;
  if (!id || id.length > 200 || !isFinite(amount) || amount <= 0 || amount > 1000000) return null;
  if (typeof raw.date !== 'string' || !isISODate(raw.date)) return null;

  var time = String(raw.time == null ? '' : raw.time).trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) time = '';
  var createdAt = Number(raw.createdAt);
  if (!isFinite(createdAt) || createdAt <= 0) createdAt = 1;
  var category = 'other';
  if (raw.category !== undefined && raw.category !== null) {
    if (typeof raw.category !== 'string') return null;
    category = hasOwn(CATEGORY_IDS, raw.category) ? raw.category : 'other';
  }

  var entry = {
    id: id,
    amount: amount,
    merchant: String(raw.merchant == null ? '' : raw.merchant).trim().slice(0, 200),
    date: raw.date,
    time: time,
    category: category,
    note: String(raw.note == null ? '' : raw.note).trim().slice(0, 200),
    source: 'manual',
    edited: !!raw.edited,
    createdAt: createdAt
  };
  if (raw.thumb !== undefined && raw.thumb !== null && String(raw.thumb)) {
    entry.thumb = String(raw.thumb);
  }
  return entry;
}

function normalizePlanProgressList(list) {
  var seen = Object.create(null);
  var out = [];
  (Array.isArray(list) ? list : []).forEach(function (raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    var id = raw.id === undefined || raw.id === null ? '' : String(raw.id).trim();
    var text = String(raw.text == null ? '' : raw.text).trim();
    var createdAt = Number(raw.createdAt);
    var createdAtDate = new Date(createdAt);
    if (!id || id.length > 200 || !text || !isFinite(createdAt) || createdAt <= 0 ||
        !isFinite(createdAtDate.getTime()) || seen[id]) return;
    seen[id] = true;
    out.push({
      id: id,
      text: Array.from(text).slice(0, MAX_PLAN_PROGRESS_TEXT).join(''),
      createdAt: createdAt
    });
  });
  return out.sort(function (a, b) { return a.createdAt - b.createdAt; });
}

function normalizePlan(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  var id = raw.id === undefined || raw.id === null ? '' : String(raw.id).trim();
  var text = String(raw.text == null ? '' : raw.text).trim();
  var createdAt = Number(raw.createdAt);
  if (!id || id.length > 200 || !text || !isFinite(createdAt) || createdAt <= 0) return null;
  var done = raw.done === true;
  var completedAt = null;
  if (done) {
    completedAt = Number(raw.completedAt);
    if (!isFinite(completedAt) || completedAt <= 0) return null;
  }
  return {
    id: id,
    text: Array.from(text).slice(0, MAX_PLAN_TEXT).join(''),
    done: done,
    createdAt: createdAt,
    completedAt: completedAt,
    progress: normalizePlanProgressList(raw.progress)
  };
}

function normalizeEntries(list, options) {
  var out = [];
  var seen = Object.create(null);
  var strict = !!(options && options.strict);
  (Array.isArray(list) ? list : []).forEach(function (raw) {
    var entry = normalizeEntry(raw);
    if (!entry) {
      if (strict) throw makeError('PATCH_INVALID', '账目内容不完整');
      return;
    }
    if (seen[entry.id]) {
      if (strict) throw makeError('PATCH_INVALID', '账目 ID 重复');
      return;
    }
    seen[entry.id] = true;
    out.push(entry);
  });
  return out;
}

function normalizePlans(list, options) {
  var out = [];
  var seen = Object.create(null);
  var strict = !!(options && options.strict);
  (Array.isArray(list) ? list : []).forEach(function (raw) {
    var plan = normalizePlan(raw);
    if (!plan) {
      if (strict) throw makeError('PATCH_INVALID', '计划内容不完整');
      return;
    }
    if (seen[plan.id]) {
      if (strict) throw makeError('PATCH_INVALID', '计划 ID 重复');
      return;
    }
    seen[plan.id] = true;
    out.push(plan);
  });
  return out;
}

function checkinDates(entries) {
  var today = todayISO();
  var seen = Object.create(null);
  var dates = [];
  (Array.isArray(entries) ? entries : []).forEach(function (entry) {
    if (!entry || !isISODate(entry.date) || entry.date > today || seen[entry.date]) return;
    seen[entry.date] = true;
    dates.push(entry.date);
  });
  return dates.sort();
}

function normalizeBook(raw, options) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.entries)) {
    throw makeError('BOOK_INVALID', '账本结构不完整');
  }
  var entries = normalizeEntries(raw.entries, options);
  if (!Array.isArray(raw.plans)) throw makeError('BOOK_INVALID', '账本计划结构不完整');
  var plans = normalizePlans(raw.plans, options);
  return {
    v: BOOK_VERSION,
    entries: entries,
    checkins: checkinDates(entries),
    plans: plans
  };
}

function normalizeDeletedIds(list, label) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw makeError('BOOK_CORRUPT', label + ' 必须是数组');
  if (list.length > MAX_TOMBSTONES) throw makeError('BOOK_CORRUPT', label + ' 数量超过上限');
  var seen = Object.create(null);
  var ids = [];
  list.forEach(function (raw) {
    var id = raw === undefined || raw === null ? '' : String(raw).trim();
    if (!id || id.length > 200 || seen[id]) {
      throw makeError('BOOK_CORRUPT', label + ' 内容不正确');
    }
    seen[id] = true;
    ids.push(id);
  });
  return ids;
}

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
  var raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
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
    book: normalizeBook(book),
    deletedEntries: (deletedEntries || []).slice(),
    deletedPlans: (deletedPlans || []).slice()
  };
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(temporary, JSON.stringify(envelope, null, 2), 'utf8');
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
  return envelope;
}

function createBookStore(options) {
  options = options || {};
  var filePath = path.resolve(String(options.filePath || ''));
  if (!filePath) throw new Error('账本文件路径不能为空');

  function exists() {
    return fs.existsSync(filePath);
  }

  function read() {
    var envelope = readEnvelope(filePath);
    return envelope ? {
      exists: true,
      revision: envelope.revision,
      updatedAt: envelope.updatedAt,
      book: envelope.book,
      deletedEntries: envelope.deletedEntries,
      deletedPlans: envelope.deletedPlans,
      raw: envelope.raw
    } : {
      exists: false,
      revision: 0,
      updatedAt: '',
      book: null,
      deletedEntries: [],
      deletedPlans: [],
      raw: ''
    };
  }

  function initialize(rawBook) {
    var current = read();
    if (current.exists) return current;
    var book = normalizeBook(rawBook);
    var envelope = writeEnvelope(filePath, 1, book, [], []);
    return {
      exists: true,
      revision: envelope.revision,
      updatedAt: envelope.updatedAt,
      book: envelope.book,
      deletedEntries: envelope.deletedEntries,
      deletedPlans: envelope.deletedPlans,
      raw: JSON.stringify(envelope.book)
    };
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
    var entries = current.book.entries.map(function (entry) {
      return normalizeEntry(entry);
    });
    var plans = current.book.plans.map(function (plan) {
      return normalizePlan(plan);
    });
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

    var book = normalizeBook({ v: BOOK_VERSION, entries: entries, plans: plans });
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
