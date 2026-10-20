/* ==========================================================================
   app.js —— 小账本主逻辑
   结构：常量 → 工具 → 存储 → 渲染 → 事件 → 初始化
   ========================================================================== */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * 常量
   * ------------------------------------------------------------------ */

  var CATS = [
    { id: 'food', name: '餐饮', color: '#e8833a' },
    { id: 'transport', name: '交通', color: '#3b82f6' },
    { id: 'shopping', name: '购物', color: '#a855f7' },
    { id: 'daily', name: '日用', color: '#14b8a6' },
    { id: 'fun', name: '娱乐', color: '#ec4899' },
    { id: 'medical', name: '医疗', color: '#ef4444' },
    { id: 'home', name: '住房', color: '#8b5cf6' },
    { id: 'comm', name: '通讯', color: '#0ea5e9' },
    { id: 'study', name: '学习', color: '#f59e0b' },
    { id: 'gift', name: '人情', color: '#f43f5e' },
    { id: 'other', name: '其他', color: '#94a3b8' }
  ];
  var CAT_MAP = {};
  CATS.forEach(function (c) { CAT_MAP[c.id] = c; });

  var WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  var STORE_KEY = 'xiaozhangben.v1';
  var RANGE_TEXT = { month: '本月', '7': '近 7 天', '30': '近 30 天', all: '全部', custom: '自定义范围' };

  var OCR = window.ReceiptOCR || null;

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
  function shiftDay(n) {
    var d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() + n);
    return d;
  }

  // ¥1,234.50 —— 手写千分位，避免 toLocaleString 在不同环境输出不一致
  function money(n) {
    var v = Math.round((Number(n) || 0) * 100) / 100;
    var parts = Math.abs(v).toFixed(2).split('.');
    var intPart = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (v < 0 ? '-' : '') + '¥' + intPart + '.' + parts[1];
  }
  function moneyPlain(n) {
    var v = Math.round((Number(n) || 0) * 100) / 100;
    var parts = Math.abs(v).toFixed(2).split('.');
    return parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + parts[1];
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
    entries: [],   // 已入账
    drafts: [],    // 待确认
    filter: { range: 'month', from: '', to: '', cats: [], q: '' },
    editingId: null
  };

  function load() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return;
      var data = JSON.parse(raw);
      if (data && Array.isArray(data.entries)) state.entries = data.entries;
      if (data && Array.isArray(data.drafts)) {
        // 上次识别进行到一半就被关闭/刷新，草稿会永久停在 parsing。
        // 这里统一改成"需要补全"，否则重新打开会看到一张永远转圈的卡片。
        state.drafts = data.drafts.map(function (d) {
          if (!d || typeof d !== 'object') return d;
          if (!d.fields) {
            d.fields = { amount: null, merchant: '', date: toISO(new Date()), time: '', category: 'other' };
          }
          if (d.status === 'parsing') {
            d.status = 'incomplete';
            d.warnings = ['上次识别未完成（页面已刷新或关闭），请补全后入账'];
          }
          return d;
        });
      }
    } catch (e) {
      console.warn('读取本地数据失败', e);
      toast('读取本地数据失败，已使用空账本', 'warn');
    }
  }

  function save() {
    var payload = JSON.stringify({ v: 1, entries: state.entries, drafts: state.drafts });
    try {
      localStorage.setItem(STORE_KEY, payload);
      return true;
    } catch (e) {
      // 空间不足：先丢最旧的截图缩略图（记录本身保留），再重试一次
      var dropped = releaseThumbs();
      if (dropped) {
        try {
          localStorage.setItem(STORE_KEY, JSON.stringify({ v: 1, entries: state.entries, drafts: state.drafts }));
          toast('存储空间不足，已清理 ' + dropped + ' 条旧截图（记录仍在）', 'warn');
          return true;
        } catch (e2) { /* 仍然失败，走下面的提示 */ }
      }
      toast('本地存储已满，建议先导出备份再清理旧记录', 'bad');
      return false;
    }
  }

  // 按时间从旧到新释放缩略图，返回释放条数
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
    el.heroAmount = $('#heroAmount');
    el.heroCount = $('#heroCount');
    el.heroAvg = $('#heroAvg');
    el.heroMax = $('#heroMax');
    el.heroTopCat = $('#heroTopCat');

    el.dropzone = $('#dropzone');
    el.fileInput = $('#fileInput');
    el.ocrHint = $('#ocrHint');
    el.btnOcrRetry = $('#btnOcrRetry');
    el.btnManual = $('#btnManual');

    el.draftSection = $('#draftSection');
    el.draftList = $('#draftList');
    el.draftCount = $('#draftCount');

    el.listSummary = $('#listSummary');
    el.recordList = $('#recordList');
    el.catRow = $('#catRow');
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

    el.modal = $('#modal');
    el.modalImg = $('#modalImg');
    el.mAmount = $('#mAmount');
    el.mMerchant = $('#mMerchant');
    el.mDate = $('#mDate');
    el.mTime = $('#mTime');
    el.mCategory = $('#mCategory');
    el.mNote = $('#mNote');
    el.mSave = $('#mSave');
    el.mDelete = $('#mDelete');

    el.toastWrap = $('#toastWrap');
    el.storeNote = $('#storeNote');
  }

  /* ------------------------------------------------------------------ *
   * Toast
   * ------------------------------------------------------------------ */

  function toast(msg, type) {
    if (!el.toastWrap) return;
    var node = document.createElement('div');
    node.className = 'toast' + (type ? ' ' + type : '');
    node.textContent = msg;
    el.toastWrap.appendChild(node);
    setTimeout(function () {
      node.style.transition = 'opacity .2s, transform .2s';
      node.style.opacity = '0';
      node.style.transform = 'translateY(6px)';
      setTimeout(function () { node.remove(); }, 220);
    }, 2600);
  }

  /* ------------------------------------------------------------------ *
   * 筛选
   * ------------------------------------------------------------------ */

  function rangeBounds(range, customFrom, customTo) {
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    if (range === 'all') return { from: '', to: '' };
    if (range === 'custom') return { from: customFrom || '', to: customTo || '' };
    if (range === 'month') {
      return { from: toISO(new Date(today.getFullYear(), today.getMonth(), 1)), to: '' };
    }
    var days = range === '7' ? 6 : 29;
    var start = new Date(today.getTime() - days * 86400000);
    return { from: toISO(start), to: '' };
  }

  function getFiltered() {
    var f = state.filter;
    var b = rangeBounds(f.range, f.from, f.to);
    var q = f.q.trim().toLowerCase();

    return state.entries
      .filter(function (e) {
        if (b.from && e.date < b.from) return false;
        if (b.to && e.date > b.to) return false;
        if (f.cats.length && f.cats.indexOf(e.category) < 0) return false;
        if (q) {
          var hay = ((e.merchant || '') + ' ' + (e.note || '') + ' ' + (e.categoryName || '')).toLowerCase();
          if (hay.indexOf(q) < 0) return false;
        }
        return true;
      })
      .sort(function (a, b2) {
        var k1 = (b2.date || '') + ' ' + (b2.time || '00:00');
        var k2 = (a.date || '') + ' ' + (a.time || '00:00');
        if (k1 !== k2) return k1 < k2 ? -1 : 1;
        return (b2.createdAt || 0) - (a.createdAt || 0);
      });
  }

  /* ------------------------------------------------------------------ *
   * 渲染：概览
   * ------------------------------------------------------------------ */

  function renderHero() {
    var b = rangeBounds('month');
    var list = state.entries.filter(function (e) { return (!b.from || e.date >= b.from) && (!b.to || e.date <= b.to); });
    var total = list.reduce(function (s, e) { return s + (Number(e.amount) || 0); }, 0);
    var max = list.reduce(function (s, e) { return Math.max(s, Number(e.amount) || 0); }, 0);

    var today = new Date();
    var daysPassed = today.getDate();
    var avg = daysPassed > 0 ? total / daysPassed : 0;

    el.heroAmount.textContent = money(total);
    el.heroCount.textContent = String(list.length);
    el.heroAvg.textContent = money(avg);
    el.heroMax.textContent = money(max);

    if (!list.length) {
      el.heroTopCat.textContent = '还没有本月记录';
      return;
    }
    var byCat = {};
    list.forEach(function (e) {
      byCat[e.category] = (byCat[e.category] || 0) + (Number(e.amount) || 0);
    });
    var topId = Object.keys(byCat).sort(function (a, c) { return byCat[c] - byCat[a]; })[0];
    var cat = CAT_MAP[topId] || CAT_MAP.other;
    var pct = total > 0 ? Math.round((byCat[topId] / total) * 100) : 0;
    el.heroTopCat.textContent = '花得最多：' + cat.name + ' ' + pct + '%';
  }

  /* ------------------------------------------------------------------ *
   * 渲染：待确认
   * ------------------------------------------------------------------ */

  var STATUS_META = {
    parsing: { text: '识别中', cls: 'badge-info' },
    ready: { text: '识别完成', cls: '' },
    incomplete: { text: '信息不全', cls: 'badge-warn' },
    error: { text: '识别失败', cls: 'badge-bad' },
    manual: { text: '手动录入', cls: 'badge-info' }
  };

  function catOptions(selected) {
    return CATS.map(function (c) {
      return '<option value="' + c.id + '"' + (c.id === selected ? ' selected' : '') + '>' + c.name + '</option>';
    }).join('');
  }

  function draftCard(d) {
    var node = document.createElement('article');
    node.className = 'draft' + (d.status === 'error' ? ' is-error' : '');
    node.dataset.id = d.id;

    var meta = STATUS_META[d.status] || STATUS_META.parsing;
    var f = d.fields || {};
    var isParsing = d.status === 'parsing';
    var amountMissing = !isParsing && !(Number(f.amount) > 0);

    var thumbHTML = d.thumb
      ? '<img src="' + d.thumb + '" alt="消费截图预览">'
      : '<div class="ph">' + (isParsing ? '处理中' : '无截图') + '</div>';
    if (isParsing) thumbHTML += '<div class="thumb-mask"><span data-dyn-label>0%</span></div>';

    var headHTML = '<span class="badge ' + meta.cls + '">' + meta.text + '</span>';
    if (!isParsing && d.status !== 'manual') {
      headHTML += '<span class="conf">置信度 ' + Math.round((d.confidence || 0) * 100) + '%</span>';
    }

    var bodyHTML;
    if (isParsing) {
      bodyHTML =
        '<div class="draft-head">' + headHTML + '<span class="conf" data-dyn-phase>准备中…</span></div>' +
        '<div class="progress"><i></i></div>' +
        '<p class="draft-msg ok">正在读取截图文字，首次使用需下载中文模型</p>' +
        '<div class="draft-actions">' +
          '<div class="spacer"></div>' +
          '<button type="button" class="btn btn-ghost btn-sm danger-text" data-act="drop">取消</button>' +
        '</div>';
    } else {
      var msg = '';
      var msgCls = 'ok';
      if (d.status === 'error') {
        msg = '未能读取图片文字' + (d.error ? '（' + escapeHTML(d.error) + '）' : '') + '，请手动填写或重新上传更清晰的截图';
        msgCls = 'bad';
      } else if (d.warnings && d.warnings.length) {
        msg = d.warnings.join('；');
        msgCls = d.status === 'incomplete' ? 'bad' : '';
      } else {
        msg = '识别结果请核对后入账';
      }

      bodyHTML =
        '<div class="draft-head">' + headHTML + '</div>' +
        '<div class="draft-form">' +
          '<label class="field amount' + (amountMissing ? ' missing' : '') + '"><span>金额</span>' +
            '<input type="number" step="0.01" min="0" inputmode="decimal" data-key="amount" placeholder="0.00" value="' +
            (f.amount != null && f.amount !== '' ? escapeHTML(f.amount) : '') + '"></label>' +
          '<label class="field"><span>商户</span>' +
            '<input type="text" maxlength="40" data-key="merchant" placeholder="未识别" value="' + escapeHTML(f.merchant || '') + '"></label>' +
          '<label class="field"><span>日期</span>' +
            '<input type="date" data-key="date" value="' + escapeHTML(f.date || toISO(new Date())) + '"></label>' +
          '<label class="field"><span>类别</span>' +
            '<select data-key="category">' + catOptions(f.category || 'other') + '</select></label>' +
        '</div>' +
        '<p class="draft-msg ' + msgCls + '">' + msg + '</p>' +
        '<div class="draft-actions">' +
          '<button type="button" class="btn btn-primary btn-sm" data-act="confirm">确认入账</button>' +
          (d.raw ? '<button type="button" class="btn btn-ghost btn-sm" data-act="raw" aria-expanded="false">查看原文</button>' : '') +
          '<div class="spacer"></div>' +
          '<button type="button" class="btn btn-ghost btn-sm danger-text" data-act="drop">丢弃</button>' +
        '</div>' +
        (d.raw ? '<div class="raw-box" hidden>' + escapeHTML(d.raw) + '</div>' : '');
    }

    node.innerHTML =
      '<div class="draft-thumb">' + thumbHTML + '</div>' +
      '<div class="draft-body">' + bodyHTML + '</div>';

    // ---- 交互 ----
    $$('input[data-key], select[data-key]', node).forEach(function (input) {
      var key = input.dataset.key;
      input.addEventListener('input', function () {
        var v = input.value;
        if (key === 'amount') {
          d.fields.amount = v === '' ? null : Number(v);
          var wrap = input.closest('.field');
          if (wrap) wrap.classList.toggle('missing', !(Number(v) > 0));
        } else {
          d.fields[key] = v;
        }
        saveSoon();
      });
      input.addEventListener('change', function () {
        if (key === 'category') d.fields.category = input.value;
        save();
      });
    });

    var btnRaw = $('[data-act="raw"]', node);
    if (btnRaw) {
      btnRaw.addEventListener('click', function () {
        var box = $('.raw-box', node);
        if (!box) return;
        box.hidden = !box.hidden;
        btnRaw.setAttribute('aria-expanded', box.hidden ? 'false' : 'true');
        btnRaw.textContent = box.hidden ? '查看原文' : '收起原文';
      });
    }

    // 注意：识别中的卡片没有「确认入账」按钮，这里必须判空，
    // 否则渲染一张 parsing 状态的草稿会抛 null.addEventListener 并中断整页
    var btnConfirm = $('[data-act="confirm"]', node);
    if (btnConfirm) {
      btnConfirm.addEventListener('click', function () {
        if (d.status === 'parsing') { toast('请等待识别完成'); return; }
        commitDraft(d.id);
      });
    }
    var btnDrop = $('[data-act="drop"]', node);
    if (btnDrop) {
      btnDrop.addEventListener('click', function () {
        dropDraft(d.id);
      });
    }

    return node;
  }

  function renderDrafts() {
    if (!el.draftList) return;
    el.draftList.innerHTML = '';
    var failed = 0;
    state.drafts.forEach(function (d) {
      // 单张草稿结构异常不应连累其它草稿
      try {
        el.draftList.appendChild(draftCard(d));
      } catch (e) {
        failed++;
        console.error('[草稿渲染失败]', d && d.id, e);
      }
    });
    if (failed && !renderDrafts.reported) {
      renderDrafts.reported = true;
      toast(failed + ' 条待确认记录结构异常，已跳过（可点「丢弃」清理）', 'warn');
    }
    el.draftCount.textContent = String(state.drafts.length);
    el.draftSection.hidden = state.drafts.length === 0;
  }

  function refreshDraft(id) {
    var d = state.drafts.filter(function (x) { return x.id === id; })[0];
    if (!d) return;
    var old = $('.draft[data-id="' + id + '"]', el.draftList);
    var fresh = draftCard(d);
    if (old) old.replaceWith(fresh);
    else el.draftList.appendChild(fresh);
    el.draftCount.textContent = String(state.drafts.length);
    el.draftSection.hidden = state.drafts.length === 0;
  }

  function setDraftProgress(d, info) {
    var node = $('.draft[data-id="' + d.id + '"]', el.draftList);
    if (!node) return;
    var pct = Math.round((info.progress || 0) * 100);
    var bar = $('.progress > i', node);
    var label = $('[data-dyn-label]', node);
    var phase = $('[data-dyn-phase]', node);
    if (bar) bar.style.width = pct + '%';
    if (label) label.textContent = pct + '%';
    if (phase) phase.textContent = (info.phase || '识别中') + ' ' + pct + '%';
  }

  /* ------------------------------------------------------------------ *
   * 渲染：类别筛选 chips
   * ------------------------------------------------------------------ */

  function renderCatChips() {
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
   * 渲染：明细列表
   * ------------------------------------------------------------------ */

  function renderList() {
    var list = getFiltered();
    var total = list.reduce(function (s, e) { return s + (Number(e.amount) || 0); }, 0);

    el.listSummary.textContent = state.entries.length
      ? '筛选出 ' + list.length + ' 笔 · 合计 ' + money(total)
      : '共 0 笔';

    if (!list.length) {
      el.recordList.innerHTML = state.entries.length
        ? '<div class="empty"><strong>当前筛选条件下没有记录</strong>换个时间范围或类别试试</div>'
        : '<div class="empty"><strong>还没有记账</strong>上传一张消费截图，或点击「手动记一笔」开始</div>';
      return;
    }

    // 按日期分组
    var groups = [];
    var map = {};
    list.forEach(function (e) {
      var key = e.date;
      if (!map[key]) {
        map[key] = { date: key, items: [], total: 0 };
        groups.push(map[key]);
      }
      map[key].items.push(e);
      map[key].total += Number(e.amount) || 0;
    });

    var html = groups.map(function (g) {
      var rows = g.items.map(function (e) {
        var cat = CAT_MAP[e.category] || CAT_MAP.other;
        var sub = cat.name + (e.time ? ' · ' + e.time : '') + (e.note ? ' · ' + escapeHTML(e.note) : '');
        if (e.source === 'ocr' && e.edited) sub += ' · 已修正';
        return '<li class="row" data-id="' + e.id + '" tabindex="0" role="button" aria-label="编辑 ' +
          escapeHTML(e.merchant || cat.name) + ' ' + money(e.amount) + '">' +
          '<span class="row-dot" style="background:' + cat.color + '" aria-hidden="true"></span>' +
          '<span class="row-main">' +
            '<span class="row-title">' + escapeHTML(e.merchant || '未命名消费') + '</span>' +
            '<span class="row-sub">' + sub + '</span>' +
          '</span>' +
          '<span class="row-amt"><span class="cur">¥</span>' + moneyPlain(e.amount) + '</span>' +
        '</li>';
      }).join('');

      return '<div class="day-group">' +
        '<div class="day-head"><span>' + dayLabel(g.date) + '</span>' +
        '<span class="d-total">' + money(g.total) + '</span></div>' +
        '<ul class="rows">' + rows + '</ul>' +
      '</div>';
    }).join('');

    el.recordList.innerHTML = html;
  }

  /* ------------------------------------------------------------------ *
   * 渲染：统计
   * ------------------------------------------------------------------ */

  function renderStats() {
    var list = getFiltered();
    var total = list.reduce(function (s, e) { return s + (Number(e.amount) || 0); }, 0);

    el.statsScope.textContent = RANGE_TEXT[state.filter.range] || '本月';
    el.statsTotal.textContent = money(total);
    el.statsCount.textContent = list.length + ' 笔';

    // --- 类别占比 ---
    var byCat = {};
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

    // 超过 5 项合并为「其他」
    if (items.length > 5) {
      var head = items.slice(0, 4);
      var rest = items.slice(4);
      var restSum = rest.reduce(function (s, x) { return s + x.value; }, 0);
      head.push({ id: 'others', name: '其他 ' + rest.length + ' 类', color: '#cbd5e1', value: restSum });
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

    renderBars();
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

  function renderBars() {
    var days = 14;
    var buckets = [];
    for (var i = days - 1; i >= 0; i--) {
      var d = shiftDay(-i);
      buckets.push({ iso: toISO(d), day: d.getDate(), value: 0 });
    }
    var idx = {};
    buckets.forEach(function (b) { idx[b.iso] = b; });
    state.entries.forEach(function (e) {
      if (idx[e.date]) idx[e.date].value += Number(e.amount) || 0;
    });

    var max = buckets.reduce(function (m, b) { return Math.max(m, b.value); }, 0);
    // 用平方根比例尺：房租这类大额不会把日常小额压成一条线
    var scale = max > 0 ? Math.sqrt(max) : 1;
    el.bars.innerHTML = buckets.map(function (b) {
      var h = b.value > 0 ? Math.max(7, Math.round((Math.sqrt(b.value) / scale) * 100)) : 3;
      var cls = b.value > 0 ? '' : ' zero';
      return '<div class="bar' + cls + '" title="' + b.iso + '：' + money(b.value) + '">' +
        '<i style="height:' + h + '%"></i><span>' + b.day + '</span></div>';
    }).join('');
  }

  // 单块渲染失败不应拖垮整页：各自 try/catch，互不影响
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
    safeRender('概览', renderHero);
    safeRender('待确认', renderDrafts);
    safeRender('明细', renderList);
    safeRender('统计', renderStats);
  }

  /* ------------------------------------------------------------------ *
   * 草稿操作
   * ------------------------------------------------------------------ */

  function commitDraft(id) {
    var d = state.drafts.filter(function (x) { return x.id === id; })[0];
    if (!d) return;
    var amount = Number(d.fields.amount);
    if (!isFinite(amount) || amount <= 0) {
      toast('请先填写有效金额', 'warn');
      var input = $('.draft[data-id="' + id + '"] input[data-key="amount"]');
      if (input) { input.focus(); input.select(); }
      return;
    }

    var entry = {
      id: d.id,
      amount: Math.round(amount * 100) / 100,
      merchant: (d.fields.merchant || '').trim() || '未命名消费',
      date: d.fields.date || toISO(new Date()),
      time: d.fields.time || '',
      category: d.fields.category || 'other',
      note: d.note || '',
      thumb: d.thumb || '',
      raw: d.raw || '',
      source: d.thumb ? 'ocr' : 'manual',
      edited: !!d.edited,
      createdAt: Date.now()
    };

    state.entries.push(entry);
    state.drafts = state.drafts.filter(function (x) { return x.id !== id; });
    save();
    renderAll();
    toast('已入账 ' + money(entry.amount) + ' · ' + (CAT_MAP[entry.category] || CAT_MAP.other).name);
  }

  function dropDraft(id) {
    state.drafts = state.drafts.filter(function (x) { return x.id !== id; });
    save();
    renderAll();
  }

  function addManualDraft() {
    var d = {
      id: uid(),
      thumb: '',
      status: 'manual',
      progress: 1,
      raw: '',
      confidence: 1,
      warnings: [],
      fields: { amount: null, merchant: '', date: toISO(new Date()), time: '', category: 'other' }
    };
    state.drafts.unshift(d);
    save();
    safeRender('待确认', renderDrafts);
    el.draftSection.hidden = false;
    var input = $('.draft[data-id="' + d.id + '"] input[data-key="amount"]');
    if (input) {
      input.focus();
      el.draftSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  /* ------------------------------------------------------------------ *
   * 图片处理
   * ------------------------------------------------------------------ */

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('图片无法读取')); };
      img.src = src;
    });
  }

  function drawToDataUrl(img, maxSize, quality, upscaleIfBelow) {
    var w = img.naturalWidth || img.width;
    var h = img.naturalHeight || img.height;
    var maxDim = Math.max(w, h);
    var scale = 1;

    if (upscaleIfBelow && maxDim < upscaleIfBelow) {
      // 只用整数倍放大。实测 1.25 倍这类分数缩放会把大字号数字的笔画插值糊掉，
      // Tesseract 会整行漏识别（金额直接丢失），2 倍则完全正常。
      scale = 2;
    } else if (maxDim > maxSize) {
      scale = maxSize / maxDim;
    }

    var cw = Math.max(1, Math.round(w * scale));
    var ch = Math.max(1, Math.round(h * scale));

    var canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cw, ch);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, cw, ch);
    return canvas.toDataURL('image/jpeg', quality);
  }

  async function fileToImages(file) {
    var url = URL.createObjectURL(file);
    try {
      var img = await loadImage(url);
      return {
        full: drawToDataUrl(img, 1800, 0.9, 700),    // 供 OCR 与查看：低于 700px 才放大，且只用 2 倍
        thumb: drawToDataUrl(img, 420, 0.6, 0)       // 入库缩略图
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /* ------------------------------------------------------------------ *
   * 上传 → 识别 流程
   * ------------------------------------------------------------------ */

  var queueBusy = false;

  async function handleFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []).filter(function (f) {
      return /^image\//.test(f.type) || /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name);
    });
    if (!files.length) {
      toast('请选择图片文件', 'warn');
      return;
    }
    if (queueBusy) toast('上一批还在处理，已加入队列');
    warmupOcr();

    for (var i = 0; i < files.length; i++) {
      await processOne(files[i]);
    }
  }

  async function processOne(file) {
    var images;
    try {
      images = await fileToImages(file);
    } catch (e) {
      toast('图片读取失败：' + e.message, 'bad');
      return;
    }

    var draft = {
      id: uid(),
      thumb: images.thumb,
      status: 'parsing',
      progress: 0,
      raw: '',
      confidence: 0,
      warnings: [],
      fields: { amount: null, merchant: '', date: toISO(new Date()), time: '', category: 'other' }
    };
    state.drafts.unshift(draft);
    save();
    safeRender('待确认', renderDrafts);

    queueBusy = true;
    try {
      if (!OCR) throw new Error('识别模块未加载');

      var res = await OCR.recognize(images.full, function (info) {
        setDraftProgress(draft, info);
      });

      // 用户可能在识别途中丢弃了这条
      if (!state.drafts.some(function (x) { return x.id === draft.id; })) return;

      var parsed = OCR.extractBill(res.text, { now: new Date() });
      draft.raw = res.text.trim();
      draft.fields = parsed.fields;
      draft.warnings = parsed.warnings;
      draft.confidence = parsed.confidence;
      draft.status = Number(parsed.fields.amount) > 0 ? 'ready' : 'incomplete';
      draft.progress = 1;

      if (!draft.raw) {
        draft.status = 'error';
        draft.error = '图片中没有识别到文字';
      }
    } catch (err) {
      if (!state.drafts.some(function (x) { return x.id === draft.id; })) return;
      draft.status = 'error';
      draft.error = (err && err.message) ? err.message : '识别失败';
      draft.fields.date = toISO(new Date());
    } finally {
      queueBusy = false;
      save();
      refreshDraft(draft.id);
    }
  }

  /* ------------------------------------------------------------------ *
   * 编辑弹窗
   * ------------------------------------------------------------------ */

  function openEditor(id) {
    var entry = state.entries.filter(function (e) { return e.id === id; })[0];
    if (!entry) return;
    state.editingId = id;

    el.mCategory.innerHTML = catOptions(entry.category);
    el.mAmount.value = entry.amount;
    el.mMerchant.value = entry.merchant || '';
    el.mDate.value = entry.date || toISO(new Date());
    el.mTime.value = entry.time || '';
    el.mNote.value = entry.note || '';

    if (entry.thumb) {
      el.modalImg.innerHTML = '<img src="' + entry.thumb + '" alt="消费截图">';
      el.modalImg.hidden = false;
    } else {
      el.modalImg.innerHTML = '';
      el.modalImg.hidden = true;
    }

    el.modal.hidden = false;
    el.mAmount.focus();
    el.mAmount.select();
  }

  function closeEditor() {
    el.modal.hidden = true;
    state.editingId = null;
  }

  function saveEditor() {
    var id = state.editingId;
    var entry = state.entries.filter(function (e) { return e.id === id; })[0];
    if (!entry) { closeEditor(); return; }

    var amount = Number(el.mAmount.value);
    if (!isFinite(amount) || amount <= 0) {
      toast('请输入有效金额', 'warn');
      el.mAmount.focus();
      return;
    }
    if (!el.mDate.value) {
      toast('请选择日期', 'warn');
      el.mDate.focus();
      return;
    }

    entry.amount = Math.round(amount * 100) / 100;
    entry.merchant = (el.mMerchant.value || '').trim() || '未命名消费';
    entry.date = el.mDate.value;
    entry.time = el.mTime.value || '';
    entry.category = el.mCategory.value || 'other';
    entry.note = (el.mNote.value || '').trim();
    entry.edited = true;

    save();
    closeEditor();
    renderAll();
    toast('已保存修改');
  }

  function deleteEntry() {
    var id = state.editingId;
    if (!id) return;
    var entry = state.entries.filter(function (e) { return e.id === id; })[0];
    if (!entry) { closeEditor(); return; }
    if (!window.confirm('确定删除这条记录？\n' + entry.date + ' ' + entry.merchant + ' ' + money(entry.amount))) return;

    state.entries = state.entries.filter(function (e) { return e.id !== id; });
    save();
    closeEditor();
    renderAll();
    toast('已删除');
  }

  /* ------------------------------------------------------------------ *
   * 导入 / 导出
   * ------------------------------------------------------------------ */

  function exportData() {
    var payload = {
      app: '小账本',
      version: 1,
      exportedAt: new Date().toISOString(),
      entries: state.entries,
      drafts: state.drafts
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
    toast('已导出 ' + state.entries.length + ' 条记录');
  }

  function importData(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var data = JSON.parse(String(reader.result));
        var incoming = Array.isArray(data) ? data : (data.entries || []);
        if (!Array.isArray(incoming)) throw new Error('文件格式不正确');
        var exist = {};
        state.entries.forEach(function (e) { exist[e.id] = true; });
        var added = 0;
        incoming.forEach(function (e) {
          if (!e || !e.id || exist[e.id]) return;
          var amt = Number(e.amount);
          if (!isFinite(amt) || amt <= 0) return;
          state.entries.push({
            id: e.id,
            amount: Math.round(amt * 100) / 100,
            merchant: e.merchant || '未命名消费',
            date: e.date || toISO(new Date()),
            time: e.time || '',
            category: CAT_MAP[e.category] ? e.category : 'other',
            note: e.note || '',
            thumb: e.thumb || '',
            raw: e.raw || '',
            source: e.source || 'manual',
            edited: !!e.edited,
            createdAt: e.createdAt || Date.now()
          });
          exist[e.id] = true;
          added++;
        });
        save();
        renderAll();
        toast(added ? '已导入 ' + added + ' 条记录' : '没有新增记录（可能已存在）');
      } catch (err) {
        toast('导入失败：' + err.message, 'bad');
      }
    };
    reader.readAsText(file);
  }

  /* ------------------------------------------------------------------ *
   * 事件绑定
   * ------------------------------------------------------------------ */

  function bindEvents() {
    // ---- 上传 ----
    el.dropzone.addEventListener('click', function () {
      warmupOcr();          // 让模型下载与用户选图并行
      el.fileInput.click();
    });
    el.dropzone.addEventListener('keydown', function (e) {
      // 焦点在内部按钮上时，把键盘事件留给按钮
      if (e.target && e.target.closest && e.target.closest('button')) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        el.fileInput.click();
      }
    });

    // 手动重试识别引擎（按钮在上传区内，必须阻止冒泡，否则会连带弹出选图框）
    if (el.btnOcrRetry) {
      el.btnOcrRetry.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        retryOcr();
      });
    }
    el.fileInput.addEventListener('change', function () {
      handleFiles(el.fileInput.files);
      el.fileInput.value = '';
    });

    ['dragenter', 'dragover'].forEach(function (t) {
      el.dropzone.addEventListener(t, function (e) {
        e.preventDefault();
        e.stopPropagation();
        el.dropzone.classList.add('is-over');
      });
    });
    ['dragleave', 'dragend'].forEach(function (t) {
      el.dropzone.addEventListener(t, function (e) {
        e.preventDefault();
        el.dropzone.classList.remove('is-over');
      });
    });
    el.dropzone.addEventListener('drop', function (e) {
      e.preventDefault();
      e.stopPropagation();
      el.dropzone.classList.remove('is-over');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        handleFiles(e.dataTransfer.files);
      }
    });
    // 防止拖到页面其它地方时浏览器直接打开图片
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });

    // ---- 粘贴 ----
    document.addEventListener('paste', function (e) {
      if (!e.clipboardData) return;
      var files = e.clipboardData.files;
      if (files && files.length) {
        handleFiles(files);
        return;
      }
      var items = e.clipboardData.items || [];
      var imgs = [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].type.indexOf('image') === 0) {
          var f = items[i].getAsFile();
          if (f) imgs.push(f);
        }
      }
      if (imgs.length) handleFiles(imgs);
    });

    el.btnManual.addEventListener('click', function (e) {
      e.stopPropagation();
      addManualDraft();
    });

    // ---- 筛选：时间 ----
    $$('.chip[data-range]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.filter.range = btn.dataset.range;
        $$('.chip[data-range]').forEach(function (b) {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        el.customRange.hidden = btn.dataset.range !== 'custom';
        if (btn.dataset.range === 'custom') {
          if (!el.dateFrom.value) el.dateFrom.value = toISO(new Date(Date.now() - 30 * 86400000));
          if (!el.dateTo.value) el.dateTo.value = toISO(new Date());
          state.filter.from = el.dateFrom.value;
          state.filter.to = el.dateTo.value;
        }
        renderList();
        renderStats();
      });
    });
    [el.dateFrom, el.dateTo].forEach(function (input) {
      input.addEventListener('change', function () {
        state.filter.from = el.dateFrom.value;
        state.filter.to = el.dateTo.value;
        renderList();
        renderStats();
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
      renderCatChips();
      renderList();
      renderStats();
    });

    // ---- 搜索 ----
    el.searchInput.addEventListener('input', debounce(function () {
      state.filter.q = el.searchInput.value;
      renderList();
      renderStats();
    }, 180));

    // ---- 列表点击编辑 ----
    el.recordList.addEventListener('click', function (e) {
      var row = e.target.closest('.row');
      if (row) openEditor(row.dataset.id);
    });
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
      if (e.key === 'Escape' && !el.modal.hidden) closeEditor();
      // Ctrl/Cmd + Enter 快速保存
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !el.modal.hidden) saveEditor();
    });
    el.mSave.addEventListener('click', saveEditor);
    el.mDelete.addEventListener('click', deleteEntry);
    el.mAmount.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') saveEditor();
    });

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
    $('#btnClear').addEventListener('click', function () {
      if (!state.entries.length && !state.drafts.length) {
        toast('账本已经是空的了');
        return;
      }
      var ok = window.confirm('确定清空全部 ' + state.entries.length + ' 条记录和 ' +
        state.drafts.length + ' 条待确认草稿？\n此操作不可恢复，建议先导出备份。');
      if (!ok) return;
      state.entries = [];
      state.drafts = [];
      save();
      renderAll();
      toast('已清空');
    });
  }

  /* ------------------------------------------------------------------ *
   * 初始化
   * ------------------------------------------------------------------ */

  var ocrWarmed = false;
  function warmupOcr(force) {
    if (!OCR || !OCR.warmup) return Promise.resolve();
    if (ocrWarmed && !force) return Promise.resolve();
    ocrWarmed = true;
    return Promise.resolve(OCR.warmup()).catch(function () { return null; });
  }

  // 把引擎加载状态实时渲染到上传区的提示行
  function renderOcrStatus(st) {
    if (!el.ocrHint || !st) return;
    var pct = Math.round((st.progress || 0) * 100);
    var text = st.text || '';
    var cls = 'dz-hint';
    var canRetry = false;

    switch (st.phase) {
      case 'ready':
        text = '识别引擎已就绪';
        cls = 'dz-hint ok';
        break;
      case 'failed':
        text = '识别引擎未就绪：' + text;
        cls = 'dz-hint warn';
        canRetry = true;
        break;
      case 'idle':
        text = '正在准备识别引擎…';
        break;
      case 'model':
        text = text + '（约 1.7MB）' + (pct > 0 ? ' ' + pct + '%' : '');
        break;
      default:
        text = text + (pct > 0 ? ' ' + pct + '%' : '…');
    }

    el.ocrHint.textContent = text;
    el.ocrHint.className = cls;
    if (el.btnOcrRetry) el.btnOcrRetry.hidden = !canRetry;
  }

  function initOcrHint() {
    if (!el.ocrHint) return;
    if (!OCR || !OCR.onStatus) {
      el.ocrHint.textContent = '识别组件缺失，仍可手动记账';
      el.ocrHint.className = 'dz-hint warn';
      return;
    }
    OCR.onStatus(renderOcrStatus);
    OCR.ensureEngine()
      .then(function () { return warmupOcr(); })
      .catch(function () { /* 失败状态已由 onStatus 呈现，这里不重复提示 */ });
  }

  // 手动重试：清掉失败状态后重新走一遍加载
  function retryOcr() {
    if (!OCR) return;
    ocrWarmed = false;
    if (OCR.reset) OCR.reset();
    if (el.btnOcrRetry) el.btnOcrRetry.hidden = true;
    OCR.ensureEngine()
      .then(function () { return warmupOcr(true); })
      .catch(function () { });
  }

  function initDefaultFilter() {
    var btn = $('.chip[data-range="month"]');
    if (btn) btn.setAttribute('aria-pressed', 'true');
  }

  // 把未捕获的脚本错误显性化，避免出现"点了没反应但什么都没有"的情况
  function installErrorReporting() {
    var shown = 0;
    window.addEventListener('error', function (e) {
      var msg = (e && e.message) || '';
      if (!msg || msg === 'Script error.') return;   // 跨域脚本的模糊报错，忽略
      console.error('[未捕获异常]', e.error || e);
      if (shown >= 2) return;
      shown++;
      toast('页面脚本出错：' + msg, 'bad');
    });
    window.addEventListener('unhandledrejection', function (e) {
      console.error('[未处理的 Promise 异常]', e.reason);
    });
  }

  function init() {
    cacheDom();
    installErrorReporting();
    load();

    try {
      bindEvents();
      initDefaultFilter();
      renderCatChips();
    } catch (e) {
      console.error('[初始化失败]', e);
      toast('页面初始化异常：' + (e && e.message ? e.message : '未知错误'), 'bad');
    }

    renderAll();
    initOcrHint();   // 无论前面是否出错，引擎状态都要显示出来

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
