'use strict';

/* 与 UI / Electron 无关的账本领域核心；Node 与浏览器共用。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TallyCore = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  var BOOK_VERSION = 5;
  var DEFAULT_ACCOUNT_ID = 'account-default';
  var MAX_IMPORT_ENTRIES = 50000;
  var MAX_TOMBSTONES = MAX_IMPORT_ENTRIES + 10000;
  var MAX_THUMB_LENGTH = 256 * 1024;
  var MAX_PLAN_PROGRESS = 500;
  var MAX_PLAN_TEXT = 100;
  var MAX_PLAN_PROGRESS_TEXT = 200;
  var MAX_ACCOUNT_NAME = 40;
  var MAX_ACCOUNT_BALANCE = 100000000;
  var ENTRY_TYPES = {
    expense: true,
    income: true
  };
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

  function normalizeEntry(raw, options) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var id = raw.id === undefined || raw.id === null ? '' : String(raw.id).trim();
    var amount = Math.round(Number(raw.amount) * 100) / 100;
    if (!id || id.length > 200 || !isFinite(amount) || amount <= 0 || amount > 1000000) return null;
    if (typeof raw.date !== 'string' || !isISODate(raw.date)) return null;
    var legacyV4 = !!(options && options.legacyV4);
    var type = legacyV4 ? 'expense' : raw.type;
    if (typeof type !== 'string' || !hasOwn(ENTRY_TYPES, type)) return null;
    var accountId = legacyV4 ? DEFAULT_ACCOUNT_ID : raw.accountId;
    if (typeof accountId !== 'string') return null;
    accountId = accountId.trim();
    if (!accountId || accountId.length > 200) return null;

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
      type: type,
      accountId: accountId,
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
      entry.thumb = String(raw.thumb).slice(0, MAX_THUMB_LENGTH);
    }
    return entry;
  }

  function normalizeAccount(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var id = raw.id === undefined || raw.id === null ? '' : String(raw.id).trim();
    if (!id || id.length > 200) return null;
    if (typeof raw.name !== 'string') return null;
    var name = Array.from(raw.name.trim()).slice(0, MAX_ACCOUNT_NAME).join('');
    if (!name) return null;
    if (raw.initialBalance === undefined || raw.initialBalance === null ||
        Array.isArray(raw.initialBalance)) return null;
    var initialBalance = Math.round(Number(raw.initialBalance) * 100) / 100;
    if (!isFinite(initialBalance) || Math.abs(initialBalance) > MAX_ACCOUNT_BALANCE) return null;
    var createdAt = Number(raw.createdAt);
    if (!isFinite(createdAt) || createdAt <= 0) createdAt = 1;
    return {
      id: id,
      name: name,
      initialBalance: initialBalance,
      createdAt: createdAt
    };
  }

  function normalizePlanProgressList(list) {
    var seen = Object.create(null);
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (raw) {
      if (out.length >= MAX_PLAN_PROGRESS) return;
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
      var entry = normalizeEntry(raw, options);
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

  function normalizeAccounts(list, options) {
    var out = [];
    var seen = Object.create(null);
    var strict = !!(options && options.strict);
    (Array.isArray(list) ? list : []).forEach(function (raw) {
      var account = normalizeAccount(raw);
      if (!account) {
        if (strict) throw makeError('PATCH_INVALID', '账户内容不完整');
        return;
      }
      if (seen[account.id]) {
        if (strict) throw makeError('PATCH_INVALID', '账户 ID 重复');
        return;
      }
      seen[account.id] = true;
      out.push(account);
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

  function makeBook(entries, plans, accounts) {
    return {
      v: BOOK_VERSION,
      entries: entries,
      checkins: checkinDates(entries),
      plans: plans,
      accounts: accounts
    };
  }

  function normalizeBook(raw, options) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.entries)) {
      throw makeError('BOOK_INVALID', '账本结构不完整');
    }
    var entries = normalizeEntries(raw.entries, options);
    if (!Array.isArray(raw.plans)) throw makeError('BOOK_INVALID', '账本计划结构不完整');
    var plans = normalizePlans(raw.plans, options);
    if (!Array.isArray(raw.accounts)) throw makeError('BOOK_INVALID', '账本账户结构不完整');
    var accounts = normalizeAccounts(raw.accounts, options);
    if (!accounts.length) throw makeError('BOOK_INVALID', '账本至少需要一个账户');
    var accountIds = Object.create(null);
    accounts.forEach(function (account) { accountIds[account.id] = true; });
    entries.forEach(function (entry) {
      if (!accountIds[entry.accountId]) {
        throw makeError('BOOK_INVALID', '账目引用了不存在的账户');
      }
    });
    return makeBook(entries, plans, accounts);
  }

  function migrateBookV4ToV5(raw, options) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.v !== 4 ||
        !Array.isArray(raw.entries)) {
      throw makeError('BOOK_INVALID', '旧版账本结构不完整');
    }
    if (!Array.isArray(raw.plans)) throw makeError('BOOK_INVALID', '旧版账本计划结构不完整');
    var settings = options || {};
    var entries = normalizeEntries(raw.entries, {
      strict: !!settings.strict,
      legacyV4: true
    });
    var plans = normalizePlans(raw.plans, { strict: !!settings.strict });
    var accounts = [{
      id: DEFAULT_ACCOUNT_ID,
      name: '默认账户',
      initialBalance: 0,
      createdAt: 1
    }];
    return makeBook(entries, plans, accounts);
  }

  function summarizeEntries(list) {
    var income = 0;
    var expense = 0;
    (Array.isArray(list) ? list : []).forEach(function (entry) {
      if (!entry) return;
      var cents = Math.round(Number(entry.amount) * 100);
      if (!isFinite(cents)) return;
      if (entry.type === 'income') income += cents;
      else expense += cents;
    });
    return {
      income: income / 100,
      expense: expense / 100,
      balance: (income - expense) / 100
    };
  }

  function calculateAccountBalance(account, entries) {
    if (!account) return 0;
    var cents = Math.round(Number(account.initialBalance) * 100);
    if (!isFinite(cents)) cents = 0;
    (Array.isArray(entries) ? entries : []).forEach(function (entry) {
      if (!entry || entry.accountId !== account.id) return;
      var amount = Math.round(Number(entry.amount) * 100);
      if (!isFinite(amount)) return;
      if (entry.type === 'income') cents += amount;
      else cents -= amount;
    });
    return cents / 100;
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

  return {
    BOOK_VERSION: BOOK_VERSION,
    DEFAULT_ACCOUNT_ID: DEFAULT_ACCOUNT_ID,
    MAX_IMPORT_ENTRIES: MAX_IMPORT_ENTRIES,
    MAX_TOMBSTONES: MAX_TOMBSTONES,
    MAX_THUMB_LENGTH: MAX_THUMB_LENGTH,
    MAX_PLAN_PROGRESS: MAX_PLAN_PROGRESS,
    MAX_PLAN_TEXT: MAX_PLAN_TEXT,
    MAX_PLAN_PROGRESS_TEXT: MAX_PLAN_PROGRESS_TEXT,
    MAX_ACCOUNT_NAME: MAX_ACCOUNT_NAME,
    MAX_ACCOUNT_BALANCE: MAX_ACCOUNT_BALANCE,
    ENTRY_TYPES: ENTRY_TYPES,
    pad2: pad2,
    todayISO: todayISO,
    isISODate: isISODate,
    hasOwn: hasOwn,
    makeError: makeError,
    normalizeEntry: normalizeEntry,
    normalizeAccount: normalizeAccount,
    normalizePlanProgressList: normalizePlanProgressList,
    normalizePlan: normalizePlan,
    normalizeEntries: normalizeEntries,
    normalizeAccounts: normalizeAccounts,
    normalizePlans: normalizePlans,
    checkinDates: checkinDates,
    makeBook: makeBook,
    normalizeBook: normalizeBook,
    migrateBookV4ToV5: migrateBookV4ToV5,
    summarizeEntries: summarizeEntries,
    calculateAccountBalance: calculateAccountBalance,
    normalizeDeletedIds: normalizeDeletedIds
  };
});
