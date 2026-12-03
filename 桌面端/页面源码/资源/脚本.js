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
    { id: 'food', name: '餐饮', color: '#4f8ef7' },
    { id: 'transport', name: '交通', color: '#2f9bd1' },
    { id: 'shopping', name: '购物', color: '#8b7cf6' },
    { id: 'daily', name: '日用', color: '#22b8cf' },
    { id: 'fun', name: '娱乐', color: '#d16ba5' },
    { id: 'medical', name: '医疗', color: '#e05263' },
    { id: 'home', name: '住房', color: '#6c7ae0' },
    { id: 'comm', name: '通讯', color: '#38bdf8' },
    { id: 'study', name: '学习', color: '#7c8cf8' },
    { id: 'gift', name: '人情', color: '#b06ab3' },
    { id: 'other', name: '其他', color: '#7b8aa1' }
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
  var desktopInfo = null;
  var lastDesktopThemeKey = '';

  /* ------------------------------------------------------------------ *
   * 工具函数
   * ------------------------------------------------------------------ */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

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
  function isISODate(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    // 反向校验：2026-02-31 / 2026-13-01 这类"格式对但日子不存在"的串要挡掉
    var p = s.split('-');
    var d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])));
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()) === s;
  }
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
    checkins: [],                // 签到日期（YYYY-MM-DD），去重升序：一天最多一条
    plans: [],                   // 日常计划：{ id, text, done, createdAt, completedAt }
    entryCat: '',                // 记一笔表单当前选中的分类
    filter: { range: 'month', month: '', from: '', to: '', cats: [], q: '' },
    editingId: null
  };

  var lastAddedId = '';               // 刚保存的记录，渲染时高亮一下
  var recordsExpanded = false;        // 消费明细：默认折叠，只看最近几条
  var LIST_PREVIEW_ROWS = 10;         // 折叠时至少展示的条数（按整天分组取整）
  var lastSavedRaw = '';              // 本标签页最后一次读到/写入的原始存储串
  var lastStorageWarnAt = 0;          // 跨标签页冲突提示的节流时间
  var bookLocked = false;             // 原始账本无法解析时禁止覆盖
  var recoveryRaw = '';               // 待恢复的原始账本，不用内存里的空账本替代它
  var pendingImport = null;           // 已预览、尚未确认写入的导入计划
  var entryDatePinned = false;        // 用户手动选了历史日期后，跨零点不自动改
  var monthPinned = false;            // 用户手动翻到历史月份后，跨月不自动改

  var backfillMode = 'preview';       // 补签弹窗状态：preview（预演）/ done（已出结果）
  var lastBackfillReport = null;      // 最近一次补签结果（升级时的自动补签也会记在这里）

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

  // 计划只保留固定字段；时间戳必须是有效正数，完成项必须有完成时间。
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
      text: clipPlanText(text),
      done: done,
      createdAt: createdAt,
      completedAt: completedAt
    };
  }

  function normalizePlans(list) {
    var seen = Object.create(null);
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (raw) {
      var plan = normalizePlan(raw);
      if (!plan || seen[plan.id]) return;
      seen[plan.id] = true;
      out.push(plan);
    });
    return out;
  }

  function load() {
    var migrated = false;
    var raw = '';
    try {
      raw = localStorage.getItem(STORE_KEY) || '';
      lastSavedRaw = raw;
      if (!raw) return;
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
        // 只保留有效记录；旧版可能残留的草稿(drafts)字段直接忽略
        state.entries = data.entries.filter(function (e) {
          return e && typeof e === 'object' && isFinite(Number(e.amount)) && Number(e.amount) > 0;
        });
      }
      if (data && Array.isArray(data.checkins)) {
        var normalized = normalizeCheckins(data.checkins);
        // 存的是脏数据（重复 / 非法日期 / 乱序）就顺手写回干净版本
        if (normalized.join(',') !== data.checkins.join(',')) migrated = true;
        state.checkins = normalized;
      } else if (data && Array.isArray(data.entries)) {
        // 老账本（v2 及以前）没有签到字段：按历史记录里的日期自动补签一次，
        // 免得升级后出现"记了几个月账，签到却从今天开始"。
        var autoReport = backfillCheckins({ dryRun: false });
        if (autoReport.addedDays) lastBackfillReport = autoReport;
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
    } catch (e) {
      console.warn('读取本地数据失败', e);
      bookLocked = true;
      recoveryRaw = raw;
      state.entries = [];
      state.checkins = [];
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

  function serializeBook() {
    return JSON.stringify({ v: 4, entries: state.entries, checkins: state.checkins, plans: state.plans });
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

  function save() {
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
  function cacheDom() {
    el.heroLabel = $('#heroLabel');
    el.heroAmount = $('#heroAmount');
    el.heroCount = $('#heroCount');
    el.heroAvg = $('#heroAvg');
    el.heroAvgCell = $('#heroAvgCell');
    el.heroDeltaValue = $('#heroDeltaValue');
    el.heroDeltaNote = $('#heroDeltaNote');
    el.heroMax = $('#heroMax');
    el.heroTopCat = $('#heroTopCat');

    el.entryForm = $('#entryForm');
    el.entryAmount = $('#entryAmount');
    el.amountEq = $('#amountEq');
    el.catPicker = $('#catPicker');
    el.entryDate = $('#entryDate');
    el.entryNote = $('#entryNote');
    el.entryTip = $('#entryTip');
    el.btnSaveEntry = $('#btnSaveEntry');

    el.listSummary = $('#listSummary');
    el.recordList = $('#recordList');
    el.listMore = $('#listMore');
    el.filters = $('.filters');
    el.catRow = $('#catRow');
    el.monthNav = $('#monthNav');
    el.monthPrev = $('#monthPrev');
    el.monthNext = $('#monthNext');
    el.monthCurrent = $('#monthCurrent');
    el.monthNow = $('#monthNow');
    el.customRange = $('#customRange');
    el.dateFrom = $('#dateFrom');
    el.dateTo = $('#dateTo');
    el.searchInput = $('#searchInput');

    el.statsScope = $('#statsScope');
    el.statsTotal = $('#statsTotal');
    el.statsCount = $('#statsCount');
    el.donut = $('#donut');
    el.legend = $('#legend');
    el.bars = $('#bars');
    el.barsTitle = $('#barsTitle');

    el.checkinCard = $('#checkinCard');
    el.checkinBadge = $('#checkinBadge');
    el.checkinHint = $('#checkinHint');
    el.checkinStreak = $('#checkinStreak');
    el.checkinGrid = $('#checkinGrid');
    el.ckTotal = $('#ckTotal');
    el.ckMonth = $('#ckMonth');
    el.ckBest = $('#ckBest');
    el.btnBackfill = $('#btnBackfill');
    el.ckModal = $('#ckModal');
    el.ckModalBody = $('#ckModalBody');
    el.ckModalTitle = $('#ckModalTitle');
    el.ckRun = $('#ckRun');
    el.importModal = $('#importModal');
    el.importModalBody = $('#importModalBody');
    el.importModalTitle = $('#importModalTitle');
    el.importRun = $('#importRun');

    el.modal = $('#modal');
    el.mAmount = $('#mAmount');
    el.mNote = $('#mNote');
    el.mDate = $('#mDate');
    el.mTime = $('#mTime');
    el.mCategory = $('#mCategory');
    el.mCategoryTrigger = $('#mCategoryTrigger');
    el.mCategoryValue = $('#mCategoryValue');
    el.mCategoryDot = $('#mCategoryDot');
    el.mSave = $('#mSave');
    el.mDelete = $('#mDelete');

    el.toastWrap = $('#toastWrap');

    el.sidebar = $('#sidebar');
    el.drawerScrim = $('#drawerScrim');
    el.btnMenu = $('#btnMenu');
    el.btnSidebarClose = $('#btnSidebarClose');
    el.navLedger = $('#navLedger');
    el.navPlans = $('#navPlans');
    el.planNavCount = $('#planNavCount');
    el.ledgerView = $('#ledgerView');
    el.plansView = $('#plansView');
    el.planForm = $('#planForm');
    el.planInput = $('#planInput');
    el.planFormTip = $('#planFormTip');
    el.plansPendingCount = $('#plansPendingCount');
    el.plansDoneCount = $('#plansDoneCount');
    el.pendingGroupCount = $('#pendingGroupCount');
    el.doneGroupCount = $('#doneGroupCount');
    el.pendingPlanList = $('#pendingPlanList');
    el.donePlanList = $('#donePlanList');

    el.btnTheme = $('#btnTheme');
    el.themeIcon = $('#themeIcon');
    el.themePop = $('#themePop');
    el.themeCustom = $('#themeCustom');
    el.tcBrand = $('#tcBrand');
    el.tcBg = $('#tcBg');
    el.tcPanel = $('#tcPanel');
    el.tcAccent = $('#tcAccent');
    el.tcBrandHex = $('#tcBrandHex');
    el.tcBgHex = $('#tcBgHex');
    el.tcPanelHex = $('#tcPanelHex');
    el.tcAccentHex = $('#tcAccentHex');
    el.tcReset = $('#tcReset');

    el.btnSettings = $('#btnSettings');
    el.settingsPop = $('#settingsPop');
    el.settingClosePrompt = $('#settingClosePrompt');
    el.settingsCloseHint = $('#settingsCloseHint');
    el.settingSoundEnabled = $('#settingSoundEnabled');
    el.settingsSoundHint = $('#settingsSoundHint');
    el.soundPresets = $('#soundPresets');
    el.settingSoundVolume = $('#settingSoundVolume');
    el.settingsSoundVolumeText = $('#settingsSoundVolumeText');
    el.btnPreviewSound = $('#btnPreviewSound');
    el.closeConfirmModal = $('#closeConfirmModal');
    el.closeRemember = $('#closeRemember');
    el.btnCloseMinimize = $('#btnCloseMinimize');
    el.btnCloseExit = $('#btnCloseExit');

    el.storeNote = $('#storeNote');
    el.dataNote = $('#dataNote');
    el.helpDataNote = $('#helpDataNote');
    el.btnUpdate = $('#btnUpdate');
    el.updateDot = $('#updateDot');
    el.updateModal = $('#updateModal');
    el.updateCurrentVersion = $('#updateCurrentVersion');
    el.updateLatestMeta = $('#updateLatestMeta');
    el.updateLatestVersion = $('#updateLatestVersion');
    el.updateStatusText = $('#updateStatusText');
    el.updateProgressWrap = $('#updateProgressWrap');
    el.updateProgress = $('#updateProgress');
    el.updateProgressText = $('#updateProgressText');
    el.updateNotesWrap = $('#updateNotesWrap');
    el.updateNotesText = $('#updateNotesText');
    el.updateCheckBtn = $('#updateCheckBtn');
    el.updateDownloadBtn = $('#updateDownloadBtn');
    el.updateInstallBtn = $('#updateInstallBtn');
    el.updateReleaseBtn = $('#updateReleaseBtn');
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
   * 主题：跟随系统 / 浅色 / 深色 / 自定义
   *   - 深浅两套令牌由 <html class="is-dark"> 控制（不再用 media query，便于手动切换）
   *   - 自定义主题把推导后的颜色写成行内 CSS 变量，优先级高于样式表
   *   - 自定义配色自动推导文字/线条/软色，并对文字做对比度兜底
   *   - 主题存在独立 key，不进账本数据；「清空全部」不会重置主题
   * ------------------------------------------------------------------ */

  var THEME_KEY = 'xiaozhangben.theme.v1';
  var THEME_MIGRATION_KEY = 'tally.theme.migration.v2';
  var THEME_DEFAULT = { brand: '#2f6fed', bg: '#eef5ff', panel: '#fbfdff', accent: '#0369a1' };
  var THEME_MODES = ['auto', 'light', 'dark', 'custom'];
  var THEME_NAME = { auto: '跟随系统', light: '浅色', dark: '深色', custom: '自定义' };
  var THEME_COLOR_KEYS = ['brand', 'bg', 'panel', 'accent'];
  var THEME_VARS = [
    '--bg', '--bg-soft', '--panel', '--panel-soft', '--line', '--line-strong',
    '--text', '--text-2', '--muted', '--brand', '--brand-ink', '--brand-soft', '--on-brand',
    '--accent', '--accent-soft', '--danger', '--danger-soft', '--warn', '--warn-soft', '--ok', '--ok-soft'
  ];
  var THEME_ICON = {
    auto: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
    light: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/></svg>',
    dark: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z"/></svg>',
    custom: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 21a9 9 0 1 1 9-9c0 2-1.6 3-3.4 3H16a2 2 0 0 0-.3 4c.4.5.1 2-3.7 2z"/><circle cx="8.2" cy="10.2" r=".9"/><circle cx="12" cy="7.6" r=".9"/><circle cx="15.6" cy="10.2" r=".9"/></svg>'
  };

  var themeState = { mode: 'light', custom: null };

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
  // weightA = 第一个颜色的占比
  function mixColor(a, b, weightA) {
    var A = hexToRgb(a), B = hexToRgb(b);
    if (!A || !B) return a;
    return rgbToHex(A.r * weightA + B.r * (1 - weightA),
      A.g * weightA + B.g * (1 - weightA),
      A.b * weightA + B.b * (1 - weightA));
  }
  function relLum(hex) {
    var c = hexToRgb(hex);
    if (!c) return 0.5;
    function f(v) { v = v / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  }
  function contrastOf(a, b) {
    var la = relLum(a), lb = relLum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  // 对比度不够就往 ink 方向靠，最多 24 步
  function ensureContrast(fg, bg, target, ink) {
    var out = fg;
    for (var i = 0; i < 24 && contrastOf(out, bg) < target; i++) out = mixColor(ink, out, 0.35);
    return out;
  }

  // 由 4 个用户选色推导整套变量（保证文字/线条/按钮上的文字都有足够对比度）
  function deriveCustom(input) {
    var c = input || THEME_DEFAULT;
    var brand = normHex(c.brand, THEME_DEFAULT.brand);
    var bg = normHex(c.bg, THEME_DEFAULT.bg);
    var panel = normHex(c.panel, THEME_DEFAULT.panel);
    var accent = normHex(c.accent, THEME_DEFAULT.accent);

    var dark = relLum(bg) < 0.42;
    var inkLight = '#172033';
    var inkDark = '#eef5ff';
    var text = contrastOf(inkLight, panel) >= contrastOf(inkDark, panel) ? inkLight : inkDark;

    // 极端底色（中灰等）下带色调的墨色对比不够，退回纯黑/纯白取最大对比
    if (contrastOf(text, panel) < 7) {
      ['#000000', '#ffffff'].forEach(function (cand) {
        if (contrastOf(cand, panel) > contrastOf(text, panel)) text = cand;
      });
    }

    var text2 = ensureContrast(mixColor(text, panel, 0.74), panel, 7, text);
    var muted = ensureContrast(mixColor(text, panel, 0.52), panel, 4.8, text);

    var onBrand = contrastOf('#ffffff', brand) >= contrastOf('#061427', brand) ? '#ffffff' : '#061427';
    // 中间调的品牌色（如亮红）用带色调的墨色只到 ~4.1，退回纯黑/纯白取最大对比
    if (contrastOf(onBrand, brand) < 4.5) {
      ['#000000', '#ffffff'].forEach(function (cand) {
        if (contrastOf(cand, brand) > contrastOf(onBrand, brand)) onBrand = cand;
      });
    }
    var brandInk = ensureContrast(mixColor(brand, text, 0.72), panel, 4.5, text);
    var brandSoft = mixColor(brand, panel, dark ? 0.24 : 0.12);
    var accentSoft = mixColor(accent, panel, dark ? 0.26 : 0.14);

    var line = mixColor(text, panel, dark ? 0.16 : 0.12);
    var lineStrong = mixColor(text, panel, dark ? 0.28 : 0.22);

    var sem = dark
      ? { danger: '#ff8b9b', warn: '#f0c36a', ok: '#5ad1e6' }
      : { danger: '#c23b52', warn: '#9a5b00', ok: '#0b6f9e' };
    var softW = dark ? 0.22 : 0.13;

    return {
      dark: dark,
      '--bg': bg,
      '--bg-soft': mixColor(bg, panel, 0.5),
      '--panel': panel,
      '--panel-soft': mixColor(panel, bg, 0.5),
      '--line': line,
      '--line-strong': lineStrong,
      '--text': text,
      '--text-2': text2,
      '--muted': muted,
      '--brand': brand,
      '--brand-ink': brandInk,
      '--brand-soft': brandSoft,
      '--on-brand': onBrand,
      '--accent': accent,
      '--accent-soft': accentSoft,
      '--danger': sem.danger,
      '--danger-soft': mixColor(sem.danger, panel, softW),
      '--warn': sem.warn,
      '--warn-soft': mixColor(sem.warn, panel, softW),
      '--ok': sem.ok,
      '--ok-soft': mixColor(sem.ok, panel, softW)
    };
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
      dark ? '#0b1220' : '#eef5ff');
    var key = (dark ? 'dark:' : 'light:') + background;
    if (key === lastDesktopThemeKey) return;
    lastDesktopThemeKey = key;
    desktopBridge.setWindowTheme({ dark: dark, background: background });
  }

  var syncDesktopWindowThemeSoon = debounce(syncDesktopWindowTheme, 80);

  function applyTheme() {
    var root = document.documentElement;
    var mode = themeState.mode;
    var dark = false;
    var i;

    for (i = 0; i < THEME_VARS.length; i++) root.style.removeProperty(THEME_VARS[i]);
    root.classList.remove('is-dark');

    if (mode === 'custom') {
      var vars = deriveCustom(themeState.custom || THEME_DEFAULT);
      dark = !!vars.dark;
      for (var k in vars) {
        if (k.indexOf('--') === 0) root.style.setProperty(k, vars[k]);
      }
    } else if (mode === 'dark') {
      dark = true;
    } else if (mode === 'auto') {
      dark = systemDark();
    }

    if (dark) root.classList.add('is-dark');
    root.setAttribute('data-theme', mode);
    root.style.colorScheme = dark ? 'dark' : 'light';
    updateMetaThemeColor();
    syncDesktopWindowThemeSoon();
  }

  function saveTheme() {
    try {
      var payload = { mode: themeState.mode, custom: themeState.custom };
      if (themeState.mode === 'custom') {
        var vars = deriveCustom(themeState.custom || THEME_DEFAULT);
        payload.dark = !!vars.dark;
        payload.vars = {};
        for (var k in vars) {
          if (k.indexOf('--') === 0) payload.vars[k] = vars[k];
        }
      }
      localStorage.setItem(THEME_KEY, JSON.stringify(payload));
    } catch (e) {
      console.warn('主题保存失败', e);
    }
  }

  var saveThemeSoon = debounce(saveTheme, 200);   // 拖色盘时即时生效，写本地节流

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
        if (t && t.custom) {
          var custom = {};
          THEME_COLOR_KEYS.forEach(function (key) {
            custom[key] = normHex(t.custom[key], THEME_DEFAULT[key]);
          });
          themeState.custom = custom;
        }
      }
    } catch (e) {
      console.warn('主题读取失败，使用默认主题', e);
    }

    // 一次性迁移：旧的跟随系统/深色偏好切到浅蓝；自定义配色保持不动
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
    if (el.themeCustom) el.themeCustom.hidden = themeState.mode !== 'custom';

    var c = themeState.custom || THEME_DEFAULT;
    var pairs = [
      ['brand', el.tcBrand, el.tcBrandHex],
      ['bg', el.tcBg, el.tcBgHex],
      ['panel', el.tcPanel, el.tcPanelHex],
      ['accent', el.tcAccent, el.tcAccentHex]
    ];
    pairs.forEach(function (p) {
      if (p[1] && String(p[1].value).toLowerCase() !== c[p[0]]) p[1].value = c[p[0]];
      if (p[2]) p[2].textContent = String(c[p[0]] || '').toUpperCase();
    });

    var sw = $('.tm-custom', el.themePop);
    if (sw) {
      sw.style.setProperty('--tm-bg', c.bg);
      sw.style.setProperty('--tm-panel', c.panel);
      sw.style.setProperty('--tm-brand', c.brand);
    }
  }

  function setThemeMode(mode) {
    if (THEME_MODES.indexOf(mode) < 0) return;
    // 第一次进入「自定义」：以当前生效颜色为起点，避免突然跳色
    if (mode === 'custom' && !themeState.custom) {
      var cs = getComputedStyle(document.documentElement);
      var seed = {};
      THEME_COLOR_KEYS.forEach(function (key) {
        seed[key] = normHex(cs.getPropertyValue('--' + key), THEME_DEFAULT[key]);
      });
      themeState.custom = seed;
    }
    themeState.mode = mode;
    applyTheme();
    saveTheme();
    syncThemeUI();
  }

  function setCustomColor(key, value) {
    if (THEME_COLOR_KEYS.indexOf(key) < 0) return;
    if (!themeState.custom) themeState.custom = {};
    THEME_COLOR_KEYS.forEach(function (k) {
      if (!themeState.custom[k]) themeState.custom[k] = THEME_DEFAULT[k];
    });
    themeState.custom[key] = normHex(value, THEME_DEFAULT[key]);
    themeState.mode = 'custom';
    applyTheme();
    saveThemeSoon();          // 拖色盘时即时生效，但写入本地节流
    syncThemeUI();
  }

  function resetCustom() {
    var seed = {};
    THEME_COLOR_KEYS.forEach(function (k) { seed[k] = THEME_DEFAULT[k]; });
    themeState.custom = seed;
    themeState.mode = 'custom';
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

    [[el.tcBrand, 'brand'], [el.tcBg, 'bg'], [el.tcPanel, 'panel'], [el.tcAccent, 'accent']].forEach(function (pair) {
      if (!pair[0]) return;
      pair[0].addEventListener('input', function () { setCustomColor(pair[1], pair[0].value); });
      pair[0].addEventListener('change', saveTheme);   // 关闭取色器时立刻落盘，避免节流窗口内刷新丢配置
    });

    if (el.tcReset) el.tcReset.addEventListener('click', resetCustom);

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
      get: function () { return { mode: themeState.mode, custom: themeState.custom }; },
      set: function (mode) { setThemeMode(mode); return themeState.mode; },
      setCustom: function (key, value) { setCustomColor(key, value); return themeState.custom; },
      reset: resetCustom,
      derive: function (c) { return deriveCustom(c); },
      contrast: function (a, b) { return Math.round(contrastOf(a, b) * 100) / 100; }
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
     范围：本月不设上界（含今天及之后录入的日期），历史月取到月末，
     这样翻到 10 月看到的就是 10-01 ~ 10-31，不会漏掉 31 号。 */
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
      to: m === thisMonth() ? '' : y + '-' + pad2(mo) + '-' + pad2(last)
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
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    if (range === 'all') return { from: '', to: '' };
    if (range === 'custom') return { from: customFrom || '', to: customTo || '' };
    if (range === 'month') return monthBounds(selectedMonth());
    var days = range === '7' ? 6 : 29;
    var start = new Date(today.getTime() - days * 86400000);
    return { from: toISO(start), to: toISO(today) };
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
    var list = state.entries.filter(function (e) {
      var d = entryDate(e);
      if (b.from && (!d || d < b.from)) return false;
      if (b.to && (!d || d > b.to)) return false;
      return true;
    });
    var total = list.reduce(function (s, e) { return s + (Number(e.amount) || 0); }, 0);
    var max = list.reduce(function (s, e) { return Math.max(s, Number(e.amount) || 0); }, 0);

    // 日均按"实际有消费记录的自然日"算，而不是签到天数：
    // 删除记录、导入不带签到历史的备份后，两套数据可能不同步。
    var spentDays = entryDaysInMonth(selectedMonth());

    // 环比上月：同样按自然月区间取数
    var prevBounds = monthBounds(shiftMonth(month, -1));
    var prevTotal = state.entries.reduce(function (sum, e) {
      var d = entryDate(e);
      if (!d) return sum;
      if (prevBounds.from && d < prevBounds.from) return sum;
      if (prevBounds.to && d > prevBounds.to) return sum;
      return sum + (Number(e.amount) || 0);
    }, 0);

    if (el.heroLabel) {
      el.heroLabel.textContent = isCurrent ? '本月支出' : monthLabel(month) + '支出';
    }
    el.heroAmount.textContent = money(total);
    el.heroCount.textContent = String(list.length);
    el.heroAvg.textContent = spentDays.days ? money(total / spentDays.days) : '—';
    el.heroMax.textContent = money(max);
    if (el.heroAvgCell) {
      var scopeText = isCurrent ? '本月' : monthLabel(month);
      el.heroAvgCell.title = spentDays.days
        ? scopeText + '支出 ' + money(total) + ' ÷ ' + (isCurrent ? '本月' : '该月') + '记账 ' +
          spentDays.days + ' 天 = 记账日均 ' + money(total / spentDays.days)
        : scopeText + '还没有消费记录，暂时算不出记账日均';
    }

    if (el.heroDeltaValue) {
      if (prevTotal <= 0) {
        el.heroDeltaValue.textContent = total > 0 ? '新增' : '—';
        el.heroDeltaNote.textContent = '上月无记录';
      } else {
        var pct = Math.round(((total - prevTotal) / prevTotal) * 100);
        el.heroDeltaValue.textContent = pct === 0 ? '持平' : (pct > 0 ? '↑ ' : '↓ ') + Math.abs(pct) + '%';
        el.heroDeltaNote.textContent = '上月 ' + money(prevTotal);
      }
    }

    if (!list.length) {
      el.heroTopCat.textContent = isCurrent ? '还没有本月记录' : '该月没有记录';
      return;
    }
    var byCat = Object.create(null);
    list.forEach(function (e) {
      byCat[e.category] = (byCat[e.category] || 0) + (Number(e.amount) || 0);
    });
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
    el.catPicker.innerHTML = CATS.map(function (c) {
      var on = state.entryCat === c.id;
      return '<button type="button" class="cat-pick" data-cat="' + c.id + '" role="radio" ' +
        'aria-checked="' + (on ? 'true' : 'false') + '">' +
        '<i class="dot" style="background:' + c.color + '"></i>' + c.name + '</button>';
    }).join('');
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

  function renderList(listArg) {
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
    var map = {};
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
    var shown = recordsExpanded ? groups : preview;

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

        return '<li class="row' + (e.id === lastAddedId ? ' just-added' : '') + '" data-id="' + escapeHTML(e.id) +
          '" tabindex="0" role="button" aria-label="编辑 ' +
          escapeHTML(title) + ' ' + money(e.amount) + '">' +
          '<span class="row-dot" style="background:' + cat.color + '" aria-hidden="true"></span>' +
          '<span class="row-main">' +
            '<span class="row-title">' + escapeHTML(title) + '</span>' +
            '<span class="row-sub">' + escapeHTML(subParts.join(' · ')) + '</span>' +
          '</span>' +
          '<span class="row-amt"><span class="cur">¥</span>' + moneyPlain(e.amount) + '</span>' +
        '</li>';
      }).join('');

      return '<div class="day-group">' +
        '<div class="day-head"><span>' + escapeHTML(gLabel) +
          (gDate && state.checkins.indexOf(gDate) >= 0 ? '<i class="ck-mark" title="该日已签到">已签到</i>' : '') +
        '</span>' +
        '<span class="d-total">' + money(g.total) + '</span></div>' +
        '<ul class="rows">' + rows + '</ul>' +
      '</div>';
    }).join('');

    el.recordList.innerHTML = html;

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

    list.forEach(function (e) {
      var d = entryDate(e);
      if (!d) return;
      for (var k = 0; k < buckets.length; k++) {
        if (d >= buckets[k].from && d <= buckets[k].to) {
          buckets[k].value += Number(e.amount) || 0;
          break;
        }
      }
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

  function renderAll() {
    var list = getFiltered();   // 明细与统计共用一份结果，省掉一次 filter + sort
    safeRender('概览', renderHero);
    safeRender('明细', function () { renderList(list); });
    safeRender('统计', function () { renderStats(list); });
    safeRender('签到', renderCheckin);
    safeRender('计划', renderPlans);
    safeRender('时间范围', syncRangeUI);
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

  function planItemMarkup(plan) {
    return '<li class="plan-item' + (plan.done ? ' is-done' : '') + '" data-plan-id="' +
      escapeHTML(plan.id) + '">' +
      '<label class="plan-check">' +
        planCheckboxMarkup(plan) +
        '<span class="plan-text">' + escapeHTML(plan.text) + '</span>' +
      '</label>' +
      '<button type="button" class="plan-delete" data-plan-delete aria-label="' +
        escapeHTML('删除计划：' + plan.text) + '">' +
        '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" ' +
          'stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5"/>' +
        '</svg>' +
      '</button>' +
    '</li>';
  }

  function renderPlans() {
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
  }

  // 所有计划写操作共用同一事务：先换内存状态，保存失败就整组回滚并重绘。
  function commitPlanState(nextPlans, successMsg) {
    var before = state.plans;
    state.plans = nextPlans;
    if (!save()) {
      state.plans = before;
      renderPlans();
      return false;
    }
    renderPlans();
    if (successMsg) toast(successMsg);
    return true;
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
      completedAt: null
    };
    var ok = commitPlanState([plan].concat(state.plans), '已添加计划');
    if (ok) {
      setPlanTip('');
      if (el.planInput) {
        el.planInput.value = '';
        el.planInput.focus();
      }
    } else {
      setPlanTip('计划未保存，请检查浏览器存储后重试', 'bad');
      if (el.planInput) el.planInput.focus();
    }
    return ok;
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
      completedAt: nextDone ? Date.now() : null
    };
    var ok = commitPlanState(next, nextDone ? '已移到已完成' : '已恢复为待完成');
    if (ok && nextDone) {
      markPlanJustCompleted(id);
      playCompletionSound();
    }
    return ok;
  }

  function removePlan(id) {
    var exists = state.plans.some(function (plan) { return plan.id === id; });
    if (!exists) return false;
    var next = state.plans.filter(function (plan) { return plan.id !== id; });
    return commitPlanState(next, '已删除计划');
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
    if (plans) renderPlans();
    if (typeof window.scrollTo === 'function') window.scrollTo(0, 0);
  }

  var drawerOpen = false;

  function isMobileDrawer() {
    if (window.matchMedia) return window.matchMedia('(max-width: 980px)').matches;
    return typeof window.innerWidth === 'number' && window.innerWidth <= 980;
  }

  function focusMenuButton() {
    if (!el.btnMenu) return;
    try { el.btnMenu.focus({ preventScroll: true }); }
    catch (e) { el.btnMenu.focus(); }
  }

  function syncDrawerA11y(mobile, open) {
    if (!el.sidebar) return;
    if (mobile && !open) {
      el.sidebar.setAttribute('inert', '');
      el.sidebar.setAttribute('aria-hidden', 'true');
    } else {
      el.sidebar.removeAttribute('inert');
      el.sidebar.removeAttribute('aria-hidden');
    }
  }

  function setDrawer(open, restoreFocus) {
    var shouldOpen = !!open && isMobileDrawer();
    drawerOpen = shouldOpen;
    if (el.sidebar) el.sidebar.classList.toggle('is-open', shouldOpen);
    if (el.drawerScrim) el.drawerScrim.hidden = !shouldOpen;
    if (el.btnMenu) el.btnMenu.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false');
    document.body.classList.toggle('drawer-open', shouldOpen);
    if (shouldOpen) {
      syncDrawerA11y(true, true);
      // 强制一次样式计算，让抽屉进入可交互状态后再移入焦点。
      if (el.sidebar) void el.sidebar.offsetWidth;
      if (el.btnSidebarClose) el.btnSidebarClose.focus();
    } else {
      if (restoreFocus) focusMenuButton();
      syncDrawerA11y(isMobileDrawer(), false);
    }
  }

  function drawerFocusables() {
    if (!el.sidebar) return [];
    return $$('button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])', el.sidebar)
      .filter(function (node) {
        return node.getClientRects().length > 0;
      });
  }

  function trapDrawerFocus(e) {
    if (!drawerOpen || e.key !== 'Tab') return false;
    var items = drawerFocusables();
    if (!items.length) return false;
    var first = items[0];
    var last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
    return false;
  }

  function initDrawerWatcher() {
    syncDrawerA11y(isMobileDrawer(), false);
    if (!window.matchMedia) return;
    var mq = window.matchMedia('(max-width: 980px)');
    function sync() {
      if (!mq.matches && drawerOpen) setDrawer(false, false);
      else syncDrawerA11y(mq.matches, drawerOpen);
    }
    if (mq.addEventListener) mq.addEventListener('change', sync);
    else if (mq.addListener) mq.addListener(sync);
  }

  /* ------------------------------------------------------------------ *
   * 每日签到
   *   规则：当天成功入账任意一条记录 → 当天签到成功
   *   幂等：签到状态按"日期"存储，同一天反复入账/重复导入只保留一条，不重复计数
   *   注意：签到日 = 执行入账的那一天（自然日），不是记录里填的日期；
   *        补记昨天的账，签的仍然是今天。
   * ------------------------------------------------------------------ */

  function checkinSet() {
    var set = {};
    state.checkins.forEach(function (d) { set[d] = true; });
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

  // 记某天签到；已存在则原样返回 isNew:false（幂等的关键）
  function recordCheckin(dateISO) {
    var date = isISODate(dateISO) ? dateISO : todayISO();
    if (state.checkins.indexOf(date) >= 0) return { isNew: false, date: date };
    state.checkins.push(date);
    state.checkins.sort();
    return { isNew: true, date: date };
  }

  // 仅用于入账存储失败时回滚，撤销"刚签上的今天"
  function dropCheckin(dateISO) {
    var i = state.checkins.indexOf(dateISO);
    if (i >= 0) state.checkins.splice(i, 1);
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

  function checkinSummary() { return summarize(state.checkins); }

  /* ---- 本月实际记账天数 ----
     日均 = 本月支出 ÷ 本月有消费记录的自然日数。
     直接数 entries 里的日期，不依赖签到数据；这样删除记录或导入
     不带签到历史的备份后，日均仍然和账目保持一致。 */
  function entryDaysInMonth(ym) {
    var month = ym || selectedMonth();
    var seen = {};
    var days = 0;
    state.entries.forEach(function (e) {
      var d = entryDate(e);
      if (!d || d.slice(0, 7) !== month || seen[d]) return;
      seen[d] = true;
      days++;
    });
    return { days: days, month: month };
  }

  function renderCheckin() {
    if (!el.checkinGrid) return;
    var s = checkinSummary();
    var set = checkinSet();

    el.checkinBadge.textContent = s.checkedToday ? '今日已签到' : '今日未签到';
    el.checkinBadge.className = 'checkin-badge' + (s.checkedToday ? ' is-on' : '');
    el.checkinHint.textContent = s.checkedToday
      ? '今天已记过账，明天再来继续'
      : '今天记一笔，自动完成签到';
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
          return state.checkins.indexOf(todayISO()) >= 0;
        }
        return isISODate(dateISO) && state.checkins.indexOf(dateISO) >= 0;
      },
      history: function (limit) {
        var list = state.checkins.slice().reverse();   // 已升序，反转即新 → 旧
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
      // 按历史记录批量补签；dryRun:true 只预演不改数据
      backfill: function (opts) { return backfillCheckins(opts || {}); },
      // 单独验证某条日期字符串能被识别成什么，便于排查导入数据
      parseDate: function (raw) { return parseEntryDate(raw); }
    };
  }

  /* ------------------------------------------------------------------ *
   * 历史记录补签
   *   数据来源：本地账本 state.entries[].date（即 localStorage 里 xiaozhangben.v1 的 entries）
   *   识别格式：YYYY-MM-DD / YYYY/M/D / YYYY.M.D / YYYY年M月D日 / 上述写法带时间
   *             / 8 位数字 YYYYMMDD / 10 位(秒) 与 13 位(毫秒) 时间戳
   *             / 只有月日（M月D日、M-D、M/D）→ 按"最近一次"归年
   *   异常处理：缺失 / 无法识别 / 日期不存在 → 失败；未来日期、早于 2000 年 → 跳过或失败
   *   幂等：同一天多条记录只成功一次，其余记为"该日期已签到"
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

  function backfillCheckins(opts) {
    opts = opts || {};
    var dryRun = !!opts.dryRun;
    var today = todayISO();

    var report = {
      at: Date.now(),
      dryRun: dryRun,
      totalEntries: 0,
      totalDates: 0,
      success: [],
      skipped: [],
      failed: [],
      addedDays: 0,
      existedDays: 0,
      futureDays: 0
    };

    var seen = {};
    state.checkins.forEach(function (d) { seen[d] = true; });
    var dateSeen = {};

    // 按入账时间升序：同一天多条记录时，第一条算"成功"，其余算"该日期已签到"
    var list = state.entries.slice().sort(function (a, b) {
      return (a.createdAt || 0) - (b.createdAt || 0);
    });

    list.forEach(function (entry) {
      report.totalEntries++;
      var item = {
        id: entry.id || '',
        raw: entry.date === undefined || entry.date === null ? '' : String(entry.date),
        amount: Number(entry.amount) || 0,
        category: (CAT_MAP[entry.category] || CAT_MAP.other).name,
        note: entry.note || ''
      };

      var parsed = parseEntryDate(entry.date);
      if (!parsed.ok) {
        item.reason = parsed.reason === 'missing' ? '日期缺失'
          : (parsed.reason === 'invalid' ? '日期不存在（如 2 月 31 日）' : '无法识别的日期格式');
        report.failed.push(item);
        return;
      }

      item.date = parsed.date;
      if (!dateSeen[parsed.date]) {
        dateSeen[parsed.date] = true;
        report.totalDates++;
      }

      if (parsed.date > today) {
        item.reason = '未来日期，不能提前签到';
        report.futureDays++;
        report.skipped.push(item);
        return;
      }
      if (parsed.date < '2000-01-01') {
        item.reason = '早于 2000 年，疑似异常数据';
        report.failed.push(item);
        return;
      }
      if (seen[parsed.date]) {
        item.reason = '该日期已签到';
        report.existedDays++;
        report.skipped.push(item);
        return;
      }

      seen[parsed.date] = true;
      if (!dryRun) recordCheckin(parsed.date);
      report.addedDays++;
      report.success.push(item);
    });

    // 预演时按"假设已写入"算一次结果，方便看补签后的连续天数
    var after = dryRun ? state.checkins.concat(report.success.map(function (it) { return it.date; })) : state.checkins;
    report.after = summarize(after);
    return report;
  }

  /* ------------------------------------------------------------------ *
   * 补签报告
   * ------------------------------------------------------------------ */

  function stampText(ms) {
    var d = new Date(ms || Date.now());
    return (d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function reportGroup(title, items, hint) {
    if (!items.length) return '';
    // 按日期倒序展示，最多展开 20 条，避免一次塞太多 DOM
    var sorted = items.slice().sort(function (a, b) {
      var da = a.date || a.raw || '';
      var db = b.date || b.raw || '';
      return da < db ? 1 : (da > db ? -1 : 0);
    });
    var shown = sorted.slice(0, 20);
    var html = '<div class="ck-group"><h3><span>' + title + '</span><em>' + items.length +
      ' 条</em></h3><ul class="ck-list">';

    shown.forEach(function (it) {
      var left = it.date || it.raw || '（空）';
      var right = [];
      if (it.category) right.push(it.category);
      right.push(money(it.amount));
      if (it.reason) right.push(it.reason);
      else if (hint) right.push(hint);
      if (it.raw && it.date && it.raw !== it.date) right.push('原值 ' + it.raw);
      var text = right.join(' · ');
      html += '<li><span class="d">' + escapeHTML(left) + '</span>' +
        '<span class="r" title="' + escapeHTML(text) + '">' + escapeHTML(text) + '</span></li>';
    });

    html += '</ul>';
    if (items.length > shown.length) {
      html += '<p class="ck-more">只展开最近 ' + shown.length + ' 条，另有 ' + (items.length - shown.length) + ' 条省略</p>';
    }
    return html + '</div>';
  }

  function renderBackfillReport(report, mode) {
    var preview = mode === 'preview';
    el.ckModalTitle.textContent = preview ? '历史记录补签 · 预演' : '签到结果汇总';

    var html = '<p class="ck-src">数据来源：本地账本 <code>entries[].date</code>，共 ' + report.totalEntries +
      ' 条消费记录、' + report.totalDates + ' 个有效日期。<br>' +
      '识别格式：<code>YYYY-MM-DD</code>、<code>YYYY/M/D</code>、<code>YYYY年M月D日</code>、上述写法带时间、' +
      '8 位数字、10/13 位时间戳；只写月日时按最近一次归年。</p>';

    if (!report.totalEntries) {
      html += '<div class="empty"><strong>账本里还没有记录</strong>先记几笔账，再回来补签历史日期</div>';
      el.ckModalBody.innerHTML = html;
      return;
    }

    html += '<div class="ck-sum">' +
      '<div class="is-ok"><b>' + report.addedDays + '</b><span>' + (preview ? '待补签' : '补签成功') + '</span></div>' +
      '<div class="is-skip"><b>' + report.existedDays + '</b><span>已签到跳过</span></div>' +
      '<div class="is-skip"><b>' + report.futureDays + '</b><span>未来日期跳过</span></div>' +
      '<div class="is-fail"><b>' + report.failed.length + '</b><span>日期异常</span></div>' +
      '</div>';

    if (!preview) html += '<p class="ck-at">执行时间：' + escapeHTML(stampText(report.at)) + '</p>';

    html += reportGroup('成功', report.success, preview ? '将补签' : '已补签');
    html += reportGroup('跳过', report.skipped);
    html += reportGroup('失败', report.failed);

    html += '<p class="ck-after">补签后：累计 <b>' + report.after.total + '</b> 天 · 连续 <b>' +
      report.after.streak + '</b> 天 · 最长 <b>' + report.after.best + '</b> 天</p>';

    el.ckModalBody.innerHTML = html;
  }

  function syncBackfillButton(report) {
    if (backfillMode === 'done') {
      el.ckRun.disabled = false;
      el.ckRun.textContent = '重新扫描';
      return;
    }
    el.ckRun.disabled = !report || !report.addedDays;
    el.ckRun.textContent = (report && report.addedDays) ? '执行补签 ' + report.addedDays + ' 天' : '无需补签';
  }

  function openBackfill() {
    // 本次会话里已经跑过（含升级时自动跑）就直接看结果，否则先预演
    backfillMode = lastBackfillReport ? 'done' : 'preview';
    var report = lastBackfillReport || backfillCheckins({ dryRun: true });
    renderBackfillReport(report, backfillMode);
    syncBackfillButton(report);
    el.ckModal.hidden = false;
    if (!el.ckRun.disabled) el.ckRun.focus();
  }

  function closeBackfill() {
    el.ckModal.hidden = true;
  }

  function runBackfill() {
    // 已出结果时按钮变成"重新扫描"，只预演不动数据
    if (backfillMode === 'done') {
      lastBackfillReport = null;
      var preview = backfillCheckins({ dryRun: true });
      backfillMode = 'preview';
      renderBackfillReport(preview, 'preview');
      syncBackfillButton(preview);
      return;
    }

    var beforeCheckins = state.checkins.slice();
    var report = backfillCheckins({ dryRun: false });
    if (!save()) {
      state.checkins = beforeCheckins;
      lastBackfillReport = null;
      backfillMode = 'preview';
      var preview = backfillCheckins({ dryRun: true });
      renderAll();
      renderBackfillReport(preview, 'preview');
      syncBackfillButton(preview);
      return;
    }
    renderAll();

    lastBackfillReport = report;
    backfillMode = 'done';
    renderBackfillReport(report, 'done');
    syncBackfillButton(report);

    toast('补签完成：成功 ' + report.addedDays + ' 天，跳过 ' +
      (report.existedDays + report.futureDays) + ' 条，失败 ' + report.failed.length + ' 条');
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

  function saveEntry() {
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

    // 入账成功即视为当日签到；同一天再记多笔，这里返回 isNew:false，不会重复计数
    var ck = recordCheckin();

    if (!save()) {
      state.entries.pop();                // 存储失败就不要留下"幽灵记录"
      if (ck.isNew) dropCheckin(ck.date); // 签到状态一起回滚，避免"没记上却签到了"
      renderAll();
      return;
    }

    renderAll();
    setEntryTip('');

    // 重置：金额与备注清空，分类和日期保留（连续记同类账更快）
    if (el.entryAmount) el.entryAmount.value = '';
    updateAmountPreview();
    if (el.entryNote) el.entryNote.value = '';
    if (el.entryAmount) el.entryAmount.focus();

    toast('已记 ' + money(amount) + ' · ' + (CAT_MAP[state.entryCat] || CAT_MAP.other).name);
    if (ck.isNew) {
      toast('今日签到成功 · 连续 ' + checkinSummary().streak + ' 天');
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
    state.editingId = id;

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
  }

  function saveEditor() {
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
    var index = -1;
    for (var i = 0; i < state.entries.length; i++) {
      if (state.entries[i].id === id) { index = i; break; }
    }

    entry.amount = Math.round(check.value * 100) / 100;
    entry.note = (el.mNote.value || '').trim();
    entry.date = el.mDate.value;
    entry.time = el.mTime.value || '';
    entry.category = el.mCategory.value || 'other';
    entry.edited = true;

    if (!save()) {
      // 存储失败不关闭弹窗：内存记录回滚，输入内容保留，方便清理空间后重试。
      if (index >= 0) state.entries[index] = snapshot;
      return;
    }
    closeEditor();
    renderAll();
    toast('已保存修改');
  }

  function deleteEntry() {
    var id = state.editingId;
    if (!id) return;
    var entry = state.entries.filter(function (e) { return e.id === id; })[0];
    if (!entry) { closeEditor(); return; }
    var title = entry.merchant || entry.note || (CAT_MAP[entry.category] || CAT_MAP.other).name;
    if (!window.confirm('确定删除这条记录？\n' + entry.date + ' ' + title + ' ' + money(entry.amount))) return;

    var snapshot = JSON.parse(JSON.stringify(entry));
    state.entries = state.entries.filter(function (e) { return e.id !== id; });
    if (!save()) {
      state.entries.push(snapshot);
      renderAll();
      return;
    }
    closeEditor();
    renderAll();
    toast('已删除 ' + money(snapshot.amount), '', {
      label: '撤销',
      onClick: function () {
        // 撤销前再查一次 id，避免等待期间又导入/新建了同 id 的记录
        var exists = state.entries.some(function (e) { return e.id === snapshot.id; });
        if (exists) {
          toast('这条记录已经存在，无法撤销', 'warn');
          return;
        }
        state.entries.push(snapshot);
        if (!save()) {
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
      checkins: state.checkins,
      plans: state.plans
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '小账本-' + toISO(new Date()) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast('已导出 ' + state.entries.length + ' 条记录、' + state.plans.length + ' 项计划');
  }

  function downloadText(text, filename, type) {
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
        var text = String(reader.result);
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
      touchToday: false,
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
      var amt = Number(e.amount);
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
        amount: Math.round(amt * 100) / 100,
        merchant: String(e.merchant == null ? '' : e.merchant).trim().slice(0, 200),
        date: date,
        time: time,
        category: Object.prototype.hasOwnProperty.call(CAT_MAP, e.category) ? e.category : 'other',
        note: String(e.note == null ? '' : e.note).trim().slice(0, 200),
        source: 'manual',
        edited: !!e.edited,
        createdAt: created
      });
      exist[id] = true;
      report.added++;
      if (date === today) report.touchToday = true;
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

    var checkins = state.checkins.slice();
    if (data && Array.isArray(data.checkins)) {
      checkins = normalizeCheckins(checkins.concat(data.checkins));
    }
    report.mergedCheckins = checkins.length - state.checkins.length;
    if (report.touchToday && checkins.indexOf(today) < 0) {
      checkins.push(today);
      checkins.sort();
    }
    return {
      raw: lastSavedRaw,
      entries: entries,
      plans: plans,
      checkins: checkins,
      report: report
    };
  }

  function renderImportPreview(plan) {
    var r = plan.report;
    el.importModalTitle.textContent = '导入备份 · 确认合并';
    el.importModalBody.innerHTML =
      '<p class="import-note">这里只是预览，尚未修改账本。确认后会追加新记录与计划并合并签到，不会清空现有内容。</p>' +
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
      '<p class="import-note">将新增 ' + r.mergedCheckins + ' 天签到；记录金额须大于 0 且不超过 ¥1,000,000。' +
      (r.invalid || r.plansInvalid ? '<br>异常内容会被跳过，其余有效内容仍可确认导入。' : '') + '</p>';
    el.importRun.disabled = !r.added && !r.mergedCheckins && !r.touchToday && !r.plansAdded;
    el.importRun.textContent = el.importRun.disabled ? '没有可合并内容' : '确认合并';
    el.importModal.hidden = false;
    if (!el.importRun.disabled) el.importRun.focus();
    else $('[data-import-close]', el.importModal).focus();
  }

  function closeImport() {
    el.importModal.hidden = true;
    pendingImport = null;
  }

  function runImport() {
    var plan = pendingImport;
    if (!plan) return;
    if (plan.raw !== lastSavedRaw) {
      warnStorageConflict();
      closeImport();
      return;
    }

    var beforeEntries = state.entries;
    var beforeCheckins = state.checkins;
    var beforePlans = state.plans;
    var r = plan.report;
    var hadToday = state.checkins.indexOf(todayISO()) >= 0;
    state.entries = state.entries.concat(plan.entries);
    state.checkins = plan.checkins.slice();
    state.plans = state.plans.concat(plan.plans);
    if (!save()) {
      state.entries = beforeEntries;
      state.checkins = beforeCheckins;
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
    if (r.mergedCheckins) extra.push('合并 ' + r.mergedCheckins + ' 天签到');
    toast(msg + (extra.length ? ' · ' + extra.join(' · ') : ''), (r.invalid || r.plansInvalid) ? 'warn' : '');
    if (r.touchToday && !hadToday) {
      toast('今日签到成功 · 连续 ' + checkinSummary().streak + ' 天');
      flashCheckin();
    }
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
      state.entryCat = btn.dataset.cat;
      $$('.cat-pick', el.catPicker).forEach(function (b) {
        b.setAttribute('aria-checked', b === btn ? 'true' : 'false');
      });
      setEntryTip('');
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
      var quick = e.target.closest('[data-quick]');
      if (quick) {
        var q = quick.getAttribute('data-quick').split('|');
        el.entryAmount.value = q[0];
        updateAmountPreview();
        el.entryNote.value = q[2] || '';
        state.entryCat = q[1];
        $$('.cat-pick', el.catPicker).forEach(function (b) {
          b.setAttribute('aria-checked', b.getAttribute('data-cat') === q[1] ? 'true' : 'false');
        });
        setEntryTip('已填好，点「保存」入账');
        el.entryAmount.focus();
        el.entryAmount.select();
        return;
      }
      var row = e.target.closest('.row');
      if (row) openEditor(row.dataset.id);
    });
    if (el.listMore) {
      el.listMore.addEventListener('click', function (e) {
        var toggle = e.target.closest('[data-toggle-list]');
        if (!toggle) return;
        recordsExpanded = !recordsExpanded;
        renderList();
        var next = el.listMore.querySelector('[data-toggle-list]');
        if (next) next.focus({ preventScroll: true });
      });
    }
    el.recordList.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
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
    document.addEventListener('keydown', function (e) {
      if (drawerOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setDrawer(false, true);
          return;
        }
        trapDrawerFocus(e);
      }
      // 「/」快速跳到搜索框（不在输入框里、也没开弹窗时）
      if (e.key === '/' && el.modal.hidden && el.ckModal.hidden && el.importModal.hidden &&
          el.updateModal.hidden && el.closeConfirmModal.hidden &&
          (!el.settingsPop || el.settingsPop.hidden) &&
          !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) {
        e.preventDefault();
        el.searchInput.focus();
        return;
      }
      if (e.key === 'Escape' && !el.modal.hidden) closeEditor();
      if (e.key === 'Escape' && !el.ckModal.hidden) closeBackfill();
      if (e.key === 'Escape' && !el.importModal.hidden) closeImport();
      if (e.key === 'Escape' && !el.updateModal.hidden) closeUpdateModal();
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !el.modal.hidden) saveEditor();
    });
    el.mSave.addEventListener('click', saveEditor);
    el.mDelete.addEventListener('click', deleteEntry);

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
    $('#btnClear').addEventListener('click', function () {
      if (!state.entries.length && !state.checkins.length && !state.plans.length) {
        toast('数据已经是空的了');
        return;
      }
      var ok = window.confirm('确定清空全部 ' + state.entries.length + ' 条记录和 ' +
        state.checkins.length + ' 天签到记录，以及 ' + state.plans.length +
        ' 项计划？\n此操作不可恢复，建议先导出备份。');
      if (!ok) return;
      var beforeEntries = state.entries;
      var beforeCheckins = state.checkins;
      var beforePlans = state.plans;
      state.entries = [];
      state.checkins = [];
      state.plans = [];
      if (!save()) {
        state.entries = beforeEntries;
        state.checkins = beforeCheckins;
        state.plans = beforePlans;
        renderAll();
        return;
      }
      renderAll();
      toast('已清空账目、签到与计划');
    });

    // ---- 历史记录补签 ----
    el.btnBackfill.addEventListener('click', openBackfill);
    el.ckRun.addEventListener('click', runBackfill);
    $$('[data-ck-close]', el.ckModal).forEach(function (b) {
      b.addEventListener('click', closeBackfill);
    });
    el.ckModal.addEventListener('click', function (e) {
      if (e.target === el.ckModal) closeBackfill();
    });

    // ---- 页面导航与移动抽屉 ----
    [el.navLedger, el.navPlans].forEach(function (button) {
      if (!button) return;
      button.addEventListener('click', function () {
        setView(button.getAttribute('data-view'));
        if (drawerOpen) setDrawer(false, true);
      });
    });
    if (el.btnMenu) {
      el.btnMenu.addEventListener('click', function () { setDrawer(true, false); });
    }
    if (el.btnSidebarClose) {
      el.btnSidebarClose.addEventListener('click', function () { setDrawer(false, true); });
    }
    if (el.drawerScrim) {
      el.drawerScrim.addEventListener('click', function () { setDrawer(false, true); });
    }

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
      list.addEventListener('click', function (e) {
        var button = e.target.closest('[data-plan-delete]');
        var row = button && button.closest('[data-plan-id]');
        if (!button || !row) return;
        var id = row.getAttribute('data-plan-id');
        var plan = state.plans.filter(function (item) { return item.id === id; })[0];
        if (!plan) return;
        var preview = plan.text.length > 60 ? plan.text.slice(0, 60) + '…' : plan.text;
        if (!window.confirm('删除这项计划？\n' + preview + '\n此操作不可恢复。')) return;
        removePlan(id);
        if (el.planInput) el.planInput.focus();
      });
    });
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
    var width = Math.min(318, window.innerWidth - 24);
    var left = Math.min(Math.max(12, rect.left), window.innerWidth - width - 12);
    var bottom = Math.max(12, window.innerHeight - rect.top + 10);
    el.settingsPop.style.width = width + 'px';
    el.settingsPop.style.left = left + 'px';
    el.settingsPop.style.bottom = bottom + 'px';
    el.settingsPop.style.maxHeight = Math.max(160, rect.top - 24) + 'px';
  }

  function openSettingsPop() {
    if (!el.settingsPop || !el.btnSettings) return;
    closeThemePop();
    positionSettingsPop();
    el.settingsPop.hidden = false;
    el.btnSettings.setAttribute('aria-expanded', 'true');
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
   * Windows 桌面版：本地数据文案与软件更新
   * ------------------------------------------------------------------ */

  var updateUiBound = false;
  var updateUiState = null;
  var updateAutoPrompted = '';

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
    if (updateUiBound || !desktopBridge || !el.btnUpdate || !el.updateModal) return;
    updateUiBound = true;

    el.btnUpdate.addEventListener('click', function (e) {
      e.stopPropagation();
      openUpdateModal();
    });
    $$('[data-update-close]', el.updateModal).forEach(function (button) {
      button.addEventListener('click', closeUpdateModal);
    });
    el.updateModal.addEventListener('click', function (e) {
      if (e.target === el.updateModal) closeUpdateModal();
    });
    if (el.updateCheckBtn) {
      el.updateCheckBtn.addEventListener('click', function () {
        callDesktopUpdate(function () { return desktopBridge.checkForUpdates(); });
      });
    }
    if (el.updateDownloadBtn) {
      el.updateDownloadBtn.addEventListener('click', function () {
        callDesktopUpdate(function () { return desktopBridge.downloadUpdate(); });
      });
    }
    if (el.updateInstallBtn) {
      el.updateInstallBtn.addEventListener('click', function () {
        callDesktopUpdate(function () { return desktopBridge.installUpdate(); });
      });
    }
    if (el.updateReleaseBtn) {
      el.updateReleaseBtn.addEventListener('click', function () {
        Promise.resolve(desktopBridge.openReleasePage()).catch(function () {
          setUpdateStatus('无法打开发布页，请稍后重试。', 'bad');
        });
      });
    }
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
    if (el.helpDataNote) {
      el.helpDataNote.textContent = '账目保存在程序目录旁边的「账本数据」文件夹；更新不会清空，换设备前记得用「导出备份」（含签到和计划）。';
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
        el.dataNote.textContent = dataMessage;
      }
      if (desktopInfo.update) renderUpdateState(desktopInfo.update);
    }).catch(function () {
      setUpdateStatus('无法读取版本信息。', 'bad');
    });
  }

  function initStorageSync() {
    window.addEventListener('storage', function (e) {
      // key 为 null 表示另一个标签页执行了 localStorage.clear()
      if (e.key !== STORE_KEY && e.key !== null) return;
      warnStorageConflict();
    });
  }

  function init() {
    cacheDom();
    initTheme();
    initDesktop();
    installErrorReporting();
    load();
    initStorageSync();

    try {
      bindEvents();
      initDatePicker();
      initCategoryPicker();
      initTimePicker();
      initDefaultFilter();
      initDrawerWatcher();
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

    // 升级时按历史记录自动补签过就提示一下（明细见「历史补签」）
    if (lastBackfillReport) {
      setTimeout(function () {
        toast('已按历史记录自动补签 ' + lastBackfillReport.addedDays + ' 天');
      }, 600);
    }

    if (el.entryAmount) el.entryAmount.focus();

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
