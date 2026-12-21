/* ==========================================================================
   app.js —— 小账本主逻辑（纯手动记账版）
   结构：常量 → 工具 → 存储 → 渲染 → 记一笔 → 事件 → 初始化
   说明：不含任何截图识别逻辑，全部数据由用户手动填写。
   ========================================================================== */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * 常量
   * ------------------------------------------------------------------ */

  var CATS = [
    { id: 'food', name: '餐饮', color: '#ff9500' },
    { id: 'transport', name: '交通', color: '#007aff' },
    { id: 'shopping', name: '购物', color: '#af52de' },
    { id: 'daily', name: '日用', color: '#5ac8fa' },
    { id: 'fun', name: '娱乐', color: '#ff2d55' },
    { id: 'medical', name: '医疗', color: '#ff3b30' },
    { id: 'home', name: '住房', color: '#5856d6' },
    { id: 'comm', name: '通讯', color: '#32ade6' },
    { id: 'study', name: '学习', color: '#5e5ce6' },
    { id: 'gift', name: '人情', color: '#a2845e' },
    { id: 'other', name: '其他', color: '#8e8e93' }
  ];
  var CAT_MAP = Object.create(null);
  CATS.forEach(function (c) { CAT_MAP[c.id] = c; });

  var WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  var STORE_KEY = 'xiaozhangben.v1';
  var RECOVERY_KEY = STORE_KEY + '_recovery';
  var CLOSE_PREF_KEY = STORE_KEY + '_desktop_close';
  var SOUND_PREF_KEY = STORE_KEY + '_sound';
  var MAX_IMPORT_BYTES = 5 * 1024 * 1024;
  var MAX_IMPORT_ENTRIES = 50000;
  var MAX_PLAN_TEXT = 100;
  var MAX_PLAN_PROGRESS = 500;
  var MAX_PLAN_PROGRESS_TEXT = 200;
  var MAX_THUMB_CHARS = 256 * 1024;
  var COMPUTER_SHARE_PORT = 47831;
  var SYNC_CONFIG_KEY = STORE_KEY + '_computer_share';
  var SYNC_CACHE_KEY = STORE_KEY + '_computer_cache';
  var RANGE_TEXT = { month: '本月', '7': '近 7 天', '30': '近 30 天', all: '全部', custom: '自定义范围' };
  var SOUND_PRESET_IDS = ['chime', 'wood', 'star'];
  var SOUND_PRESET_NAMES = { chime: '风铃', wood: '木琴', star: '星光' };
  var SOUND_PRESETS = {
    chime: {
      notes: [
        { at: 0, freq: 1046.5, duration: 1.35, gain: .16, wave: 'sine', harmonic: true },
        { at: .08, freq: 1318.51, duration: 1.18, gain: .13, wave: 'sine', harmonic: true },
        { at: .16, freq: 1567.98, duration: 1.02, gain: .1, wave: 'sine', harmonic: true }
      ]
    },
    wood: {
      notes: [
        { at: 0, freq: 523.25, duration: .48, gain: .17, wave: 'triangle' },
        { at: .08, freq: 659.25, duration: .55, gain: .15, wave: 'triangle' },
        { at: .17, freq: 783.99, duration: .64, gain: .13, wave: 'triangle' },
        { at: .26, freq: 1046.5, duration: .78, gain: .09, wave: 'sine' }
      ]
    },
    star: {
      notes: [
        { at: 0, freq: 1318.51, duration: 1.12, gain: .12, wave: 'sine', harmonic: true },
        { at: .07, freq: 1567.98, duration: 1.02, gain: .1, wave: 'sine', harmonic: true },
        { at: .14, freq: 2093, duration: .92, gain: .075, wave: 'sine', harmonic: true }
      ]
    }
  };
  var desktopBridge = window.tallyDesktop || null;
  var buildInfo = window.__TALLY_BUILD__ || null;
  var MOBILE_RELEASES_API = 'https://api.github.com/repos/fzdzlc/tally-book/releases/latest';
  var MOBILE_RELEASES_URL = 'https://github.com/fzdzlc/tally-book/releases/latest';
  var desktopInfo = null;
  var baseDataNote = '';
  var lastDesktopThemeKey = '';

  /* ------------------------------------------------------------------ *
   * 工具函数
   * ------------------------------------------------------------------ */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function trapFocusWithin(container, event) {
    if (!container) return;
    var selector = 'button:not([disabled]):not([hidden]), [href], input:not([disabled]):not([type="hidden"]), ' +
      'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    var nodes = Array.prototype.slice.call(container.querySelectorAll(selector)).filter(function (node) {
      return node.getClientRects().length > 0;
    });
    if (!nodes.length) return;
    var first = nodes[0];
    var last = nodes[nodes.length - 1];
    var active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !container.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !container.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function toISO(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function fromISO(s) {
    var p = String(s || '').split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }
  function nowTime() {
    var d = new Date();
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function shiftDay(n) {
    var d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() + n);
    return d;
  }

  // ---- 纯日期运算 ----
  // 一律按 UTC 计算：本地时间做 ±86400000 的加减，遇到夏令时会偏移一小时，
  // 跨天判断就会错一天。签到要按"自然日"去重，必须稳。
  function todayISO() { return toISO(new Date()); }
  function isISODate(s) { return window.TallyCore.isISODate(s); }
  function dayAdd(iso, n) {
    var p = String(iso).split('-');
    var d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])) + n * 86400000);
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
  }
  function dayDiff(fromIso, endIso) {
    var a = String(fromIso).split('-');
    var b = String(endIso).split('-');
    var ua = Date.UTC(Number(a[0]), Number(a[1]) - 1, Number(a[2]));
    var ub = Date.UTC(Number(b[0]), Number(b[1]) - 1, Number(b[2]));
    return Math.round((ub - ua) / 86400000);
  }

  // 千分位正则只建一次（金额格式化在每次渲染里要跑几十次）
  var THOUSANDS_RE = /\B(?=(\d{3})+(?!\d))/g;

  // ¥1,234.50 —— 手写千分位，避免不同环境输出不一致
  function money(n) {
    var v = Math.round((Number(n) || 0) * 100) / 100;
    var parts = Math.abs(v).toFixed(2).split('.');
    var intPart = parts[0].replace(THOUSANDS_RE, ',');
    return (v < 0 ? '-' : '') + '¥' + intPart + '.' + parts[1];
  }
  function moneyPlain(n) {
    var v = Math.round((Number(n) || 0) * 100) / 100;
    var parts = Math.abs(v).toFixed(2).split('.');
    return parts[0].replace(THOUSANDS_RE, ',') + '.' + parts[1];
  }

  function escapeHTML(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function dayLabel(iso) {
    if (!iso) return '';
    var today = toISO(new Date());
    var yesterday = toISO(shiftDay(-1));
    var d = fromISO(iso);
    var base = (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + WEEK[d.getDay()];
    if (iso === today) return '今天 · ' + base;
    if (iso === yesterday) return '昨天 · ' + base;
    if (d.getFullYear() !== new Date().getFullYear()) return d.getFullYear() + '年' + base;
    return base;
  }

  function debounce(fn, wait) {
    var t = null;
    return function () {
      var args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, wait);
    };
  }

  /* ------------------------------------------------------------------ *
   * 存储
   * ------------------------------------------------------------------ */

  var state = {
    entries: [],                 // 已入账记录
    plans: [],                   // 日常计划：{ id, text, done, createdAt, completedAt, progress }
    entryCat: '',                // 记一笔表单当前选中的分类
    filter: { range: 'month', month: '', from: '', to: '', cats: [], q: '' },
    editingId: null
  };

  var currentView = 'ledger';

  var lastAddedId = '';               // 刚保存的记录，渲染时高亮一下
  var recordsExpanded = false;        // 消费明细：默认折叠，只看最近几条
  var LIST_PREVIEW_ROWS = 10;         // 折叠时至少展示的条数（按整天分组取整）
  var RECORD_RENDER_ROWS = 200;       // 展开时每次最多渲染的行数（增量加载）
  var recordsRenderRows = RECORD_RENDER_ROWS;
  var lastRecordListSignature = '';
  var activePlanProgressId = '';      // 当前打开进度链的计划 ID
  var planProgressFormOpen = false;   // 进度链的添加表单是否展开
  var enteringPlanProgressId = '';    // 刚加入的记录，渲染时播放一次出现动效
  var lastSavedRaw = '';              // 本标签页最后一次读到/写入的原始存储串
  var lastStorageWarnAt = 0;          // 跨标签页冲突提示的节流时间
  var bookLocked = false;             // 原始账本无法解析时禁止覆盖
  var recoveryRaw = '';               // 待恢复的原始账本，不用内存里的空账本替代它
  var pendingImport = null;           // 已预览、尚未确认写入的导入计划
  var entryDatePinned = false;        // 用户手动选了历史日期后，跨零点不自动改
  var monthPinned = false;            // 用户手动翻到历史月份后，跨月不自动改
  var storageMode = 'local';          // local、desktop、remote
  var remoteConfig = null;            // 手机连接的电脑地址与设备令牌
  var remoteSession = 0;              // 连接会话代数：断开/换地址后丢弃在途响应
  var remoteOnline = true;            // 手机连接是否可用
  var lastKnownRevision = 0;
  var saveInFlight = false;
  var syncPollTimer = null;
  var syncPollDelay = 2000;
  var desktopRefreshPending = false;
  var desktopChangesBound = false;
  var remotePollInFlight = false;
  var editorBaseId = '';
  var editorRemoteChanged = false;
  var editorFocusBefore = null;
  var editorFocusRowId = '';
  var editorSaveToken = 0;
  var importFocusBefore = null;
  var shareUiState = null;
  var pendingPairing = null;
  var pairingBusy = false;
  var shareSession = 0;
  var syncStartupMessage = '';
  var shareUiBound = false;
  var mobileAddressEditing = false;
  var mobileAddressDraft = '';
  var desktopShareRefreshing = false;

  // 统一签到日期：只认 YYYY-MM-DD，去重后升序 —— "同一天只算一次"从数据层保证
  function normalizeCheckins(list) {
    var seen = {};
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (d) {
      if (!isISODate(d) || seen[d]) return;
      seen[d] = true;
      out.push(d);
    });
    return out.sort();
  }

  function clipPlanText(text) {
    var chars = Array.from(String(text == null ? '' : text));
    return chars.slice(0, MAX_PLAN_TEXT).join('');
  }

  function clipPlanProgressText(text) {
    var chars = Array.from(String(text == null ? '' : text));
    return chars.slice(0, MAX_PLAN_PROGRESS_TEXT).join('');
  }

  function normalizePlanProgressList(list) {
    return window.TallyCore.normalizePlanProgressList(list);
  }

  // 计划只保留固定字段；时间戳必须是有效正数，完成项必须有完成时间。
  function normalizePlan(raw) {
    return window.TallyCore.normalizePlan(raw);
  }

  function normalizePlans(list) {
    return window.TallyCore.normalizePlans(list);
  }

  // 旧 localStorage 账本进入电脑唯一账本前，先按页面现有规则修正日期字段。
  // 这里宁可锁定并保留原始数据，也不让存储层静默丢掉无法识别的记录。
  function prepareLegacyBookForStorage(rawBook) {
    if (!rawBook || typeof rawBook !== 'object' || Array.isArray(rawBook) ||
        !Array.isArray(rawBook.entries)) {
      throw new Error('旧账本结构不完整');
    }
    var today = todayISO();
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

      var parsed = parseEntryDate(raw.date);
      var date = '';
      if (parsed.ok) date = parsed.date;
      else if (parsed.reason === 'missing') date = today;
      else throw new Error('第 ' + (index + 1) + ' 条记录日期无法识别');

      var time = String(raw.time == null ? '' : raw.time).trim();
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) time = '';
      var createdAt = Number(raw.createdAt);
      if (!isFinite(createdAt) || createdAt <= 0) createdAt = Date.now();
      var entry = {
        id: id,
        amount: Math.round(amount * 100) / 100,
        merchant: String(raw.merchant == null ? '' : raw.merchant).trim().slice(0, 200),
        date: date,
        time: time,
        category: (typeof raw.category === 'string' &&
          Object.prototype.hasOwnProperty.call(CAT_MAP, raw.category)) ? raw.category : 'other',
        note: String(raw.note == null ? '' : raw.note).trim().slice(0, 200),
        source: 'manual',
        edited: !!raw.edited,
        createdAt: createdAt
      };
      if (raw.thumb !== undefined && raw.thumb !== null && String(raw.thumb)) {
        entry.thumb = String(raw.thumb).slice(0, MAX_THUMB_CHARS);
      }
      entries.push(entry);
    });
    return {
      v: 4,
      entries: entries,
      checkins: [],
      plans: normalizePlans(rawBook.plans)
    };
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
      var category = typeof raw.category === 'string' &&
        Object.prototype.hasOwnProperty.call(CAT_MAP, raw.category) ? raw.category : 'other';
      if (String(raw.id).trim() !== raw.id || typeof raw.amount !== 'number' ||
          Math.round(amount * 100) / 100 !== amount || category !== raw.category) {
        changed = true;
      }
      entries.push(Object.assign({}, raw, {
        id: id,
        amount: Math.round(amount * 100) / 100,
        category: category
      }));
    });
    return { entries: entries, badIds: badIds, changed: changed };
  }

  function loadLocalBook() {
    var migrated = false;
    var raw = '';
    try {
      raw = localStorage.getItem(STORE_KEY) || '';
      lastSavedRaw = raw;
      if (!raw) {
        state.entries = [];
        state.plans = [];
        bookLocked = false;
        recoveryRaw = '';
        return;
      }
    } catch (e) {
      console.warn('读取本地存储失败', e);
      bookLocked = true;
      lastSavedRaw = null;
      toast('当前浏览器不允许读取本地账本，保存已停用', 'bad');
      return;
    }

    try {
      var data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.entries)) {
        throw new Error('账本结构不完整');
      }
      if (data && Array.isArray(data.entries)) {
        // 统一 ID 为字符串、去重并修正未知分类；ID 缺失/重复时保持锁定，避免误编辑或误删。
        var normalizedEntries = normalizeLocalEntries(data.entries);
        if (normalizedEntries.badIds) {
          lockBook('本地账本存在缺失或重复的记录 ID，已锁定保存；请先导出原始数据', raw);
          return;
        }
        if (normalizedEntries.changed) migrated = true;
        state.entries = normalizedEntries.entries;
      }
      // 签到不再单独维护：哪天有账目，哪天就算签到。
      // 旧版存下来的 checkins 和账目对不上时重写一次（没有账目的旧签到会消失）。
      if (!Array.isArray(data.checkins) ||
          normalizeCheckins(data.checkins).join(',') !== checkinDates().join(',')) {
        migrated = true;
      }
      if (data && Array.isArray(data.plans)) {
        var normalizedPlans = normalizePlans(data.plans);
        if (JSON.stringify(normalizedPlans) !== JSON.stringify(data.plans)) migrated = true;
        state.plans = normalizedPlans;
      } else {
        // v3 及更早版本没有 plans 字段：补为空数组，账目与签到保持原样。
        state.plans = [];
        migrated = true;
      }
      if (Number(data.v) !== 4) migrated = true;
      bookLocked = false;
      recoveryRaw = '';
    } catch (e) {
      console.warn('读取本地数据失败', e);
      bookLocked = true;
      recoveryRaw = raw;
      state.entries = [];
      state.plans = [];
      try { localStorage.setItem(RECOVERY_KEY, raw); } catch (backupError) { /* 原始主键保持不变 */ }
      if (el.storeNote) {
        el.storeNote.textContent = '账本读取异常，已锁定保存；请点「导出备份」保存原始数据';
        el.storeNote.style.color = 'var(--danger)';
      }
      toast('账本读取异常，已禁止覆盖；请先导出原始数据', 'bad', {
        label: '导出原始数据',
        onClick: exportData
      });
      return;
    }
    if (migrated) save();
  }

  function lockBook(message, raw) {
    bookLocked = true;
    recoveryRaw = raw || '';
    state.entries = [];
    state.plans = [];
    lastSavedRaw = null;
    if (raw) {
      try { localStorage.setItem(RECOVERY_KEY, raw); } catch (error) { /* 保留原始数据 */ }
    }
    if (el.storeNote) {
      el.storeNote.textContent = '账本读取异常，已锁定保存；请点「导出备份」保存原始数据';
      el.storeNote.style.color = 'var(--danger)';
    }
    toast(message || '账本读取异常，已禁止覆盖；请先导出原始数据', 'bad', {
      label: '导出原始数据',
      onClick: exportData
    });
  }

  function applyLoadedBook(book, revision, raw) {
    var previousEditingId = state.editingId;
    var previousEditingEntry = previousEditingId
      ? state.entries.filter(function (entry) { return entry.id === previousEditingId; })[0]
      : null;
    state.entries = Array.isArray(book && book.entries) ? book.entries : [];
    state.plans = normalizePlans(book && book.plans);
    lastKnownRevision = Number(revision) || lastKnownRevision;
    lastSavedRaw = raw || JSON.stringify({
      v: 4,
      entries: state.entries,
      checkins: checkinDates(),
      plans: state.plans
    });
    bookLocked = false;
    recoveryRaw = '';

    if (previousEditingId) {
      var nextEditingEntry = state.entries.filter(function (entry) {
        return entry.id === previousEditingId;
      })[0];
      if (!nextEditingEntry) {
        closeEditor();
        toast('正在编辑的记录已在另一台设备删除，未恢复该记录', 'warn');
      } else if (previousEditingEntry &&
          JSON.stringify(previousEditingEntry) !== JSON.stringify(nextEditingEntry)) {
        editorRemoteChanged = true;
      }
    }
  }

  function lastBookForPatch() {
    try {
      var parsed = lastSavedRaw ? JSON.parse(lastSavedRaw) : null;
      if (parsed && Array.isArray(parsed.entries) && Array.isArray(parsed.plans)) return parsed;
    } catch (error) { /* 下面用空账本兜底 */ }
    return { v: 4, entries: [], plans: [] };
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
      plans: buildRecordPatch(baseBook && baseBook.plans, nextBook && nextBook.plans)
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
    return JSON.stringify([
      String(record.id),
      Math.round((Number(record.amount) || 0) * 100) / 100,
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
    var sides = [
      { kind: 'entry', operations: patch && patch.entries, current: entries },
      { kind: 'plan', operations: patch && patch.plans, current: plans }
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
    var sides = [patch && patch.entries, patch && patch.plans];
    return sides.every(function (side) {
      return !side || (!side.add.length && !side.update.length && !side.remove.length);
    });
  }

  function notifyPatchEffects(effects) {
    if (!effects) return;
    if (effects.overwritten && effects.overwritten.length) {
      toast('另一台设备也改过同一记录，这次保存已按最后修改生效', 'warn');
    }
    if (effects.missing && effects.missing.length) {
      toast('有记录已在另一台设备删除，编辑未让它恢复', 'warn');
    }
  }

  function settleResult(result, callback) {
    if (result && typeof result.then === 'function') {
      return result.then(callback);
    }
    return callback(result);
  }

  function readRemoteConfig() {
    try {
      var raw = localStorage.getItem(SYNC_CONFIG_KEY);
      if (!raw) return null;
      var config = JSON.parse(raw);
      if (!config || !config.url || !config.token || !config.serverId) return null;
      var normalized = normalizeComputerAddress(config.url);
      if (!normalized) return null;
      return {
        url: normalized.url,
        token: String(config.token),
        serverId: String(config.serverId),
        serverName: String(config.serverName || '电脑小账本')
      };
    } catch (error) {
      return null;
    }
  }

  function persistRemoteConfig(config) {
    try {
      if (config) localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(config));
      else localStorage.removeItem(SYNC_CONFIG_KEY);
    } catch (error) { /* 连接失败时仍可本次使用 */ }
  }

  function writeRemoteCache(book, revision) {
    try {
      localStorage.setItem(SYNC_CACHE_KEY, JSON.stringify({
        revision: Number(revision) || 0,
        serverId: remoteConfig ? String(remoteConfig.serverId || '') : '',
        url: remoteConfig ? String(remoteConfig.url || '') : '',
        book: book,
        savedAt: Date.now()
      }));
    } catch (error) { /* 缓存失败不影响连接 */ }
  }

  function readRemoteCache() {
    try {
      var raw = localStorage.getItem(SYNC_CACHE_KEY);
      var cached = raw ? JSON.parse(raw) : null;
      if (!cached || !cached.book || !Array.isArray(cached.book.entries)) return null;
      if (remoteConfig) {
        if (cached.serverId && String(cached.serverId) !== String(remoteConfig.serverId)) return null;
        if (cached.url && String(cached.url) !== String(remoteConfig.url)) return null;
      }
      return cached;
    } catch (error) {
      return null;
    }
  }

  function clearRemoteCache() {
    try { localStorage.removeItem(SYNC_CACHE_KEY); } catch (error) { /* 忽略清理失败 */ }
  }

  function parseRemoteResponse(response) {
    if (!response) return { status: 0, data: {} };
    var data = response.data;
    if (typeof data === 'string' && data) {
      try { data = JSON.parse(data); } catch (error) { /* 保留文本 */ }
    }
    return {
      status: Number(response.status) || 0,
      data: data && typeof data === 'object' ? data : {}
    };
  }

  var REMOTE_NETWORK_ERROR = '连不上电脑，请确认两台设备连接同一个 Wi-Fi 或个人热点、电脑开着小账本，并允许 Windows 防火墙访问';

  function remoteRequest(pathname, method, body, overrideConfig) {
    var config = overrideConfig || remoteConfig;
    if (!config || !config.url) return Promise.reject(new Error('尚未连接电脑'));
    var url = config.url + pathname;
    var headers = { Accept: 'application/json' };
    if (body !== undefined && body !== null) headers['Content-Type'] = 'application/json';
    if (config.token) headers.Authorization = 'Bearer ' + config.token;
    var plugins = nativePlugins();
    if (plugins && plugins.CapacitorHttp && typeof plugins.CapacitorHttp.request === 'function') {
      return plugins.CapacitorHttp.request({
        url: url,
        method: method || 'GET',
        headers: headers,
        data: body === undefined ? undefined : body,
        responseType: 'json',
        connectTimeout: 4000,
        readTimeout: 8000,
        disableRedirects: true
      }).then(parseRemoteResponse, function () {
        throw new Error(REMOTE_NETWORK_ERROR);
      });
    }
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 8000) : null;
    var fetchOptions = {
      method: method || 'GET',
      headers: headers,
      body: body === undefined || body === null ? undefined : JSON.stringify(body),
      cache: 'no-store'
    };
    if (controller) fetchOptions.signal = controller.signal;
    return fetch(url, fetchOptions).then(function (response) {
      if (timer) clearTimeout(timer);
      if (response.status === 204) return { status: 204, data: {} };
      return response.text().then(function (text) {
        var data = {};
        if (text) {
          try { data = JSON.parse(text); } catch (error) { data = { message: text }; }
        }
        return { status: response.status, data: data };
      });
    }, function () {
      if (timer) clearTimeout(timer);
      throw new Error(REMOTE_NETWORK_ERROR);
    });
  }

  function updateRemoteConnection(online, message) {
    var wasOnline = remoteOnline;
    remoteOnline = !!online;
    if (remoteOnline) syncStartupMessage = '';
    updateSyncNotes();
    if (!online && wasOnline && message) toast(message, 'warn');
  }

  async function refreshDesktopBook() {
    if (!desktopBridge || !desktopBridge.getBook) return;
    var result = await desktopBridge.getBook();
    if (!result || !result.ok) {
      toast(result && result.message ? result.message : '电脑账本读取失败', 'bad');
      return;
    }
    if (!result.exists || Number(result.revision) <= lastKnownRevision) return;
    if (saveInFlight) {
      desktopRefreshPending = true;
      return;
    }
    applyLoadedBook(result.book, result.revision, JSON.stringify(result.book));
    renderAll();
    updateSyncNotes();
  }

  function bindDesktopBookEvents() {
    if (desktopChangesBound || !desktopBridge || !desktopBridge.onBookChanged) return;
    desktopChangesBound = true;
    desktopBridge.onBookChanged(function (info) {
      if (!info || Number(info.revision) <= lastKnownRevision) return;
      if (saveInFlight) {
        desktopRefreshPending = true;
        return;
      }
      if (info.book && Array.isArray(info.book.entries)) {
        // 主进程广播已带新账本，直接应用，省去渲染进程再次 getBook 的整本读盘。
        applyLoadedBook(info.book, info.revision, JSON.stringify(info.book));
        renderAll();
        updateSyncNotes();
        return;
      }
      refreshDesktopBook().catch(function () {});
    });
  }

  async function loadDesktopBook() {
    storageMode = 'desktop';
    var result;
    try {
      result = await desktopBridge.getBook();
    } catch (error) {
      lockBook('无法读取电脑账本：' + (error && error.message ? error.message : '未知错误'), '');
      return;
    }
    if (!result || !result.ok) {
      lockBook(result && result.message ? result.message : '电脑账本读取失败', result && result.raw);
      return;
    }
    if (result.exists) {
      applyLoadedBook(result.book, result.revision, JSON.stringify(result.book));
      bindDesktopBookEvents();
      updateSyncNotes();
      return;
    }

    var raw = '';
    try {
      raw = localStorage.getItem(STORE_KEY) || '';
    } catch (error) {
      lockBook('当前系统不允许读取旧账本，未创建新的空账本', '');
      return;
    }
    var legacyBook = { v: 4, entries: [], checkins: [], plans: [] };
    if (raw) {
      try {
        legacyBook = prepareLegacyBookForStorage(JSON.parse(raw));
      } catch (error) {
        lockBook('旧账本读取异常，未创建新的空账本：' +
          (error && error.message ? error.message : '未知错误') + '；请先导出原始数据', raw);
        return;
      }
    }
    var initialized;
    try {
      initialized = await desktopBridge.initializeBook(legacyBook);
    } catch (error) {
      initialized = {
        ok: false,
        message: error && error.message ? error.message : '账本初始化失败'
      };
    }
    if (!initialized || !initialized.ok) {
      lockBook(initialized && initialized.message ? initialized.message : '账本初始化失败', raw);
      return;
    }
    applyLoadedBook(initialized.book, initialized.revision, JSON.stringify(initialized.book));
    bindDesktopBookEvents();
    updateSyncNotes();
  }

  async function loadRemoteBook(config) {
    remoteConfig = config;
    storageMode = 'remote';
    remoteOnline = false;
    try {
      var response = await remoteRequest('/api/book?since=0', 'GET', undefined, config);
      if (response.status === 200 && response.data.book) {
        applyLoadedBook(response.data.book, response.data.revision, JSON.stringify(response.data.book));
        updateRemoteConnection(true);
        writeRemoteCache(response.data.book, response.data.revision);
      } else if (response.status === 401) {
        clearRemoteCache();
        throw new Error('电脑已取消这台手机的配对');
      } else {
        throw new Error(response.data && response.data.message ? response.data.message : '电脑没有返回账本');
      }
    } catch (error) {
      var cached = readRemoteCache();
      if (cached) {
        applyLoadedBook(cached.book, cached.revision, JSON.stringify(cached.book));
      }
      updateRemoteConnection(false);
      setSyncStartupMessage(error && error.message ? error.message : '无法连接电脑');
    }
    startRemotePolling();
    updateSyncNotes();
  }

  function load() {
    if (desktopBridge && desktopBridge.getBook) return loadDesktopBook();
    var config = readRemoteConfig();
    if (config && nativePlugins()) return loadRemoteBook(config);
    loadLocalBook();
    updateSyncNotes();
    return undefined;
  }

  function serializeBook() {
    return JSON.stringify({ v: 4, entries: state.entries, checkins: checkinDates(), plans: state.plans });
  }

  function warnStorageConflict() {
    var now = Date.now();
    if (now - lastStorageWarnAt < 4000) return;
    lastStorageWarnAt = now;
    toast('另一个标签页已更新账本，请刷新后再继续', 'warn', {
      label: '刷新',
      onClick: function () { window.location.reload(); }
    });
  }

  function saveLocal() {
    if (bookLocked) {
      toast('账本仍处于保护锁定状态，未写入；请先导出原始数据', 'bad');
      return false;
    }
    var payload = serializeBook();
    var current;
    try {
      current = localStorage.getItem(STORE_KEY) || '';
    } catch (e) {
      toast('当前浏览器不允许本地存储，数据无法保存', 'bad');
      return false;
    }
    // 另一个标签页已经改过账本：拒绝写入，避免静默覆盖。
    if (current !== lastSavedRaw) {
      warnStorageConflict();
      return false;
    }
    try {
      localStorage.setItem(STORE_KEY, payload);
      lastSavedRaw = payload;
      return true;
    } catch (e) {
      // 空间不足：先丢最旧的截图缩略图（历史数据里可能有），再重试一次
      var dropped = releaseThumbs();
      if (dropped) {
        try {
          var retryPayload = serializeBook();
          var retryCurrent = localStorage.getItem(STORE_KEY) || '';
          if (retryCurrent !== lastSavedRaw) {
            warnStorageConflict();
            return false;
          }
          localStorage.setItem(STORE_KEY, retryPayload);
          lastSavedRaw = retryPayload;
          toast('存储空间不足，已清理 ' + dropped + ' 条历史截图（记账记录仍在）', 'warn');
          return true;
        } catch (e2) { /* 仍然失败 */ }
      }
      toast('本地存储已满，建议先导出备份再清理旧记录', 'bad');
      return false;
    }
  }

  function beginSharedSave() {
    if (bookLocked) {
      toast('账本仍处于保护锁定状态，未写入；请先导出原始数据', 'bad');
      return false;
    }
    if (saveInFlight) {
      toast('正在保存上一笔，请稍候', 'warn');
      return false;
    }
    saveInFlight = true;
    return true;
  }

  function finishSharedSave(result) {
    saveInFlight = false;
    if (desktopRefreshPending) {
      desktopRefreshPending = false;
      setTimeout(function () {
        refreshDesktopBook().catch(function () {});
      }, 0);
    }
    updateSyncNotes();
    return result;
  }

  function saveDesktop() {
    if (!beginSharedSave()) return Promise.resolve(false);
    var baseBook = lastBookForPatch();
    var nextBook = { v: 4, entries: state.entries, plans: state.plans };
    var patch = buildBookPatch(baseBook, nextBook);
    if (patchIsEmpty(patch)) return Promise.resolve(finishSharedSave(true));
    return Promise.resolve(desktopBridge.applyBookPatch(patch)).then(function (result) {
      if (!result || !result.ok) {
        if (result && result.code === 'BOOK_CORRUPT') {
          lockBook(result.message || '电脑账本损坏，已停止写入', result.raw);
        } else {
          toast(result && result.message ? result.message : '电脑账本保存失败', 'bad');
        }
        return false;
      }
      applyLoadedBook(result.book, result.revision, JSON.stringify(result.book));
      notifyPatchEffects(result.effects);
      return true;
    }).catch(function (error) {
      toast('电脑账本保存失败：' + (error && error.message ? error.message : '未知错误'), 'bad');
      return false;
    }).then(finishSharedSave);
  }

  function saveRemote() {
    if (!beginSharedSave()) return Promise.resolve(false);
    if (!remoteOnline) {
      toast('电脑连接已断开，这次没有保存；请确认电脑开机并重试', 'bad');
      return Promise.resolve(finishSharedSave(false));
    }
    var baseBook = lastBookForPatch();
    var nextBook = { v: 4, entries: state.entries, plans: state.plans };
    var patch = buildBookPatch(baseBook, nextBook);
    if (patchIsEmpty(patch)) return Promise.resolve(finishSharedSave(true));
    var session = remoteSession;
    return remoteRequest('/api/book/apply', 'POST', { patch: patch }).then(function (response) {
      if (session !== remoteSession || storageMode !== 'remote' || !remoteConfig) return false;
      if (response.status === 401) {
        clearRemoteCache();
        updateRemoteConnection(false);
        toast('电脑已取消这台手机的配对，请重新连接', 'bad');
        return false;
      }
      if (response.status !== 200 || !response.data || !response.data.book) {
        throw new Error(response.data && response.data.message
          ? response.data.message
          : '电脑没有确认保存');
      }
      updateRemoteConnection(true);
      applyLoadedBook(response.data.book, response.data.revision, JSON.stringify(response.data.book));
      writeRemoteCache(response.data.book, response.data.revision);
      notifyPatchEffects(response.data.effects);
      return true;
    }).catch(async function (error) {
      if (session !== remoteSession || storageMode !== 'remote' || !remoteConfig) return false;
      // 写入可能已经成功，只是响应丢失。先对账，确认服务器上已有这次修改就按成功处理，避免重复记账。
      try {
        var latest = await remoteRequest('/api/book?since=0');
        if (session !== remoteSession || storageMode !== 'remote' || !remoteConfig) return false;
        if (latest.status === 401) {
          clearRemoteCache();
          updateRemoteConnection(false);
          toast('电脑已取消这台手机的配对，请重新连接', 'bad');
          return false;
        }
        if (latest.status === 200 && latest.data && latest.data.book &&
            patchMatchesRemoteBook(latest.data.book, patch)) {
          updateRemoteConnection(true);
          applyLoadedBook(latest.data.book, latest.data.revision, JSON.stringify(latest.data.book));
          writeRemoteCache(latest.data.book, latest.data.revision);
          toast('电脑已保存成功，连接刚刚恢复', 'warn');
          return true;
        }
        updateRemoteConnection(true);
        toast('电脑连接已恢复，但这次保存没有落盘；请重试', 'bad');
        return false;
      } catch (verifyError) {
        updateRemoteConnection(false, '电脑连接中断，无法确认这次保存；请确认电脑开着并已连接同一个 Wi-Fi 或个人热点');
        return false;
      }
    }).then(finishSharedSave);
  }

  function save() {
    if (storageMode === 'desktop') return saveDesktop();
    if (storageMode === 'remote') return saveRemote();
    return saveLocal();
  }

  function clearSharedBook() {
    if (storageMode === 'local') return undefined;
    if (!beginSharedSave()) return Promise.resolve(false);
    var operation;
    if (storageMode === 'desktop') {
      operation = Promise.resolve(desktopBridge.clearBook(lastKnownRevision));
    } else {
      operation = remoteRequest('/api/book/clear', 'POST', {
        expectedRevision: lastKnownRevision
      }).then(function (response) {
        if (response.status === 409) {
          return {
            ok: false,
            code: 'BOOK_STALE',
            revision: response.data.revision,
            book: response.data.book
          };
        }
        if (response.status === 401) {
          clearRemoteCache();
          updateRemoteConnection(false);
          return { ok: false, code: 'UNAUTHORIZED', message: '电脑已取消这台手机的配对' };
        }
        if (response.status !== 200 || !response.data || !response.data.book) {
          return {
            ok: false,
            message: response.data && response.data.message
              ? response.data.message
              : '电脑没有确认清空'
          };
        }
        updateRemoteConnection(true);
        return Object.assign({ ok: true }, response.data);
      });
    }
    return operation.then(function (result) {
      if (!result || !result.ok) {
        if (result && result.code === 'BOOK_STALE' && result.book) {
          applyLoadedBook(result.book, result.revision, JSON.stringify(result.book));
          renderAll();
          toast('另一台设备刚更新过账本，为安全起见没有清空；请确认后再试', 'warn');
        } else {
          toast(result && result.message ? result.message : '清空失败', 'bad');
        }
        return false;
      }
      applyLoadedBook(result.book, result.revision, JSON.stringify(result.book));
      if (storageMode === 'remote') writeRemoteCache(result.book, result.revision);
      return true;
    }).catch(function (error) {
      if (storageMode === 'remote') updateRemoteConnection(false);
      toast('清空失败：' + (error && error.message ? error.message : '未知错误'), 'bad');
      return false;
    }).then(finishSharedSave);
  }

  // 旧版本条目里存过截图缩略图，这里按时间从旧到新释放
  function releaseThumbs() {
    var withThumb = state.entries
      .filter(function (e) { return e.thumb; })
      .sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
    var n = Math.min(withThumb.length, 30);
    for (var i = 0; i < n; i++) withThumb[i].thumb = '';
    return n;
  }
  var saveSoon = debounce(save, 300);

  /* ------------------------------------------------------------------ *
   * DOM 引用
   * ------------------------------------------------------------------ */

  var el = {};
  var DOM_IDS = [
    'heroLabel', 'heroAmount', 'heroCount', 'heroAvg', 'heroAvgCell', 'heroDeltaValue',
    'heroDeltaNote', 'heroMax', 'heroTopCat', 'entryForm', 'entryAmount', 'amountEq',
    'catPicker', 'entryDate', 'entryNote', 'entryTip', 'btnSaveEntry', 'listSummary',
    'recordList', 'listMore', 'catRow', 'monthNav', 'monthPrev', 'monthNext',
    'monthCurrent', 'monthNow', 'customRange', 'dateFrom', 'dateTo', 'searchInput',
    'statsScope', 'statsTotal', 'statsCount', 'donut', 'legend', 'bars',
    'barsTitle', 'checkinCard', 'checkinBadge', 'checkinHint', 'checkinStreak', 'checkinGrid',
    'ckTotal', 'ckMonth', 'ckBest', 'importModal', 'importModalBody', 'importModalTitle',
    'importRun', 'modal', 'mAmount', 'mNote', 'mDate', 'mTime',
    'mCategory', 'mCategoryTrigger', 'mCategoryValue', 'mCategoryDot', 'mSave', 'mDelete',
    'toastWrap', 'spotlight', 'navLedger', 'navPlans', 'planNavCount', 'ledgerView',
    'plansView', 'planForm', 'planInput', 'planFormTip', 'plansPendingCount', 'plansDoneCount',
    'pendingGroupCount', 'doneGroupCount', 'pendingPlanList', 'donePlanList', 'plansMainView', 'planProgressView',
    'btnPlanProgressBack', 'planProgressStatus', 'planProgressTitle', 'planProgressSummary', 'planProgressChain', 'planProgressForm',
    'planProgressInput', 'planProgressTip', 'btnCancelPlanProgress', 'btnTheme', 'themeIcon', 'themePop',
    'btnSettings', 'appVersion', 'settingsPop', 'settingStartupEnabled', 'settingsStartupHint', 'settingClosePrompt',
    'settingsCloseHint', 'settingSoundEnabled', 'settingsSoundHint', 'soundPresets', 'settingSoundVolume', 'settingsSoundVolumeText',
    'btnPreviewSound', 'closeConfirmModal', 'closeRemember', 'btnCloseMinimize', 'btnCloseExit', 'actionConfirmModal',
    'actionConfirmTitle', 'actionConfirmMessage', 'btnActionConfirmCancel', 'btnActionConfirmOk', 'storeNote', 'dataNote',
    'btnShare', 'shareModal', 'shareModalTitle', 'shareModalBody', 'shareModalActions', 'btnUpdate',
    'updateDot', 'updateModal', 'updateCurrentVersion', 'updateLatestMeta', 'updateLatestVersion', 'updateStatusText',
    'updateProgressWrap', 'updateProgress', 'updateProgressText', 'updateNotesWrap', 'updateNotesText', 'updatePrivacy',
    'updateCheckBtn', 'updateDownloadBtn', 'updateInstallBtn', 'updateReleaseBtn',
  ];

  function cacheDom() {
    DOM_IDS.forEach(function (id) { el[id] = $('#' + id); });
    el.filters = $('.filters');
    el.actionConfirmCard = $('.action-confirm-card', el.actionConfirmModal);
  }

  /* ------------------------------------------------------------------ *
   * Toast
   * ------------------------------------------------------------------ */

  function toast(msg, type, action) {
    if (!el.toastWrap) return null;
    var node = document.createElement('div');
    var closed = false;

    node.className = 'toast' + (type ? ' ' + type : '');
    node.textContent = msg;

    function close() {
      if (closed) return;
      closed = true;
      node.style.transition = 'opacity .2s, transform .2s';
      node.style.opacity = '0';
      node.style.transform = 'translateY(6px)';
      setTimeout(function () { node.remove(); }, 220);
    }

    // 删除等操作给一个短暂的反悔窗口：toast 里带一个可点击的按钮
    if (action && action.label) {
      node.classList.add('has-action');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = action.label;
      btn.addEventListener('click', function () {
        close();
        if (typeof action.onClick === 'function') action.onClick();
      });
      node.appendChild(btn);
    }

    el.toastWrap.appendChild(node);
    setTimeout(close, action && action.label ? 6000 : 2600);
    return node;
  }

  /* ------------------------------------------------------------------ *
   * 主题：跟随系统 / 浅色 / 深色
   *   - 深浅两套令牌由 <html class="is-dark"> 控制（不再用 media query，便于手动切换）
   *   - 旧版「自定义」偏好在加载时回落浅色，行内变量一并清掉
   *   - 主题存在独立 key，不进账本数据；「清空全部」不会重置主题
   * ------------------------------------------------------------------ */

  var THEME_KEY = 'xiaozhangben.theme.v1';
  var THEME_MIGRATION_KEY = 'tally.theme.migration.v2';
  var THEME_MODES = ['auto', 'light', 'dark'];
  var THEME_NAME = { auto: '跟随系统', light: '浅色', dark: '深色' };
  var THEME_VARS = [
    '--bg', '--bg-soft', '--panel', '--panel-soft', '--line', '--line-strong',
    '--text', '--text-2', '--muted', '--brand', '--brand-ink', '--brand-soft', '--on-brand',
    '--accent', '--accent-soft', '--danger', '--danger-soft', '--warn', '--warn-soft', '--ok', '--ok-soft'
  ];
  var THEME_ICON = {
    auto: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
    light: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/></svg>',
    dark: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z"/></svg>'
  };

  var themeState = { mode: 'light' };

  /* ---- 颜色工具（ES5，无依赖） ---- */
  function hexToRgb(hex) {
    var s = String(hex || '').trim().replace('#', '');
    if (s.length === 3) s = s.charAt(0) + s.charAt(0) + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2);
    if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
    return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
  }
  function rgbToHex(r, g, b) {
    function h(n) {
      var v = Math.max(0, Math.min(255, Math.round(n))).toString(16);
      return v.length < 2 ? '0' + v : v;
    }
    return '#' + h(r) + h(g) + h(b);
  }
  function normHex(value, fallback) {
    var s = String(value == null ? '' : value).trim();
    if (!s) return fallback;
    if (s.charAt(0) !== '#') {
      var m = s.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
      if (m) return rgbToHex(Number(m[1]), Number(m[2]), Number(m[3]));
      s = '#' + s.replace(/^#/, '');
    }
    var rgb = hexToRgb(s);
    if (!rgb) return fallback;
    return rgbToHex(rgb.r, rgb.g, rgb.b);
  }

  function systemDark() {
    return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function updateMetaThemeColor() {
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    var bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    if (bg) meta.setAttribute('content', bg);
  }

  function syncDesktopWindowTheme() {
    if (!desktopBridge || typeof desktopBridge.setWindowTheme !== 'function') return;
    var root = document.documentElement;
    var dark = root.classList.contains('is-dark');
    var background = normHex(getComputedStyle(root).getPropertyValue('--bg'),
      dark ? '#0b0b12' : '#f2f2f7');
    var key = (dark ? 'dark:' : 'light:') + background;
    if (key === lastDesktopThemeKey) return;
    lastDesktopThemeKey = key;
    desktopBridge.setWindowTheme({ dark: dark, background: background });
  }

  var syncDesktopWindowThemeSoon = debounce(syncDesktopWindowTheme, 80);

  function syncMobileSystemBars() {
    var plugins = nativePlugins();
    if (!plugins || !plugins.SystemBars || typeof plugins.SystemBars.setStyle !== 'function') return;
    var dark = document.documentElement.classList.contains('is-dark');
    Promise.resolve(plugins.SystemBars.setStyle({ style: dark ? 'DARK' : 'LIGHT' })).catch(function () {});
  }

  function applyTheme() {
    var root = document.documentElement;
    var mode = themeState.mode;
    var dark = false;
    var i;

    for (i = 0; i < THEME_VARS.length; i++) root.style.removeProperty(THEME_VARS[i]);
    root.classList.remove('is-dark');

    if (mode === 'dark') {
      dark = true;
    } else if (mode === 'auto') {
      dark = systemDark();
    }

    if (dark) root.classList.add('is-dark');
    root.setAttribute('data-theme', mode);
    root.style.colorScheme = dark ? 'dark' : 'light';
    updateMetaThemeColor();
    syncDesktopWindowThemeSoon();
    syncMobileSystemBars();
  }

  function saveTheme() {
    try {
      localStorage.setItem(THEME_KEY, JSON.stringify({ mode: themeState.mode }));
    } catch (e) {
      console.warn('主题保存失败', e);
    }
  }

  function loadTheme() {
    var migrated = false;
    try {
      migrated = localStorage.getItem(THEME_MIGRATION_KEY) === '1';
    } catch (e) { /* 存储不可用时按默认浅色 */ }

    try {
      var raw = localStorage.getItem(THEME_KEY);
      if (raw) {
        var t = JSON.parse(raw);
        if (t && THEME_MODES.indexOf(t.mode) >= 0) themeState.mode = t.mode;
      }
    } catch (e) {
      console.warn('主题读取失败，使用默认主题', e);
    }

    // 一次性迁移：旧的跟随系统/深色偏好切到浅色
    if (!migrated) {
      if (themeState.mode === 'auto' || themeState.mode === 'dark') themeState.mode = 'light';
      saveTheme();
      try { localStorage.setItem(THEME_MIGRATION_KEY, '1'); } catch (e) { /* 忽略 */ }
    }
  }

  function syncThemeUI() {
    if (!el.btnTheme) return;
    if (el.themeIcon) el.themeIcon.innerHTML = THEME_ICON[themeState.mode] || THEME_ICON.auto;
    el.btnTheme.setAttribute('aria-label', '主题：' + (THEME_NAME[themeState.mode] || '跟随系统') + '（点击切换）');

    $$('.theme-mode', el.themePop).forEach(function (b) {
      var on = b.getAttribute('data-mode') === themeState.mode;
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.setAttribute('tabindex', on ? '0' : '-1');   // 单选组用 roving tabindex
    });
  }

  function setThemeMode(mode) {
    if (THEME_MODES.indexOf(mode) < 0) return;
    themeState.mode = mode;
    applyTheme();
    saveTheme();
    syncThemeUI();
  }

  function openThemePop() {
    if (!el.themePop) return;
    closeSettingsPop(false);
    el.themePop.hidden = false;
    el.btnTheme.setAttribute('aria-expanded', 'true');
    var on = $('.theme-mode[aria-checked="true"]', el.themePop);
    if (on) on.focus();
  }

  function closeThemePop() {
    if (!el.themePop || el.themePop.hidden) return;
    el.themePop.hidden = true;
    if (el.btnTheme) el.btnTheme.setAttribute('aria-expanded', 'false');
  }

  function initTheme() {
    loadTheme();
    applyTheme();
    syncThemeUI();
    syncDesktopWindowTheme();
    if (!el.btnTheme || !el.themePop) return;

    el.btnTheme.addEventListener('click', function (e) {
      e.stopPropagation();
      if (el.themePop.hidden) openThemePop(); else closeThemePop();
    });

    $$('.theme-mode', el.themePop).forEach(function (btn) {
      btn.addEventListener('click', function () { setThemeMode(btn.getAttribute('data-mode')); });
    });

    // 单选组的键盘操作：方向键切换并同步焦点
    var modesBox = $('.theme-modes', el.themePop);
    if (modesBox) {
      modesBox.addEventListener('keydown', function (e) {
        if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].indexOf(e.key) < 0) return;
        e.preventDefault();
        var items = $$('.theme-mode', el.themePop);
        var idx = items.indexOf(document.activeElement);
        if (idx < 0) idx = 0;
        var step = (e.key === 'ArrowRight' || e.key === 'ArrowDown') ? 1 : -1;
        var next = items[(idx + step + items.length) % items.length];
        if (next) {
          setThemeMode(next.getAttribute('data-mode'));
          next.focus();
        }
      });
    }

    // 面板内的点击不冒泡到 document，否则会被"点外面关闭"误伤
    el.themePop.addEventListener('click', function (e) { e.stopPropagation(); });
    document.addEventListener('click', closeThemePop);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !el.themePop.hidden) {
        closeThemePop();
        el.btnTheme.focus();
      }
    });

    // 跟随系统时，系统切换深浅要即时生效
    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var onChange = function () {
        if (themeState.mode === 'auto') {
          applyTheme();
          syncThemeUI();
        }
      };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }

    window.TallyTheme = {
      get: function () { return { mode: themeState.mode }; },
      set: function (mode) { setThemeMode(mode); return themeState.mode; }
    };
  }

  /* ------------------------------------------------------------------ *
   * 日期选择器：自绘玻璃日历
   *   - 输入框仍是 type=date，原生输入与表单取值不变
   *   - 透明触发层挡住浏览器原生弹层，统一走这里的日历
   *   - 选中后派发 input/change，日期筛选等既有逻辑无需改动
   * ------------------------------------------------------------------ */

  var DATE_ICON_PREV = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>';
  var DATE_ICON_NEXT = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
  var DATE_WEEK = ['一', '二', '三', '四', '五', '六', '日'];

  var datePicker = {
    pop: null,
    grid: null,
    title: null,
    input: null,
    wrap: null,
    view: null,
    focusIso: '',
    isOpen: false
  };

  function daysInMonth(year, month) {
    return new Date(year, month + 1, 0).getDate();
  }

  function dateAriaLabel(iso) {
    var d = fromISO(iso);
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + WEEK[d.getDay()] +
      (iso === todayISO() ? '，今天' : '');
  }

  function buildDatePop() {
    if (datePicker.pop) return;

    var pop = document.createElement('div');
    pop.className = 'date-pop';
    pop.id = 'datePop';
    pop.hidden = true;
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', '选择日期');
    pop.innerHTML =
      '<div class="date-pop-head">' +
        '<button type="button" class="date-nav" data-nav="-1" aria-label="上一个月">' + DATE_ICON_PREV + '</button>' +
        '<span class="date-pop-title" aria-live="polite"></span>' +
        '<button type="button" class="date-nav" data-nav="1" aria-label="下一个月">' + DATE_ICON_NEXT + '</button>' +
      '</div>' +
      '<div class="date-week" aria-hidden="true">' +
        DATE_WEEK.map(function (w) { return '<span>' + w + '</span>'; }).join('') +
      '</div>' +
      '<div class="date-grid" role="group" aria-label="日期"></div>' +
      '<div class="date-pop-foot">' +
        '<button type="button" class="date-link is-clear" data-act="clear">清除</button>' +
        '<button type="button" class="date-link" data-act="today">今天</button>' +
      '</div>';

    document.body.appendChild(pop);
    datePicker.pop = pop;
    datePicker.grid = $('.date-grid', pop);
    datePicker.title = $('.date-pop-title', pop);

    pop.addEventListener('click', onDatePopClick);
    pop.addEventListener('keydown', onDatePopKeydown);
  }

  function renderDatePop() {
    if (!datePicker.pop || !datePicker.input) return;

    var view = datePicker.view || new Date();
    var year = view.getFullYear();
    var month = view.getMonth();
    var selected = isISODate(datePicker.input.value) ? datePicker.input.value : '';
    var today = todayISO();
    var focusIso = datePicker.focusIso;
    var focusDate = focusIso ? fromISO(focusIso) : null;

    if (!focusDate || focusDate.getFullYear() !== year || focusDate.getMonth() !== month) {
      var focusDay = focusDate ? Math.min(focusDate.getDate(), daysInMonth(year, month)) : 1;
      focusIso = toISO(new Date(year, month, focusDay));
      datePicker.focusIso = focusIso;
    }

    datePicker.title.textContent = year + '年' + (month + 1) + '月';

    var first = new Date(year, month, 1);
    var offset = (first.getDay() + 6) % 7;             // 周一为第一列
    var start = new Date(year, month, 1 - offset);
    var html = '';

    for (var i = 0; i < 42; i++) {
      var d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      var iso = toISO(d);
      var cls = 'date-cell' +
        (d.getMonth() !== month ? ' is-out' : '') +
        (iso === today ? ' is-today' : '');
      html += '<button type="button" class="' + cls + '" data-date="' + iso + '"' +
        ' tabindex="' + (iso === focusIso ? '0' : '-1') + '"' +
        ' aria-pressed="' + (iso === selected ? 'true' : 'false') + '"' +
        (iso === today ? ' aria-current="date"' : '') +
        ' aria-label="' + dateAriaLabel(iso) + '">' + d.getDate() + '</button>';
    }

    datePicker.grid.innerHTML = html;
  }

  function positionDatePop() {
    if (!datePicker.pop || !datePicker.input) return;

    var rect = datePicker.input.getBoundingClientRect();
    var vw = window.innerWidth || document.documentElement.clientWidth;
    var vh = window.innerHeight || document.documentElement.clientHeight;
    var popW = datePicker.pop.offsetWidth || 316;
    var popH = datePicker.pop.offsetHeight || 360;
    var gap = 8;
    var edge = 12;
    var edgeY = 8;
    var left = Math.max(edge, Math.min(rect.left, vw - popW - edge));
    var top = rect.bottom + gap;

    if (top + popH > vh - edgeY) {
      var above = rect.top - popH - gap;
      top = above >= edgeY ? above : Math.max(edgeY, Math.round((vh - popH) / 2));
    }

    datePicker.pop.style.left = Math.round(left) + 'px';
    datePicker.pop.style.top = Math.round(top) + 'px';
  }

  function focusDateCell(iso) {
    var cell = datePicker.grid && datePicker.grid.querySelector('[data-date="' + iso + '"]');
    if (!cell) return;
    cell.focus({ preventScroll: true });
  }

  function moveDateFocus(iso) {
    if (!isISODate(iso)) return;
    var d = fromISO(iso);
    var view = datePicker.view;
    if (!view || d.getFullYear() !== view.getFullYear() || d.getMonth() !== view.getMonth()) {
      datePicker.view = new Date(d.getFullYear(), d.getMonth(), 1);
    }
    datePicker.focusIso = iso;
    renderDatePop();
    focusDateCell(iso);
  }

  function shiftDateMonth(delta) {
    var view = datePicker.view || new Date();
    var next = new Date(view.getFullYear(), view.getMonth() + delta, 1);
    var focus = datePicker.focusIso ? fromISO(datePicker.focusIso) : next;
    var day = Math.min(focus.getDate(), daysInMonth(next.getFullYear(), next.getMonth()));
    datePicker.view = next;
    datePicker.focusIso = toISO(new Date(next.getFullYear(), next.getMonth(), day));
    renderDatePop();
  }

  function openDatePicker(input) {
    if (!input) return;
    closeCategoryPop(false);
    closeTimePop(false);
    buildDatePop();
    if (datePicker.isOpen && datePicker.input !== input) closeDatePicker(false);

    var value = input.value;
    var base = isISODate(value) ? fromISO(value) : new Date();

    datePicker.input = input;
    datePicker.wrap = input.closest('.date-wrap');
    datePicker.view = new Date(base.getFullYear(), base.getMonth(), 1);
    datePicker.focusIso = isISODate(value) ? value : todayISO();
    datePicker.isOpen = true;

    input.setAttribute('aria-expanded', 'true');
    if (datePicker.wrap) datePicker.wrap.classList.add('is-open');
    datePicker.pop.hidden = false;
    renderDatePop();
    positionDatePop();
    focusDateCell(datePicker.focusIso);
  }

  function closeDatePicker(restoreFocus) {
    if (!datePicker.isOpen || !datePicker.pop) return;

    var input = datePicker.input;
    var wrap = datePicker.wrap;
    datePicker.isOpen = false;
    datePicker.pop.hidden = true;
    datePicker.input = null;
    datePicker.wrap = null;

    if (input) input.setAttribute('aria-expanded', 'false');
    if (wrap) wrap.classList.remove('is-open');
    if (restoreFocus && input) input.focus({ preventScroll: true });
  }

  function commitDate(iso) {
    var input = datePicker.input;
    if (!input) return;

    closeDatePicker(false);
    input.value = iso || '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.focus({ preventScroll: true });
  }

  function onDatePopClick(e) {
    var btn = e.target.closest('button');
    if (!btn || !datePicker.pop.contains(btn)) return;

    var nav = btn.getAttribute('data-nav');
    if (nav) {
      shiftDateMonth(Number(nav));
      return;
    }

    var act = btn.getAttribute('data-act');
    if (act === 'clear') { commitDate(''); return; }
    if (act === 'today') { commitDate(todayISO()); return; }

    var cell = btn.closest('.date-cell');
    if (cell) commitDate(cell.getAttribute('data-date'));
  }

  function onDatePopKeydown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeDatePicker(true);
      return;
    }

    var cell = e.target.closest('.date-cell');
    if (!cell) return;

    var iso = cell.getAttribute('data-date');
    var d = fromISO(iso);
    var offset = (d.getDay() + 6) % 7;                 // 周一为 0
    var delta = 0;

    if (e.key === 'ArrowLeft') delta = -1;
    else if (e.key === 'ArrowRight') delta = 1;
    else if (e.key === 'ArrowUp') delta = -7;
    else if (e.key === 'ArrowDown') delta = 7;
    else if (e.key === 'Home') delta = -offset;
    else if (e.key === 'End') delta = 6 - offset;
    else if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      var monthDelta = e.key === 'PageUp' ? -1 : 1;
      var target = new Date(d.getFullYear(), d.getMonth() + monthDelta, 1);
      var day = Math.min(d.getDate(), daysInMonth(target.getFullYear(), target.getMonth()));
      moveDateFocus(toISO(new Date(target.getFullYear(), target.getMonth(), day)));
      return;
    } else {
      return;
    }

    e.preventDefault();
    moveDateFocus(dayAdd(iso, delta));
  }

  function initDatePicker() {
    buildDatePop();

    $$('.date-wrap').forEach(function (wrap) {
      var input = $('input[type="date"]', wrap);
      var trigger = $('.date-trigger', wrap);
      if (!input || !trigger) return;

      trigger.addEventListener('click', function (e) {
        e.preventDefault();
        if (datePicker.isOpen && datePicker.input === input) {
          closeDatePicker(true);
          return;
        }
        openDatePicker(input);
      });

      // 兼容直接点到输入框（例如触发层被浏览器忽略时）
      input.addEventListener('click', function (e) {
        e.preventDefault();
        if (datePicker.isOpen && datePicker.input === input) {
          closeDatePicker(true);
          return;
        }
        openDatePicker(input);
      });

      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'F4') {
          e.preventDefault();
          openDatePicker(input);
        } else if (e.key === 'Escape' && datePicker.isOpen && datePicker.input === input) {
          e.preventDefault();
          e.stopPropagation();
          closeDatePicker(true);
        }
      });
    });

    // 点日期文字同样打开日历，避免浏览器在部分环境下走原生弹层
    $$('label[for]').forEach(function (label) {
      var input = document.getElementById(label.getAttribute('for'));
      if (!input || input.type !== 'date') return;
      label.addEventListener('click', function (e) {
        e.preventDefault();
        openDatePicker(input);
      });
    });

    document.addEventListener('pointerdown', function (e) {
      if (!datePicker.isOpen) return;
      if (datePicker.pop.contains(e.target)) return;
      if (datePicker.input === e.target) return;
      if (datePicker.wrap && datePicker.wrap.contains(e.target)) return;
      closeDatePicker(false);
    });

    document.addEventListener('focusin', function (e) {
      if (!datePicker.isOpen) return;
      if (datePicker.pop.contains(e.target)) return;
      if (datePicker.input === e.target) return;
      if (datePicker.wrap && datePicker.wrap.contains(e.target)) return;
      closeDatePicker(false);
    });

    window.addEventListener('scroll', function (e) {
      if (!datePicker.isOpen) return;
      if (datePicker.pop.contains(e.target)) return;   // 日历内部滚动不关闭
      closeDatePicker(false);
    }, true);
    window.addEventListener('resize', function () {
      if (datePicker.isOpen) closeDatePicker(false);
    });
  }

  /* ------------------------------------------------------------------ *
   * 分类下拉：原生 select 只做数据源，界面用自绘玻璃列表
   * ------------------------------------------------------------------ */

  var categoryPicker = {
    pop: null,
    trigger: null,
    wrap: null,
    isOpen: false
  };

  function syncCategoryDisplay() {
    if (!el.mCategory || !el.mCategoryTrigger) return;
    var opt = el.mCategory.options[el.mCategory.selectedIndex];
    var name = opt ? opt.text : '选择分类';
    var cat = CAT_MAP[el.mCategory.value];

    if (el.mCategoryValue) el.mCategoryValue.textContent = name;
    if (el.mCategoryDot) {
      el.mCategoryDot.style.backgroundColor = cat ? cat.color : 'var(--muted)';
    }
  }

  function buildCategoryPop() {
    if (categoryPicker.pop) return;

    var pop = document.createElement('div');
    pop.className = 'select-pop';
    pop.id = 'categoryPop';
    pop.hidden = true;
    pop.setAttribute('role', 'listbox');
    pop.setAttribute('aria-label', '选择分类');
    pop.innerHTML = CATS.map(function (c) {
      return '<button type="button" class="select-option" role="option" data-cat="' + c.id + '"' +
        ' aria-selected="false" tabindex="-1">' +
        '<span class="dot" style="background:' + c.color + '"></span>' +
        '<span>' + escapeHTML(c.name) + '</span>' +
        '<svg class="select-check" viewBox="0 0 24 24" width="14" height="14" fill="none" ' +
        'stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="m5 12 4 4 10-10"/></svg>' +
        '</button>';
    }).join('');

    document.body.appendChild(pop);
    categoryPicker.pop = pop;
    pop.addEventListener('click', onCategoryPopClick);
    pop.addEventListener('keydown', onCategoryPopKeydown);
  }

  function renderCategoryOptions() {
    if (!categoryPicker.pop || !el.mCategory) return;
    var selected = el.mCategory.value;
    var options = $$('.select-option', categoryPicker.pop);
    var hasFocus = false;

    options.forEach(function (btn) {
      var on = btn.getAttribute('data-cat') === selected;
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
      if (on) hasFocus = true;
    });
    if (!hasFocus && options[0]) options[0].tabIndex = 0;
  }

  function positionCategoryPop() {
    if (!categoryPicker.pop || !categoryPicker.trigger) return;

    var rect = categoryPicker.trigger.getBoundingClientRect();
    var vw = window.innerWidth || document.documentElement.clientWidth;
    var vh = window.innerHeight || document.documentElement.clientHeight;
    var width = Math.max(220, Math.round(rect.width));
    width = Math.min(width, vw - 24);
    categoryPicker.pop.style.width = width + 'px';

    categoryPicker.pop.style.maxHeight = '';
    var popH = categoryPicker.pop.offsetHeight || 300;
    var gap = 4;
    var edge = 12;
    var edgeY = 6;
    var left = Math.max(edge, Math.min(rect.left, vw - width - edge));
    var spaceBelow = vh - edgeY - (rect.bottom + gap);
    var spaceAbove = rect.top - gap - edgeY;
    var useBelow = spaceBelow >= Math.min(popH, 240) || spaceBelow >= spaceAbove;
    var maxH = Math.min(popH, Math.max(useBelow ? spaceBelow : spaceAbove, 140));
    var top = useBelow ? rect.bottom + gap : rect.top - maxH - gap;

    // 裁切时按整行收口，避免最后一行只露出半截
    if (maxH < popH) {
      var firstOpt = categoryPicker.pop.querySelector('.select-option');
      var rowH = firstOpt ? firstOpt.offsetHeight : 0;
      if (rowH > 0) {
        var chromeH = 12;                                  // 上下 5px 内边距 + 1px 边框
        var rows = Math.max(2, Math.floor((maxH - chromeH) / rowH));
        var snapped = rows * rowH + chromeH;
        if (snapped >= 100 && snapped <= maxH) maxH = snapped;
      }
    }

    top = Math.max(edgeY, Math.min(top, vh - edgeY - maxH));

    categoryPicker.pop.style.left = Math.round(left) + 'px';
    categoryPicker.pop.style.top = Math.round(top) + 'px';
    categoryPicker.pop.style.maxHeight = Math.round(maxH) + 'px';
  }

  function focusCategoryOption(cat) {
    if (!categoryPicker.pop) return;
    var btn = categoryPicker.pop.querySelector('[data-cat="' + cat + '"]');
    if (!btn) btn = categoryPicker.pop.querySelector('.select-option');
    if (btn) {
      btn.focus({ preventScroll: true });
      btn.scrollIntoView({ block: 'nearest' });
    }
  }

  function openCategoryPop() {
    if (!el.mCategory || !el.mCategoryTrigger) return;
    closeDatePicker(false);
    closeTimePop(false);
    buildCategoryPop();

    categoryPicker.trigger = el.mCategoryTrigger;
    categoryPicker.wrap = el.mCategoryTrigger.closest('.select-wrap');
    categoryPicker.isOpen = true;

    el.mCategoryTrigger.setAttribute('aria-expanded', 'true');
    categoryPicker.pop.hidden = false;
    renderCategoryOptions();
    positionCategoryPop();
    focusCategoryOption(el.mCategory.value);
  }

  function closeCategoryPop(restoreFocus) {
    if (!categoryPicker.isOpen || !categoryPicker.pop) return;

    var trigger = categoryPicker.trigger;
    categoryPicker.isOpen = false;
    categoryPicker.pop.hidden = true;
    categoryPicker.trigger = null;
    categoryPicker.wrap = null;

    if (trigger) {
      trigger.setAttribute('aria-expanded', 'false');
      if (restoreFocus) trigger.focus({ preventScroll: true });
    }
  }

  function chooseCategory(cat) {
    if (!el.mCategory) return;
    closeCategoryPop(true);
    el.mCategory.value = cat;
    syncCategoryDisplay();
    el.mCategory.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function moveCategoryFocus(delta) {
    if (!categoryPicker.pop) return;
    var options = $$('.select-option', categoryPicker.pop);
    if (!options.length) return;

    var idx = options.indexOf(document.activeElement);
    if (idx < 0) idx = options.indexOf(categoryPicker.pop.querySelector('[aria-selected="true"]'));
    if (idx < 0) idx = 0;
    var next = options[(idx + delta + options.length) % options.length];
    options.forEach(function (btn) { btn.tabIndex = -1; });
    next.tabIndex = 0;
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest' });
  }

  function focusCategoryNeighbor(backward) {
    var trigger = categoryPicker.trigger || el.mCategoryTrigger;
    var root = (!el.modal.hidden) ? el.modal : document;
    var nodes = $$('button, input, select, textarea, a[href], [tabindex]', root).filter(function (node) {
      return node.tabIndex >= 0 && !node.disabled && node.offsetParent !== null;
    });
    var idx = nodes.indexOf(trigger);
    var next = idx >= 0 ? nodes[idx + (backward ? -1 : 1)] : null;
    if (!next) next = backward ? nodes[nodes.length - 1] : nodes[0];

    closeCategoryPop(false);
    if (next) next.focus({ preventScroll: true });
    else if (trigger) trigger.focus({ preventScroll: true });
  }

  function onCategoryPopClick(e) {
    var btn = e.target.closest('.select-option');
    if (!btn || !categoryPicker.pop.contains(btn)) return;
    chooseCategory(btn.getAttribute('data-cat'));
  }

  function onCategoryPopKeydown(e) {
    if (e.key === 'Tab') {
      e.preventDefault();
      focusCategoryNeighbor(e.shiftKey);
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeCategoryPop(true);
      return;
    }

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      moveCategoryFocus(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      var options = $$('.select-option', categoryPicker.pop);
      if (options.length) {
        options.forEach(function (btn) { btn.tabIndex = -1; });
        var target = e.key === 'Home' ? options[0] : options[options.length - 1];
        target.tabIndex = 0;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  function initCategoryPicker() {
    buildCategoryPop();
    syncCategoryDisplay();
    if (!el.mCategoryTrigger) return;

    el.mCategoryTrigger.addEventListener('click', function () {
      if (categoryPicker.isOpen) closeCategoryPop(true);
      else openCategoryPop();
    });

    el.mCategoryTrigger.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (categoryPicker.isOpen) closeCategoryPop(true);
        else openCategoryPop();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (categoryPicker.isOpen) moveCategoryFocus(e.key === 'ArrowDown' ? 1 : -1);
        else openCategoryPop();
      } else if (e.key === 'Escape' && categoryPicker.isOpen) {
        e.preventDefault();
        e.stopPropagation();
        closeCategoryPop(true);
      }
    });

    document.addEventListener('pointerdown', function (e) {
      if (!categoryPicker.isOpen) return;
      if (categoryPicker.pop.contains(e.target)) return;
      if (categoryPicker.trigger === e.target) return;
      if (categoryPicker.wrap && categoryPicker.wrap.contains(e.target)) return;
      closeCategoryPop(false);
    });

    document.addEventListener('focusin', function (e) {
      if (!categoryPicker.isOpen) return;
      if (categoryPicker.pop.contains(e.target)) return;
      if (categoryPicker.trigger === e.target) return;
      if (categoryPicker.wrap && categoryPicker.wrap.contains(e.target)) return;
      closeCategoryPop(false);
    });

    window.addEventListener('scroll', function (e) {
      if (!categoryPicker.isOpen) return;
      if (categoryPicker.pop.contains(e.target)) return;
      closeCategoryPop(false);
    }, true);
    window.addEventListener('resize', function () {
      if (categoryPicker.isOpen) closeCategoryPop(false);
    });
  }

  /* ------------------------------------------------------------------ *
   * 时间选择器：玻璃双列（时 / 分），保留 time 输入作为数据源
   * ------------------------------------------------------------------ */

  var timePicker = {
    pop: null,
    input: null,
    wrap: null,
    isOpen: false,
    hour: 0,
    minute: 0,
    focusUnit: 'hour'
  };

  function parseTimeValue(value) {
    var m = /^(\d{1,2}):(\d{1,2})/.exec(String(value || ''));
    if (!m) return null;
    var hour = Number(m[1]);
    var minute = Number(m[2]);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    return { hour: hour, minute: minute };
  }

  function timeText(hour, minute) {
    return pad2(hour) + ':' + pad2(minute);
  }

  function buildTimePop() {
    if (timePicker.pop) return;

    function cells(unit, count) {
      var html = '';
      for (var i = 0; i < count; i++) {
        html += '<button type="button" class="time-cell" role="option" data-unit="' + unit +
          '" data-value="' + i + '" aria-selected="false" tabindex="-1">' + pad2(i) + '</button>';
      }
      return html;
    }

    var pop = document.createElement('div');
    pop.className = 'time-pop';
    pop.id = 'timePop';
    pop.hidden = true;
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', '选择时间');
    pop.innerHTML =
      '<div class="time-pop-head">' +
        '<span class="time-pop-title">选择时间</span>' +
        '<strong class="time-pop-preview" aria-live="polite"></strong>' +
      '</div>' +
      '<div class="time-col-head" aria-hidden="true"><span>时</span><span>分</span></div>' +
      '<div class="time-cols">' +
        '<div class="time-col" data-unit="hour" role="listbox" aria-label="小时">' + cells('hour', 24) + '</div>' +
        '<div class="time-col" data-unit="minute" role="listbox" aria-label="分钟">' + cells('minute', 60) + '</div>' +
      '</div>' +
      '<div class="time-pop-foot">' +
        '<button type="button" class="date-link is-clear" data-act="clear">清除</button>' +
        '<div class="time-foot-actions">' +
          '<button type="button" class="date-link" data-act="now">现在</button>' +
          '<button type="button" class="btn btn-sm btn-primary" data-act="done">完成</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(pop);
    timePicker.pop = pop;
    pop.addEventListener('click', onTimePopClick);
    pop.addEventListener('keydown', onTimePopKeydown);
  }

  function renderTimeSelection() {
    if (!timePicker.pop) return;
    var preview = $('.time-pop-preview', timePicker.pop);
    if (preview) preview.textContent = timeText(timePicker.hour, timePicker.minute);

    $$('.time-cell', timePicker.pop).forEach(function (btn) {
      var unit = btn.getAttribute('data-unit');
      var value = Number(btn.getAttribute('data-value'));
      var on = value === (unit === 'hour' ? timePicker.hour : timePicker.minute);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = (unit === timePicker.focusUnit && on) ? 0 : -1;
    });
  }

  function scrollTimeColumn(unit, value) {
    if (!timePicker.pop) return;
    var col = timePicker.pop.querySelector('.time-col[data-unit="' + unit + '"]');
    var cell = col && col.querySelector('[data-value="' + value + '"]');
    if (!col || !cell) return;
    var top = cell.getBoundingClientRect().top - col.getBoundingClientRect().top + col.scrollTop;
    col.scrollTop = Math.max(0, top - (col.clientHeight - cell.offsetHeight) / 2);
  }

  function focusTimeCell(unit, value) {
    if (!timePicker.pop) return;
    timePicker.focusUnit = unit;
    renderTimeSelection();
    var col = timePicker.pop.querySelector('.time-col[data-unit="' + unit + '"]');
    var cell = col && col.querySelector('[data-value="' + value + '"]');
    if (!cell) return;
    cell.focus({ preventScroll: true });
    scrollTimeColumn(unit, value);
  }

  function applyTimePart(unit, value) {
    var hour = timePicker.hour;
    var minute = timePicker.minute;
    if (unit === 'hour') hour = value;
    else minute = value;

    timePicker.hour = hour;
    timePicker.minute = minute;
    var input = timePicker.input;
    var text = timeText(hour, minute);
    if (input && input.value !== text) {
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    focusTimeCell(unit, value);
  }

  function positionTimePop() {
    if (!timePicker.pop || !timePicker.input) return;

    var rect = timePicker.input.getBoundingClientRect();
    var vw = window.innerWidth || document.documentElement.clientWidth;
    var vh = window.innerHeight || document.documentElement.clientHeight;
    var popW = timePicker.pop.offsetWidth || 224;
    var popH = timePicker.pop.offsetHeight || 360;
    var gap = 8;
    var edge = 12;
    var edgeY = 8;
    var left = Math.max(edge, Math.min(rect.left, vw - popW - edge));
    var top = rect.bottom + gap;

    if (top + popH > vh - edgeY) {
      var above = rect.top - popH - gap;
      top = above >= edgeY ? above : Math.max(edgeY, Math.round((vh - popH) / 2));
    }

    timePicker.pop.style.left = Math.round(left) + 'px';
    timePicker.pop.style.top = Math.round(top) + 'px';
  }

  function openTimePicker(input) {
    if (!input) return;
    closeDatePicker(false);
    closeCategoryPop(false);
    buildTimePop();

    var parts = parseTimeValue(input.value);
    if (!parts) {
      var now = new Date();
      parts = { hour: now.getHours(), minute: now.getMinutes() };
    }

    timePicker.input = input;
    timePicker.wrap = input.closest('.time-wrap');
    timePicker.hour = parts.hour;
    timePicker.minute = parts.minute;
    timePicker.focusUnit = 'hour';
    timePicker.isOpen = true;

    input.setAttribute('aria-expanded', 'true');
    if (timePicker.wrap) timePicker.wrap.classList.add('is-open');
    timePicker.pop.hidden = false;
    renderTimeSelection();
    positionTimePop();
    focusTimeCell('hour', parts.hour);
    scrollTimeColumn('minute', parts.minute);
  }

  function closeTimePop(restoreFocus) {
    if (!timePicker.isOpen || !timePicker.pop) return;

    var input = timePicker.input;
    var wrap = timePicker.wrap;
    timePicker.isOpen = false;
    timePicker.pop.hidden = true;
    timePicker.input = null;
    timePicker.wrap = null;

    if (input) input.setAttribute('aria-expanded', 'false');
    if (wrap) wrap.classList.remove('is-open');
    if (restoreFocus && input) input.focus({ preventScroll: true });
  }

  function commitTime(text) {
    var input = timePicker.input;
    if (!input) return;
    closeTimePop(false);
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.focus({ preventScroll: true });
  }

  function onTimePopClick(e) {
    var btn = e.target.closest('button');
    if (!btn || !timePicker.pop.contains(btn)) return;

    var act = btn.getAttribute('data-act');
    if (act === 'clear') { commitTime(''); return; }
    if (act === 'now') { commitTime(nowTime()); return; }
    if (act === 'done') { commitTime(timeText(timePicker.hour, timePicker.minute)); return; }

    var cell = btn.closest('.time-cell');
    if (!cell) return;
    applyTimePart(cell.getAttribute('data-unit'), Number(cell.getAttribute('data-value')));
  }

  function focusTimeNeighbor(backward) {
    var trigger = timePicker.input || el.mTime;
    var root = (!el.modal.hidden) ? el.modal : document;
    var nodes = $$('button, input, select, textarea, a[href], [tabindex]', root).filter(function (node) {
      return node.tabIndex >= 0 && !node.disabled && node.offsetParent !== null;
    });
    var idx = nodes.indexOf(trigger);
    var next = idx >= 0 ? nodes[idx + (backward ? -1 : 1)] : null;
    if (!next) next = backward ? nodes[nodes.length - 1] : nodes[0];

    closeTimePop(false);
    if (next) next.focus({ preventScroll: true });
    else if (trigger) trigger.focus({ preventScroll: true });
  }

  function onTimePopKeydown(e) {
    if (e.key === 'Tab') {
      e.preventDefault();
      focusTimeNeighbor(e.shiftKey);
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeTimePop(true);
      return;
    }

    var cell = e.target.closest('.time-cell');
    if (!cell) return;

    var unit = cell.getAttribute('data-unit');
    var value = Number(cell.getAttribute('data-value'));
    var max = unit === 'hour' ? 24 : 60;

    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      var step = e.key === 'ArrowDown' ? 1 : -1;
      applyTimePart(unit, (value + step + max) % max);
      return;
    }

    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      var jump = unit === 'hour' ? 1 : 5;
      var dir = e.key === 'PageDown' ? 1 : -1;
      applyTimePart(unit, (value + dir * jump + max) % max);
      return;
    }

    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      applyTimePart(unit, e.key === 'Home' ? 0 : max - 1);
      return;
    }

    if (e.key === 'ArrowLeft' && unit === 'minute') {
      e.preventDefault();
      focusTimeCell('hour', timePicker.hour);
    } else if (e.key === 'ArrowRight' && unit === 'hour') {
      e.preventDefault();
      focusTimeCell('minute', timePicker.minute);
    }
  }

  function initTimePicker() {
    buildTimePop();

    $$('.time-wrap').forEach(function (wrap) {
      var input = $('input[type="time"]', wrap);
      var trigger = $('.time-trigger', wrap);
      if (!input || !trigger) return;

      trigger.addEventListener('click', function (e) {
        e.preventDefault();
        if (timePicker.isOpen && timePicker.input === input) closeTimePop(true);
        else openTimePicker(input);
      });

      input.addEventListener('click', function (e) {
        e.preventDefault();
        if (timePicker.isOpen && timePicker.input === input) closeTimePop(true);
        else openTimePicker(input);
      });

      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'F4') {
          e.preventDefault();
          openTimePicker(input);
        } else if (e.key === 'Escape' && timePicker.isOpen && timePicker.input === input) {
          e.preventDefault();
          e.stopPropagation();
          closeTimePop(true);
        }
      });
    });

    $$('label[for]').forEach(function (label) {
      var input = document.getElementById(label.getAttribute('for'));
      if (!input || input.type !== 'time') return;
      label.addEventListener('click', function (e) {
        e.preventDefault();
        openTimePicker(input);
      });
    });

    document.addEventListener('pointerdown', function (e) {
      if (!timePicker.isOpen) return;
      if (timePicker.pop.contains(e.target)) return;
      if (timePicker.input === e.target) return;
      if (timePicker.wrap && timePicker.wrap.contains(e.target)) return;
      closeTimePop(false);
    });

    document.addEventListener('focusin', function (e) {
      if (!timePicker.isOpen) return;
      if (timePicker.pop.contains(e.target)) return;
      if (timePicker.input === e.target) return;
      if (timePicker.wrap && timePicker.wrap.contains(e.target)) return;
      closeTimePop(false);
    });

    window.addEventListener('scroll', function (e) {
      if (!timePicker.isOpen) return;
      if (timePicker.pop.contains(e.target)) return;
      closeTimePop(false);
    }, true);
    window.addEventListener('resize', function () {
      if (timePicker.isOpen) closeTimePop(false);
    });
  }

  /* ------------------------------------------------------------------ *
   * 筛选
   * ------------------------------------------------------------------ */

  /* ---- 自然月浏览 ----
     month 存 'YYYY-MM'；空串表示"当前月"，取用时统一走 selectedMonth()。
     范围：本月也取到月末（含今天之后录入的日期），不会混入下个月的记录。 */
  function thisMonth() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1);
  }

  function selectedMonth() { return state.filter.month || thisMonth(); }

  function shiftMonth(ym, delta) {
    var p = String(ym || thisMonth()).split('-');
    var d = new Date(Number(p[0]), Number(p[1]) - 1 + delta, 1);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1);
  }

  function monthLabel(ym) {
    var p = String(ym || '').split('-');
    return p.length < 2 ? '' : p[0] + '年' + Number(p[1]) + '月';
  }

  function monthBounds(ym) {
    var m = ym || thisMonth();
    var p = m.split('-');
    var y = Number(p[0]), mo = Number(p[1]);
    var last = new Date(y, mo, 0).getDate();
    return {
      from: y + '-' + pad2(mo) + '-01',
      to: y + '-' + pad2(mo) + '-' + pad2(last)
    };
  }

  function earliestEntryDate() {
    var min = '';
    state.entries.forEach(function (e) {
      var d = entryDate(e);
      if (d && (!min || d < min)) min = d;
    });
    return min;
  }

  // 左箭头能退到的最早月份 = 最早一条记录所在月
  function earliestEntryMonth() {
    var d = earliestEntryDate();
    return d ? d.slice(0, 7) : thisMonth();
  }

  // 自定义区间始终收敛成一对合法日期，并同步回输入框；
  // 这样明细、统计和趋势图不会各自用不同的兜底范围。
  function normalizeCustomRange() {
    if (state.filter.range !== 'custom') return;
    var f = state.filter;
    var today = todayISO();
    var from = isISODate(f.from) ? f.from : '';
    var to = isISODate(f.to) ? f.to : '';

    if (!from && !to) {
      from = dayAdd(today, -29);
      to = today;
    } else if (!from) {
      from = earliestEntryDate() || dayAdd(today, -29);
    } else if (!to) {
      to = from > today ? from : today;
    }

    if (from > to) {
      var swap = from;
      from = to;
      to = swap;
    }

    f.from = from;
    f.to = to;
    if (el.dateFrom) el.dateFrom.value = from;
    if (el.dateTo) el.dateTo.value = to;
  }

  function rangeBounds(range, customFrom, customTo) {
    if (range === 'all') return { from: '', to: '' };
    if (range === 'custom') return { from: customFrom || '', to: customTo || '' };
    if (range === 'month') return monthBounds(selectedMonth());
    var days = range === '7' ? 6 : 29;
    return { from: dayAdd(todayISO(), -days), to: todayISO() };
  }

  function getFiltered() {
    normalizeCustomRange();
    var f = state.filter;
    var b = rangeBounds(f.range, f.from, f.to);
    var q = f.q.trim().toLowerCase();

    return state.entries
      .filter(function (e) {
        var d = entryDate(e);
        // 日期识别不出来的记录无法判断是否落在区间内，指定区间时先不计入（「全部」仍可见）
        if (b.from && (!d || d < b.from)) return false;
        if (b.to && (!d || d > b.to)) return false;
        if (f.cats.length && f.cats.indexOf(e.category) < 0) return false;
        if (q) {
          var cat = CAT_MAP[e.category] || CAT_MAP.other;
          var hay = ((e.merchant || '') + ' ' + (e.note || '') + ' ' + cat.name).toLowerCase();
          if (hay.indexOf(q) < 0) return false;
        }
        return true;
      })
      .map(function (e) {
        // 每条只算一次排序键，避免 O(n log n) 次日期解析
        return { e: e, k: (entryDate(e) || '0000-00-00') + ' ' + (e.time || '00:00') };
      })
      .sort(function (x, y) {
        // 倒序：最新的日期/时间排在前面（同一天内也是越晚越靠前）
        if (x.k !== y.k) return x.k < y.k ? 1 : -1;
        return (y.e.createdAt || 0) - (x.e.createdAt || 0);
      })
      .map(function (x) { return x.e; });
  }

  /* ------------------------------------------------------------------ *
   * 渲染：概览
   * ------------------------------------------------------------------ */

  function renderHero() {
    var month = selectedMonth();
    var isCurrent = month === thisMonth();
    var b = monthBounds(month);
    var prevBounds = monthBounds(shiftMonth(month, -1));
    var total = 0;
    var max = 0;
    var count = 0;
    var prevTotal = 0;
    var spentDays = 0;
    var spentSeen = Object.create(null);
    var byCat = Object.create(null);

    // 一次遍历同时算出本月合计/最大单笔/记账天数/分类占比/上月合计，
    // 避免每次交互对全本 entries 做四遍独立扫描。
    state.entries.forEach(function (e) {
      var d = entryDate(e);
      if (!d) return;
      var amount = Number(e.amount) || 0;
      if ((!b.from || d >= b.from) && (!b.to || d <= b.to)) {
        total += amount;
        count++;
        if (amount > max) max = amount;
        if (!spentSeen[d]) {
          spentSeen[d] = true;
          spentDays++;
        }
        byCat[e.category] = (byCat[e.category] || 0) + amount;
      }
      if ((!prevBounds.from || d >= prevBounds.from) && (!prevBounds.to || d <= prevBounds.to)) {
        prevTotal += amount;
      }
    });

    if (el.heroLabel) {
      el.heroLabel.textContent = isCurrent ? '本月支出' : monthLabel(month) + '支出';
    }
    el.heroAmount.textContent = money(total);
    el.heroCount.textContent = String(count);
    el.heroAvg.textContent = spentDays ? money(total / spentDays) : '—';
    el.heroMax.textContent = money(max);
    if (el.heroAvgCell) {
      var scopeText = isCurrent ? '本月' : monthLabel(month);
      el.heroAvgCell.title = spentDays
        ? scopeText + '支出 ' + money(total) + ' ÷ ' + (isCurrent ? '本月' : '该月') + '记账 ' +
          spentDays + ' 天 = 记账日均 ' + money(total / spentDays)
        : scopeText + '还没有消费记录，暂时算不出记账日均';
    }

    if (el.heroDeltaValue) {
      if (prevTotal <= 0) {
        el.heroDeltaValue.textContent = total > 0 ? '新增' : '—';
        el.heroDeltaNote.textContent = '上月无记录';
      } else {
        var pctDelta = Math.round(((total - prevTotal) / prevTotal) * 100);
        el.heroDeltaValue.textContent = pctDelta === 0 ? '持平' : (pctDelta > 0 ? '↑ ' : '↓ ') + Math.abs(pctDelta) + '%';
        el.heroDeltaNote.textContent = '上月 ' + money(prevTotal);
      }
    }

    if (!count) {
      el.heroTopCat.textContent = isCurrent ? '还没有本月记录' : '该月没有记录';
      return;
    }
    var topId = Object.keys(byCat).sort(function (a, c) { return byCat[c] - byCat[a]; })[0];
    var cat = CAT_MAP[topId] || CAT_MAP.other;
    var pct = total > 0 ? Math.round((byCat[topId] / total) * 100) : 0;
    el.heroTopCat.textContent = '花得最多：' + cat.name + ' ' + pct + '%';
  }

  /* ------------------------------------------------------------------ *
   * 渲染：记一笔的分类选择器
   * ------------------------------------------------------------------ */

  function renderEntryCats() {
    if (!el.catPicker) return;
    var focusId = state.entryCat || CATS[0].id;
    el.catPicker.innerHTML = CATS.map(function (c) {
      var on = state.entryCat === c.id;
      return '<button type="button" class="cat-pick" data-cat="' + c.id + '" role="radio" ' +
        'tabindex="' + (c.id === focusId ? '0' : '-1') + '" ' +
        'aria-checked="' + (on ? 'true' : 'false') + '">' +
        '<i class="dot" style="background:' + c.color + '"></i>' + c.name + '</button>';
    }).join('');
  }

  function selectEntryCat(catId, focus) {
    state.entryCat = catId;
    if (!el.catPicker) return;
    $$('.cat-pick', el.catPicker).forEach(function (btn) {
      var on = btn.getAttribute('data-cat') === catId;
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
      btn.setAttribute('tabindex', on ? '0' : '-1');
      if (on && focus) btn.focus();
    });
  }

  /* ------------------------------------------------------------------ *
   * 渲染：明细
   * ------------------------------------------------------------------ */

  // 折叠预览：按"整天"取，凑够 LIST_PREVIEW_ROWS 条就停，避免把某天拆成两半
  function previewGroups(groups) {
    var out = [];
    var count = 0;
    for (var i = 0; i < groups.length; i++) {
      out.push(groups[i]);
      count += groups[i].items.length;
      if (count >= LIST_PREVIEW_ROWS) break;
    }
    return out;
  }

  // 展开时按整日分组截取窗口；返回分组和已包含的行数。
  function takeGroupsWithinRows(groups, maxRows) {
    var out = [];
    var rows = 0;
    if (!(maxRows > 0)) return { groups: out, rows: rows };
    for (var i = 0; i < groups.length; i++) {
      out.push(groups[i]);
      rows += groups[i].items.length;
      if (rows >= maxRows) break;
    }
    return { groups: out, rows: rows };
  }

  function renderList(listArg, preserveScroll) {
    var list = listArg || getFiltered();
    // 一条记录都没有时，筛选区没有意义，先藏起来让空状态更干净
    if (el.filters) el.filters.hidden = state.entries.length === 0;
    var total = list.reduce(function (s, e) { return s + (Number(e.amount) || 0); }, 0);

    el.listSummary.textContent = state.entries.length
      ? '筛选出 ' + list.length + ' 笔 · 合计 ' + money(total)
      : '共 0 笔';

    if (!list.length) {
      var emptyTitle = state.filter.range === 'month'
        ? monthLabel(selectedMonth()) + '没有记录'
        : '当前筛选条件下没有记录';
      if (el.listMore) { el.listMore.hidden = true; el.listMore.innerHTML = ''; }
      el.recordList.innerHTML = state.entries.length
        ? '<div class="empty"><strong>' + emptyTitle + '</strong>换个时间范围或分类试试</div>'
        : '<div class="empty"><strong>还没有记账</strong>填金额、选分类，点「保存」就记下第一笔' +
          '<div class="empty-quick">' +
            '<button type="button" class="chip" data-quick="12|food|午饭">午饭 ¥12</button>' +
            '<button type="button" class="chip" data-quick="3|transport|地铁">地铁 ¥3</button>' +
            '<button type="button" class="chip" data-quick="50|shopping|超市">超市 ¥50</button>' +
          '</div></div>';
      return;
    }

    var groups = [];
    var map = Object.create(null);
    list.forEach(function (e) {
      var key = entryDate(e) || (e.date || '');
      if (!map[key]) {
        map[key] = { date: key, items: [], total: 0 };
        groups.push(map[key]);
      }
      map[key].items.push(e);
      map[key].total += Number(e.amount) || 0;
    });

    var preview = previewGroups(groups);
    var hasMore = preview.length < groups.length;
    var signature = state.filter.range + '|' + state.filter.month + '|' + state.filter.from + '|' +
      state.filter.to + '|' + state.filter.cats.join(',') + '|' + state.filter.q.trim().toLowerCase() +
      '|' + list.length + '|' + (list.length ? String(list[0].id) + ':' + String(list[list.length - 1].id) : '');
    if (signature !== lastRecordListSignature) {
      lastRecordListSignature = signature;
      recordsRenderRows = RECORD_RENDER_ROWS;
    }

    var shown = preview;
    var shownRows = preview.reduce(function (n, g) { return n + g.items.length; }, 0);
    if (recordsExpanded) {
      var windowed = takeGroupsWithinRows(groups, recordsRenderRows);
      shown = windowed.groups;
      shownRows = windowed.rows;
    }

    var html = shown.map(function (g) {
      // 记录里的日期可能是历史格式（2026/10/17、2026年10月17日…），统一解析后再显示与打标
      var gDate = checkinDateOf(g.date);
      var gLabel = gDate ? dayLabel(gDate) : (g.date || '日期缺失');
      var rows = g.items.map(function (e) {
        var cat = CAT_MAP[e.category] || CAT_MAP.other;
        // 有备注/商户就拿它当标题；没有则用分类名当标题，此时副标题不重复分类
        var ownTitle = e.merchant || e.note || '';
        var title = ownTitle || cat.name;
        var subParts = [];
        if (ownTitle) subParts.push(cat.name);
        if (e.time) subParts.push(e.time);
        if (e.note && title !== e.note) subParts.push(e.note);

        return '<li class="row' + (e.id === lastAddedId ? ' just-added' : '') + '" data-id="' + escapeHTML(e.id) + '">' +
          '<span class="row-dot" style="background:' + cat.color + '" aria-hidden="true"></span>' +
          '<button type="button" class="row-open" data-row-open aria-label="编辑 ' +
            escapeHTML(title) + ' ' + money(e.amount) + '">' +
            '<span class="row-main">' +
              '<span class="row-title">' + escapeHTML(title) + '</span>' +
              '<span class="row-sub">' + escapeHTML(subParts.join(' · ')) + '</span>' +
            '</span>' +
            '<span class="row-amt"><span class="cur">¥</span>' + moneyPlain(e.amount) + '</span>' +
          '</button>' +
          '<span class="row-actions">' +
            '<button type="button" class="row-btn" data-row-edit aria-label="编辑 ' + escapeHTML(title) + '">' +
              '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>' +
            '</button>' +
            '<button type="button" class="row-btn row-btn-del" data-row-del aria-label="删除 ' + escapeHTML(title) + '">' +
              trashIconMarkup(15) +
            '</button>' +
          '</span>' +
        '</li>';
      }).join('');

      return '<div class="day-group">' +
        '<div class="day-head"><span>' + escapeHTML(gLabel) + '</span>' +
        '<span class="d-total">' + money(g.total) + '</span></div>' +
        '<ul class="rows">' + rows + '</ul>' +
      '</div>';
    }).join('');

    var previousScrollTop = preserveScroll && el.recordList ? el.recordList.scrollTop : 0;
    el.recordList.innerHTML = html;
    if (preserveScroll && el.recordList) el.recordList.scrollTop = previousScrollTop;
    if (recordsExpanded && shown.length < groups.length) {
      el.recordList.insertAdjacentHTML('beforeend',
        '<div class="list-load-more"><button type="button" class="btn btn-more" data-load-more ' +
          'aria-controls="recordList">继续加载后续 ' + (list.length - shownRows) + ' 笔</button></div>');
    }

    // 展开/收起按钮放在滚动容器之外：桌面端明细限高时它始终固定可见
    if (el.listMore) {
      if (hasMore) {
        var hiddenDays = groups.length - preview.length;
        var hiddenRows = list.length - preview.reduce(function (n, g) { return n + g.items.length; }, 0);
        var label = recordsExpanded
          ? '收起，只看最近 ' + (list.length - hiddenRows) + ' 条'
          : '展开其余 ' + hiddenDays + ' 天 · ' + hiddenRows + ' 笔';
        el.listMore.innerHTML =
          '<button type="button" class="btn btn-more" data-toggle-list aria-controls="recordList" aria-expanded="' +
            (recordsExpanded ? 'true' : 'false') + '">' +
            '<span>' + label + '</span>' +
            '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" ' +
              'stroke-linecap="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>' +
          '</button>';
        el.listMore.hidden = false;
      } else {
        el.listMore.innerHTML = '';
        el.listMore.hidden = true;
      }
    }
  }

  /* ------------------------------------------------------------------ *
   * 渲染：类别筛选
   * ------------------------------------------------------------------ */

  function renderFilterCats() {
    var cats = state.filter.cats;
    var html = '<button type="button" class="cat-chip" data-cat="__all" aria-pressed="' +
      (cats.length === 0 ? 'true' : 'false') + '">全部类别</button>';
    CATS.forEach(function (c) {
      var on = cats.indexOf(c.id) >= 0 ? 'true' : 'false';
      html += '<button type="button" class="cat-chip" data-cat="' + c.id + '" aria-pressed="' + on + '">' +
        '<i class="dot" style="background:' + c.color + '"></i>' + c.name + '</button>';
    });
    el.catRow.innerHTML = html;
  }

  /* ------------------------------------------------------------------ *
   * 时间范围 UI：月份步进 + 快捷范围
   * ------------------------------------------------------------------ */

  function syncRangeUI() {
    var range = state.filter.range;
    if (range === 'custom') normalizeCustomRange();
    var month = selectedMonth();
    var earliest = earliestEntryMonth();

    $$('.chip[data-range]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-range') === range ? 'true' : 'false');
    });
    if (el.monthCurrent) el.monthCurrent.textContent = monthLabel(month);
    if (el.monthNav) el.monthNav.classList.toggle('is-idle', range !== 'month');
    // 到最早记录月 / 本月就停，别让用户翻进空白
    if (el.monthPrev) el.monthPrev.disabled = month <= earliest;
    if (el.monthNext) el.monthNext.disabled = month >= thisMonth();
    if (el.monthNow) el.monthNow.hidden = month === thisMonth();
    if (el.customRange) el.customRange.hidden = range !== 'custom';
  }

  function setMonth(ym) {
    state.filter.month = ym;
    state.filter.range = 'month';
    monthPinned = ym !== thisMonth();
    renderAll();
  }

  /* ------------------------------------------------------------------ *
   * 渲染：统计
   * ------------------------------------------------------------------ */

  function renderStats(listArg) {
    var list = listArg || getFiltered();
    var total = list.reduce(function (s, e) { return s + (Number(e.amount) || 0); }, 0);

    el.statsScope.textContent = state.filter.range === 'month'
      ? monthLabel(selectedMonth())
      : (RANGE_TEXT[state.filter.range] || '');
    el.statsTotal.textContent = money(total);
    el.statsCount.textContent = list.length + ' 笔';

    var byCat = Object.create(null);
    list.forEach(function (e) {
      var c = e.category || 'other';
      byCat[c] = (byCat[c] || 0) + (Number(e.amount) || 0);
    });
    var items = Object.keys(byCat)
      .map(function (id) {
        var cat = CAT_MAP[id] || CAT_MAP.other;
        return { id: id, name: cat.name, color: cat.color, value: byCat[id] };
      })
      .sort(function (a, b) { return b.value - a.value; });

    if (items.length > 5) {
      var head = items.slice(0, 4);
      var rest = items.slice(4);
      var restSum = rest.reduce(function (s, x) { return s + x.value; }, 0);
      head.push({ id: 'others', name: '其他 ' + rest.length + ' 类', color: '#8494ab', value: restSum });
      items = head;
    }

    drawDonut(items, total);

    el.legend.innerHTML = items.length
      ? items.map(function (x) {
          var pct = total > 0 ? Math.round((x.value / total) * 100) : 0;
          return '<li><i class="dot" style="background:' + x.color + '"></i>' +
            '<span class="l-name">' + escapeHTML(x.name) + '</span>' +
            '<span class="l-val">' + pct + '%</span></li>';
        }).join('')
      : '<li class="l-name" style="color:var(--muted)">暂无数据</li>';

    renderBars(list);
  }

  function drawDonut(items, total) {
    var svg = el.donut;
    if (!svg) return;
    var R = 54, CX = 70, CY = 70, WIDTH = 17;
    var C = 2 * Math.PI * R;

    if (!items.length || total <= 0) {
      svg.innerHTML =
        '<circle cx="' + CX + '" cy="' + CY + '" r="' + R + '" fill="none" stroke="var(--line)" stroke-width="' + WIDTH + '"/>' +
        '<text class="donut-center-1" x="' + CX + '" y="' + (CY + 2) + '" text-anchor="middle">—</text>' +
        '<text class="donut-center-2" x="' + CX + '" y="' + (CY + 17) + '" text-anchor="middle">暂无支出</text>';
      return;
    }

    var offset = 0;
    var segs = items.map(function (x) {
      var len = (x.value / total) * C;
      var seg = '<circle class="seg" cx="' + CX + '" cy="' + CY + '" r="' + R + '" fill="none" ' +
        'stroke="' + x.color + '" stroke-width="' + WIDTH + '" ' +
        'stroke-dasharray="' + len.toFixed(2) + ' ' + (C - len).toFixed(2) + '" ' +
        'stroke-dashoffset="' + (-offset).toFixed(2) + '" ' +
        'transform="rotate(-90 ' + CX + ' ' + CY + ')">' +
        '<title>' + escapeHTML(x.name) + ' ' + money(x.value) + '</title></circle>';
      offset += len;
      return seg;
    }).join('');

    svg.innerHTML = segs +
      '<text class="donut-center-1" x="' + CX + '" y="' + (CY + 1) + '" text-anchor="middle">' +
        (items.length ? Math.round((items[0].value / total) * 100) + '%' : '0%') + '</text>' +
      '<text class="donut-center-2" x="' + CX + '" y="' + (CY + 16) + '" text-anchor="middle">' +
        escapeHTML(items.length ? items[0].name : '') + '</text>';
  }

  function dayShort(iso) {
    var p = String(iso).split('-');
    return Number(p[1]) + '/' + Number(p[2]);
  }

  function dayFull(iso) {
    var p = String(iso).split('-');
    return Number(p[1]) + '月' + Number(p[2]) + '日';
  }

  function barBucket(label, from, to, title) {
    return { label: label, from: from, to: to, title: title, value: 0 };
  }

  function renderBars(listArg) {
    // 趋势图必须和当前筛选共用同一份数据，否则会出现"环形图变了、柱子没变"。
    // 分桶跟随范围：按月=周，近7天=日，近30天=5天一组，自定义/全部自动选日/周/月。
    var list = listArg || getFiltered();
    var range = state.filter.range;
    var buckets = [];
    var title = '';
    var i, from, to;

    function addDaily(startIso, days) {
      for (var k = 0; k < days; k++) {
        var iso = dayAdd(startIso, k);
        buckets.push(barBucket(dayShort(iso), iso, iso, dayFull(iso)));
      }
    }

    function addWeekly(startIso, endIso) {
      var cursor = startIso;
      while (cursor <= endIso) {
        var last = dayAdd(cursor, 6);
        if (last > endIso) last = endIso;
        buckets.push(barBucket(
          dayShort(cursor),
          cursor,
          last,
          dayFull(cursor) + '–' + dayFull(last)
        ));
        cursor = dayAdd(last, 1);
      }
    }

    function addMonthly(startYm, endYm) {
      var cursor = startYm;
      while (cursor <= endYm) {
        var p = cursor.split('-');
        var y = Number(p[0]), mo = Number(p[1]);
        var lastDay = new Date(y, mo, 0).getDate();
        buckets.push(barBucket(
          String(mo),
          cursor + '-01',
          cursor + '-' + pad2(lastDay),
          y + '年' + mo + '月'
        ));
        cursor = shiftMonth(cursor, 1);
      }
    }

    function addQuarterly(startYm, endYm) {
      var startQ = Number(startYm.slice(0, 4)) * 4 + Math.floor((Number(startYm.slice(5, 7)) - 1) / 3);
      var endQ = Number(endYm.slice(0, 4)) * 4 + Math.floor((Number(endYm.slice(5, 7)) - 1) / 3);
      for (var q = startQ; q <= endQ; q++) {
        var y = Math.floor(q / 4);
        var qi = q % 4;
        var m0 = qi * 3 + 1;
        var lastDay = new Date(y, m0 + 2, 0).getDate();
        buckets.push(barBucket(
          'Q' + (qi + 1),
          y + '-' + pad2(m0) + '-01',
          y + '-' + pad2(m0 + 2) + '-' + pad2(lastDay),
          y + '年第' + (qi + 1) + '季度'
        ));
      }
    }

    function addYearly(startYm, endYm) {
      for (var y = Number(startYm.slice(0, 4)); y <= Number(endYm.slice(0, 4)); y++) {
        buckets.push(barBucket(String(y), y + '-01-01', y + '-12-31', y + '年'));
      }
    }

    if (range === 'month') {
      var monthKey = selectedMonth();
      var p = monthKey.split('-');
      var y = Number(p[0]), mo = Number(p[1]);
      var last = new Date(y, mo, 0).getDate();
      var weeks = Math.ceil(last / 7);
      for (i = 0; i < weeks; i++) {
        var fromDay = i * 7 + 1;
        var toDay = Math.min(last, fromDay + 6);
        buckets.push(barBucket(
          fromDay + '-' + toDay,
          monthKey + '-' + pad2(fromDay),
          monthKey + '-' + pad2(toDay),
          y + '年' + mo + '月' + fromDay + (toDay > fromDay ? '–' + toDay : '') + '日'
        ));
      }
      title = monthLabel(monthKey) + '按周支出';
    } else if (range === '7') {
      addDaily(dayAdd(todayISO(), -6), 7);
      title = '近 7 天按日支出';
    } else if (range === '30') {
      var start30 = dayAdd(todayISO(), -29);
      for (i = 0; i < 6; i++) {
        from = dayAdd(start30, i * 5);
        to = dayAdd(from, 4);
        buckets.push(barBucket(dayShort(from), from, to, dayFull(from) + '–' + dayFull(to)));
      }
      title = '近 30 天支出（5 天一组）';
    } else if (range === 'custom') {
      normalizeCustomRange();
      from = state.filter.from;
      to = state.filter.to;
      var span = dayDiff(from, to) + 1;
      if (span <= 14) {
        addDaily(from, span);
        title = '自定义范围按日支出';
      } else if (span <= 90) {
        addWeekly(from, to);
        title = '自定义范围按周支出';
      } else {
        addMonthly(from.slice(0, 7), to.slice(0, 7));
        title = '自定义范围按月支出';
      }
    } else {
      // 「全部」用账本的时间跨度做横轴；筛选没命中记录时也保留原来的轴，避免图表突然消失
      var min = '', max = '';
      state.entries.forEach(function (e) {
        var d = entryDate(e);
        if (!d) return;
        if (!min || d < min) min = d;
        if (!max || d > max) max = d;
      });
      if (!min) {
        min = todayISO().slice(0, 7) + '-01';
        max = todayISO();
      }
      var startYm = min.slice(0, 7);
      var endYm = max.slice(0, 7);
      var monthSpan = (Number(endYm.slice(0, 4)) - Number(startYm.slice(0, 4))) * 12 +
        (Number(endYm.slice(5, 7)) - Number(startYm.slice(5, 7))) + 1;
      if (monthSpan <= 18) {
        addMonthly(startYm, endYm);
        title = '全部记录按月支出';
      } else if (monthSpan <= 48) {
        addQuarterly(startYm, endYm);
        title = '全部记录按季度支出';
      } else {
        addYearly(startYm, endYm);
        title = '全部记录按年支出';
      }
    }

    if (state.filter.cats.length || state.filter.q.trim()) title += ' · 已筛选';

    // 桶按时间连续且有序：用二分定位，避免每条记录线性扫全部桶。
    function bucketIndexForDate(date) {
      var lo = 0;
      var hi = buckets.length - 1;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (date < buckets[mid].from) hi = mid - 1;
        else if (date > buckets[mid].to) lo = mid + 1;
        else return mid;
      }
      return -1;
    }

    list.forEach(function (e) {
      var d = entryDate(e);
      if (!d) return;
      var bucketIndex = bucketIndexForDate(d);
      if (bucketIndex >= 0) buckets[bucketIndex].value += Number(e.amount) || 0;
    });

    if (!buckets.length) buckets.push(barBucket('—', todayISO(), todayISO(), '暂无记录'));

    var top = buckets.reduce(function (a, b) { return b.value > a.value ? b : a; }, buckets[0]);
    if (el.barsTitle) el.barsTitle.textContent = title;
    if (el.bars) {
      el.bars.classList.toggle('is-month', buckets.length <= 6);
      el.bars.setAttribute('role', 'img');
      el.bars.setAttribute('aria-label',
        title + '，共 ' + buckets.length + ' 组，最高 ' + top.title + ' ' + money(top.value));
    }

    var maxValue = buckets.reduce(function (m, b) { return Math.max(m, b.value); }, 0);
    // 平方根比例尺：大额不会把日常小额压成一条线
    var scale = maxValue > 0 ? Math.sqrt(maxValue) : 1;
    el.bars.innerHTML = buckets.map(function (b) {
      var h = b.value > 0 ? Math.max(7, Math.round((Math.sqrt(b.value) / scale) * 100)) : 3;
      var cls = b.value > 0 ? '' : ' zero';
      return '<div class="bar' + cls + '" data-value="' + b.value.toFixed(2) +
        '" title="' + b.title + '：' + money(b.value) + '">' +
        '<i style="height:' + h + '%"></i><span>' + b.label + '</span></div>';
    }).join('');
  }

  // 单块渲染失败不应拖垮整页
  function safeRender(label, fn) {
    try {
      fn();
    } catch (e) {
      console.error('[渲染失败] ' + label, e);
      if (!safeRender.reported) {
        safeRender.reported = true;
        toast('部分内容渲染失败：' + (e && e.message ? e.message : '未知错误') + '，数据未丢失', 'bad');
      }
    }
  }

  function renderLedger() {
    var list = getFiltered();   // 明细与统计共用一份结果，省掉一次 filter + sort
    safeRender('概览', renderHero);
    safeRender('明细', function () { renderList(list); });
    safeRender('统计', function () { renderStats(list); });
    safeRender('签到', renderCheckin);
    safeRender('时间范围', syncRangeUI);
    safeRender('计划计数', updatePlanCounts);
  }

  function renderAll() {
    // 只渲染当前可见的视图；隐藏视图在 setView 切回时再完整渲染，
    // 避免每次记账/保存都重建另一页的整棵 DOM。
    if (currentView === 'plans') {
      safeRender('计划', renderPlans);
      return;
    }
    renderLedger();
  }

  // 只刷新"受筛选影响"的两块（筛选条、搜索、月份切换都会走这里）
  function renderFiltered() {
    var list = getFiltered();
    renderList(list);
    renderStats(list);
  }

  /* ------------------------------------------------------------------ *
   * 日常计划与页面导航
   * ------------------------------------------------------------------ */

  function planById(id) {
    var target = String(id == null ? '' : id);
    return state.plans.filter(function (plan) { return plan.id === target; })[0] || null;
  }

  function pendingPlanCount() {
    return state.plans.filter(function (plan) { return !plan.done; }).length;
  }

  function setPlanTip(msg, type) {
    if (!el.planFormTip) return;
    el.planFormTip.textContent = msg || '';
    el.planFormTip.className = 'plan-form-tip' + (type ? ' ' + type : '');
  }

  function planCheckboxMarkup(plan) {
    return '<input type="checkbox" data-plan-toggle' + (plan.done ? ' checked' : '') +
      ' aria-label="' + escapeHTML((plan.done ? '标记未完成：' : '标记完成：') + plan.text) + '">';
  }

  function trashIconMarkup(size) {
    var px = size || 16;
    return '<svg viewBox="0 0 24 24" width="' + px + '" height="' + px + '" fill="none" stroke="currentColor" ' +
      'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>' +
      '<path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6"/>' +
    '</svg>';
  }

  function planTrashIconMarkup() {
    return trashIconMarkup(16);
  }

  function planTimelineMarkup(plan) {
    var createdDate = new Date(Number(plan.createdAt));
    var createdDatetime = isFinite(createdDate.getTime()) ? createdDate.toISOString() : '';
    var markup = '<div class="plan-timeline">' +
      '<span class="plan-node is-created">' +
        '<span class="plan-node-dot" aria-hidden="true"></span>' +
        '<span class="plan-node-label">创建</span>' +
        '<time class="plan-node-time" datetime="' + createdDatetime + '">' +
          escapeHTML(planProgressTimeLabel(plan.createdAt)) +
        '</time>' +
      '</span>' +
      '<span class="plan-timeline-line" aria-hidden="true"></span>';
    if (plan.done && plan.completedAt) {
      var completedDate = new Date(Number(plan.completedAt));
      var completedDatetime = isFinite(completedDate.getTime()) ? completedDate.toISOString() : '';
      markup += '<span class="plan-node is-completed">' +
        '<span class="plan-node-dot" aria-hidden="true"></span>' +
        '<span class="plan-node-label">完成</span>' +
        '<time class="plan-node-time" datetime="' + completedDatetime + '">' +
          escapeHTML(planProgressTimeLabel(plan.completedAt)) +
        '</time>' +
      '</span>';
    } else {
      markup += '<span class="plan-node is-pending">' +
        '<span class="plan-node-dot" aria-hidden="true"></span>' +
        '<span class="plan-node-label">待完成</span>' +
      '</span>';
    }
    return markup + '</div>';
  }

  function planItemMarkup(plan) {
    var progressCount = Array.isArray(plan.progress) ? plan.progress.length : 0;
    var progressLabel = progressCount ? progressCount + ' 条进度' : '记录进度';
    return '<li class="plan-item' + (plan.done ? ' is-done' : '') + '" data-plan-id="' +
      escapeHTML(plan.id) + '">' +
      '<div class="plan-check">' +
        planCheckboxMarkup(plan) +
        '<div class="plan-body">' +
          '<div class="plan-line">' +
            '<span class="plan-text">' + escapeHTML(plan.text) + '</span>' +
            '<button type="button" class="plan-progress-link" data-plan-progress-link aria-label="' +
              escapeHTML('查看进度：' + plan.text) + '">' +
              escapeHTML(progressLabel) + '<span aria-hidden="true">›</span>' +
            '</button>' +
          '</div>' +
          planTimelineMarkup(plan) +
        '</div>' +
      '</div>' +
      '<button type="button" class="plan-delete" data-plan-delete aria-label="' +
        escapeHTML('删除计划：' + plan.text) + '">' +
        planTrashIconMarkup() +
      '</button>' +
    '</li>';
  }

  function updatePlanCounts() {
    var pending = state.plans.filter(function (plan) { return !plan.done; });
    var done = state.plans.filter(function (plan) { return plan.done; }).sort(function (a, b) {
      return b.completedAt - a.completedAt;
    });
    var pendingTotal = pending.length;
    var doneTotal = done.length;

    if (el.planNavCount) {
      el.planNavCount.textContent = String(pendingTotal);
      el.planNavCount.setAttribute('aria-label', pendingTotal + ' 项未完成');
    }
    if (el.navPlans) el.navPlans.setAttribute('aria-label', '计划，' + pendingTotal + ' 项未完成');
    if (el.plansPendingCount) el.plansPendingCount.textContent = String(pendingTotal);
    if (el.plansDoneCount) el.plansDoneCount.textContent = String(doneTotal);
    if (el.pendingGroupCount) el.pendingGroupCount.textContent = pendingTotal + ' 项';
    if (el.doneGroupCount) el.doneGroupCount.textContent = doneTotal + ' 项';
    return { pending: pending, done: done };
  }

  function renderPlans() {
    var counts = updatePlanCounts();
    var pending = counts.pending;
    var done = counts.done;

    if (el.pendingPlanList) {
      el.pendingPlanList.innerHTML = pending.length
        ? pending.map(planItemMarkup).join('')
        : '<li class="plan-empty">' +
            (state.plans.length ? '待完成的事都处理完了。' : '还没有计划，先添加第一件事吧。') +
          '</li>';
    }
    if (el.donePlanList) {
      el.donePlanList.innerHTML = done.length
        ? done.map(planItemMarkup).join('')
        : '<li class="plan-empty">勾选完成的事项会移到这里。</li>';
    }
    renderPlanProgress();
  }

  // 所有计划写操作共用同一事务：先换内存状态，保存失败就整组回滚并重绘。
  function commitPlanState(nextPlans, successMsg) {
    var before = state.plans;
    state.plans = nextPlans;
    function finish(ok) {
      if (!ok) {
        state.plans = before;
        renderPlans();
        return false;
      }
      renderPlans();
      if (successMsg) toast(successMsg);
      return true;
    }
    return settleResult(save(), finish);
  }

  function addPlan(rawText) {
    var text = String(rawText == null ? '' : rawText).trim();
    if (!text) {
      setPlanTip('先写点要做的事，再加入计划', 'bad');
      if (el.planInput) el.planInput.focus();
      return false;
    }
    var plan = {
      id: uid(),
      text: clipPlanText(text),
      done: false,
      createdAt: Date.now(),
      completedAt: null,
      progress: []
    };
    var submittedInput = el.planInput ? el.planInput.value : '';
    var result = commitPlanState([plan].concat(state.plans), '已添加计划');
    return settleResult(result, function (ok) {
      if (ok) {
        setPlanTip('');
        if (el.planInput && el.planInput.value === submittedInput) {
          el.planInput.value = '';
        }
        if (el.planInput) {
          el.planInput.focus();
        }
      } else {
        setPlanTip('计划未保存，请检查电脑连接或本机存储后重试', 'bad');
        if (el.planInput) el.planInput.focus();
      }
      return ok;
    });
  }

  function setPlanDone(id, done) {
    var nextDone = done === true;
    var index = -1;
    for (var i = 0; i < state.plans.length; i++) {
      if (state.plans[i].id === id) { index = i; break; }
    }
    if (index < 0) return false;
    if (state.plans[index].done === nextDone) return true;

    var next = state.plans.slice();
    var old = next[index];
    next[index] = {
      id: old.id,
      text: old.text,
      done: nextDone,
      createdAt: old.createdAt,
      completedAt: nextDone ? Date.now() : null,
      progress: Array.isArray(old.progress) ? old.progress : []
    };
    var result = commitPlanState(next, nextDone ? '已移到已完成' : '已恢复为待完成');
    return settleResult(result, function (ok) {
      if (ok && nextDone) {
        markPlanJustCompleted(id);
        playCompletionSound();
      }
      return ok;
    });
  }

  function removePlan(id) {
    var exists = state.plans.some(function (plan) { return plan.id === id; });
    if (!exists) return false;
    var next = state.plans.filter(function (plan) { return plan.id !== id; });
    return commitPlanState(next, '已删除计划');
  }

  function setPlanProgressTip(msg, type) {
    if (!el.planProgressTip) return;
    el.planProgressTip.textContent = msg || '';
    el.planProgressTip.className = 'progress-form-tip' + (type ? ' ' + type : '');
  }

  function addPlanProgress(planId, rawText) {
    var text = String(rawText == null ? '' : rawText).trim();
    if (!text) {
      setPlanProgressTip('先写点这次完成的内容', 'bad');
      if (el.planProgressInput) el.planProgressInput.focus();
      return false;
    }
    var plan = planById(planId);
    if (!plan) return false;
    var progress = Array.isArray(plan.progress) ? plan.progress : [];
    if (progress.length >= MAX_PLAN_PROGRESS) {
      setPlanProgressTip('这条计划最多记录 ' + MAX_PLAN_PROGRESS + ' 条进度', 'bad');
      return false;
    }
    var entry = {
      id: uid(),
      text: clipPlanProgressText(text),
      createdAt: Date.now()
    };
    var submittedProgressInput = el.planProgressInput ? el.planProgressInput.value : '';
    enteringPlanProgressId = entry.id;
    setTimeout(function () {
      if (enteringPlanProgressId === entry.id) enteringPlanProgressId = '';
    }, 800);
    var next = state.plans.map(function (item) {
      if (item.id !== planId) return item;
      return {
        id: item.id,
        text: item.text,
        done: item.done,
        createdAt: item.createdAt,
        completedAt: item.completedAt,
        progress: (Array.isArray(item.progress) ? item.progress : []).concat(entry)
      };
    });
    var result = commitPlanState(next, '已记录进度');
    return settleResult(result, function (ok) {
      if (!ok) {
        setPlanProgressTip('进度未保存，请检查电脑连接或本机存储后重试', 'bad');
        return false;
      }
      planProgressFormOpen = false;
      if (el.planProgressInput && el.planProgressInput.value === submittedProgressInput) {
        el.planProgressInput.value = '';
      }
      setPlanProgressTip('');
      renderPlanProgress();
      focusPlanProgressAdd();
      return true;
    });
  }

  function removePlanProgress(planId, progressId) {
    var plan = planById(planId);
    if (!plan) return false;
    var progress = Array.isArray(plan.progress) ? plan.progress : [];
    var nextProgress = progress.filter(function (entry) { return entry.id !== progressId; });
    if (nextProgress.length === progress.length) return false;
    var next = state.plans.map(function (item) {
      if (item.id !== planId) return item;
      return {
        id: item.id,
        text: item.text,
        done: item.done,
        createdAt: item.createdAt,
        completedAt: item.completedAt,
        progress: nextProgress
      };
    });
    return commitPlanState(next, '已删除进度记录');
  }

  function planProgressTimeLabel(timestamp) {
    var d = new Date(Number(timestamp));
    if (!isFinite(d.getTime())) return '';
    var time = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    var iso = toISO(d);
    if (iso === todayISO()) return '今天 ' + time;
    if (iso === toISO(shiftDay(-1))) return '昨天 ' + time;
    var base = (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + time;
    if (d.getFullYear() !== new Date().getFullYear()) return d.getFullYear() + '年' + base;
    return base;
  }

  function planProgressSummaryMarkup(entries) {
    if (!entries.length) return '还没有记录';
    var first = entries[0];
    var latest = entries[entries.length - 1];
    return '<span class="progress-summary-count">共 ' + entries.length + ' 条记录</span>' +
      '<span class="progress-summary-meta">首次记录 ' +
        escapeHTML(planProgressTimeLabel(first.createdAt)) + '</span>' +
      '<span class="progress-summary-meta">最近更新 ' +
        escapeHTML(planProgressTimeLabel(latest.createdAt)) + '</span>';
  }

  function planProgressEntryMarkup(entry, index, total) {
    var createdAt = new Date(entry.createdAt);
    var datetime = isFinite(createdAt.getTime()) ? createdAt.toISOString() : '';
    var latest = index === total - 1;
    var stateClass = latest ? ' is-latest' : ' is-past';
    if (entry.id === enteringPlanProgressId) stateClass += ' is-entering';
    var step = index + 1;
    return '<li class="progress-item' + stateClass + '" data-progress-id="' + escapeHTML(entry.id) + '">' +
      '<span class="progress-rail" aria-hidden="true">' +
        '<span class="progress-node">' + step + '</span>' +
      '</span>' +
      '<div class="progress-card">' +
        '<div class="progress-card-meta">' +
          '<span class="progress-step-label">第 ' + step + ' 步</span>' +
          (latest ? '<span class="progress-latest-badge">最新进度</span>' : '') +
          '<time class="progress-time" datetime="' + datetime + '">' +
            escapeHTML(planProgressTimeLabel(entry.createdAt)) +
          '</time>' +
        '</div>' +
        '<p class="progress-text">' + escapeHTML(entry.text) + '</p>' +
        '<button type="button" class="progress-delete" data-progress-delete aria-label="' +
          escapeHTML('删除进度：' + entry.text) + '">' +
          planTrashIconMarkup() +
        '</button>' +
      '</div>' +
    '</li>';
  }

  function focusPlanProgressAdd() {
    var button = el.planProgressChain ? $('[data-progress-add]', el.planProgressChain) : null;
    if (button) button.focus();
  }

  function renderPlanProgress() {
    if (!activePlanProgressId) return;
    var plan = planById(activePlanProgressId);
    if (!plan) {
      resetPlanProgressView();
      document.title = '日常计划 · 小账本';
      toast('这项计划已在另一台设备删除', 'warn');
      return;
    }
    var entries = Array.isArray(plan.progress) ? plan.progress : [];
    if (el.planProgressTitle) el.planProgressTitle.textContent = plan.text;
    if (el.planProgressStatus) {
      el.planProgressStatus.textContent = plan.done ? '已完成' : '待完成';
      el.planProgressStatus.className = 'plan-progress-status' + (plan.done ? ' is-done' : '');
    }
    if (el.planProgressSummary) {
      el.planProgressSummary.innerHTML = planProgressSummaryMarkup(entries);
    }
    if (el.planProgressChain) {
      var html = entries.length
        ? entries.map(function (entry, index) {
            return planProgressEntryMarkup(entry, index, entries.length);
          }).join('')
        : '<li class="progress-empty">还没有进度记录，点下面添加第一条。</li>';
      if (!planProgressFormOpen) {
        html += '<li class="progress-add">' +
          '<button type="button" class="progress-add-btn" data-progress-add>' +
            '<span class="progress-add-icon" aria-hidden="true">+</span>' +
            '<span>添加进度</span>' +
          '</button>' +
        '</li>';
      }
      el.planProgressChain.innerHTML = html;
      el.planProgressChain.classList.toggle('is-empty', entries.length === 0);
    }
    if (el.planProgressForm) el.planProgressForm.hidden = !planProgressFormOpen;
    document.title = plan.text + ' · 进度 · 小账本';
  }

  function openPlanProgress(planId) {
    var plan = planById(planId);
    if (!plan) return false;
    activePlanProgressId = plan.id;
    planProgressFormOpen = false;
    if (el.plansMainView) el.plansMainView.hidden = true;
    if (el.planProgressView) el.planProgressView.hidden = false;
    if (el.planProgressInput) el.planProgressInput.value = '';
    setPlanProgressTip('');
    renderPlanProgress();
    if (typeof window.scrollTo === 'function') window.scrollTo(0, 0);
    if (el.planProgressTitle) {
      try { el.planProgressTitle.focus({ preventScroll: true }); }
      catch (error) { el.planProgressTitle.focus(); }
    }
    return true;
  }

  function resetPlanProgressView() {
    activePlanProgressId = '';
    planProgressFormOpen = false;
    if (el.plansMainView) el.plansMainView.hidden = false;
    if (el.planProgressView) el.planProgressView.hidden = true;
    if (el.planProgressForm) el.planProgressForm.hidden = true;
    if (el.planProgressInput) el.planProgressInput.value = '';
    setPlanProgressTip('');
  }

  function focusPlanProgressLink(id) {
    var row = planRowById(id);
    var link = row && row.querySelector('[data-plan-progress-link]');
    if (!link) return;
    try { link.focus({ preventScroll: true }); }
    catch (error) { link.focus(); }
    if (typeof link.scrollIntoView === 'function') {
      link.scrollIntoView({ block: 'center' });
    }
  }

  function closePlanProgress(restoreFocus) {
    var previousId = activePlanProgressId;
    resetPlanProgressView();
    document.title = '日常计划 · 小账本';
    renderPlans();
    if (restoreFocus && previousId) focusPlanProgressLink(previousId);
  }

  function openPlanProgressForm() {
    if (!activePlanProgressId) return;
    planProgressFormOpen = true;
    renderPlanProgress();
    if (el.planProgressInput) {
      el.planProgressInput.value = '';
      el.planProgressInput.focus();
    }
  }

  function closePlanProgressForm() {
    planProgressFormOpen = false;
    setPlanProgressTip('');
    renderPlanProgress();
    focusPlanProgressAdd();
  }

  function planRowById(id) {
    var lists = [el.pendingPlanList, el.donePlanList];
    var row = null;
    lists.forEach(function (list) {
      if (row || !list) return;
      row = $$('[data-plan-id]', list).filter(function (node) {
        return node.getAttribute('data-plan-id') === String(id);
      })[0] || null;
    });
    return row;
  }

  function markPlanJustCompleted(id) {
    var row = planRowById(id);
    if (!row) return;
    row.classList.add('just-completed');
    setTimeout(function () {
      row.classList.remove('just-completed');
    }, 720);
  }

  function focusPlanCheckbox(id) {
    var row = planRowById(id);
    var box = row && row.querySelector('[data-plan-toggle]');
    if (box) box.focus();
  }

  function setView(view) {
    var plans = view === 'plans';
    currentView = plans ? 'plans' : 'ledger';
    if (activePlanProgressId) resetPlanProgressView();
    if (el.ledgerView) el.ledgerView.hidden = plans;
    if (el.plansView) el.plansView.hidden = !plans;
    if (el.navLedger) {
      el.navLedger.classList.toggle('is-active', !plans);
      if (!plans) el.navLedger.setAttribute('aria-current', 'page');
      else el.navLedger.removeAttribute('aria-current');
    }
    if (el.navPlans) {
      el.navPlans.classList.toggle('is-active', plans);
      if (plans) el.navPlans.setAttribute('aria-current', 'page');
      else el.navPlans.removeAttribute('aria-current');
    }
    document.title = plans ? '日常计划 · 小账本' : '小账本 · 记账与计划';
    if (plans) renderPlans(); else renderLedger();
    if (typeof window.scrollTo === 'function') window.scrollTo(0, 0);
  }

  /* ------------------------------------------------------------------ *
   * 每日签到
   *   规则：账目日期是哪天，哪天就算签到（自动识别，不用手动点击）
   *   派生：签到不单独存储，每次从 entries[].date 算出来；
   *        改日期、删除记录后自动跟着变，同一天多笔只算一次
   *   限制：未来日期、无法解析的日期不算签到
   * ------------------------------------------------------------------ */

  function checkinDates() {
    var today = todayISO();
    var seen = {};
    var dates = [];
    state.entries.forEach(function (entry) {
      var date = entryDate(entry);
      if (!date || date > today || seen[date]) return;
      seen[date] = true;
      dates.push(date);
    });
    return dates.sort();
  }

  function checkinSet() {
    var set = {};
    checkinDates().forEach(function (date) { set[date] = true; });
    return set;
  }

  // 把记录里的日期（可能是历史格式）换成标准日期，识别不出来返回空串
  function checkinDateOf(raw) {
    var p = parseEntryDate(raw);
    return p.ok ? p.date : '';
  }

  // 记录用于筛选/排序/分组的日期：能解析就是标准日期，识别不出来返回空串
  // 解析支持多种历史格式、成本不低；一次渲染里同一记录会被问很多次，这里按对象缓存。
  // 用 raw 值校验：记录被就地改过日期时缓存自动失效；WeakMap 不写回数据，不影响导出
  var entryDateCache = typeof WeakMap === 'function' ? new WeakMap() : null;

  function entryDate(entry) {
    if (!entry) return '';
    var raw = entry.date;
    if (entryDateCache) {
      var hit = entryDateCache.get(entry);
      if (hit && hit.raw === raw) return hit.date;
      var parsed = checkinDateOf(raw);
      entryDateCache.set(entry, { raw: raw, date: parsed });
      return parsed;
    }
    return checkinDateOf(raw);
  }

  function summarize(list) {
    var dates = normalizeCheckins(list);          // 去重 + 升序，脏数据在这里兜底
    var set = {};
    dates.forEach(function (d) { set[d] = true; });

    var today = todayISO();

    // 连续天数：今天已签就从今天倒数，今天还没签就从昨天倒数（今天仍有机会补上）
    var streak = 0;
    var cursor = set[today] ? today : dayAdd(today, -1);
    while (set[cursor]) {
      streak++;
      cursor = dayAdd(cursor, -1);
    }

    // 最长连续：日期已升序，逐对比对间隔是否为 1 天
    var best = 0;
    var run = 0;
    var prev = '';
    dates.forEach(function (d) {
      run = (prev && dayDiff(prev, d) === 1) ? run + 1 : 1;
      if (run > best) best = run;
      prev = d;
    });

    var month = today.slice(0, 7);
    return {
      today: today,
      checkedToday: !!set[today],
      streak: streak,
      best: best,
      total: dates.length,
      monthCount: dates.filter(function (d) { return d.slice(0, 7) === month; }).length
    };
  }

  function checkinSummary() { return summarize(checkinDates()); }

  function renderCheckin() {
    if (!el.checkinGrid) return;
    var dates = checkinDates();
    var s = summarize(dates);
    var set = Object.create(null);
    dates.forEach(function (date) { set[date] = true; });

    el.checkinBadge.textContent = s.checkedToday ? '今日已签到' : '今日未签到';
    el.checkinBadge.className = 'checkin-badge' + (s.checkedToday ? ' is-on' : '');
    el.checkinHint.textContent = s.checkedToday
      ? '今天已记过账，明天再来继续'
      : '记一笔今天的账，自动完成签到';
    el.checkinStreak.textContent = String(s.streak);
    el.ckTotal.textContent = String(s.total);
    el.ckMonth.textContent = String(s.monthCount);
    el.ckBest.textContent = String(s.best);

    // 近 5 周热力图：周一开头，最后一行是本周
    var dow = (fromISO(s.today).getDay() + 6) % 7;     // 0 = 周一
    var start = dayAdd(s.today, -dow - 28);

    var html = ['一', '二', '三', '四', '五', '六', '日'].map(function (w) {
      return '<span class="ck-dow">' + w + '</span>';
    }).join('');

    for (var i = 0; i < 35; i++) {
      var d = dayAdd(start, i);
      var on = !!set[d];
      var future = d > s.today;
      var cls = 'ck-cell' + (on ? ' is-on' : '') + (d === s.today ? ' is-today' : '') + (future ? ' is-future' : '');
      html += '<span class="' + cls + '" title="' + d + (on ? ' 已签到' : (future ? '' : ' 未签到')) + '">' +
        (on ? '✓' : Number(d.slice(8, 10))) + '</span>';
    }
    el.checkinGrid.innerHTML = html;
  }

  function flashCheckin() {
    if (!el.checkinCard) return;
    el.checkinCard.classList.remove('just-checked');
    void el.checkinCard.offsetWidth;            // 强制重排，动画才能重复播放
    el.checkinCard.classList.add('just-checked');
    setTimeout(function () { el.checkinCard.classList.remove('just-checked'); }, 900);
  }

  /* ------------------------------------------------------------------ *
   * 对外查询接口（浏览器控制台 / 其他脚本可直接调用）
   *   TallyCheckin.today()              → 当日状态
   *   TallyCheckin.isCheckedIn(date)    → 某天是否签到
   *   TallyCheckin.history(limit)       → 历史签到日期，新 → 旧
   *   TallyCheckin.stats()              → 连续 / 累计 / 本月 / 最长连续
   * ------------------------------------------------------------------ */

  function exposeCheckinApi() {
    window.TallyCheckin = {
      today: function () {
        var s = checkinSummary();
        return { date: s.today, checked: s.checkedToday, streak: s.streak, total: s.total };
      },
      // 不传参数 = 查今天；传了但不是合法日期 → false（不静默当成今天）
      isCheckedIn: function (dateISO) {
        if (dateISO === undefined || dateISO === null || dateISO === '') {
          return checkinSet()[todayISO()] === true;
        }
        return isISODate(dateISO) && checkinSet()[dateISO] === true;
      },
      history: function (limit) {
        var list = checkinDates().reverse();   // 已升序，反转即新 → 旧
        return (typeof limit === 'number' && limit > 0) ? list.slice(0, limit) : list;
      },
      stats: function () {
        var s = checkinSummary();
        return {
          month: s.today.slice(0, 7),
          today: s.today,
          checkedToday: s.checkedToday,
          streak: s.streak,
          best: s.best,
          total: s.total,
          monthCount: s.monthCount
        };
      },
      // 单独验证某条日期字符串能被识别成什么，便于排查导入数据
      parseDate: function (raw) { return parseEntryDate(raw); }
    };
  }

  /* ------------------------------------------------------------------ *
   * 日期解析（导入、编辑、签到共用）
   *   识别格式：YYYY-MM-DD / YYYY/M/D / YYYY.M.D / YYYY年M月D日 / 上述写法带时间
   *             / 8 位数字 YYYYMMDD / 10 位(秒) 与 13 位(毫秒) 时间戳
   *             / 只有月日（M月D日、M-D、M/D）→ 按"最近一次"归年
   * ------------------------------------------------------------------ */

  function buildDate(y, mo, da) {
    var Y = Number(y), M = Number(mo), D = Number(da);
    if (!(Y >= 1900 && Y <= 2200)) return { ok: false, reason: 'unparsable' };
    if (!(M >= 1 && M <= 12) || !(D >= 1 && D <= 31)) return { ok: false, reason: 'invalid' };
    var isoStr = Y + '-' + pad2(M) + '-' + pad2(D);
    if (!isISODate(isoStr)) return { ok: false, reason: 'invalid' };   // 挡 2 月 31 日这类
    return { ok: true, date: isoStr };
  }

  function fromTimestamp(ms) {
    var d = new Date(ms);
    if (!d || isNaN(d.getTime())) return { ok: false, reason: 'unparsable' };
    return buildDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }

  function parseEntryDate(raw) {
    if (raw === null || raw === undefined) return { ok: false, reason: 'missing' };
    if (typeof raw === 'number') {
      if (!isFinite(raw)) return { ok: false, reason: 'unparsable' };
      if (Number.isInteger(raw) && raw >= 10000000 && raw <= 99999999) {
        var digits = String(raw);
        return buildDate(digits.slice(0, 4), digits.slice(4, 6), digits.slice(6, 8));
      }
      return fromTimestamp(Math.abs(raw) > 1e11 ? raw : raw * 1000);   // 10 位当秒，13 位当毫秒
    }

    var s = String(raw).trim();
    if (!s) return { ok: false, reason: 'missing' };

    // 纯数字：8 位按 YYYYMMDD，10 / 13 位按时间戳
    if (/^\d{8}$/.test(s)) return buildDate(s.slice(0, 4), s.slice(4, 6), s.slice(6, 8));
    if (/^\d{13}$/.test(s)) return fromTimestamp(Number(s));
    if (/^\d{10}$/.test(s)) return fromTimestamp(Number(s) * 1000);

    // 带年份：2026-10-20 / 2026/10/20 / 2026.10.20 / 2026年10月20日，后面跟时间也认
    var m = s.match(/^(\d{4})\s*[-\/.年]\s*(\d{1,2})\s*[-\/.月]\s*(\d{1,2})\s*日?/);
    if (m) return buildDate(m[1], m[2], m[3]);

    // 只有月日：10月20日 / 10-20 / 10/20 —— 取"最近一次"，晚于今天就退一年
    var m2 = s.match(/^(\d{1,2})\s*[-\/.月]\s*(\d{1,2})\s*日?$/);
    if (m2) {
      var thisYear = todayISO().slice(0, 4);
      var guess = buildDate(thisYear, m2[1], m2[2]);
      if (!guess.ok) return guess;
      if (guess.date > todayISO()) return buildDate(String(Number(thisYear) - 1), m2[1], m2[2]);
      return guess;
    }

    return { ok: false, reason: 'unparsable' };
  }

  /* ------------------------------------------------------------------ *
   * 记一笔
   * ------------------------------------------------------------------ */

  function setEntryTip(msg, type) {
    if (!el.entryTip) return;
    el.entryTip.textContent = msg || '';
    el.entryTip.className = 'entry-tip' + (type ? ' ' + type : '');
  }

  // 中文输入法容易打出全角数字与符号，先统一成半角
  function normalizeAmountText(raw) {
    return String(raw == null ? '' : raw)
      .replace(/[０-９]/g, function (ch) {
        return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
      })
      .replace(/＋/g, '+')
      .replace(/[－−]/g, '-')
      .replace(/[．。]/g, '.');
  }

  // 金额允许用加减号连成算式（如 12+8-3）。这里只做语法解析，
  // 用"分"累加，避免 0.1+0.2 这类浮点误差；范围是否有效由调用方判断。
  function calcAmount(raw) {
    var s = normalizeAmountText(raw).trim();
    if (!s) return { ok: false, reason: 'empty' };
    if (!/^\d+(?:\.\d{0,2})?(?:[+-]\d+(?:\.\d{0,2})?)*$/.test(s)) {
      return { ok: false, reason: 'syntax' };
    }

    var tokens = s.split(/([+-])/);
    var cents = 0;
    var sign = 1;
    for (var i = 0; i < tokens.length; i++) {
      if (i % 2 === 1) {
        sign = tokens[i] === '-' ? -1 : 1;
      } else {
        cents += sign * Math.round(Number(tokens[i]) * 100);
      }
    }
    return { ok: true, value: cents / 100, hasOp: tokens.length > 1 };
  }

  // 只允许数字、加减号和每个数一个小数点；每个数最多两位小数、七位整数
  function sanitizeAmount(raw) {
    var s = normalizeAmountText(raw).replace(/[^\d.+-]/g, '');
    var out = '';
    var num = '';
    var hasDot = false;
    var decimals = 0;
    var intDigits = 0;

    function flush() {
      if (num === '.') num = '0.';
      out += num;
      num = '';
      hasDot = false;
      decimals = 0;
      intDigits = 0;
    }

    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '+' || ch === '-') {
        if (!num) {
          // 开头符号丢弃；连续符号时以后一个为准
          if (out) out = out.slice(0, -1) + ch;
          continue;
        }
        flush();
        out += ch;
        continue;
      }
      if (ch === '.') {
        if (hasDot) continue;
        hasDot = true;
        num += ch;
        continue;
      }
      if (hasDot) {
        if (decimals >= 2) continue;
        decimals++;
      } else {
        if (intDigits >= 7) continue;
        intDigits++;
      }
      num += ch;
    }
    flush();
    if (out.length > 40) out = out.slice(0, 40);
    return out;
  }

  // 算式有结果时在金额右侧给一个即时预览；普通数字不显示，保持界面安静
  function updateAmountPreview() {
    if (!el.amountEq) return;
    var r = calcAmount(el.entryAmount ? el.entryAmount.value : '');
    if (!r.ok || !r.hasOp) {
      el.amountEq.hidden = true;
      el.amountEq.textContent = '';
      el.amountEq.classList.remove('is-bad');
      return;
    }
    el.amountEq.textContent = '= ' + money(r.value);
    el.amountEq.classList.toggle('is-bad', !(r.value > 0 && r.value <= 1000000));
    el.amountEq.hidden = false;
  }

  async function saveEntry() {
    var check = calcAmount(el.entryAmount ? el.entryAmount.value : '');
    if (!check.ok) {
      setEntryTip(check.reason === 'empty'
        ? '请输入金额，或输入如 12+8-3 的算式'
        : '算式不完整：加减号两侧都要有数字', 'bad');
      if (el.entryAmount) { el.entryAmount.focus(); el.entryAmount.select(); }
      return;
    }
    if (!(check.value > 0 && check.value <= 1000000)) {
      setEntryTip('算式结果需要大于 0 且不超过 ¥1,000,000', 'bad');
      if (el.entryAmount) { el.entryAmount.focus(); el.entryAmount.select(); }
      return;
    }
    var amount = Math.round(check.value * 100) / 100;
    if (!state.entryCat) {
      setEntryTip('请选择一个分类', 'bad');
      if (el.catPicker) {
        var first = el.catPicker.querySelector('.cat-pick');
        if (first) first.focus();
      }
      return;
    }

    var dateVal = (el.entryDate && el.entryDate.value) || toISO(new Date());
    var note = (el.entryNote && el.entryNote.value || '').trim();
    var submittedAmountText = el.entryAmount ? el.entryAmount.value : '';
    var submittedNoteText = el.entryNote ? el.entryNote.value : '';
    var entryIso = checkinDateOf(dateVal);
    var wasChecked = !!(entryIso && checkinSet()[entryIso]);   // 这一笔的日期之前有没有账

    var newId = uid();
    state.entries.push({
      id: newId,
      amount: amount,
      merchant: '',                       // 兼容字段，手动记账不再使用
      date: dateVal,
      time: dateVal === toISO(new Date()) ? nowTime() : '',
      category: state.entryCat,
      note: note,
      source: 'manual',
      createdAt: Date.now()
    });
    lastAddedId = newId;
    setTimeout(function () { if (lastAddedId === newId) lastAddedId = ''; }, 1200);

    if (!await save()) {
      state.entries = state.entries.filter(function (entry) { return entry.id !== newId; });
      renderAll();
      return;
    }

    renderAll();
    setEntryTip('');

    // 重置：金额与备注清空，分类和日期保留（连续记同类账更快）
    // 保存期间用户已经输入下一笔时不覆盖新输入。
    if (el.entryAmount && el.entryAmount.value === submittedAmountText) el.entryAmount.value = '';
    updateAmountPreview();
    if (el.entryNote && el.entryNote.value === submittedNoteText) el.entryNote.value = '';
    if (el.entryAmount) el.entryAmount.focus();

    toast('已记 ' + money(amount) + ' · ' + (CAT_MAP[state.entryCat] || CAT_MAP.other).name);
    if (entryIso && !wasChecked && checkinSet()[entryIso]) {
      var dateText = entryIso === todayISO()
        ? '今天'
        : Number(entryIso.slice(5, 7)) + '月' + Number(entryIso.slice(8, 10)) + '日';
      toast('已自动签到 ' + dateText + ' · 连续 ' + checkinSummary().streak + ' 天');
      flashCheckin();
    }
  }

  /* ------------------------------------------------------------------ *
   * 编辑弹窗
   * ------------------------------------------------------------------ */

  function catOptions(selected) {
    return CATS.map(function (c) {
      return '<option value="' + c.id + '"' + (c.id === selected ? ' selected' : '') + '>' + c.name + '</option>';
    }).join('');
  }

  function openEditor(id) {
    var entry = state.entries.filter(function (e) { return e.id === id; })[0];
    if (!entry) return;
    if (!Object.prototype.hasOwnProperty.call(CAT_MAP, entry.category)) entry.category = 'other';
    state.editingId = id;
    editorBaseId = id;
    editorRemoteChanged = false;
    editorSaveToken++;
    editorFocusBefore = document.activeElement;
    editorFocusRowId = id;

    el.mCategory.innerHTML = catOptions(entry.category);
    syncCategoryDisplay();
    el.mAmount.value = entry.amount;
    el.mNote.value = entry.note || '';
    el.mDate.value = entry.date ? entryDate(entry) : toISO(new Date());
    el.mTime.value = entry.time || '';

    el.modal.hidden = false;
    el.mAmount.focus();
    el.mAmount.select();
  }

  function closeEditor() {
    closeCategoryPop(false);
    closeTimePop(false);
    el.modal.hidden = true;
    state.editingId = null;
    editorBaseId = '';
    editorRemoteChanged = false;
    editorSaveToken++;
    var focusId = editorFocusRowId;
    var focusBefore = editorFocusBefore;
    editorFocusRowId = '';
    editorFocusBefore = null;
    setTimeout(function () {
      var target = null;
      if (focusId && el.recordList) {
        var rows = el.recordList.querySelectorAll('.row');
        for (var i = 0; i < rows.length; i++) {
          if (rows[i].getAttribute('data-id') === focusId) { target = rows[i]; break; }
        }
      }
      if (!target && focusBefore && typeof document.contains === 'function' &&
          document.contains(focusBefore)) target = focusBefore;
      if (target) target.focus({ preventScroll: true });
    }, 0);
  }

  async function saveEditor() {
    var id = state.editingId;
    var entry = state.entries.filter(function (e) { return e.id === id; })[0];
    if (!entry) { closeEditor(); return; }

    var check = calcAmount(el.mAmount.value);
    if (!check.ok) {
      toast(check.reason === 'empty'
        ? '请输入金额，或输入如 12+8-3 的算式'
        : '算式不完整：加减号两侧都要有数字', 'warn');
      el.mAmount.focus();
      el.mAmount.select();
      return;
    }
    if (!(check.value > 0 && check.value <= 1000000)) {
      toast('金额需要大于 0 且不超过 ¥1,000,000', 'warn');
      el.mAmount.focus();
      el.mAmount.select();
      return;
    }
    if (!el.mDate.value) {
      toast('请选择日期', 'warn');
      el.mDate.focus();
      return;
    }

    var snapshot = JSON.parse(JSON.stringify(entry));
    var saveToken = ++editorSaveToken;

    entry.amount = Math.round(check.value * 100) / 100;
    entry.note = (el.mNote.value || '').trim();
    entry.date = el.mDate.value;
    entry.time = el.mTime.value || '';
    entry.category = el.mCategory.value || 'other';
    entry.edited = true;

    if (!await save()) {
      // 存储失败不关闭弹窗：内存记录回滚，输入内容保留，方便清理空间后重试。
      state.entries = state.entries.map(function (item) {
        return item.id === id ? snapshot : item;
      });
      return;
    }
    if (saveToken !== editorSaveToken || state.editingId !== id) return;
    var exists = state.entries.some(function (item) { return item.id === id; });
    if (!exists) {
      closeEditor();
      renderAll();
      toast('这条记录已在另一台设备删除，编辑没有让它恢复', 'warn');
      return;
    }
    var remoteChanged = editorRemoteChanged;
    closeEditor();
    renderAll();
    if (remoteChanged) {
      toast('这条记录同时被另一台设备改过，这次保存已按最后修改生效', 'warn');
      return;
    }
    toast('已保存修改');
  }

  async function deleteEntry(idArg) {
    var id = typeof idArg === 'string' ? idArg : state.editingId;
    if (!id) return;
    var entry = state.entries.filter(function (e) { return e.id === id; })[0];
    if (!entry) { closeEditor(); return; }
    var title = entry.merchant || entry.note || (CAT_MAP[entry.category] || CAT_MAP.other).name;
    var okDelete = await askConfirm({
      title: '删除这条记录？',
      message: entry.date + ' ' + title + ' ' + money(entry.amount),
      okText: '删除',
      danger: true
    });
    if (!okDelete) return;

    var snapshot = JSON.parse(JSON.stringify(entry));
    var index = state.entries.indexOf(entry);
    state.entries = state.entries.filter(function (e) { return e.id !== id; });
    if (!await save()) {
      if (!state.entries.some(function (e) { return e.id === snapshot.id; })) {
        state.entries.splice(Math.max(0, Math.min(index, state.entries.length)), 0, snapshot);
      }
      renderAll();
      return;
    }
    closeEditor();
    renderAll();
    toast('已删除 ' + money(snapshot.amount), '', {
      label: '撤销',
      onClick: async function () {
        // 撤销前再查一次 id，避免等待期间又导入/新建了同 id 的记录
        var exists = state.entries.some(function (e) { return e.id === snapshot.id; });
        if (exists) {
          toast('这条记录已经存在，无法撤销', 'warn');
          return;
        }
        state.entries.push(snapshot);
        if (!await save()) {
          state.entries.pop();
          return;
        }
        renderAll();
        toast('已撤销删除');
      }
    });
  }

  /* ------------------------------------------------------------------ *
   * 导入 / 导出
   * ------------------------------------------------------------------ */

  function downloadViaAnchor(text, filename, type) {
    var blob = new Blob([text], { type: type || 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function nativePlugins() {
    var cap = window.Capacitor;
    if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) return null;
    return cap.Plugins || null;
  }

  // 手机应用的 WebView 不支持 <a download>：写到缓存目录后拉起系统分享面板。
  function saveTextFile(text, filename, type) {
    var plugins = nativePlugins();
    if (plugins && plugins.Filesystem && plugins.Share) {
      plugins.Filesystem.writeFile({
        path: filename,
        data: text,
        directory: 'CACHE',
        encoding: 'utf8'
      }).then(function (result) {
        return plugins.Share.share({
          title: filename,
          dialogTitle: '保存或发送备份',
          url: result.uri
        });
      }).catch(function (error) {
        var message = String(error && error.message ? error.message : error || '');
        if (message.indexOf('cancel') >= 0) return;
        downloadViaAnchor(text, filename, type);
        toast('系统分享不可用，已改为浏览器下载', 'warn');
      });
      return;
    }
    downloadViaAnchor(text, filename, type);
  }

  function exportData() {
    if (bookLocked) {
      exportRecovery();
      return;
    }
    var payload = {
      app: '小账本',
      version: 4,
      exportedAt: new Date().toISOString(),
      entries: state.entries,
      checkins: checkinDates(),
      plans: state.plans
    };
    saveTextFile(JSON.stringify(payload, null, 2), '小账本-' + toISO(new Date()) + '.json', 'application/json');
    toast('已导出 ' + state.entries.length + ' 条记录、' + state.plans.length + ' 项计划');
  }

  function downloadText(text, filename, type) {
    saveTextFile(text, filename, type);
  }

  function exportRecovery() {
    if (!recoveryRaw) {
      toast('没有可导出的原始异常数据', 'warn');
      return;
    }
    downloadText(recoveryRaw, '小账本-原始异常数据-' + toISO(new Date()) + '.json.txt', 'text/plain');
    toast('已导出原始异常数据；请不要直接导入此文件', 'warn');
  }

  function importData(file) {
    if (bookLocked) {
      toast('账本处于保护锁定状态，请先导出原始数据，暂不能导入', 'bad');
      return;
    }
    if (!file || file.size > MAX_IMPORT_BYTES) {
      toast('备份文件不能超过 5 MB', 'bad');
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var text = String(reader.result).replace(/^\uFEFF/, '');
        if (text.length > MAX_IMPORT_BYTES) throw new Error('备份内容超过 5 MB 限制');
        var data = JSON.parse(text);
        if (!data || typeof data !== 'object') throw new Error('文件格式不正确');
        var incoming = [];
        var incomingPlans = [];
        if (Array.isArray(data)) {
          incoming = data;
        } else {
          if (data.entries !== undefined && !Array.isArray(data.entries)) {
            throw new Error('entries 字段格式不正确');
          }
          if (data.plans !== undefined && !Array.isArray(data.plans)) {
            throw new Error('plans 字段格式不正确');
          }
          incoming = Array.isArray(data.entries) ? data.entries : [];
          incomingPlans = Array.isArray(data.plans) ? data.plans : [];
          if (!Array.isArray(data.entries) && !Array.isArray(data.plans)) {
            throw new Error('文件里没有 entries 或 plans 数组');
          }
        }
        if (incoming.length > MAX_IMPORT_ENTRIES) throw new Error('单次最多导入 50,000 条记录');
        if (incomingPlans.length > MAX_IMPORT_ENTRIES) throw new Error('单次最多导入 50,000 项计划');
        pendingImport = prepareImport(data, incoming, incomingPlans);
        renderImportPreview(pendingImport);
      } catch (err) {
        pendingImport = null;
        toast('导入失败：' + err.message, 'bad');
      }
    };
    reader.onerror = function () { toast('无法读取所选备份文件', 'bad'); };
    reader.readAsText(file);
  }

  function prepareImport(data, incoming, incomingPlans) {
    var today = todayISO();
    var exist = Object.create(null);
    var existPlans = Object.create(null);
    state.entries.forEach(function (e) {
      if (e && e.id !== undefined && e.id !== null) exist[String(e.id)] = true;
    });
    state.plans.forEach(function (plan) {
      if (plan && plan.id !== undefined && plan.id !== null) existPlans[String(plan.id)] = true;
    });
    var report = {
      added: 0,
      duplicate: 0,
      invalid: 0,
      repaired: 0,
      addedCheckins: 0,
      plansAdded: 0,
      plansDuplicate: 0,
      plansInvalid: 0
    };
    var entries = [];

    (Array.isArray(incoming) ? incoming : []).forEach(function (e) {
      if (!e || typeof e !== 'object' || Array.isArray(e)) {
        report.invalid++;
        return;
      }
      var id = e.id === undefined || e.id === null ? '' : String(e.id).trim();
      if (!id || id.length > 200) {
        report.invalid++;
        return;
      }
      if (exist[id]) {
        report.duplicate++;
        return;
      }
      if (e.category !== undefined && e.category !== null && typeof e.category !== 'string') {
        report.invalid++;
        return;
      }
      var amt = Math.round(Number(e.amount) * 100) / 100;
      if (!isFinite(amt) || amt <= 0 || amt > 1000000) {
        report.invalid++;
        return;
      }

      // 日期统一转成 YYYY-MM-DD；缺日期按今天导入，无法识别的日期直接拒绝。
      var parsed = parseEntryDate(e.date);
      var date = '';
      if (parsed.ok) {
        date = parsed.date;
        if (String(e.date == null ? '' : e.date).trim() !== date) report.repaired++;
      } else if (parsed.reason === 'missing') {
        date = today;
        report.repaired++;
      } else {
        report.invalid++;
        return;
      }

      var time = String(e.time == null ? '' : e.time).trim();
      if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) time = '';
      var created = Number(e.createdAt);
      if (!isFinite(created) || created <= 0) created = Date.now();

      entries.push({
        id: id,
        amount: amt,
        merchant: String(e.merchant == null ? '' : e.merchant).trim().slice(0, 200),
        date: date,
        time: time,
        category: (typeof e.category === 'string' &&
          Object.prototype.hasOwnProperty.call(CAT_MAP, e.category)) ? e.category : 'other',
        note: String(e.note == null ? '' : e.note).trim().slice(0, 200),
        source: 'manual',
        edited: !!e.edited,
        createdAt: created,
        thumb: (e.thumb !== undefined && e.thumb !== null && String(e.thumb))
          ? String(e.thumb).slice(0, MAX_THUMB_CHARS)
          : undefined
      });
      exist[id] = true;
      report.added++;
    });

    // 签到按账目日期派生：只统计这批新记录会新增的签到日
    var checked = checkinSet();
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
      if (existPlans[planId]) {
        report.plansDuplicate++;
        return;
      }
      var plan = normalizePlan(raw);
      if (!plan) {
        report.plansInvalid++;
        return;
      }
      plans.push(plan);
      existPlans[planId] = true;
      report.plansAdded++;
    });

    return {
      raw: lastSavedRaw,
      entries: entries,
      plans: plans,
      report: report
    };
  }

  function renderImportPreview(plan) {
    var r = plan.report;
    var active = document.activeElement;
    importFocusBefore = active && active !== document.body ? active : $('#btnImport');
    el.importModalTitle.textContent = '导入备份 · 确认合并';
    el.importModalBody.innerHTML =
      '<p class="import-note">这里只是预览，尚未修改账本。确认后会追加新记录与计划，签到按账目日期自动更新，不会清空现有内容。</p>' +
      '<div class="ck-sum">' +
        '<div class="is-ok"><b>' + r.added + '</b><span>新增记录</span></div>' +
        '<div class="is-skip"><b>' + r.duplicate + '</b><span>重复跳过</span></div>' +
        '<div class="is-skip"><b>' + r.repaired + '</b><span>日期修正</span></div>' +
        '<div class="is-fail"><b>' + r.invalid + '</b><span>异常跳过</span></div>' +
      '</div>' +
      '<div class="ck-sum ck-sum-plans">' +
        '<div class="is-ok"><b>' + r.plansAdded + '</b><span>新增计划</span></div>' +
        '<div class="is-skip"><b>' + r.plansDuplicate + '</b><span>重复计划</span></div>' +
        '<div class="is-fail"><b>' + r.plansInvalid + '</b><span>异常计划</span></div>' +
      '</div>' +
      '<p class="import-note">将新增 ' + r.addedCheckins + ' 天签到；记录金额须大于 0 且不超过 ¥1,000,000。' +
      (r.invalid || r.plansInvalid ? '<br>异常内容会被跳过，其余有效内容仍可确认导入。' : '') + '</p>';
    el.importRun.disabled = !r.added && !r.plansAdded;
    el.importRun.textContent = el.importRun.disabled ? '没有可合并内容' : '确认合并';
    el.importModal.hidden = false;
    if (!el.importRun.disabled) el.importRun.focus();
    else $('[data-import-close]', el.importModal).focus();
  }

  function closeImport() {
    el.importModal.hidden = true;
    pendingImport = null;
    var target = importFocusBefore;
    importFocusBefore = null;
    if (target && typeof document.contains === 'function' && document.contains(target)) {
      setTimeout(function () {
        if (document.contains(target)) target.focus({ preventScroll: true });
      }, 0);
    }
  }

  async function runImport() {
    var plan = pendingImport;
    if (!plan) return;
    if (plan.raw !== lastSavedRaw) {
      warnStorageConflict();
      closeImport();
      return;
    }

    var beforeEntries = state.entries;
    var beforePlans = state.plans;
    var r = plan.report;
    state.entries = state.entries.concat(plan.entries);
    state.plans = state.plans.concat(plan.plans);
    if (!await save()) {
      state.entries = beforeEntries;
      state.plans = beforePlans;
      renderAll();
      return;
    }
    closeImport();
    renderAll();

    var addedText = [];
    if (r.added) addedText.push(r.added + ' 条记录');
    if (r.plansAdded) addedText.push(r.plansAdded + ' 项计划');
    var msg = addedText.length ? '已导入 ' + addedText.join('、') : '没有新增记录或计划';
    var extra = [];
    if (r.duplicate) extra.push('跳过 ' + r.duplicate + ' 条重复');
    if (r.invalid) extra.push('跳过 ' + r.invalid + ' 条异常');
    if (r.plansDuplicate) extra.push('跳过 ' + r.plansDuplicate + ' 项重复计划');
    if (r.plansInvalid) extra.push('跳过 ' + r.plansInvalid + ' 项异常计划');
    if (r.repaired) extra.push('修正 ' + r.repaired + ' 条日期');
    if (r.addedCheckins) extra.push('新增 ' + r.addedCheckins + ' 天签到');
    toast(msg + (extra.length ? ' · ' + extra.join(' · ') : ''), (r.invalid || r.plansInvalid) ? 'warn' : '');
  }

  /* ------------------------------------------------------------------ *
   * 事件绑定
   * ------------------------------------------------------------------ */

  function bindEvents() {
    // ---- 记一笔：金额输入 ----
    el.entryAmount.addEventListener('input', function () {
      var clean = sanitizeAmount(el.entryAmount.value);
      if (clean !== el.entryAmount.value) el.entryAmount.value = clean;
      setEntryTip('');
      updateAmountPreview();
    });
    el.entryAmount.addEventListener('blur', function () {
      var raw = el.entryAmount.value;
      var r = calcAmount(raw);
      if (r.ok) {
        if (r.value > 0 && r.value <= 1000000) {
          el.entryAmount.value = r.value.toFixed(2);
          setEntryTip('');
        } else {
          setEntryTip('算式结果需要大于 0 且不超过 ¥1,000,000', 'bad');
        }
      } else if (raw && r.reason === 'syntax' && /[+-]/.test(raw)) {
        setEntryTip('算式不完整：加减号两侧都要有数字', 'bad');
      }
      updateAmountPreview();
    });
    el.entryDate.addEventListener('change', function () {
      entryDatePinned = !!el.entryDate.value && el.entryDate.value !== todayISO();
    });
    el.mAmount.addEventListener('input', function () {
      var clean = sanitizeAmount(el.mAmount.value);
      if (clean !== el.mAmount.value) el.mAmount.value = clean;
    });
    el.mAmount.addEventListener('blur', function () {
      var r = calcAmount(el.mAmount.value);
      if (r.ok && r.value > 0 && r.value <= 1000000) {
        el.mAmount.value = r.value.toFixed(2);
      }
    });

    // ---- 记一笔：分类选择 ----
    el.catPicker.addEventListener('click', function (e) {
      var btn = e.target.closest('.cat-pick');
      if (!btn) return;
      selectEntryCat(btn.dataset.cat, false);
      setEntryTip('');
    });

    el.catPicker.addEventListener('keydown', function (e) {
      var ids = CATS.map(function (cat) { return cat.id; });
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].indexOf(e.key) < 0) return;
      var current = document.activeElement && document.activeElement.getAttribute('data-cat');
      var index = ids.indexOf(current);
      if (index < 0) index = 0;
      var next = index;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (index + ids.length - 1) % ids.length;
      else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (index + 1) % ids.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = ids.length - 1;
      e.preventDefault();
      selectEntryCat(ids[next], true);
    });

    // ---- 记一笔：提交（回车同样触发）----
    el.entryForm.addEventListener('submit', function (e) {
      e.preventDefault();
      saveEntry();
    });

    // ---- 筛选：时间 ----
    $$('.chip[data-range]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.filter.range = btn.getAttribute('data-range');
        if (state.filter.range === 'custom') {
          state.filter.from = el.dateFrom.value;
          state.filter.to = el.dateTo.value;
          normalizeCustomRange();
        }
        syncRangeUI();
        renderFiltered();
        renderHero();
      });
    });

    // ---- 筛选：按月份前后翻 ----
    if (el.monthPrev) {
      el.monthPrev.addEventListener('click', function () { setMonth(shiftMonth(selectedMonth(), -1)); });
    }
    if (el.monthNext) {
      el.monthNext.addEventListener('click', function () {
        var next = shiftMonth(selectedMonth(), 1);
        if (next > thisMonth()) return;
        setMonth(next);
      });
    }
    if (el.monthNow) {
      el.monthNow.addEventListener('click', function () { setMonth(thisMonth()); });
    }
    [el.dateFrom, el.dateTo].forEach(function (input) {
      input.addEventListener('change', function () {
        state.filter.from = el.dateFrom.value;
        state.filter.to = el.dateTo.value;
        normalizeCustomRange();
        renderFiltered();
      });
    });

    // ---- 筛选：类别 ----
    el.catRow.addEventListener('click', function (e) {
      var btn = e.target.closest('.cat-chip');
      if (!btn) return;
      var cat = btn.dataset.cat;
      if (cat === '__all') {
        state.filter.cats = [];
      } else {
        var i = state.filter.cats.indexOf(cat);
        if (i >= 0) state.filter.cats.splice(i, 1);
        else state.filter.cats.push(cat);
      }
      renderFilterCats();
      renderFiltered();
    });

    // ---- 搜索 ----
    el.searchInput.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || !el.searchInput.value) return;
      e.stopPropagation();
      el.searchInput.value = '';
      state.filter.q = '';
      renderFiltered();
    });
    el.searchInput.addEventListener('input', debounce(function () {
      state.filter.q = el.searchInput.value;
      renderFiltered();
    }, 180));

    // ---- 明细列表：滚到边界后把同一段滚轮手势交给整页 ----
    el.recordList.addEventListener('wheel', function (e) {
      if (!e.deltaY) return;
      var unit = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? window.innerHeight : 1);
      var delta = e.deltaY * unit;
      var max = Math.max(0, el.recordList.scrollHeight - el.recordList.clientHeight);
      var next = el.recordList.scrollTop + delta;
      if (next < 0) {
        e.preventDefault();
        el.recordList.scrollTop = 0;
        window.scrollBy(0, next);
      } else if (next > max) {
        e.preventDefault();
        el.recordList.scrollTop = max;
        window.scrollBy(0, next - max);
      }
    }, { passive: false });

    // ---- 明细点击编辑 ----
    el.recordList.addEventListener('click', function (e) {
      var loadMore = e.target.closest('[data-load-more]');
      if (loadMore) {
        recordsRenderRows += RECORD_RENDER_ROWS;
        renderList(null, true);
        return;
      }
      var quick = e.target.closest('[data-quick]');
      if (quick) {
        var q = quick.getAttribute('data-quick').split('|');
        el.entryAmount.value = q[0];
        updateAmountPreview();
        el.entryNote.value = q[2] || '';
        selectEntryCat(q[1], false);
        setEntryTip('已填好，点「保存」入账');
        el.entryAmount.focus();
        el.entryAmount.select();
        return;
      }
      var row = e.target.closest('.row');
      if (row) {
        if (e.target.closest('[data-row-del]')) { deleteEntry(row.dataset.id); return; }
        openEditor(row.dataset.id);
      }
    });
    if (el.listMore) {
      el.listMore.addEventListener('click', function (e) {
        var toggle = e.target.closest('[data-toggle-list]');
        if (!toggle) return;
        recordsExpanded = !recordsExpanded;
        recordsRenderRows = RECORD_RENDER_ROWS;
        renderList();
        var next = el.listMore.querySelector('[data-toggle-list]');
        if (next) next.focus({ preventScroll: true });
      });
    }
    el.recordList.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('button, a, input, select, textarea')) return;
      var row = e.target.closest('.row');
      if (row) {
        e.preventDefault();
        openEditor(row.dataset.id);
      }
    });

    // ---- 弹窗 ----
    $$('[data-close]', el.modal).forEach(function (b) {
      b.addEventListener('click', closeEditor);
    });
    el.modal.addEventListener('click', function (e) {
      if (e.target === el.modal) closeEditor();
    });
    el.btnActionConfirmCancel.addEventListener('click', function () { closeActionConfirm(false); });
    el.btnActionConfirmOk.addEventListener('click', function () { closeActionConfirm(true); });
    el.actionConfirmModal.addEventListener('click', function (e) {
      if (e.target === el.actionConfirmModal) closeActionConfirm(false);
    });
    document.addEventListener('keydown', function (e) {
      if (!el.actionConfirmModal.hidden) {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeActionConfirm(false);
          return;
        }
        if (e.key === 'Tab') {
          var confirmButtons = [el.btnActionConfirmCancel, el.btnActionConfirmOk];
          var confirmIndex = confirmButtons.indexOf(document.activeElement);
          e.preventDefault();
          if (e.shiftKey) confirmIndex = confirmIndex <= 0 ? confirmButtons.length - 1 : confirmIndex - 1;
          else confirmIndex = confirmIndex >= confirmButtons.length - 1 ? 0 : confirmIndex + 1;
          confirmButtons[confirmIndex].focus();
          return;
        }
      }
      if (e.key === 'Tab') {
        var activeModal = null;
        if (el.modal && !el.modal.hidden) activeModal = el.modal;
        else if (el.importModal && !el.importModal.hidden) activeModal = el.importModal;
        else if (el.updateModal && !el.updateModal.hidden) activeModal = el.updateModal;
        else if (el.shareModal && !el.shareModal.hidden) activeModal = el.shareModal;
        else if (el.closeConfirmModal && !el.closeConfirmModal.hidden) activeModal = el.closeConfirmModal;
        if (activeModal) {
          trapFocusWithin(activeModal, e);
          return;
        }
      }
      // 「/」快速跳到搜索框（不在输入框里、也没开弹窗时）
      if (e.key === '/' && el.modal.hidden && el.importModal.hidden &&
          el.updateModal.hidden && el.shareModal.hidden && el.closeConfirmModal.hidden &&
          el.actionConfirmModal.hidden &&
          (!el.settingsPop || el.settingsPop.hidden) &&
          !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) {
        e.preventDefault();
        el.searchInput.focus();
        return;
      }
      if (e.key === 'Escape' && !el.modal.hidden) closeEditor();
      if (e.key === 'Escape' && !el.importModal.hidden) closeImport();
      if (e.key === 'Escape' && !el.updateModal.hidden) closeUpdateModal();
      if (e.key === 'Escape' && !el.shareModal.hidden) closeShareModal(true);
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !el.modal.hidden) saveEditor();
    });
    el.mSave.addEventListener('click', saveEditor);
    el.mDelete.addEventListener('click', function () { deleteEntry(); });

    // ---- 数据 ----
    $('#btnExport').addEventListener('click', exportData);
    $('#btnImport').addEventListener('click', function () {
      $('#importInput').click();
    });
    $('#importInput').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (f) importData(f);
      e.target.value = '';
    });
    el.importRun.addEventListener('click', runImport);
    $$('[data-import-close]', el.importModal).forEach(function (b) {
      b.addEventListener('click', closeImport);
    });
    el.importModal.addEventListener('click', function (e) {
      if (e.target === el.importModal) closeImport();
    });
    $('#btnClear').addEventListener('click', async function () {
      if (!state.entries.length && !state.plans.length) {
        toast('数据已经是空的了');
        return;
      }
      var ok = await askConfirm({
        title: '清空全部数据？',
        message: '将清空 ' + state.entries.length + ' 条记录和 ' + state.plans.length + ' 项计划。\n此操作不可恢复，建议先导出备份。',
        okText: '清空全部',
        danger: true
      });
      if (!ok) return;
      if (storageMode !== 'local') {
        var cleared = await clearSharedBook();
        if (cleared) {
          renderAll();
          toast('已清空账目、签到与计划');
        }
        return;
      }
      var beforeEntries = state.entries;
      var beforePlans = state.plans;
      state.entries = [];
      state.plans = [];
      if (!await save()) {
        state.entries = beforeEntries;
        state.plans = beforePlans;
        renderAll();
        return;
      }
      renderAll();
      toast('已清空账目、签到与计划');
    });

    // ---- 页面导航 ----
    [el.navLedger, el.navPlans].forEach(function (button) {
      if (!button) return;
      button.addEventListener('click', function () {
        setView(button.getAttribute('data-view'));
      });
    });

    // ---- 日常计划 ----
    if (el.planForm) {
      el.planForm.addEventListener('submit', function (e) {
        e.preventDefault();
        addPlan(el.planInput ? el.planInput.value : '');
      });
    }
    if (el.planInput) {
      el.planInput.addEventListener('input', function () { setPlanTip(''); });
    }
    [el.pendingPlanList, el.donePlanList].forEach(function (list) {
      if (!list) return;
      list.addEventListener('change', function (e) {
        var checkbox = e.target.closest('[data-plan-toggle]');
        var row = checkbox && checkbox.closest('[data-plan-id]');
        if (!checkbox || !row) return;
        var id = row.getAttribute('data-plan-id');
        setPlanDone(id, checkbox.checked);
        focusPlanCheckbox(id);
      });
      list.addEventListener('click', async function (e) {
        var deleteButton = e.target.closest('[data-plan-delete]');
        if (deleteButton) {
          var deleteRow = deleteButton.closest('[data-plan-id]');
          if (!deleteRow) return;
          var deleteId = deleteRow.getAttribute('data-plan-id');
          var deletePlan = planById(deleteId);
          if (!deletePlan) return;
          var preview = deletePlan.text.length > 60 ? deletePlan.text.slice(0, 60) + '…' : deletePlan.text;
          var deletePlanOk = await askConfirm({
            title: '删除这项计划？',
            message: preview + '\n进度记录会一起删除，此操作不可恢复。',
            okText: '删除',
            danger: true
          });
          if (!deletePlanOk) return;
          removePlan(deleteId);
          if (el.planInput) el.planInput.focus();
          return;
        }
        if (e.target.closest('[data-plan-toggle]')) return;
        var row = e.target.closest('[data-plan-id]');
        if (!row) return;
        // 拖选文字、双击选词时不要误进进度页
        if (e.detail > 1) return;
        var selection = typeof window.getSelection === 'function' ? window.getSelection() : null;
        if (selection && !selection.isCollapsed && String(selection).trim() &&
            (row.contains(selection.anchorNode) || row.contains(selection.focusNode))) {
          return;
        }
        openPlanProgress(row.getAttribute('data-plan-id'));
      });
    });

    if (el.btnPlanProgressBack) {
      el.btnPlanProgressBack.addEventListener('click', function () { closePlanProgress(true); });
    }
    if (el.planProgressChain) {
      el.planProgressChain.addEventListener('click', async function (e) {
        if (e.target.closest('[data-progress-add]')) {
          openPlanProgressForm();
          return;
        }
        var deleteButton = e.target.closest('[data-progress-delete]');
        var item = deleteButton && deleteButton.closest('[data-progress-id]');
        if (!deleteButton || !item || !activePlanProgressId) return;
        var plan = planById(activePlanProgressId);
        var progressId = item.getAttribute('data-progress-id');
        var entry = plan && plan.progress.filter(function (row) { return row.id === progressId; })[0];
        if (!entry) return;
        var preview = entry.text.length > 60 ? entry.text.slice(0, 60) + '…' : entry.text;
        var deleteProgressOk = await askConfirm({
          title: '删除这条进度？',
          message: preview + '\n此操作不可恢复。',
          okText: '删除',
          danger: true
        });
        if (!deleteProgressOk) return;
        var result = removePlanProgress(activePlanProgressId, progressId);
        settleResult(result, function (ok) {
          if (ok) focusPlanProgressAdd();
          return ok;
        });
      });
    }
    if (el.planProgressForm) {
      el.planProgressForm.addEventListener('submit', function (e) {
        e.preventDefault();
        addPlanProgress(activePlanProgressId, el.planProgressInput ? el.planProgressInput.value : '');
      });
    }
    if (el.planProgressInput) {
      el.planProgressInput.addEventListener('input', function () { setPlanProgressTip(''); });
    }
    if (el.btnCancelPlanProgress) {
      el.btnCancelPlanProgress.addEventListener('click', closePlanProgressForm);
    }
  }

  /* ------------------------------------------------------------------ *
   * 初始化
   * ------------------------------------------------------------------ */

  function installErrorReporting() {
    var shown = 0;
    window.addEventListener('error', function (e) {
      var msg = (e && e.message) || '';
      if (!msg || msg === 'Script error.') return;
      console.error('[未捕获异常]', e.error || e);
      if (shown >= 2) return;
      shown++;
      toast('页面脚本出错：' + msg, 'bad');
    });
    window.addEventListener('unhandledrejection', function (e) {
      console.error('[未处理的 Promise 异常]', e.reason);
    });
  }

  function initDefaultFilter() {
    state.filter.month = thisMonth();
    syncRangeUI();
  }

  // 页面长时间挂着跨过零点时，日期标签、月份和签到都要自动翻篇
  // （后台标签页计时器会被节流，配合可见性事件兜底）
  function watchDayRollover() {
    var seenDay = todayISO();

    function tick() {
      var now = todayISO();
      if (now === seenDay) return;
      var prev = seenDay;
      seenDay = now;
      // 日期框还停在"昨天"才跟着改，用户手动选过的日期不覆盖
      if (!entryDatePinned && el.entryDate && el.entryDate.value === prev) el.entryDate.value = now;
      // 只有正在看"月份视图"且仍停在上个月时才跟随跨月，历史月份浏览不打扰
      if (!monthPinned && state.filter.range === 'month' && state.filter.month === prev.slice(0, 7)) {
        state.filter.month = now.slice(0, 7);
      }
      renderAll();
    }

    setInterval(tick, 30000);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) tick();
    });
  }

  /* ------------------------------------------------------------------ *
   * Windows 桌面版：关闭确认、任务音效与设置
   *   - 偏好独立存储，不进入账本数据，也不参与导出/清空
   *   - 用户在确认框勾选「以后不再提示」时，记住本次选择
   *   - 设置里可随时恢复关闭确认、调整任务完成音效
   * ------------------------------------------------------------------ */

  var closeUiBound = false;
  var closePreference = { prompt: true, action: 'exit' };
  var closeFocusBefore = null;
  var soundPreference = { enabled: true, preset: 'chime', volume: 60 };
  var soundContext = null;
  var startupPreference = { supported: false, enabled: false, blocked: false };
  var startupSaving = false;

  function loadClosePreference() {
    var pref = { prompt: true, action: 'exit' };
    try {
      var raw = localStorage.getItem(CLOSE_PREF_KEY);
      if (!raw) return pref;
      var saved = JSON.parse(raw);
      if (saved && typeof saved.prompt === 'boolean') pref.prompt = saved.prompt;
      if (saved && (saved.action === 'minimize' || saved.action === 'exit')) pref.action = saved.action;
    } catch (e) {
      console.warn('关闭偏好读取失败，使用默认设置', e);
    }
    return pref;
  }

  function saveClosePreference(prompt, action) {
    closePreference = {
      prompt: !!prompt,
      action: action === 'minimize' ? 'minimize' : 'exit'
    };
    try {
      localStorage.setItem(CLOSE_PREF_KEY, JSON.stringify(closePreference));
    } catch (e) {
      console.warn('关闭偏好保存失败', e);
    }
    syncCloseSettingUI();
  }

  function syncCloseSettingUI() {
    if (el.settingClosePrompt) el.settingClosePrompt.checked = closePreference.prompt;
    if (!el.settingsCloseHint) return;
    if (closePreference.prompt) {
      el.settingsCloseHint.textContent = '当前：关闭窗口前会弹出确认。';
    } else {
      el.settingsCloseHint.textContent = closePreference.action === 'minimize'
        ? '当前：关闭窗口时直接最小化到托盘。'
        : '当前：关闭窗口时直接退出。';
    }
  }

  function normalizeStartupState(state) {
    return {
      supported: !!state && state.supported === true,
      enabled: !!state && state.enabled === true,
      blocked: !!state && state.blocked === true
    };
  }

  function syncStartupSettingUI(state, message) {
    if (state) startupPreference = normalizeStartupState(state);
    if (el.settingStartupEnabled) {
      el.settingStartupEnabled.checked = startupPreference.enabled;
      el.settingStartupEnabled.disabled = startupSaving || !startupPreference.supported;
    }
    if (!el.settingsStartupHint) return;
    if (message) {
      el.settingsStartupHint.textContent = message;
      return;
    }
    if (!startupPreference.supported) {
      el.settingsStartupHint.textContent = '当前：仅安装版支持开机自启。';
    } else if (startupPreference.blocked) {
      el.settingsStartupHint.textContent = '当前：Windows 曾禁用此启动项；打开开关会直接尝试恢复。';
    } else if (startupPreference.enabled) {
      el.settingsStartupHint.textContent = '当前：登录 Windows 后会在托盘后台启动。';
    } else {
      el.settingsStartupHint.textContent = '当前：开机启动已关闭。';
    }
  }

  function refreshStartupState() {
    if (!desktopBridge || typeof desktopBridge.getStartupState !== 'function') {
      startupSaving = false;
      syncStartupSettingUI({ supported: false, enabled: false, blocked: false });
      return Promise.resolve();
    }
    if (startupSaving) return Promise.resolve();
    return Promise.resolve(desktopBridge.getStartupState()).then(function (state) {
      startupSaving = false;
      syncStartupSettingUI(state);
    }).catch(function (error) {
      console.warn('开机启动状态读取失败', error);
      startupSaving = false;
      syncStartupSettingUI(
        { supported: false, enabled: false, blocked: false },
        '当前：无法读取开机启动状态。'
      );
    });
  }

  function startupErrorMessage(error) {
    var message = String(error && error.message ? error.message : '');
    if (message.indexOf('仅安装版') >= 0 || message.indexOf('UNSUPPORTED') >= 0) {
      return '当前：仅安装版支持开机自启。';
    }
    if (message.indexOf('未能启用') >= 0 || message.indexOf('BLOCKED') >= 0) {
      return '当前：未能开启开机自启，请重试；若持续失败，请检查安全软件或系统策略。';
    }
    return '当前：修改失败，请稍后重试。';
  }

  function changeStartupEnabled(enabled) {
    if (!desktopBridge || typeof desktopBridge.setStartupEnabled !== 'function' || startupSaving) {
      syncStartupSettingUI();
      return;
    }
    var previous = {
      enabled: startupPreference.enabled,
      blocked: startupPreference.blocked
    };
    startupPreference = {
      supported: startupPreference.supported,
      enabled: enabled === true,
      blocked: false
    };
    startupSaving = true;
    syncStartupSettingUI();
    Promise.resolve(desktopBridge.setStartupEnabled(enabled === true)).then(function (state) {
      startupSaving = false;
      syncStartupSettingUI(state, enabled
        ? '当前：已开启，登录 Windows 后会在托盘后台启动。'
        : '当前：开机启动已关闭。');
    }).catch(function (error) {
      console.warn('开机启动设置失败', error);
      startupSaving = false;
      startupPreference = {
        supported: startupPreference.supported,
        enabled: previous.enabled,
        blocked: previous.blocked
      };
      syncStartupSettingUI(null, startupErrorMessage(error));
    });
  }

  function normalizeSoundPreference(raw) {
    var pref = { enabled: true, preset: 'chime', volume: 60 };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return pref;
    if (typeof raw.enabled === 'boolean') pref.enabled = raw.enabled;
    if (SOUND_PRESET_IDS.indexOf(raw.preset) >= 0) pref.preset = raw.preset;
    var volume = Number(raw.volume);
    if (isFinite(volume)) pref.volume = Math.round(Math.max(0, Math.min(100, volume)));
    return pref;
  }

  function loadSoundPreference() {
    try {
      var raw = localStorage.getItem(SOUND_PREF_KEY);
      return normalizeSoundPreference(raw ? JSON.parse(raw) : null);
    } catch (e) {
      console.warn('音效偏好读取失败，使用默认设置', e);
      return { enabled: true, preset: 'chime', volume: 60 };
    }
  }

  function persistSoundPreference() {
    try {
      localStorage.setItem(SOUND_PREF_KEY, JSON.stringify(soundPreference));
    } catch (e) {
      console.warn('音效偏好保存失败', e);
    }
  }

  function updateSoundPreference(changes) {
    var next = {
      enabled: soundPreference.enabled,
      preset: soundPreference.preset,
      volume: soundPreference.volume
    };
    if (changes && typeof changes === 'object') {
      if (Object.prototype.hasOwnProperty.call(changes, 'enabled')) next.enabled = changes.enabled;
      if (Object.prototype.hasOwnProperty.call(changes, 'preset')) next.preset = changes.preset;
      if (Object.prototype.hasOwnProperty.call(changes, 'volume')) next.volume = changes.volume;
    }
    soundPreference = normalizeSoundPreference(next);
    persistSoundPreference();
    syncSoundSettingUI();
    return soundPreference;
  }

  function syncSoundSettingUI() {
    if (el.settingSoundEnabled) el.settingSoundEnabled.checked = soundPreference.enabled;
    if (el.soundPresets) {
      $$('[data-sound-preset]', el.soundPresets).forEach(function (button) {
        button.setAttribute('aria-checked',
          button.getAttribute('data-sound-preset') === soundPreference.preset ? 'true' : 'false');
      });
    }
    if (el.settingSoundVolume) el.settingSoundVolume.value = String(soundPreference.volume);
    if (el.settingsSoundVolumeText) el.settingsSoundVolumeText.textContent = soundPreference.volume + '%';
    if (!el.settingsSoundHint) return;
    if (soundPreference.enabled) {
      el.settingsSoundHint.textContent = '当前：完成计划时播放「' +
        (SOUND_PRESET_NAMES[soundPreference.preset] || '风铃') +
        '」，音量 ' + soundPreference.volume + '%。';
    } else {
      el.settingsSoundHint.textContent = '当前：任务完成音效已关闭。';
    }
  }

  function getSoundContext() {
    var AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return null;
    if (soundContext && soundContext.state === 'closed') soundContext = null;
    if (soundContext) return soundContext;
    try {
      soundContext = new AudioCtor();
    } catch (e) {
      console.warn('当前环境无法创建音效', e);
      soundContext = null;
    }
    return soundContext;
  }

  function scheduleSoundNote(ctx, frequency, start, duration, peak, wave) {
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = wave || 'sine';
    osc.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + duration + 0.03);
  }

  function playSoundPreset(presetId, force) {
    if ((!force && !soundPreference.enabled) || soundPreference.volume <= 0) return false;
    var id = SOUND_PRESET_IDS.indexOf(presetId) >= 0 ? presetId : soundPreference.preset;
    var preset = SOUND_PRESETS[id];
    var ctx = preset && getSoundContext();
    if (!ctx) return false;

    var volume = soundPreference.volume / 100;
    function schedule() {
      try {
        var base = (Number(ctx.currentTime) || 0) + 0.012;
        preset.notes.forEach(function (note) {
          var peak = note.gain * volume;
          scheduleSoundNote(ctx, note.freq, base + note.at, note.duration, peak, note.wave);
          if (note.harmonic) {
            scheduleSoundNote(ctx, note.freq * 2.01, base + note.at,
              note.duration * 0.7, peak * 0.16, 'sine');
          }
        });
      } catch (e) {
        console.warn('音效播放失败', e);
      }
    }

    // 首次播放通常发生在用户点击里；若上下文被浏览器挂起，恢复后再排程。
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      try {
        var resumed = ctx.resume();
        if (resumed && typeof resumed.then === 'function') {
          resumed.then(schedule).catch(function () {});
          return true;
        }
      } catch (e) {
        console.warn('音效上下文恢复失败', e);
        return false;
      }
      return false;
    }
    schedule();
    return true;
  }

  function playCompletionSound() {
    return playSoundPreset(soundPreference.preset, false);
  }

  function positionSettingsPop() {
    if (!el.settingsPop || !el.btnSettings) return;
    var rect = el.btnSettings.getBoundingClientRect();
    var width = Math.min(360, window.innerWidth - 24);
    var left = Math.min(Math.max(12, rect.left), window.innerWidth - width - 12);
    var top = rect.bottom + 10;
    el.settingsPop.style.width = width + 'px';
    el.settingsPop.style.left = left + 'px';
    el.settingsPop.style.top = top + 'px';
    el.settingsPop.style.maxHeight = Math.max(160, window.innerHeight - top - 12) + 'px';
  }

  function openSettingsPop() {
    if (!el.settingsPop || !el.btnSettings) return;
    closeThemePop();
    positionSettingsPop();
    el.settingsPop.hidden = false;
    el.btnSettings.setAttribute('aria-expanded', 'true');
    refreshStartupState();
    if (el.settingClosePrompt) el.settingClosePrompt.focus();
  }

  function closeSettingsPop(restoreFocus) {
    if (!el.settingsPop || el.settingsPop.hidden) return;
    el.settingsPop.hidden = true;
    if (el.btnSettings) {
      el.btnSettings.setAttribute('aria-expanded', 'false');
      if (restoreFocus) el.btnSettings.focus();
    }
  }

  /* ---- 通用确认框：替换原生 window.confirm，返回 Promise<boolean> ---- */
  var actionConfirmResolve = null;
  var actionConfirmLastFocus = null;

  function askConfirm(options) {
    var opts = options || {};
    if (!el.actionConfirmModal || !el.actionConfirmCard) {
      return Promise.resolve(window.confirm((opts.title || '确认操作') + '\n' + (opts.message || '')));
    }
    if (actionConfirmResolve) return Promise.resolve(false);
    actionConfirmLastFocus = document.activeElement;
    el.actionConfirmTitle.textContent = opts.title || '确认操作';
    el.actionConfirmMessage.textContent = opts.message || '';
    el.btnActionConfirmOk.textContent = opts.okText || '确定';
    el.actionConfirmCard.classList.toggle('is-danger', !!opts.danger);
    el.actionConfirmModal.hidden = false;
    if (el.btnActionConfirmCancel) el.btnActionConfirmCancel.focus();
    return new Promise(function (resolve) { actionConfirmResolve = resolve; });
  }

  function closeActionConfirm(ok) {
    if (!actionConfirmResolve) return;
    var resolve = actionConfirmResolve;
    actionConfirmResolve = null;
    el.actionConfirmModal.hidden = true;
    var back = actionConfirmLastFocus;
    actionConfirmLastFocus = null;
    if (!ok && back && typeof back.focus === 'function' && document.contains(back)) {
      try { back.focus({ preventScroll: true }); }
      catch (e) { back.focus(); }
    }
    resolve(!!ok);
  }

  function openCloseConfirm() {
    if (!el.closeConfirmModal || !el.closeConfirmModal.hidden) return;
    closeThemePop();
    closeSettingsPop(false);
    if (el.closeRemember) el.closeRemember.checked = false;
    closeFocusBefore = document.activeElement;
    el.closeConfirmModal.hidden = false;
    if (el.btnCloseMinimize) el.btnCloseMinimize.focus();
  }

  function closeCloseConfirm(notifyMain, restoreFocus) {
    if (!el.closeConfirmModal || el.closeConfirmModal.hidden) return;
    el.closeConfirmModal.hidden = true;
    if (notifyMain && desktopBridge && typeof desktopBridge.cancelCloseWindow === 'function') {
      desktopBridge.cancelCloseWindow();
    }
    if (restoreFocus && closeFocusBefore && typeof closeFocusBefore.focus === 'function') {
      closeFocusBefore.focus();
    }
    closeFocusBefore = null;
  }

  function runCloseAction(action, remember) {
    var target = action === 'minimize' ? 'minimize' : 'exit';
    if (remember) saveClosePreference(false, target);
    closeCloseConfirm(false, false);
    if (!desktopBridge) return;
    if (target === 'minimize') {
      if (typeof desktopBridge.minimizeToTray === 'function') desktopBridge.minimizeToTray();
    } else if (typeof desktopBridge.closeWindow === 'function') {
      desktopBridge.closeWindow();
    }
  }

  function handleDesktopCloseRequest() {
    if (!desktopBridge) return;
    if (!closePreference.prompt) {
      runCloseAction(closePreference.action, false);
      return;
    }
    openCloseConfirm();
  }

  function bindCloseUi() {
    if (closeUiBound || !desktopBridge) return;
    closeUiBound = true;
    closePreference = loadClosePreference();
    soundPreference = loadSoundPreference();
    syncCloseSettingUI();
    syncSoundSettingUI();
    refreshStartupState();

    if (el.btnSettings) {
      el.btnSettings.hidden = false;
      el.btnSettings.addEventListener('click', function (e) {
        e.stopPropagation();
        if (el.settingsPop && el.settingsPop.hidden) openSettingsPop();
        else closeSettingsPop(false);
      });
    }
    if (el.settingsPop) {
      el.settingsPop.addEventListener('click', function (e) { e.stopPropagation(); });
    }
    if (el.settingClosePrompt) {
      el.settingClosePrompt.addEventListener('change', function () {
        saveClosePreference(el.settingClosePrompt.checked, closePreference.action);
      });
    }
    if (el.settingStartupEnabled) {
      el.settingStartupEnabled.addEventListener('change', function () {
        changeStartupEnabled(el.settingStartupEnabled.checked);
      });
    }
    if (el.settingSoundEnabled) {
      el.settingSoundEnabled.addEventListener('change', function () {
        updateSoundPreference({ enabled: el.settingSoundEnabled.checked });
      });
    }
    if (el.soundPresets) {
      el.soundPresets.addEventListener('click', function (e) {
        var button = e.target.closest('[data-sound-preset]');
        if (!button) return;
        var preset = button.getAttribute('data-sound-preset');
        updateSoundPreference({ preset: preset });
        playSoundPreset(preset, true);
      });
      el.soundPresets.addEventListener('keydown', function (e) {
        if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].indexOf(e.key) < 0) return;
        e.preventDefault();
        var items = $$('[data-sound-preset]', el.soundPresets);
        var idx = items.indexOf(document.activeElement);
        if (idx < 0) idx = 0;
        var step = (e.key === 'ArrowRight' || e.key === 'ArrowDown') ? 1 : -1;
        var next = items[(idx + step + items.length) % items.length];
        if (!next) return;
        var preset = next.getAttribute('data-sound-preset');
        updateSoundPreference({ preset: preset });
        playSoundPreset(preset, true);
        next.focus();
      });
    }
    if (el.settingSoundVolume) {
      el.settingSoundVolume.addEventListener('input', function () {
        updateSoundPreference({ volume: el.settingSoundVolume.value });
      });
    }
    if (el.btnPreviewSound) {
      el.btnPreviewSound.addEventListener('click', function () {
        playSoundPreset(soundPreference.preset, true);
      });
    }

    $$('[data-close-confirm]', el.closeConfirmModal).forEach(function (button) {
      button.addEventListener('click', function () { closeCloseConfirm(true, true); });
    });
    if (el.closeConfirmModal) {
      el.closeConfirmModal.addEventListener('click', function (e) {
        if (e.target === el.closeConfirmModal) closeCloseConfirm(true, true);
      });
      el.closeConfirmModal.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        closeCloseConfirm(true, true);
      });
    }
    if (el.btnCloseMinimize) {
      el.btnCloseMinimize.addEventListener('click', function () { runCloseAction('minimize', !!el.closeRemember.checked); });
    }
    if (el.btnCloseExit) {
      el.btnCloseExit.addEventListener('click', function () { runCloseAction('exit', !!el.closeRemember.checked); });
    }

    document.addEventListener('click', function () { closeSettingsPop(false); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && el.settingsPop && !el.settingsPop.hidden) {
        closeSettingsPop(true);
      }
    });
    window.addEventListener('resize', function () {
      if (el.settingsPop && !el.settingsPop.hidden) positionSettingsPop();
    });
    if (typeof desktopBridge.onCloseRequested === 'function') {
      desktopBridge.onCloseRequested(handleDesktopCloseRequest);
    }
  }

  /* ------------------------------------------------------------------ *
   * 手机与电脑共用同一份账本
   * ------------------------------------------------------------------ */

  var shareFocusBefore = null;

  function setSyncStartupMessage(message) {
    syncStartupMessage = String(message || '');
  }

  function isPrivateShareHost(host) {
    var parts = String(host || '').split('.').map(Number);
    if (parts.length !== 4 || parts.some(function (part) {
      return !isFinite(part) || part < 0 || part > 255;
    })) return false;
    return parts[0] === 10 ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168) ||
      (parts[0] === 169 && parts[1] === 254);
  }

  function normalizeComputerAddress(raw) {
    var text = String(raw == null ? '' : raw).trim();
    if (!text) return null;
    if (!/^https?:\/\//i.test(text)) text = 'http://' + text;
    if (!/^http:\/\//i.test(text)) return null;
    var match = text.match(/^http:\/\/(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?\/?$/i);
    if (!match || !isPrivateShareHost(match[1])) return null;
    var port = match[2] ? Number(match[2]) : COMPUTER_SHARE_PORT;
    if (!isFinite(port) || port < 1 || port > 65535) return null;
    return {
      url: 'http://' + match[1] + ':' + Math.floor(port),
      host: match[1],
      port: Math.floor(port)
    };
  }

  var SYNC_POLL_MIN = 2000;
  var SYNC_POLL_MAX = 15000;

  function scheduleRemotePoll(delay) {
    if (syncPollTimer) clearTimeout(syncPollTimer);
    syncPollTimer = setTimeout(function () {
      syncPollTimer = null;
      pollRemoteBook().then(function (changed) {
        if (storageMode !== 'remote' || !remoteConfig) return;
        // 有变化立即回到 2 秒；连续空闲则逐步退避，最多 15 秒一次。
        syncPollDelay = changed
          ? SYNC_POLL_MIN
          : Math.min(SYNC_POLL_MAX, Math.max(SYNC_POLL_MIN, Math.round(syncPollDelay * 1.5)));
        scheduleRemotePoll(syncPollDelay);
      }, function () {
        if (storageMode === 'remote' && remoteConfig) scheduleRemotePoll(SYNC_POLL_MAX);
      });
    }, delay);
  }

  function startRemotePolling() {
    stopRemotePolling();
    if (storageMode !== 'remote' || !remoteConfig) return;
    syncPollDelay = SYNC_POLL_MIN;
    scheduleRemotePoll(syncPollDelay);
  }

  function stopRemotePolling() {
    if (syncPollTimer) clearTimeout(syncPollTimer);
    syncPollTimer = null;
  }

  async function pollRemoteBook() {
    if (storageMode !== 'remote' || !remoteConfig || saveInFlight || remotePollInFlight ||
        mobileAddressEditing || pairingBusy) return false;
    if (typeof document !== 'undefined' && document.hidden) return false;
    var session = remoteSession;
    remotePollInFlight = true;
    try {
      var response = await remoteRequest('/api/book?since=' + encodeURIComponent(lastKnownRevision));
      if (session !== remoteSession || storageMode !== 'remote' || !remoteConfig) return false;
      if (saveInFlight) return false;
      if (response.status === 204) {
        if (!remoteOnline) updateRemoteConnection(true);
        return false;
      }
      if (response.status === 200 && response.data && response.data.book) {
        if (Number(response.data.revision) <= lastKnownRevision) return false;
        applyLoadedBook(response.data.book, response.data.revision, JSON.stringify(response.data.book));
        writeRemoteCache(response.data.book, response.data.revision);
        updateRemoteConnection(true);
        renderAll();
        return true;
      }
      if (response.status === 401) {
        clearRemoteCache();
        updateRemoteConnection(false);
        setSyncStartupMessage('电脑已取消这台手机的配对，请重新连接');
        updateSyncNotes();
        return false;
      }
      throw new Error(response.data && response.data.message
        ? response.data.message
        : '电脑没有返回最新账本');
    } catch (error) {
      updateRemoteConnection(false, '电脑连接中断，请确认电脑开着并已连接同一个 Wi-Fi 或个人热点');
      return false;
    } finally {
      remotePollInFlight = false;
    }
  }

  function updateSyncNotes() {
    if (!el.storeNote) return;
    if (bookLocked) {
      el.storeNote.textContent = '账本读取异常，已锁定保存；请点「导出备份」保存原始数据';
      el.storeNote.style.color = 'var(--danger)';
      return;
    }
    el.storeNote.style.color = '';
    if (storageMode === 'remote') {
      el.storeNote.textContent = remoteOnline
        ? '与电脑共用 · 已连接'
        : '与电脑共用 · 未连接，暂不能保存';
      if (el.dataNote) {
        el.dataNote.textContent = '账目、签到和计划实时保存在电脑上；电脑关机、离开同一 Wi-Fi 或个人热点或断开连接时不能写入。';
      }
    } else if (storageMode === 'desktop') {
      var sharing = !!(shareUiState && shareUiState.running);
      el.storeNote.textContent = sharing
        ? '手机共用已开启 · 账本只在这台电脑'
        : '账目仅保存在这台电脑，不上传';
      if (el.dataNote && desktopInfo && desktopInfo.dataPath) {
        var dataText = baseDataNote || ('账目、签到和计划保存在 ' + desktopInfo.dataPath);
        dataText += sharing
          ? '；已开启手机共用，手机通过同一 Wi-Fi 或个人热点读写这份账本。'
          : '；手机共用未开启。';
        if (sharing && shareUiState.urls && shareUiState.urls.length) {
          dataText += ' 连接地址：' + shareUiState.urls[0].url;
        }
        el.dataNote.textContent = dataText;
      }
    } else if (nativePlugins()) {
      el.storeNote.textContent = '数据仅保存在本机，不上传';
      if (el.dataNote) {
        el.dataNote.textContent = '账目、签到和计划保存在手机应用内；卸载应用或清除应用数据会丢失，建议定期导出备份。';
      }
    }
    if (el.btnShare) {
      el.btnShare.hidden = !(desktopBridge || nativePlugins());
      el.btnShare.textContent = (storageMode === 'remote' || nativePlugins()) ? '电脑共用' : '手机共用';
    }
  }

  function closeShareModal(restoreFocus) {
    if (!el.shareModal || el.shareModal.hidden) return;
    shareSession++;
    el.shareModal.hidden = true;
    pendingPairing = null;
    pairingBusy = false;
    mobileAddressEditing = false;
    mobileAddressDraft = '';
    syncStartupMessage = '';
    if (restoreFocus && shareFocusBefore && typeof shareFocusBefore.focus === 'function') {
      shareFocusBefore.focus();
    }
    shareFocusBefore = null;
  }

  function setShareModalContent(title, bodyHtml, actions) {
    if (!el.shareModal || !el.shareModalBody || !el.shareModalActions) return;
    el.shareModalTitle.textContent = title;
    el.shareModalBody.innerHTML = bodyHtml;
    el.shareModalActions.innerHTML = '';
    (Array.isArray(actions) ? actions : []).forEach(function (action) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn ' + (action.className || 'btn-ghost');
      button.textContent = action.label;
      button.disabled = !!action.disabled;
      if (typeof action.onClick === 'function') button.addEventListener('click', action.onClick);
      el.shareModalActions.appendChild(button);
    });
  }

  function shareAddressKindLabel(kind) {
    if (kind === 'computerHotspot') return '电脑热点';
    if (kind === 'wifi') return 'WLAN';
    if (kind === 'lan') return '局域网';
    if (kind === 'virtual') return '虚拟网卡';
    if (kind === 'linkLocal') return '链路本地地址';
    return '局域网';
  }

  function shareAddressOptionLabel(item) {
    var kind = shareAddressKindLabel(item && item.kind);
    var name = String(item && item.name ? item.name : '').trim();
    if (name && kind && name !== kind) return name + ' · ' + kind;
    return name || kind || '其他地址';
  }

  function shareAddressMarkup(item) {
    var url = item && item.url ? item.url : '';
    if (!url) {
      return '<span class="share-status is-off">尚未找到可用地址，请先让电脑连接手机热点，再点“刷新地址”。</span>';
    }
    var kind = shareAddressKindLabel(item.kind);
    var label = kind + (item.kind === 'wifi' ? '，手机热点优先' : '');
    return '<span class="share-status is-on share-primary">推荐地址（' +
      escapeHTML(label) + '） <code>' + escapeHTML(url) + '</code></span>';
  }

  function renderDesktopShare() {
    var state = shareUiState;
    if (!state) {
      setShareModalContent(
        '手机共用',
        '<p class="share-intro">正在读取共用状态…</p>',
        []
      );
      return;
    }
    if (!state.enabled || !state.running) {
      setShareModalContent(
        '手机共用',
        '<p class="share-intro">开启后，这台电脑会保存唯一账本；手机和电脑在同一 Wi-Fi 或个人热点下即可一起记账。<br>账目不会上传到外部服务。电脑关机或退出小账本后，手机暂时不能使用。</p>' +
        (state.error ? '<p class="share-status is-off">' + escapeHTML(state.error) + '</p>' : ''),
        [{
          label: '开启手机共用',
          className: 'btn-primary',
          onClick: enableDesktopShare
        }]
      );
      return;
    }
    var urls = Array.isArray(state.urls) ? state.urls : [];
    var url = state.recommendedUrl || (urls[0] && urls[0].url) || '';
    var recommended = urls.filter(function (item) { return item && item.url === url; })[0] ||
      (urls[0] || { url: url });
    var codeExpired = !state.pairingCodeExpiresAt || Date.now() > state.pairingCodeExpiresAt;
    var body = '<p class="share-intro">电脑账本是唯一数据。手机首次连接时输入下面两项；之后会自动记住。</p>' +
      shareAddressMarkup(recommended) +
      '<div class="share-code-box"><span>6 位配对码</span><b class="share-code">' +
        escapeHTML(state.pairingCode || '——') + '</b><span>' +
        (codeExpired ? '已过期，请换一个' : '5 分钟内有效') + '</span></div>' +
      '<p class="share-hint">校园网限制一号一设备时：手机开热点，电脑连接该热点，并优先填写上面的推荐地址。</p>' +
      '<p class="share-hint">手机打开「小账本 → 数据 → 电脑共用」，输入地址和配对码。若连不上，请确认两端在同一个热点，并在 Windows 防火墙中允许小账本。</p>' +
      '<p class="share-hint">只在可信 Wi-Fi 或个人热点使用；局域网 HTTP 不加密，不要在公共网络开启。</p>' +
      '<div class="share-status ' + (state.activeDevices ? 'is-on' : 'is-off') + '">' +
        (state.activeDevices ? state.activeDevices + ' 台手机正在连接' : '暂时没有手机连接') +
        ' · 已配对 ' + state.devices.length + ' 台</div>';
    if (urls.length > 1) {
      body += '<div class="share-address-list"><span>其他可用地址</span>' +
        urls.slice(1).map(function (item) {
          return '<div class="share-address-item"><span>' + escapeHTML(shareAddressOptionLabel(item)) +
            '</span><code>' + escapeHTML(item.url) + '</code></div>';
        }).join('') + '</div>';
    }
    setShareModalContent('手机共用', body, [
      { label: '换配对码', onClick: refreshDesktopPairingCode },
      {
        label: desktopShareRefreshing ? '正在刷新…' : '刷新地址',
        disabled: pairingBusy || desktopShareRefreshing,
        onClick: refreshDesktopAddress
      },
      {
        label: '解除全部配对',
        onClick: unpairDesktopDevices,
        disabled: !state.devices.length
      },
      { label: '关闭共用', onClick: disableDesktopShare }
    ]);
  }

  function renderMobileShare() {
    if (pendingPairing) {
      var report = pendingPairing.report;
      var body = '<p class="share-intro">已连上 ' + escapeHTML(pendingPairing.config.serverName || '电脑小账本') +
        '。先确认是否把手机本机旧账本里电脑没有的内容补进去。</p>' +
        '<div class="share-summary">' +
          '<div><b>' + report.entries + '</b><span>新增记录</span></div>' +
          '<div><b>' + report.plans + '</b><span>新增计划</span></div>' +
          '<div><b>' + report.duplicates + '</b><span>重复保留电脑</span></div>' +
        '</div>' +
        '<p class="share-hint">只补电脑里没有的 ID；重复项保留电脑版本。' +
        (report.deleted ? '电脑已删除的 ' + report.deleted + ' 项不会补回。' : '') +
        '手机旧账本不会自动删除。</p>' +
        (syncStartupMessage ? '<p class="share-status is-off">' + escapeHTML(syncStartupMessage) + '</p>' : '');
      setShareModalContent('电脑共用 · 首次合并', body, [
        {
          label: '暂不合并，直接连接',
          onClick: function () { finishComputerPairing(false); }
        },
        {
          label: '合并并连接',
          className: 'btn-primary',
          disabled: pairingBusy,
          onClick: function () { finishComputerPairing(true); }
        }
      ]);
      return;
    }

    if (remoteConfig && mobileAddressEditing) {
      var editBody = '<p class="share-intro">热点重新开启后，电脑地址可能变化。这里只更新连接位置，不会断开原配对或合并手机缓存。</p>' +
        (syncStartupMessage ? '<p class="share-status is-off">' + escapeHTML(syncStartupMessage) + '</p>' : '') +
        '<div class="share-fields">' +
          '<label class="share-field"><span>新的电脑地址</span><input id="shareAddress" inputmode="url" autocomplete="off" value="' +
            escapeHTML(mobileAddressDraft || remoteConfig.url) + '" placeholder="例如 http://192.168.137.1:47831"></label>' +
        '</div>' +
        '<p class="share-hint">请填写电脑端当前显示的推荐地址。更新成功后会读取电脑最新账本；失败时原连接保持不变。</p>';
      setShareModalContent('电脑共用 · 更改地址', editBody, [
        { label: '取消', onClick: cancelComputerAddressEdit },
        {
          label: pairingBusy ? '正在更新…' : '更新地址',
          className: 'btn-primary',
          disabled: pairingBusy,
          onClick: updateComputerAddress
        }
      ]);
      return;
    }

    if (remoteConfig) {
      var body = '<span class="share-status ' + (remoteOnline ? 'is-on' : 'is-off') + '">' +
        (remoteOnline ? '已连接 ' : '未连接 ') + escapeHTML(remoteConfig.serverName || '电脑小账本') +
        ' · <code>' + escapeHTML(remoteConfig.url) + '</code></span>' +
        (syncStartupMessage ? '<p class="share-status is-off">' + escapeHTML(syncStartupMessage) + '</p>' : '') +
        '<p class="share-hint">连接期间手机只读写电脑上的同一份账本，不会在本机另存一份新的记账数据。</p>';
      setShareModalContent('电脑共用', body, [
        {
          label: pairingBusy ? '正在重新连接…' : (remoteOnline ? '刷新状态' : '重新连接'),
          disabled: pairingBusy,
          onClick: retryComputerConnection
        },
        { label: '更改电脑地址', onClick: beginComputerAddressEdit },
        { label: '断开并回本机账本', onClick: disconnectComputer }
      ]);
      return;
    }

    var form = '<p class="share-intro">在电脑端打开「手机共用」，把显示的地址和 6 位配对码填到这里。两台设备必须在同一 Wi-Fi 或个人热点。</p>' +
      (syncStartupMessage ? '<p class="share-status is-off">' + escapeHTML(syncStartupMessage) + '</p>' : '') +
      '<div class="share-fields">' +
        '<label class="share-field"><span>电脑地址</span><input id="shareAddress" inputmode="url" autocomplete="off" placeholder="例如 http://192.168.1.23:47831"></label>' +
        '<label class="share-field"><span>配对码</span><input id="sharePairCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6 位数字"></label>' +
      '</div>' +
      '<p class="share-hint">配对成功后会记住这台电脑；热点或网络变化导致地址变了，可在连接卡片中点“更改电脑地址”。</p>';
    form += '<p class="share-hint">只在可信 Wi-Fi 或个人热点使用；局域网 HTTP 不加密，不要在公共网络连接。</p>';
    setShareModalContent('电脑共用', form, [
      {
        label: pairingBusy ? '正在连接…' : '连接电脑',
        className: 'btn-primary',
        disabled: pairingBusy,
        onClick: beginComputerPairing
      }
    ]);
  }

  async function refreshDesktopShareState() {
    if (!desktopBridge || !desktopBridge.getShareState) return;
    try {
      var result = await desktopBridge.getShareState();
      if (result && result.ok) shareUiState = result.state;
      else syncStartupMessage = result && result.message ? result.message : '读取手机共用状态失败';
    } catch (error) {
      syncStartupMessage = error && error.message ? error.message : '读取手机共用状态失败';
    }
    updateSyncNotes();
  }

  async function refreshDesktopAddress() {
    if (pairingBusy || desktopShareRefreshing) return;
    pairingBusy = true;
    desktopShareRefreshing = true;
    syncStartupMessage = '';
    renderDesktopShare();
    try {
      await refreshDesktopShareState();
      if (syncStartupMessage) toast(syncStartupMessage, 'bad');
      else if (shareUiState && shareUiState.urls && shareUiState.urls.length) toast('电脑地址已刷新');
      else toast('暂未找到可用地址，请先让电脑连接手机热点', 'warn');
    } finally {
      pairingBusy = false;
      desktopShareRefreshing = false;
      renderDesktopShare();
    }
  }

  async function refreshDesktopShareOnFocus() {
    if (desktopShareRefreshing || pairingBusy || storageMode !== 'desktop' ||
        !el.shareModal || el.shareModal.hidden) return;
    desktopShareRefreshing = true;
    try {
      await refreshDesktopShareState();
    } finally {
      desktopShareRefreshing = false;
    }
    if (!el.shareModal.hidden && storageMode === 'desktop') renderDesktopShare();
  }

  async function enableDesktopShare() {
    if (pairingBusy) return;
    pairingBusy = true;
    renderDesktopShare();
    try {
      var result = await desktopBridge.enableShare();
      if (!result || !result.ok) throw new Error(result && result.message ? result.message : '开启失败');
      shareUiState = result.state;
      toast('手机共用已开启');
    } catch (error) {
      if (result && result.state) shareUiState = result.state;
      toast('开启手机共用失败：' + (error && error.message ? error.message : '未知错误'), 'bad');
    } finally {
      pairingBusy = false;
      updateSyncNotes();
      renderDesktopShare();
    }
  }

  async function disableDesktopShare() {
    try {
      var result = await desktopBridge.disableShare();
      if (!result || !result.ok) throw new Error(result && result.message ? result.message : '关闭失败');
      shareUiState = result.state;
      toast('手机共用已关闭');
    } catch (error) {
      toast('关闭手机共用失败：' + (error && error.message ? error.message : '未知错误'), 'bad');
    }
    updateSyncNotes();
    renderDesktopShare();
  }

  async function refreshDesktopPairingCode() {
    try {
      var result = await desktopBridge.refreshPairingCode();
      if (!result || !result.ok) throw new Error(result && result.message ? result.message : '换码失败');
      shareUiState = result.state;
    } catch (error) {
      toast('无法刷新配对码：' + (error && error.message ? error.message : '未知错误'), 'bad');
    }
    renderDesktopShare();
  }

  async function unpairDesktopDevices() {
    var ok = await askConfirm({
      title: '解除全部配对？',
      message: '解除后，所有已连接的手机会失去访问权限。',
      okText: '解除配对'
    });
    if (!ok) return;
    try {
      var result = await desktopBridge.unpairAll();
      if (!result || !result.ok) throw new Error(result && result.message ? result.message : '解除失败');
      shareUiState = result.state;
      toast('已解除全部手机配对');
    } catch (error) {
      toast('解除配对失败：' + (error && error.message ? error.message : '未知错误'), 'bad');
    }
    updateSyncNotes();
    renderDesktopShare();
  }

  function buildFirstMergePreview(localBook, remoteBook, deletedEntries, deletedPlans) {
    var remoteEntryIds = indexRecords(remoteBook && remoteBook.entries);
    var remotePlanIds = indexRecords(remoteBook && remoteBook.plans);
    var deletedEntryIds = indexIds(deletedEntries);
    var deletedPlanIds = indexIds(deletedPlans);
    var entries = [];
    var plans = [];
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
    return {
      entries: entries,
      plans: plans,
      report: { entries: entries.length, plans: plans.length, duplicates: duplicates, deleted: deleted }
    };
  }

  async function beginComputerPairing() {
    if (pairingBusy) return;
    if (saveInFlight) {
      syncStartupMessage = '正在保存上一笔，请稍后再连接电脑';
      renderMobileShare();
      return;
    }
    var addressInput = $('#shareAddress', el.shareModal);
    var codeInput = $('#sharePairCode', el.shareModal);
    var normalized = normalizeComputerAddress(addressInput ? addressInput.value : '');
    var code = String(codeInput ? codeInput.value : '').trim();
    if (!normalized) {
      syncStartupMessage = '请输入电脑上显示的 http:// 私有局域网地址';
      renderMobileShare();
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      syncStartupMessage = '配对码应为 6 位数字';
      renderMobileShare();
      return;
    }
    pairingBusy = true;
    syncStartupMessage = '正在连接电脑…';
    renderMobileShare();
    var session = shareSession;
    try {
      var pairResponse = await remoteRequest('/api/pair', 'POST', {
        code: code,
        deviceName: 'Android 小账本'
      }, { url: normalized.url, token: '' });
      if (session !== shareSession) { pairingBusy = false; return; }
      if (pairResponse.status !== 200 || !pairResponse.data || !pairResponse.data.token) {
        throw new Error(pairResponse.data && pairResponse.data.message
          ? pairResponse.data.message
          : '配对码不正确或已过期');
      }
      var config = {
        url: normalized.url,
        token: pairResponse.data.token,
        serverId: pairResponse.data.serverId,
        serverName: pairResponse.data.serverName || '电脑小账本'
      };
      var bookResponse = await remoteRequest('/api/book?since=0', 'GET', undefined, config);
      if (session !== shareSession) { pairingBusy = false; return; }
      if (bookResponse.status !== 200 || !bookResponse.data || !bookResponse.data.book) {
        throw new Error(bookResponse.data && bookResponse.data.message
          ? bookResponse.data.message
          : '电脑没有返回账本');
      }
      var preview = buildFirstMergePreview({
        entries: state.entries,
        plans: state.plans
      }, bookResponse.data.book, bookResponse.data.deletedEntries, bookResponse.data.deletedPlans);
      pendingPairing = {
        config: config,
        book: bookResponse.data.book,
        revision: bookResponse.data.revision,
        deletedEntries: bookResponse.data.deletedEntries || [],
        deletedPlans: bookResponse.data.deletedPlans || [],
        mergeEntries: preview.entries,
        mergePlans: preview.plans,
        report: preview.report
      };
      syncStartupMessage = '';
      pairingBusy = false;
      if (!preview.report.entries && !preview.report.plans) {
        await finishComputerPairing(false);
      } else {
        renderMobileShare();
      }
    } catch (error) {
      pairingBusy = false;
      syncStartupMessage = error && error.message ? error.message : '连接电脑失败';
      renderMobileShare();
    }
  }

  async function finishComputerPairing(mergeLocal) {
    if (!pendingPairing || pairingBusy) return;
    if (saveInFlight) {
      toast('正在保存上一笔，请稍后再连接电脑', 'warn');
      return;
    }
    pairingBusy = true;
    var session = shareSession;
    try {
      var config = pendingPairing.config;
      var book = pendingPairing.book;
      var revision = pendingPairing.revision;
      if (mergeLocal &&
          (pendingPairing.mergeEntries.length || pendingPairing.mergePlans.length)) {
        var mergePatch = {
          entries: {
            add: pendingPairing.mergeEntries.map(function (record) { return { value: record }; }),
            update: [],
            remove: []
          },
          plans: {
            add: pendingPairing.mergePlans.map(function (record) { return { value: record }; }),
            update: [],
            remove: []
          }
        };
        var merged = await remoteRequest('/api/book/apply', 'POST', {
          patch: mergePatch,
          expectedRevision: pendingPairing.revision
        }, config);
        if (session !== shareSession) { pairingBusy = false; return; }
        if (merged.status === 409 && merged.data && merged.data.book) {
          var latestPreview = buildFirstMergePreview({
            entries: state.entries,
            plans: state.plans
          }, merged.data.book, merged.data.deletedEntries, merged.data.deletedPlans);
          pendingPairing.book = merged.data.book;
          pendingPairing.revision = merged.data.revision;
          pendingPairing.deletedEntries = merged.data.deletedEntries || [];
          pendingPairing.deletedPlans = merged.data.deletedPlans || [];
          pendingPairing.mergeEntries = latestPreview.entries;
          pendingPairing.mergePlans = latestPreview.plans;
          pendingPairing.report = latestPreview.report;
          pairingBusy = false;
          syncStartupMessage = '电脑账本刚刚更新，已重新计算合并内容，请再确认一次';
          if (!latestPreview.report.entries && !latestPreview.report.plans) {
            await finishComputerPairing(false);
          } else {
            renderMobileShare();
          }
          return;
        }
        if (merged.status !== 200 || !merged.data || !merged.data.book) {
          throw new Error(merged.data && merged.data.message
            ? merged.data.message
            : '旧账本合并失败');
        }
        book = merged.data.book;
        revision = merged.data.revision;
      }
      if (session !== shareSession) { pairingBusy = false; return; }
      persistRemoteConfig(config);
      remoteConfig = config;
      storageMode = 'remote';
      remoteOnline = true;
      applyLoadedBook(book, revision, JSON.stringify(book));
      writeRemoteCache(book, revision);
      startRemotePolling();
      pendingPairing = null;
      pairingBusy = false;
      syncStartupMessage = '';
      renderAll();
      updateSyncNotes();
      closeShareModal(false);
      toast(mergeLocal ? '已连接电脑并合并手机旧记录' : '已连接电脑，手机现在使用电脑上的账本');
    } catch (error) {
      pairingBusy = false;
      syncStartupMessage = error && error.message ? error.message : '连接电脑失败';
      renderMobileShare();
    }
  }

  function beginComputerAddressEdit() {
    if (!remoteConfig || pairingBusy) return;
    mobileAddressEditing = true;
    mobileAddressDraft = remoteConfig.url;
    syncStartupMessage = '';
    renderMobileShare();
    var input = $('#shareAddress', el.shareModal);
    if (input) {
      input.focus();
      if (typeof input.select === 'function') input.select();
    }
  }

  function cancelComputerAddressEdit() {
    mobileAddressEditing = false;
    mobileAddressDraft = '';
    syncStartupMessage = '';
    renderMobileShare();
  }

  async function updateComputerAddress() {
    if (!remoteConfig || pairingBusy) return;
    if (saveInFlight) {
      syncStartupMessage = '正在保存上一笔，请稍候再更新地址';
      renderMobileShare();
      return;
    }
    var addressInput = $('#shareAddress', el.shareModal);
    mobileAddressDraft = String(addressInput ? addressInput.value : '').trim();
    var normalized = normalizeComputerAddress(mobileAddressDraft);
    if (!normalized) {
      syncStartupMessage = '请输入电脑上显示的 http:// 私有局域网地址';
      renderMobileShare();
      return;
    }
    mobileAddressDraft = normalized.url;
    pairingBusy = true;
    var session = ++remoteSession;
    var shareRef = shareSession;
    syncStartupMessage = '正在连接新地址…';
    renderMobileShare();
    try {
      var helloResponse = await remoteRequest('/api/hello', 'GET', undefined, {
        url: normalized.url,
        token: ''
      });
      if (helloResponse.status !== 200 || !helloResponse.data ||
          helloResponse.data.app !== '小账本' || !helloResponse.data.serverId) {
        throw new Error('新地址不是小账本电脑端，请核对电脑端推荐地址');
      }
      if (String(helloResponse.data.serverId) !== String(remoteConfig.serverId)) {
        throw new Error('这不是原来连接的电脑，请断开后重新连接');
      }
      var candidateConfig = {
        url: normalized.url,
        token: remoteConfig.token,
        serverId: remoteConfig.serverId,
        serverName: helloResponse.data.serverName || remoteConfig.serverName || '电脑小账本'
      };
      var response = await remoteRequest('/api/book?since=0', 'GET', undefined, candidateConfig);
      if (session !== remoteSession || shareRef !== shareSession ||
          storageMode !== 'remote' || !remoteConfig) {
        pairingBusy = false;
        return;
      }
      if (saveInFlight) {
        pairingBusy = false;
        syncStartupMessage = '正在保存上一笔，请稍候再更新地址';
        renderMobileShare();
        return;
      }
      if (response.status === 401) {
        throw new Error('电脑已取消这台手机的配对，请断开后重新配对');
      }
      if (response.status !== 200 || !response.data || !response.data.book) {
        throw new Error(response.data && response.data.message
          ? response.data.message
          : '电脑没有返回最新账本');
      }
      remoteConfig = candidateConfig;
      persistRemoteConfig(candidateConfig);
      applyLoadedBook(response.data.book, response.data.revision, JSON.stringify(response.data.book));
      writeRemoteCache(response.data.book, response.data.revision);
      remoteOnline = true;
      syncStartupMessage = '';
      mobileAddressEditing = false;
      mobileAddressDraft = '';
      startRemotePolling();
      renderAll();
      updateSyncNotes();
      closeShareModal(false);
      toast('电脑地址已更新，已连接同一个账本');
    } catch (error) {
      pairingBusy = false;
      syncStartupMessage = error && error.message ? error.message : '无法连接电脑';
      updateSyncNotes();
      renderMobileShare();
    } finally {
      pairingBusy = false;
    }
  }

  async function retryComputerConnection() {
    if (!remoteConfig || pairingBusy) return;
    if (saveInFlight) {
      toast('正在保存上一笔，请稍候再刷新连接', 'warn');
      return;
    }
    var session = ++remoteSession;
    var shareRef = shareSession;
    pairingBusy = true;
    syncStartupMessage = '正在重新连接…';
    renderMobileShare();
    try {
      var response = await remoteRequest('/api/book?since=0');
      if (session !== remoteSession || shareRef !== shareSession ||
          storageMode !== 'remote' || !remoteConfig) {
        pairingBusy = false;
        return;
      }
      if (saveInFlight) {
        pairingBusy = false;
        syncStartupMessage = '正在保存上一笔，请稍候再刷新连接';
        renderMobileShare();
        return;
      }
      if (response.status === 401) {
        throw new Error('电脑已取消这台手机的配对，请断开后重新配对');
      }
      if (response.status !== 200 || !response.data || !response.data.book) {
        throw new Error(response.data && response.data.message
          ? response.data.message
          : '电脑没有返回账本');
      }
      applyLoadedBook(response.data.book, response.data.revision, JSON.stringify(response.data.book));
      writeRemoteCache(response.data.book, response.data.revision);
      remoteOnline = true;
      syncStartupMessage = '';
      pairingBusy = false;
      startRemotePolling();
      renderAll();
      updateSyncNotes();
      renderMobileShare();
      toast('已重新连接电脑');
    } catch (error) {
      if (session !== remoteSession) return;
      pairingBusy = false;
      remoteOnline = false;
      syncStartupMessage = error && error.message ? error.message : '无法连接电脑';
      updateSyncNotes();
      renderMobileShare();
    }
  }

  async function disconnectComputer() {
    if (saveInFlight) {
      toast('正在保存上一笔，请稍候再断开', 'warn');
      return;
    }
    var ok = await askConfirm({
      title: '断开电脑连接？',
      message: '断开后，手机将回到连接电脑前保存在本机的旧账本（本机没有旧账本时显示空账本）；电脑上的账本不会被删除。',
      okText: '断开连接'
    });
    if (!ok) return;
    remoteSession++;
    persistRemoteConfig(null);
    clearRemoteCache();
    remoteConfig = null;
    storageMode = 'local';
    remoteOnline = true;
    stopRemotePolling();
    loadLocalBook();
    pendingPairing = null;
    syncStartupMessage = '';
    renderAll();
    updateSyncNotes();
    closeShareModal(false);
    toast('已断开电脑，手机回到本机账本');
  }

  async function openShareModal() {
    if (!el.shareModal) return;
    shareFocusBefore = document.activeElement;
    mobileAddressEditing = false;
    mobileAddressDraft = '';
    el.shareModal.hidden = false;
    if (storageMode === 'desktop') {
      renderDesktopShare();
      await refreshDesktopShareState();
      renderDesktopShare();
      var focusButton = el.shareModalActions.querySelector('button');
      if (focusButton) focusButton.focus();
    } else {
      renderMobileShare();
      var address = $('#shareAddress', el.shareModal);
      if (address) address.focus();
    }
  }

  function initShareUi() {
    if (shareUiBound || !el.btnShare || !el.shareModal) return;
    if (!desktopBridge && !nativePlugins()) return;
    shareUiBound = true;
    el.btnShare.hidden = false;
    el.btnShare.addEventListener('click', function () {
      openShareModal().catch(function () {});
    });
    $$('[data-share-close]', el.shareModal).forEach(function (button) {
      button.addEventListener('click', function () { closeShareModal(true); });
    });
    el.shareModal.addEventListener('click', function (event) {
      if (event.target === el.shareModal) closeShareModal(true);
    });
    window.addEventListener('focus', function () {
      refreshDesktopShareOnFocus().catch(function () {});
    });
    if (storageMode === 'desktop') refreshDesktopShareState().catch(function () {});
    updateSyncNotes();
  }

  /* ------------------------------------------------------------------ *
   * Windows 桌面版与 Android 手机版：本地数据文案与软件更新
   * ------------------------------------------------------------------ */

  var updateUiBound = false;
  var updateUiState = null;
  var updateAutoPrompted = '';
  var mobileUpdateChecking = false;
  var mobileUpdateScheduled = false;

  function setUpdateStatus(text, tone) {
    if (!el.updateStatusText) return;
    el.updateStatusText.textContent = text || '';
    el.updateStatusText.className = 'update-status' +
      (tone === 'bad' ? ' is-error' : tone === 'ok' ? ' is-ok' : '');
  }

  function formatBytes(bytes) {
    var value = Number(bytes) || 0;
    if (value < 1024 * 1024) return Math.round(value / 1024) + ' KB';
    return (value / 1024 / 1024).toFixed(1) + ' MB';
  }

  function setUpdateVersion(version) {
    if (el.updateCurrentVersion) {
      el.updateCurrentVersion.textContent = version ? 'v' + String(version).replace(/^v/i, '') : '—';
    }
  }

  function syncUpdateButtons(state) {
    var status = state && state.status ? state.status : 'idle';
    var label = el.btnUpdate && el.btnUpdate.querySelector('.theme-btn-text');
    if (el.updateLatestMeta) {
      el.updateLatestMeta.hidden = !(state && state.version);
    }
    if (el.updateLatestVersion && state && state.version) {
      el.updateLatestVersion.textContent = 'v' + String(state.version).replace(/^v/i, '');
    }
    if (el.updateDownloadBtn) el.updateDownloadBtn.hidden = status !== 'available';
    if (el.updateInstallBtn) el.updateInstallBtn.hidden = status !== 'downloaded';
    if (el.updateCheckBtn) {
      el.updateCheckBtn.hidden = status === 'checking' || status === 'downloading' || status === 'downloaded';
      el.updateCheckBtn.disabled = status === 'checking' || status === 'downloading';
    }
    if (el.updateProgressWrap) el.updateProgressWrap.hidden = status !== 'downloading';
    if (el.updateNotesWrap) {
      var notes = state && state.releaseNotes ? String(state.releaseNotes).trim() : '';
      el.updateNotesWrap.hidden = !notes;
      if (el.updateNotesText) el.updateNotesText.textContent = notes;
    }
    if (el.updateDot) el.updateDot.hidden = status !== 'available' && status !== 'downloaded';
    if (el.btnUpdate) {
      el.btnUpdate.classList.toggle('has-update', status === 'available' || status === 'downloaded');
      el.btnUpdate.setAttribute('aria-expanded', el.updateModal && !el.updateModal.hidden ? 'true' : 'false');
    }
    if (label) {
      if (status === 'available') label.textContent = '有新版本';
      else if (status === 'downloaded') label.textContent = '待重启';
      else if (status === 'downloading') label.textContent = '下载中';
      else label.textContent = '更新';
    }
  }

  function renderUpdateState(state) {
    if (!state) return;
    updateUiState = state;
    setUpdateVersion(state.currentVersion || (desktopInfo && desktopInfo.version));

    var status = state.status || 'idle';
    var message = state.message || '';
    if (status === 'idle') message = '点击「检查更新」查看是否有新版本。';
    if (status === 'checking') message = '正在检查新版本…';
    if (status === 'not-available') message = '当前已是最新版本。';
    if (status === 'downloaded') message = '新版本已下载，重启后完成安装。账本数据会保留。';
    if (status === 'unsupported') message = '当前版本未启用自动更新。';
    setUpdateStatus(message, status === 'error' ? 'bad' : status === 'not-available' || status === 'downloaded' ? 'ok' : '');

    if (el.updateProgress) {
      var percent = Math.max(0, Math.min(100, Number(state.percent) || 0));
      el.updateProgress.value = percent;
      if (el.updateProgressText) {
        el.updateProgressText.textContent = Math.round(percent) + '%' +
          (state.total ? ' · ' + formatBytes(state.transferred) + ' / ' + formatBytes(state.total) : '');
      }
    }
    syncUpdateButtons(state);

    if (status === 'available' && state.source === 'auto' && state.version &&
        updateAutoPrompted !== state.version) {
      updateAutoPrompted = state.version;
      openUpdateModal();
    }
  }

  function openUpdateModal() {
    if (!el.updateModal) return;
    el.updateModal.hidden = false;
    if (el.btnUpdate) el.btnUpdate.setAttribute('aria-expanded', 'true');
    syncUpdateButtons(updateUiState || { status: 'idle' });
    var preferred = updateUiState && updateUiState.status === 'available'
      ? el.updateDownloadBtn
      : updateUiState && updateUiState.status === 'downloaded'
        ? el.updateInstallBtn
        : el.updateCheckBtn;
    if (preferred) setTimeout(function () { preferred.focus(); }, 0);
  }

  function closeUpdateModal() {
    if (!el.updateModal || el.updateModal.hidden) return;
    el.updateModal.hidden = true;
    if (el.btnUpdate) {
      el.btnUpdate.setAttribute('aria-expanded', 'false');
      el.btnUpdate.focus();
    }
  }

  function callDesktopUpdate(action) {
    if (!desktopBridge) return;
    var result = action();
    if (result && typeof result.then === 'function') {
      result.then(function (state) {
        if (state) renderUpdateState(state);
      }).catch(function () {
        setUpdateStatus('更新操作失败，请重试。', 'bad');
      });
    }
  }

  function bindUpdateUi() {
    if (updateUiBound || !el.btnUpdate || !el.updateModal) return;
    updateUiBound = true;

    el.btnUpdate.addEventListener('click', function (e) {
      e.stopPropagation();
      openUpdateModal();
      if (!desktopBridge && buildInfo && buildInfo.platform === 'android' &&
          (!updateUiState || updateUiState.status === 'idle' || updateUiState.status === 'error')) {
        checkMobileUpdates('manual');
      }
    });
    $$('[data-update-close]', el.updateModal).forEach(function (button) {
      button.addEventListener('click', closeUpdateModal);
    });
    el.updateModal.addEventListener('click', function (e) {
      if (e.target === el.updateModal) closeUpdateModal();
    });
    if (el.updateCheckBtn) {
      el.updateCheckBtn.addEventListener('click', function () {
        if (desktopBridge && desktopBridge.isDesktop) {
          callDesktopUpdate(function () { return desktopBridge.checkForUpdates(); });
          return;
        }
        checkMobileUpdates('manual');
      });
    }
    if (el.updateDownloadBtn) {
      el.updateDownloadBtn.addEventListener('click', function () {
        if (desktopBridge && desktopBridge.isDesktop) {
          callDesktopUpdate(function () { return desktopBridge.downloadUpdate(); });
          return;
        }
        openMobileUpdateDownload();
      });
    }
    if (el.updateInstallBtn) {
      el.updateInstallBtn.addEventListener('click', function () {
        if (desktopBridge && desktopBridge.isDesktop) {
          callDesktopUpdate(function () { return desktopBridge.installUpdate(); });
        }
      });
    }
    if (el.updateReleaseBtn) {
      el.updateReleaseBtn.addEventListener('click', function () {
        if (!desktopBridge) {
          openMobileReleasePage();
          return;
        }
        Promise.resolve(desktopBridge.openReleasePage()).catch(function () {
          setUpdateStatus('无法打开发布页，请稍后重试。', 'bad');
        });
      });
    }
  }

  function compareAppVersions(left, right) {
    function parts(value) {
      var match = String(value || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/i);
      return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
    }
    var a = parts(left);
    var b = parts(right);
    if (!a || !b) return 0;
    for (var i = 0; i < 3; i++) {
      if (a[i] > b[i]) return 1;
      if (a[i] < b[i]) return -1;
    }
    return 0;
  }

  function pickMobileApkAsset(release) {
    var assets = release && Array.isArray(release.assets) ? release.assets : [];
    for (var i = 0; i < assets.length; i++) {
      var name = String(assets[i] && assets[i].name || '');
      var url = String(assets[i] && assets[i].browser_download_url || '');
      if (/\.apk$/i.test(name) && url) return url;
    }
    return '';
  }

  function cleanMobileReleaseNotes(value) {
    return String(value || '').replace(/\r\n/g, '\n').trim().slice(0, 8000);
  }

  function mobileUpdateErrorMessage(error) {
    var message = String(error && error.message ? error.message : error || '');
    if (/abort|timeout/i.test(message)) return '连接 GitHub 超时，请检查网络后重试。';
    if (/rate-limit|403/i.test(message)) return 'GitHub 检查太频繁，请稍后再试。';
    if (/not-found|404/i.test(message)) return '还没有可用的正式版本发布。';
    if (/failed to fetch|network|ENOTFOUND|ECONN/i.test(message)) {
      return '无法连接 GitHub，请检查网络后重试。';
    }
    return '检查更新失败，请稍后再试。';
  }

  function mobileUpdateState(patch) {
    return Object.assign({
      status: 'idle',
      currentVersion: buildInfo && buildInfo.version ? String(buildInfo.version) : '',
      version: '',
      releaseName: '',
      releaseNotes: '',
      releaseDate: '',
      percent: 0,
      transferred: 0,
      total: 0,
      message: '',
      source: '',
      downloadUrl: '',
      releaseUrl: MOBILE_RELEASES_URL
    }, patch || {});
  }

  function checkMobileUpdates(source) {
    if (mobileUpdateChecking || !buildInfo || buildInfo.platform !== 'android') return;
    mobileUpdateChecking = true;
    var currentVersion = String(buildInfo.version || '');
    var checkSource = source === 'manual' ? 'manual' : 'auto';
    renderUpdateState(mobileUpdateState({
      status: 'checking',
      source: checkSource,
      message: '正在检查新版本…'
    }));

    if (typeof fetch !== 'function') {
      mobileUpdateChecking = false;
      renderUpdateState(mobileUpdateState({
        status: 'error',
        source: checkSource,
        message: '当前系统不支持检查更新，请稍后再试。'
      }));
      return;
    }

    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 15000) : null;
    var options = { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' };
    if (controller) options.signal = controller.signal;

    fetch(MOBILE_RELEASES_API, options).then(function (response) {
      if (response.status === 404) throw new Error('404 not-found');
      if (response.status === 403) throw new Error('403 rate-limit');
      if (!response.ok) throw new Error('http-' + response.status);
      return response.json();
    }).then(function (release) {
      if (timer) clearTimeout(timer);
      var latestVersion = String(release && release.tag_name || '').replace(/^v/i, '');
      if (!/^\d+\.\d+\.\d+(?:[-+].*)?$/i.test(latestVersion)) {
        throw new Error('bad-version');
      }
      var releaseNotes = cleanMobileReleaseNotes(release && release.body);
      var releasePage = String(release && release.html_url || MOBILE_RELEASES_URL);
      var apkUrl = pickMobileApkAsset(release);
      var isNewer = compareAppVersions(latestVersion, currentVersion) > 0;

      mobileUpdateChecking = false;
      if (!isNewer) {
        renderUpdateState(mobileUpdateState({
          status: 'not-available',
          version: latestVersion,
          releaseName: String(release && release.name || latestVersion),
          releaseNotes: releaseNotes,
          releaseDate: String(release && release.published_at || ''),
          message: '当前已是最新版本（v' + currentVersion + '）。',
          releaseUrl: releasePage,
          downloadUrl: apkUrl
        }));
        return;
      }

      renderUpdateState(mobileUpdateState({
        status: 'available',
        version: latestVersion,
        releaseName: String(release && release.name || latestVersion),
        releaseNotes: releaseNotes,
        releaseDate: String(release && release.published_at || ''),
        message: apkUrl ? '发现新版本，下载后按系统提示安装。' :
          '发现新版本，但发布中没有找到 APK，请点「打开发布页」。',
        releaseUrl: releasePage,
        downloadUrl: apkUrl || releasePage,
        source: checkSource
      }));
    }).catch(function (error) {
      if (timer) clearTimeout(timer);
      mobileUpdateChecking = false;
      renderUpdateState(mobileUpdateState({
        status: 'error',
        source: checkSource,
        message: mobileUpdateErrorMessage(error)
      }));
    });
  }

  function openMobileUpdateDownload() {
    var url = updateUiState && updateUiState.downloadUrl;
    if (!url) {
      setUpdateStatus('没有找到下载地址，请点「打开发布页」。', 'bad');
      return;
    }
    setUpdateStatus('正在打开下载页面…下载完成后点安装包完成更新。', '');
    window.location.href = url;
  }

  function openMobileReleasePage() {
    window.location.href = updateUiState && updateUiState.releaseUrl ? updateUiState.releaseUrl : MOBILE_RELEASES_URL;
  }

  /* ------------------------------------------------------------------ *
   * 鼠标聚光灯
   *   - 只在细指针、非减少动态时启用
   *   - 不进入设置、账本数据或主进程
   * ------------------------------------------------------------------ */

  function initSpotlight() {
    var node = el.spotlight;
    if (!node || typeof window.matchMedia !== 'function') return;

    var fine = window.matchMedia('(hover: hover) and (pointer: fine)');
    var reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    var frame = 0;
    var x = 0;
    var y = 0;
    var shown = false;

    function allowed() {
      return fine.matches && !reduce.matches;
    }

    function hide() {
      shown = false;
      node.classList.remove('is-on');
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    }

    function place() {
      frame = 0;
      if (!allowed()) {
        hide();
        return;
      }
      node.style.transform = 'translate3d(' + x + 'px, ' + y + 'px, 0) translate(-50%, -50%)';
    }

    function schedule() {
      if (!frame) frame = requestAnimationFrame(place);
    }

    function onPointerMove(e) {
      if (!allowed()) {
        hide();
        return;
      }
      if (e.pointerType && e.pointerType !== 'mouse') return;
      x = e.clientX;
      y = e.clientY;
      if (!shown) {
        shown = true;
        place();
        node.classList.add('is-on');
        return;
      }
      schedule();
    }

    function onLeave() {
      hide();
    }

    function onVisibilityChange() {
      if (document.hidden) hide();
    }

    function onMediaChange() {
      if (!allowed()) hide();
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    window.addEventListener('mouseout', function (e) {
      if (!e.relatedTarget) hide();
    });
    window.addEventListener('blur', onLeave);
    document.addEventListener('visibilitychange', onVisibilityChange);

    if (typeof fine.addEventListener === 'function') {
      fine.addEventListener('change', onMediaChange);
      reduce.addEventListener('change', onMediaChange);
    } else if (typeof fine.addListener === 'function') {
      fine.addListener(onMediaChange);
      reduce.addListener(onMediaChange);
    }

    if (!allowed()) hide();
  }

  function initDesktop() {
    if (!desktopBridge || !desktopBridge.isDesktop) return;

    document.documentElement.classList.add('is-desktop');
    bindCloseUi();
    if (el.btnUpdate) el.btnUpdate.hidden = false;
    if (el.storeNote) el.storeNote.textContent = '账目仅保存在这台电脑，不上传';
    if (el.dataNote) {
      el.dataNote.textContent = '账目、签到和计划保存在程序目录旁边的「账本数据」文件夹；覆盖更新或重装小账本不会清空，建议定期导出备份。';
    }

    bindUpdateUi();
    var applyWindowState = function (state) {
      document.documentElement.classList.toggle('is-window-maximized',
        !!(state && (state.maximized || state.fullScreen)));
    };
    if (typeof desktopBridge.getWindowState === 'function') {
      Promise.resolve(desktopBridge.getWindowState()).then(applyWindowState).catch(function () {});
    }
    if (typeof desktopBridge.onWindowState === 'function') {
      desktopBridge.onWindowState(applyWindowState);
    }
    if (typeof desktopBridge.onUpdateState === 'function') {
      desktopBridge.onUpdateState(renderUpdateState);
    }
    desktopBridge.getAppInfo().then(function (info) {
      desktopInfo = info || {};
      setUpdateVersion(desktopInfo.version);
      if (desktopInfo.dataPath && el.dataNote) {
        var dataMessage = '账目、签到和计划保存在 ' + desktopInfo.dataPath +
          '；覆盖更新或重装小账本不会清空，建议定期导出备份。';
        if (desktopInfo.dataMigrated) dataMessage += ' 原数据目录仍保留一份副本。';
        if (desktopInfo.dataFallback) dataMessage = '安装目录不可写，账本改为保存在 ' +
          desktopInfo.dataPath + '；建议定期导出备份。';
        baseDataNote = dataMessage;
        el.dataNote.textContent = dataMessage;
      }
      updateSyncNotes();
      if (desktopInfo.update) renderUpdateState(desktopInfo.update);
    }).catch(function () {
      setUpdateStatus('无法读取版本信息。', 'bad');
    });
  }

  function handleNativeBack() {
    if (datePicker.isOpen) { closeDatePicker(true); return; }
    if (timePicker.isOpen) { closeTimePop(true); return; }
    if (categoryPicker.isOpen) { closeCategoryPop(true); return; }
    if (el.themePop && !el.themePop.hidden) { closeThemePop(); return; }
    if (el.settingsPop && !el.settingsPop.hidden) { closeSettingsPop(true); return; }
    if (actionConfirmResolve) { closeActionConfirm(false); return; }
    if (el.modal && !el.modal.hidden) { closeEditor(); return; }
    if (el.importModal && !el.importModal.hidden) { closeImport(); return; }
    if (el.updateModal && !el.updateModal.hidden) { closeUpdateModal(); return; }
    if (el.shareModal && !el.shareModal.hidden) { closeShareModal(true); return; }
    if (el.closeConfirmModal && !el.closeConfirmModal.hidden) { closeCloseConfirm(true, true); return; }
    if (activePlanProgressId) { closePlanProgress(true); return; }
    var plugins = nativePlugins();
    if (plugins && plugins.App && typeof plugins.App.minimizeApp === 'function') {
      plugins.App.minimizeApp();
    }
  }

  function initMobile() {
    var plugins = nativePlugins();
    if (!plugins) return;
    if (!buildInfo || buildInfo.platform !== 'android') return;
    document.documentElement.classList.add('is-mobile-app');
    if (buildInfo && buildInfo.version && el.appVersion) {
      el.appVersion.textContent = 'v' + String(buildInfo.version).replace(/^v/i, '');
      el.appVersion.hidden = false;
    }
    if (el.btnUpdate) el.btnUpdate.hidden = false;
    if (el.updatePrivacy) {
      el.updatePrivacy.textContent = '账目仍只保存在手机上；只有检查更新和下载更新时会访问 GitHub。';
    }
    if (el.updateDownloadBtn) el.updateDownloadBtn.textContent = '下载 APK';
    renderUpdateState(mobileUpdateState({ status: 'idle' }));
    bindUpdateUi();
    if (!mobileUpdateScheduled) {
      mobileUpdateScheduled = true;
      setTimeout(function () { checkMobileUpdates('auto'); }, 5000);
    }
    if (el.storeNote) el.storeNote.textContent = '数据仅保存在本机，不上传';
    if (el.dataNote) {
      el.dataNote.textContent = '账目、签到和计划保存在手机应用内；卸载应用或清除应用数据会丢失，建议定期导出备份。';
    }
    if (plugins.App && typeof plugins.App.addListener === 'function') {
      plugins.App.addListener('backButton', handleNativeBack);
    }
  }

  function initStorageSync() {
    window.addEventListener('storage', function (e) {
      // key 为 null 表示另一个标签页执行了 localStorage.clear()
      if (e.key !== STORE_KEY && e.key !== null) return;
      warnStorageConflict();
    });
  }

  async function init() {
    cacheDom();
    initTheme();
    initSpotlight();
    initDesktop();
    initMobile();
    installErrorReporting();
    try {
      await load();
    } catch (error) {
      console.error('[账本加载失败]', error);
      lockBook('账本加载失败：' + (error && error.message ? error.message : '未知错误'), '');
    }
    initStorageSync();
    initShareUi();
    updateSyncNotes();

    try {
      bindEvents();
      initDatePicker();
      initCategoryPicker();
      initTimePicker();
      initDefaultFilter();
      renderFilterCats();
      renderEntryCats();
    } catch (e) {
      console.error('[初始化失败]', e);
      toast('页面初始化异常：' + (e && e.message ? e.message : '未知错误'), 'bad');
    }

    if (el.entryDate) el.entryDate.value = todayISO();
    renderAll();
    exposeCheckinApi();
    watchDayRollover();

    if (el.entryAmount) el.entryAmount.focus();
    if (syncStartupMessage && storageMode === 'remote') {
      toast(syncStartupMessage, 'warn');
    }

    // 存储不可用时提示（隐私模式等）
    try {
      localStorage.setItem('__t', '1');
      localStorage.removeItem('__t');
    } catch (e) {
      el.storeNote.textContent = '当前浏览器不允许本地存储，刷新后数据会丢失';
      el.storeNote.style.color = 'var(--danger)';
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
