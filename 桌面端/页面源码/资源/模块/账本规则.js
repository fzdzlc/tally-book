'use strict';

/* 页面与 Node 测试共用的纯账本规则；不依赖 DOM、存储、网络或 Electron。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../../../账本核心.js'));
  } else {
    root.TallyRules = factory(root.TallyCore);
  }
})(typeof window !== 'undefined' ? window : this, function (core) {
  var BOOK_VERSION = core.BOOK_VERSION || 5;
  var DEFAULT_ACCOUNT_ID = core.DEFAULT_ACCOUNT_ID || 'account-default';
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

  function defaultAccount() {
    return {
      id: DEFAULT_ACCOUNT_ID,
      name: '默认账户',
      initialBalance: 0,
      createdAt: 1
    };
  }

  function normalizeAccounts(list) {
    var accounts = core.normalizeAccounts(list);
    return accounts.length ? accounts : [defaultAccount()];
  }

  function ensureEntryAccounts(entries, accounts) {
    var ids = Object.create(null);
    accounts.forEach(function (account) { ids[account.id] = true; });
    var fallbackAccountId = accounts[0] ? accounts[0].id : DEFAULT_ACCOUNT_ID;
    var changed = false;
    var output = entries.map(function (entry) {
      if (ids[entry.accountId]) return entry;
      changed = true;
      return Object.assign({}, entry, { accountId: fallbackAccountId });
    });
    return { entries: output, changed: changed };
  }

  function summarizeEntries(list) {
    return core.summarizeEntries(list);
  }

  function accountBalance(account, entries) {
    return core.calculateAccountBalance(account, entries);
  }

  function pad2(value) {
    return value < 10 ? '0' + value : String(value);
  }

  function toISO(date) {
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
  }

  function todayISO(now) {
    return toISO(now instanceof Date ? now : new Date());
  }

  function dayAdd(iso, days) {
    var parts = String(iso).split('-');
    var date = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])) +
      days * 86400000);
    return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
  }

  function dayDiff(fromIso, endIso) {
    var from = String(fromIso).split('-');
    var end = String(endIso).split('-');
    var fromUtc = Date.UTC(Number(from[0]), Number(from[1]) - 1, Number(from[2]));
    var endUtc = Date.UTC(Number(end[0]), Number(end[1]) - 1, Number(end[2]));
    return Math.round((endUtc - fromUtc) / 86400000);
  }

  function buildDate(year, month, day) {
    var y = Number(year), m = Number(month), d = Number(day);
    if (!(y >= 1900 && y <= 2200)) return { ok: false, reason: 'unparsable' };
    if (!(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return { ok: false, reason: 'invalid' };
    var iso = y + '-' + pad2(m) + '-' + pad2(d);
    if (!core.isISODate(iso)) return { ok: false, reason: 'invalid' };
    return { ok: true, date: iso };
  }

  function fromTimestamp(milliseconds) {
    var date = new Date(milliseconds);
    if (isNaN(date.getTime())) return { ok: false, reason: 'unparsable' };
    return buildDate(date.getFullYear(), date.getMonth() + 1, date.getDate());
  }

  function parseEntryDateUncached(raw, today, state) {
    if (raw === null || raw === undefined) return { ok: false, reason: 'missing' };
    if (typeof raw === 'number') {
      if (!isFinite(raw)) return { ok: false, reason: 'unparsable' };
      if (Number.isInteger(raw) && raw >= 10000000 && raw <= 99999999) {
        var digits = String(raw);
        return buildDate(digits.slice(0, 4), digits.slice(4, 6), digits.slice(6, 8));
      }
      return fromTimestamp(Math.abs(raw) > 1e11 ? raw : raw * 1000);
    }

    var text = String(raw).trim();
    if (!text) return { ok: false, reason: 'missing' };
    if (/^\d{8}$/.test(text)) return buildDate(text.slice(0, 4), text.slice(4, 6), text.slice(6, 8));
    if (/^\d{13}$/.test(text)) return fromTimestamp(Number(text));
    if (/^\d{10}$/.test(text)) return fromTimestamp(Number(text) * 1000);

    var withYear = text.match(/^(\d{4})\s*[-\/.年]\s*(\d{1,2})\s*[-\/.月]\s*(\d{1,2})\s*日?/);
    if (withYear) return buildDate(withYear[1], withYear[2], withYear[3]);

    var monthDay = text.match(/^(\d{1,2})\s*[-\/.月]\s*(\d{1,2})\s*日?$/);
    if (monthDay) {
      // 不含年份时要靠"今天"推断年份，结果会随日期变化，缓存方需要知道这一点
      if (state && !today) state.dayDependent = true;
      var currentToday = today || todayISO();
      var thisYear = currentToday.slice(0, 4);
      var guess = buildDate(thisYear, monthDay[1], monthDay[2]);
      if (!guess.ok) return guess;
      if (guess.date > currentToday) {
        return buildDate(String(Number(thisYear) - 1), monthDay[1], monthDay[2]);
      }
      return guess;
    }

    return { ok: false, reason: 'unparsable' };
  }

  var PARSE_CACHE_LIMIT = 4000;
  var entryDateParseCache = typeof Map === 'function' ? new Map() : null;

  // 同一条记录的日期在一次渲染里会被筛选、分组、签到、统计反复追问，
  // 而每次解析都要跑多条正则。这里按原始文本缓存结果：日期重复率很高，
  // 命中率通常在 90% 以上，整表重扫的成本随之降到一次 Map 查找。
  function parseEntryDate(raw, today) {
    if (!entryDateParseCache || typeof raw !== 'string') {
      return parseEntryDateUncached(raw, today, null);
    }
    var key = today ? raw + '\u0000' + today : raw;
    var hit = entryDateParseCache.get(key);
    if (hit) {
      if (!hit.dayDependent || hit.dayStamp === todayISO()) return hit.result;
    }
    var state = { dayDependent: false };
    var result = parseEntryDateUncached(raw, today, state);
    if (entryDateParseCache.size >= PARSE_CACHE_LIMIT) entryDateParseCache.clear();
    entryDateParseCache.set(key, {
      result: result,
      dayDependent: state.dayDependent,
      dayStamp: state.dayDependent ? todayISO() : ''
    });
    return result;
  }

  function normalizeCheckins(list) {
    var seen = {};
    var output = [];
    (Array.isArray(list) ? list : []).forEach(function (date) {
      if (!core.isISODate(date) || seen[date]) return;
      seen[date] = true;
      output.push(date);
    });
    return output.sort();
  }

  function normalizeLocalEntries(list) {
    var seen = Object.create(null);
    var entries = [];
    var badIds = false;
    var changed = false;
    (Array.isArray(list) ? list : []).forEach(function (raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        changed = true;
        return;
      }
      var id = raw.id === undefined || raw.id === null ? '' : String(raw.id).trim();
      if (!id || id.length > 200 || seen[id]) {
        badIds = true;
        return;
      }
      seen[id] = true;
      var amount = Number(raw.amount);
      if (!isFinite(amount) || amount <= 0) {
        changed = true;
        return;
      }
      var type = raw.type === 'income' ? 'income' : 'expense';
      if (raw.type !== 'expense' && raw.type !== 'income') changed = true;
      var accountId = typeof raw.accountId === 'string' ? raw.accountId.trim() : '';
      if (!accountId || accountId.length > 200) {
        accountId = DEFAULT_ACCOUNT_ID;
        changed = true;
      }
      var category = typeof raw.category === 'string' &&
        Object.prototype.hasOwnProperty.call(CATEGORY_IDS, raw.category) ? raw.category : 'other';
      if (String(raw.id).trim() !== raw.id || typeof raw.amount !== 'number' ||
          Math.round(amount * 100) / 100 !== amount || category !== raw.category ||
          type !== raw.type || accountId !== raw.accountId) {
        changed = true;
      }
      entries.push(Object.assign({}, raw, {
        id: id,
        amount: Math.round(amount * 100) / 100,
        type: type,
        accountId: accountId,
        category: category
      }));
    });
    return { entries: entries, badIds: badIds, changed: changed };
  }

  function prepareLegacyBookForStorage(rawBook, options) {
    var settings = options || {};
    var today = settings.today || todayISO(settings.now);
    var now = settings.now instanceof Date ? settings.now.getTime() : Number(settings.now) || Date.now();
    if (!rawBook || typeof rawBook !== 'object' || Array.isArray(rawBook) ||
        !Array.isArray(rawBook.entries)) {
      throw new Error('旧账本结构不完整');
    }
    var seen = Object.create(null);
    var entries = [];
    rawBook.entries.forEach(function (raw, index) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('第 ' + (index + 1) + ' 条记录格式不正确');
      }
      var id = raw.id === undefined || raw.id === null ? '' : String(raw.id).trim();
      var amount = Math.round(Number(raw.amount) * 100) / 100;
      if (!id || id.length > 200 || !isFinite(amount) || amount <= 0 || amount > 1000000) {
        throw new Error('第 ' + (index + 1) + ' 条记录内容不完整');
      }
      if (seen[id]) throw new Error('第 ' + (index + 1) + ' 条记录 ID 重复');
      seen[id] = true;
      if (raw.category !== undefined && raw.category !== null && typeof raw.category !== 'string') {
        throw new Error('第 ' + (index + 1) + ' 条记录分类格式不正确');
      }

      var parsed = parseEntryDate(raw.date, today);
      var date = '';
      if (parsed.ok) date = parsed.date;
      else if (parsed.reason === 'missing') date = today;
      else throw new Error('第 ' + (index + 1) + ' 条记录日期无法识别');

      var time = String(raw.time == null ? '' : raw.time).trim();
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) time = '';
      var createdAt = Number(raw.createdAt);
      if (!isFinite(createdAt) || createdAt <= 0) createdAt = now;
      var entry = {
        id: id,
        amount: Math.round(amount * 100) / 100,
        type: 'expense',
        accountId: DEFAULT_ACCOUNT_ID,
        merchant: String(raw.merchant == null ? '' : raw.merchant).trim().slice(0, 200),
        date: date,
        time: time,
        category: (typeof raw.category === 'string' &&
          Object.prototype.hasOwnProperty.call(CATEGORY_IDS, raw.category)) ? raw.category : 'other',
        note: String(raw.note == null ? '' : raw.note).trim().slice(0, 200),
        source: 'manual',
        edited: !!raw.edited,
        createdAt: createdAt
      };
      if (raw.thumb !== undefined && raw.thumb !== null && String(raw.thumb)) {
        entry.thumb = String(raw.thumb).slice(0, core.MAX_THUMB_LENGTH);
      }
      entries.push(entry);
    });
    return {
      v: BOOK_VERSION,
      entries: entries,
      checkins: [],
      plans: core.normalizePlans(rawBook.plans),
      accounts: [defaultAccount()]
    };
  }

  function indexRecords(list) {
    var map = Object.create(null);
    (Array.isArray(list) ? list : []).forEach(function (record) {
      if (record && record.id !== undefined && record.id !== null) {
        map[String(record.id)] = record;
      }
    });
    return map;
  }

  function indexIds(list) {
    var map = Object.create(null);
    (Array.isArray(list) ? list : []).forEach(function (id) {
      if (id !== undefined && id !== null) map[String(id)] = true;
    });
    return map;
  }

  function buildRecordPatch(baseList, nextList) {
    var base = indexRecords(baseList);
    var next = indexRecords(nextList);
    var patch = { add: [], update: [], remove: [] };
    (Array.isArray(nextList) ? nextList : []).forEach(function (record) {
      if (!record || record.id === undefined || record.id === null) return;
      var id = String(record.id);
      if (!base[id]) {
        patch.add.push({ value: record });
        return;
      }
      if (base[id] === record) return;
      var previous = JSON.stringify(base[id]);
      if (previous !== JSON.stringify(record)) {
        patch.update.push({ id: id, value: record, baseHash: previous });
      }
    });
    Object.keys(base).forEach(function (id) {
      if (!next[id]) {
        patch.remove.push({ id: id, baseHash: JSON.stringify(base[id]) });
      }
    });
    return patch;
  }

  function buildBookPatch(baseBook, nextBook) {
    return {
      entries: buildRecordPatch(baseBook && baseBook.entries, nextBook && nextBook.entries),
      plans: buildRecordPatch(baseBook && baseBook.plans, nextBook && nextBook.plans),
      accounts: buildRecordPatch(baseBook && baseBook.accounts, nextBook && nextBook.accounts)
    };
  }

  function progressSignature(progress) {
    return (Array.isArray(progress) ? progress : []).map(function (entry) {
      return [
        String(entry && entry.id == null ? '' : entry.id),
        String(entry && entry.text == null ? '' : entry.text),
        Number(entry && entry.createdAt) || 0
      ];
    });
  }

  function recordSignature(record, kind) {
    if (!record || record.id === undefined || record.id === null) return '';
    if (kind === 'plan') {
      return JSON.stringify([
        String(record.id),
        String(record.text == null ? '' : record.text),
        record.done === true,
        Number(record.createdAt) || 0,
        record.completedAt == null ? 0 : Number(record.completedAt) || 0,
        progressSignature(record.progress)
      ]);
    }
    if (kind === 'account') {
      return JSON.stringify([
        String(record.id),
        String(record.name == null ? '' : record.name),
        Math.round((Number(record.initialBalance) || 0) * 100) / 100,
        Number(record.createdAt) || 0
      ]);
    }
    return JSON.stringify([
      String(record.id),
      Math.round((Number(record.amount) || 0) * 100) / 100,
      String(record.type == null ? 'expense' : record.type),
      String(record.accountId == null ? '' : record.accountId),
      String(record.merchant == null ? '' : record.merchant),
      String(record.date == null ? '' : record.date),
      String(record.time == null ? '' : record.time),
      String(record.category == null ? 'other' : record.category),
      String(record.note == null ? '' : record.note),
      record.edited === true,
      Number(record.createdAt) || 0,
      String(record.thumb == null ? '' : record.thumb)
    ]);
  }

  function patchMatchesRemoteBook(book, patch) {
    var entries = indexRecords(book && book.entries);
    var plans = indexRecords(book && book.plans);
    var accounts = indexRecords(book && book.accounts);
    var sides = [
      { kind: 'entry', operations: patch && patch.entries, current: entries },
      { kind: 'plan', operations: patch && patch.plans, current: plans },
      { kind: 'account', operations: patch && patch.accounts, current: accounts }
    ];
    return sides.every(function (side) {
      var operations = side.operations || { add: [], update: [], remove: [] };
      var matches = true;
      (operations.add || []).concat(operations.update || []).forEach(function (item) {
        var record = item && item.value;
        var current = record && side.current[String(record.id)];
        if (!current || recordSignature(current, side.kind) !== recordSignature(record, side.kind)) {
          matches = false;
        }
      });
      (operations.remove || []).forEach(function (item) {
        if (item && item.id !== undefined && side.current[String(item.id)]) matches = false;
      });
      return matches;
    });
  }

  function patchIsEmpty(patch) {
    var sides = [patch && patch.entries, patch && patch.plans, patch && patch.accounts];
    return sides.every(function (side) {
      return !side || (!side.add.length && !side.update.length && !side.remove.length);
    });
  }

  function checkinDates(entries, today) {
    var currentToday = today || todayISO();
    var seen = {};
    var dates = [];
    (Array.isArray(entries) ? entries : []).forEach(function (entry) {
      if (!entry) return;
      var parsed = parseEntryDate(entry.date, currentToday);
      var date = parsed.ok ? parsed.date : '';
      if (!date || date > currentToday || seen[date]) return;
      seen[date] = true;
      dates.push(date);
    });
    return dates.sort();
  }

  function summarizeCheckins(list, today) {
    var currentToday = today || todayISO();
    var dates = normalizeCheckins(list);
    var set = {};
    dates.forEach(function (date) { set[date] = true; });
    var streak = 0;
    var cursor = set[currentToday] ? currentToday : dayAdd(currentToday, -1);
    while (set[cursor]) {
      streak++;
      cursor = dayAdd(cursor, -1);
    }
    var best = 0;
    var run = 0;
    var previous = '';
    dates.forEach(function (date) {
      run = (previous && dayDiff(previous, date) === 1) ? run + 1 : 1;
      if (run > best) best = run;
      previous = date;
    });
    var month = currentToday.slice(0, 7);
    return {
      today: currentToday,
      checkedToday: !!set[currentToday],
      streak: streak,
      best: best,
      total: dates.length,
      monthCount: dates.filter(function (date) { return date.slice(0, 7) === month; }).length
    };
  }

  function monthBounds(ym, fallbackMonth) {
    var month = ym || fallbackMonth || todayISO().slice(0, 7);
    var parts = month.split('-');
    var year = Number(parts[0]), monthNumber = Number(parts[1]);
    var last = new Date(year, monthNumber, 0).getDate();
    return {
      from: year + '-' + pad2(monthNumber) + '-01',
      to: year + '-' + pad2(monthNumber) + '-' + pad2(last)
    };
  }

  function normalizeAmountText(raw) {
    return String(raw == null ? '' : raw)
      .replace(/[０-９]/g, function (ch) {
        return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
      })
      .replace(/＋/g, '+')
      .replace(/[－−]/g, '-')
      .replace(/[．。]/g, '.');
  }

  function calcAmount(raw) {
    var text = normalizeAmountText(raw).trim();
    if (!text) return { ok: false, reason: 'empty' };
    if (!/^\d+(?:\.\d{0,2})?(?:[+-]\d+(?:\.\d{0,2})?)*$/.test(text)) {
      return { ok: false, reason: 'syntax' };
    }
    var tokens = text.split(/([+-])/);
    var cents = 0;
    var sign = 1;
    for (var index = 0; index < tokens.length; index++) {
      if (index % 2 === 1) sign = tokens[index] === '-' ? -1 : 1;
      else cents += sign * Math.round(Number(tokens[index]) * 100);
    }
    return { ok: true, value: cents / 100, hasOp: tokens.length > 1 };
  }

  function sanitizeAmount(raw) {
    var source = normalizeAmountText(raw).replace(/[^\d.+-]/g, '');
    var output = '';
    var number = '';
    var hasDot = false;
    var decimals = 0;
    var integerDigits = 0;

    function flush() {
      if (number === '.') number = '0.';
      output += number;
      number = '';
      hasDot = false;
      decimals = 0;
      integerDigits = 0;
    }

    for (var index = 0; index < source.length; index++) {
      var character = source.charAt(index);
      if (character === '+' || character === '-') {
        if (!number) {
          if (output) output = output.slice(0, -1) + character;
          continue;
        }
        flush();
        output += character;
        continue;
      }
      if (character === '.') {
        if (hasDot) continue;
        hasDot = true;
        number += character;
        continue;
      }
      if (hasDot) {
        if (decimals >= 2) continue;
        decimals++;
      } else {
        if (integerDigits >= 7) continue;
        integerDigits++;
      }
      number += character;
    }
    flush();
    return output.length > 40 ? output.slice(0, 40) : output;
  }

  function prepareImport(data, incoming, incomingPlans, currentEntries, currentPlans, options) {
    var settings = options || {};
    var today = settings.today || todayISO(settings.now);
    var now = settings.now instanceof Date ? settings.now.getTime() : Number(settings.now) || Date.now();
    var existing = Object.create(null);
    var existingPlans = Object.create(null);
    var existingAccounts = Object.create(null);
    var accounts = normalizeAccounts(settings.currentAccounts);
    accounts.forEach(function (account) { existingAccounts[account.id] = true; });
    var fallbackAccountId = accounts[0] ? accounts[0].id : DEFAULT_ACCOUNT_ID;
    var incomingAccounts = settings.incomingAccounts;
    if (incomingAccounts === undefined) {
      incomingAccounts = data && !Array.isArray(data) && Array.isArray(data.accounts) ? data.accounts : [];
    }
    (Array.isArray(currentEntries) ? currentEntries : []).forEach(function (entry) {
      if (entry && entry.id !== undefined && entry.id !== null) existing[String(entry.id)] = true;
    });
    (Array.isArray(currentPlans) ? currentPlans : []).forEach(function (plan) {
      if (plan && plan.id !== undefined && plan.id !== null) existingPlans[String(plan.id)] = true;
    });
    var report = {
      added: 0,
      duplicate: 0,
      invalid: 0,
      repaired: 0,
      addedCheckins: 0,
      plansAdded: 0,
      plansDuplicate: 0,
      plansInvalid: 0,
      accountsAdded: 0,
      accountsDuplicate: 0,
      accountsInvalid: 0
    };
    var entries = [];

    (Array.isArray(incomingAccounts) ? incomingAccounts : []).forEach(function (raw) {
      var account = core.normalizeAccount(raw);
      if (!account) {
        report.accountsInvalid++;
        return;
      }
      if (existingAccounts[account.id]) {
        report.accountsDuplicate++;
        return;
      }
      accounts.push(account);
      existingAccounts[account.id] = true;
      report.accountsAdded++;
    });

    (Array.isArray(incoming) ? incoming : []).forEach(function (entry) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        report.invalid++;
        return;
      }
      var id = entry.id === undefined || entry.id === null ? '' : String(entry.id).trim();
      if (!id || id.length > 200) {
        report.invalid++;
        return;
      }
      if (existing[id]) {
        report.duplicate++;
        return;
      }
      if (entry.category !== undefined && entry.category !== null && typeof entry.category !== 'string') {
        report.invalid++;
        return;
      }
      var amount = Math.round(Number(entry.amount) * 100) / 100;
      if (!isFinite(amount) || amount <= 0 || amount > 1000000) {
        report.invalid++;
        return;
      }
      var type = 'expense';
      if (entry.type !== undefined && entry.type !== null) {
        if (entry.type !== 'expense' && entry.type !== 'income') {
          report.invalid++;
          return;
        }
        type = entry.type;
      }
      var accountId = entry.accountId === undefined || entry.accountId === null
        ? fallbackAccountId
        : String(entry.accountId).trim();
      if (!accountId || accountId.length > 200 || !existingAccounts[accountId]) {
        report.invalid++;
        return;
      }

      var parsed = parseEntryDate(entry.date, today);
      var date = '';
      if (parsed.ok) {
        date = parsed.date;
        if (String(entry.date == null ? '' : entry.date).trim() !== date) report.repaired++;
      } else if (parsed.reason === 'missing') {
        date = today;
        report.repaired++;
      } else {
        report.invalid++;
        return;
      }

      var time = String(entry.time == null ? '' : entry.time).trim();
      if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) time = '';
      var createdAt = Number(entry.createdAt);
      if (!isFinite(createdAt) || createdAt <= 0) createdAt = now;

      entries.push({
        id: id,
        amount: amount,
        type: type,
        accountId: accountId,
        merchant: String(entry.merchant == null ? '' : entry.merchant).trim().slice(0, 200),
        date: date,
        time: time,
        category: (typeof entry.category === 'string' &&
          Object.prototype.hasOwnProperty.call(CATEGORY_IDS, entry.category)) ? entry.category : 'other',
        note: String(entry.note == null ? '' : entry.note).trim().slice(0, 200),
        source: 'manual',
        edited: !!entry.edited,
        createdAt: createdAt,
        thumb: (entry.thumb !== undefined && entry.thumb !== null && String(entry.thumb))
          ? String(entry.thumb).slice(0, core.MAX_THUMB_LENGTH)
          : undefined
      });
      existing[id] = true;
      report.added++;
    });

    var checked = Object.create(null);
    checkinDates(currentEntries, today).forEach(function (date) { checked[date] = true; });
    entries.forEach(function (entry) {
      if (entry.date <= today && !checked[entry.date]) {
        checked[entry.date] = true;
        report.addedCheckins++;
      }
    });

    if (incomingPlans === undefined) {
      incomingPlans = data && !Array.isArray(data) && Array.isArray(data.plans) ? data.plans : [];
    }
    var plans = [];
    (Array.isArray(incomingPlans) ? incomingPlans : []).forEach(function (raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        report.plansInvalid++;
        return;
      }
      var planId = raw.id === undefined || raw.id === null ? '' : String(raw.id).trim();
      if (!planId || planId.length > 200) {
        report.plansInvalid++;
        return;
      }
      if (existingPlans[planId]) {
        report.plansDuplicate++;
        return;
      }
      var plan = core.normalizePlan(raw);
      if (!plan) {
        report.plansInvalid++;
        return;
      }
      plans.push(plan);
      existingPlans[planId] = true;
      report.plansAdded++;
    });

    return { entries: entries, plans: plans, accounts: accounts, report: report };
  }

  function buildFirstMergePreview(localBook, remoteBook, deletedEntries, deletedPlans, deletedAccounts) {
    var remoteEntryIds = indexRecords(remoteBook && remoteBook.entries);
    var remotePlanIds = indexRecords(remoteBook && remoteBook.plans);
    var remoteAccountIds = indexRecords(remoteBook && remoteBook.accounts);
    var deletedEntryIds = indexIds(deletedEntries);
    var deletedPlanIds = indexIds(deletedPlans);
    var deletedAccountIds = indexIds(deletedAccounts);
    var entries = [];
    var plans = [];
    var accounts = [];
    var duplicates = 0;
    var deleted = 0;
    (Array.isArray(localBook && localBook.entries) ? localBook.entries : []).forEach(function (entry) {
      if (remoteEntryIds[String(entry.id)]) duplicates++;
      else if (deletedEntryIds[String(entry.id)]) deleted++;
      else entries.push(entry);
    });
    (Array.isArray(localBook && localBook.plans) ? localBook.plans : []).forEach(function (plan) {
      if (remotePlanIds[String(plan.id)]) duplicates++;
      else if (deletedPlanIds[String(plan.id)]) deleted++;
      else plans.push(plan);
    });
    (Array.isArray(localBook && localBook.accounts) ? localBook.accounts : []).forEach(function (account) {
      if (remoteAccountIds[String(account.id)]) duplicates++;
      else if (deletedAccountIds[String(account.id)]) deleted++;
      else accounts.push(account);
    });
    var mergedAccountIds = Object.create(null);
    Object.keys(remoteAccountIds).forEach(function (id) { mergedAccountIds[id] = true; });
    accounts.forEach(function (account) { mergedAccountIds[account.id] = true; });
    entries = entries.filter(function (entry) {
      if (mergedAccountIds[entry.accountId]) return true;
      deleted++;
      return false;
    });
    return {
      entries: entries,
      plans: plans,
      accounts: accounts,
      report: {
        entries: entries.length,
        plans: plans.length,
        accounts: accounts.length,
        duplicates: duplicates,
        deleted: deleted
      }
    };
  }

  return {
    BOOK_VERSION: BOOK_VERSION,
    DEFAULT_ACCOUNT_ID: DEFAULT_ACCOUNT_ID,
    defaultAccount: defaultAccount,
    normalizeAccounts: normalizeAccounts,
    ensureEntryAccounts: ensureEntryAccounts,
    summarizeEntries: summarizeEntries,
    accountBalance: accountBalance,
    pad2: pad2,
    toISO: toISO,
    todayISO: todayISO,
    dayAdd: dayAdd,
    dayDiff: dayDiff,
    buildDate: buildDate,
    fromTimestamp: fromTimestamp,
    parseEntryDate: parseEntryDate,
    normalizeCheckins: normalizeCheckins,
    normalizeLocalEntries: normalizeLocalEntries,
    prepareLegacyBookForStorage: prepareLegacyBookForStorage,
    indexRecords: indexRecords,
    indexIds: indexIds,
    buildRecordPatch: buildRecordPatch,
    buildBookPatch: buildBookPatch,
    recordSignature: recordSignature,
    patchMatchesRemoteBook: patchMatchesRemoteBook,
    patchIsEmpty: patchIsEmpty,
    checkinDates: checkinDates,
    summarizeCheckins: summarizeCheckins,
    monthBounds: monthBounds,
    normalizeAmountText: normalizeAmountText,
    calcAmount: calcAmount,
    sanitizeAmount: sanitizeAmount,
    prepareImport: prepareImport,
    buildFirstMergePreview: buildFirstMergePreview
  };
});
