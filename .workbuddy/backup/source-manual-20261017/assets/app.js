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

  // ¥1,234.50 —— 手写千分位，避免不同环境输出不一致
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
    entries: [],                 // 已入账记录
    entryCat: '',                // 记一笔表单当前选中的分类
    filter: { range: 'month', from: '', to: '', cats: [], q: '' },
    editingId: null
  };

  function load() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return;
      var data = JSON.parse(raw);
      if (data && Array.isArray(data.entries)) {
        // 只保留有效记录；旧版可能残留的草稿(drafts)字段直接忽略
        state.entries = data.entries.filter(function (e) {
          return e && typeof e === 'object' && isFinite(Number(e.amount)) && Number(e.amount) > 0;
        });
      }
    } catch (e) {
      console.warn('读取本地数据失败', e);
      toast('读取本地数据失败，已使用空账本', 'warn');
    }
  }

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ v: 2, entries: state.entries }));
      return true;
    } catch (e) {
      // 空间不足：先丢最旧的截图缩略图（历史数据里可能有），再重试一次
      var dropped = releaseThumbs();
      if (dropped) {
        try {
          localStorage.setItem(STORE_KEY, JSON.stringify({ v: 2, entries: state.entries }));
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
    el.heroAmount = $('#heroAmount');
    el.heroCount = $('#heroCount');
    el.heroAvg = $('#heroAvg');
    el.heroMax = $('#heroMax');
    el.heroTopCat = $('#heroTopCat');

    el.entryForm = $('#entryForm');
    el.entryAmount = $('#entryAmount');
    el.catPicker = $('#catPicker');
    el.entryDate = $('#entryDate');
    el.entryNote = $('#entryNote');
    el.entryTip = $('#entryTip');
    el.btnSaveEntry = $('#btnSaveEntry');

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
    el.mAmount = $('#mAmount');
    el.mNote = $('#mNote');
    el.mDate = $('#mDate');
    el.mTime = $('#mTime');
    el.mCategory = $('#mCategory');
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
          var cat = CAT_MAP[e.category] || CAT_MAP.other;
          var hay = ((e.merchant || '') + ' ' + (e.note || '') + ' ' + cat.name).toLowerCase();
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

    var daysPassed = new Date().getDate();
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

  function renderList() {
    var list = getFiltered();
    var total = list.reduce(function (s, e) { return s + (Number(e.amount) || 0); }, 0);

    el.listSummary.textContent = state.entries.length
      ? '筛选出 ' + list.length + ' 笔 · 合计 ' + money(total)
      : '共 0 笔';

    if (!list.length) {
      el.recordList.innerHTML = state.entries.length
        ? '<div class="empty"><strong>当前筛选条件下没有记录</strong>换个时间范围或分类试试</div>'
        : '<div class="empty"><strong>还没有记账</strong>在上面填金额、选分类，点「保存」就记下第一笔</div>';
      return;
    }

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
        // 有备注/商户就拿它当标题；没有则用分类名当标题，此时副标题不重复分类
        var ownTitle = e.merchant || e.note || '';
        var title = ownTitle || cat.name;
        var subParts = [];
        if (ownTitle) subParts.push(cat.name);
        if (e.time) subParts.push(e.time);
        if (e.note && title !== e.note) subParts.push(e.note);

        return '<li class="row" data-id="' + e.id + '" tabindex="0" role="button" aria-label="编辑 ' +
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
        '<div class="day-head"><span>' + dayLabel(g.date) + '</span>' +
        '<span class="d-total">' + money(g.total) + '</span></div>' +
        '<ul class="rows">' + rows + '</ul>' +
      '</div>';
    }).join('');

    el.recordList.innerHTML = html;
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
   * 渲染：统计
   * ------------------------------------------------------------------ */

  function renderStats() {
    var list = getFiltered();
    var total = list.reduce(function (s, e) { return s + (Number(e.amount) || 0); }, 0);

    el.statsScope.textContent = RANGE_TEXT[state.filter.range] || '本月';
    el.statsTotal.textContent = money(total);
    el.statsCount.textContent = list.length + ' 笔';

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
    // 平方根比例尺：大额不会把日常小额压成一条线
    var scale = max > 0 ? Math.sqrt(max) : 1;
    el.bars.innerHTML = buckets.map(function (b) {
      var h = b.value > 0 ? Math.max(7, Math.round((Math.sqrt(b.value) / scale) * 100)) : 3;
      var cls = b.value > 0 ? '' : ' zero';
      return '<div class="bar' + cls + '" title="' + b.iso + '：' + money(b.value) + '">' +
        '<i style="height:' + h + '%"></i><span>' + b.day + '</span></div>';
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
    safeRender('概览', renderHero);
    safeRender('明细', renderList);
    safeRender('统计', renderStats);
  }

  /* ------------------------------------------------------------------ *
   * 记一笔
   * ------------------------------------------------------------------ */

  function setEntryTip(msg, type) {
    if (!el.entryTip) return;
    el.entryTip.textContent = msg || '';
    el.entryTip.className = 'entry-tip' + (type ? ' ' + type : '');
  }

  // 只允许数字与一个小数点，最多两位小数
  function sanitizeAmount(raw) {
    var s = String(raw == null ? '' : raw).replace(/[^\d.]/g, '');
    var dot = s.indexOf('.');
    if (dot >= 0) {
      s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '');
      var parts = s.split('.');
      s = parts[0] + '.' + (parts[1] || '').slice(0, 2);
    }
    if (s.length > 9) s = s.slice(0, 9);
    return s;
  }

  function parseAmount(raw) {
    var s = String(raw || '').trim();
    if (!s) return null;
    var v = Number(s);
    if (!isFinite(v) || v <= 0) return null;
    if (v > 1000000) return null;
    return Math.round(v * 100) / 100;
  }

  function saveEntry() {
    var amount = parseAmount(el.entryAmount ? el.entryAmount.value : '');
    if (amount === null) {
      setEntryTip('请输入大于 0 的金额', 'bad');
      if (el.entryAmount) { el.entryAmount.focus(); el.entryAmount.select(); }
      return;
    }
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

    state.entries.push({
      id: uid(),
      amount: amount,
      merchant: '',                       // 兼容字段，手动记账不再使用
      date: dateVal,
      time: dateVal === toISO(new Date()) ? nowTime() : '',
      category: state.entryCat,
      note: note,
      source: 'manual',
      createdAt: Date.now()
    });

    if (!save()) {
      state.entries.pop();                // 存储失败就不要留下"幽灵记录"
      renderAll();
      return;
    }

    renderAll();
    setEntryTip('');

    // 重置：金额与备注清空，分类和日期保留（连续记同类账更快）
    if (el.entryAmount) el.entryAmount.value = '';
    if (el.entryNote) el.entryNote.value = '';
    if (el.entryAmount) el.entryAmount.focus();

    toast('已记 ' + money(amount) + ' · ' + (CAT_MAP[state.entryCat] || CAT_MAP.other).name);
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
    el.mAmount.value = entry.amount;
    el.mNote.value = entry.note || '';
    el.mDate.value = entry.date || toISO(new Date());
    el.mTime.value = entry.time || '';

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
    entry.note = (el.mNote.value || '').trim();
    entry.date = el.mDate.value;
    entry.time = el.mTime.value || '';
    entry.category = el.mCategory.value || 'other';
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
    var title = entry.merchant || entry.note || (CAT_MAP[entry.category] || CAT_MAP.other).name;
    if (!window.confirm('确定删除这条记录？\n' + entry.date + ' ' + title + ' ' + money(entry.amount))) return;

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
      version: 2,
      exportedAt: new Date().toISOString(),
      entries: state.entries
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
            merchant: e.merchant || '',
            date: e.date || toISO(new Date()),
            time: e.time || '',
            category: CAT_MAP[e.category] ? e.category : 'other',
            note: e.note || '',
            source: 'manual',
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
    // ---- 记一笔：金额输入 ----
    el.entryAmount.addEventListener('input', function () {
      var clean = sanitizeAmount(el.entryAmount.value);
      if (clean !== el.entryAmount.value) el.entryAmount.value = clean;
      setEntryTip('');
    });
    el.entryAmount.addEventListener('blur', function () {
      var v = parseAmount(el.entryAmount.value);
      if (v !== null) el.entryAmount.value = v.toFixed(2);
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
      renderFilterCats();
      renderList();
      renderStats();
    });

    // ---- 搜索 ----
    el.searchInput.addEventListener('input', debounce(function () {
      state.filter.q = el.searchInput.value;
      renderList();
      renderStats();
    }, 180));

    // ---- 明细点击编辑 ----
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
    $('#btnClear').addEventListener('click', function () {
      if (!state.entries.length) {
        toast('账本已经是空的了');
        return;
      }
      var ok = window.confirm('确定清空全部 ' + state.entries.length + ' 条记录？\n此操作不可恢复，建议先导出备份。');
      if (!ok) return;
      state.entries = [];
      save();
      renderAll();
      toast('已清空');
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
    var btn = $('.chip[data-range="month"]');
    if (btn) btn.setAttribute('aria-pressed', 'true');
  }

  function init() {
    cacheDom();
    installErrorReporting();
    load();

    try {
      bindEvents();
      initDefaultFilter();
      renderFilterCats();
      renderEntryCats();
    } catch (e) {
      console.error('[初始化失败]', e);
      toast('页面初始化异常：' + (e && e.message ? e.message : '未知错误'), 'bad');
    }

    if (el.entryDate) el.entryDate.value = toISO(new Date());
    renderAll();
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
