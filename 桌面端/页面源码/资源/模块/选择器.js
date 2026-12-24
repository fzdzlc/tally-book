'use strict';

/* 日期、分类、时间选择器工厂：只通过显式依赖访问页面和平台能力。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../../../账本核心.js'), require('./账本规则.js'));
  } else {
    root.TallyPickers = factory(root.TallyCore, root.TallyRules);
  }
})(typeof window !== 'undefined' ? window : this, function (defaultCore, defaultRules) {
  var DATE_ICON_PREV = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>';
  var DATE_ICON_NEXT = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
  var DATE_WEEK = ['一', '二', '三', '四', '五', '六', '日'];
  var DATE_WEEK_FULL = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  function parseTimeValue(value) {
    var match = /^(\d{1,2}):(\d{1,2})/.exec(String(value || ''));
    if (!match) return null;
    var hour = Number(match[1]);
    var minute = Number(match[2]);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    return { hour: hour, minute: minute };
  }

  function formatTime(hour, minute, pad) {
    return pad(hour) + ':' + pad(minute);
  }

  function timeText(hour, minute) {
    return formatTime(hour, minute, defaultRules.pad2);
  }

  function createPickerModule(options) {
    var settings = options || {};
    var win = settings.window;
    var doc = settings.document;
    var elements = settings.elements || {};
    var core = settings.core || defaultCore;
    var rules = settings.rules || defaultRules;
    var categories = Array.isArray(settings.categories) ? settings.categories : [];
    var categoryMap = settings.categoryMap || Object.create(null);
    var escapeHTML = typeof settings.escapeHTML === 'function'
      ? settings.escapeHTML
      : function (value) { return String(value == null ? '' : value); };
    var dismissOverlay = typeof settings.dismissOverlay === 'function'
      ? settings.dismissOverlay
      : function () {};
    var cancelOverlay = typeof settings.cancelOverlay === 'function'
      ? settings.cancelOverlay
      : function () {};
    var createEvent = typeof settings.createEvent === 'function'
      ? settings.createEvent
      : function (type, init) { return new win.Event(type, init); };
    var layer = settings.layer || null;

    function query(selector, root) {
      if (typeof settings.query === 'function') return settings.query(selector, root);
      return (root || doc).querySelector(selector);
    }

    function queryAll(selector, root) {
      if (typeof settings.queryAll === 'function') return settings.queryAll(selector, root);
      return Array.prototype.slice.call((root || doc).querySelectorAll(selector));
    }

    function pad2(value) { return rules.pad2(value); }
    function toISO(date) { return rules.toISO(date); }
    function todayISO() { return rules.todayISO(); }
    function isISODate(value) { return core.isISODate(value); }
    function dayAdd(iso, days) { return rules.dayAdd(iso, days); }
    function fromISO(value) {
      var parts = String(value || '').split('-');
      return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    }
    function nowTime() {
      var now = new Date();
      return pad2(now.getHours()) + ':' + pad2(now.getMinutes());
    }
    function timeText(hour, minute) {
      return formatTime(hour, minute, pad2);
    }

    function setOpenState(node, open) {
      if (!layer) {
        node.hidden = !open;
        return;
      }
      if (open) layer.show(node);
      else layer.hide(node);
    }

    function isOpenState(node) {
      if (!node || node.hidden) return false;
      if (layer && typeof layer.isOpen === 'function') return !!layer.isOpen(node);
      return true;
    }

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
      var date = fromISO(iso);
      return date.getFullYear() + '年' + (date.getMonth() + 1) + '月' + date.getDate() + '日 ' +
        DATE_WEEK_FULL[date.getDay()] +
        (iso === todayISO() ? '，今天' : '');
    }

    function buildDatePop() {
      if (datePicker.pop) return;

      var pop = doc.createElement('div');
      pop.className = 'date-pop';
      pop.id = 'datePop';
      pop.hidden = true;
      pop.setAttribute('aria-label', '选择日期');
      pop.setAttribute('popover', 'manual');
      pop.innerHTML =
        '<div class="date-pop-head">' +
          '<button type="button" class="date-nav" data-nav="-1" aria-label="上一个月">' + DATE_ICON_PREV + '</button>' +
          '<span class="date-pop-title" aria-live="polite"></span>' +
          '<button type="button" class="date-nav" data-nav="1" aria-label="下一个月">' + DATE_ICON_NEXT + '</button>' +
        '</div>' +
        '<div class="date-week" aria-hidden="true">' +
          DATE_WEEK.map(function (weekday) { return '<span>' + weekday + '</span>'; }).join('') +
        '</div>' +
        '<div class="date-grid" role="group" aria-label="日期"></div>' +
        '<div class="date-pop-foot">' +
          '<button type="button" class="date-link is-clear" data-act="clear">清除</button>' +
          '<button type="button" class="date-link" data-act="today">今天</button>' +
        '</div>';

      doc.body.appendChild(pop);
      datePicker.pop = pop;
      datePicker.grid = query('.date-grid', pop);
      datePicker.title = query('.date-pop-title', pop);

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
      var offset = (first.getDay() + 6) % 7;
      var start = new Date(year, month, 1 - offset);
      var html = '';

      for (var index = 0; index < 42; index++) {
        var date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
        var iso = toISO(date);
        var className = 'date-cell' +
          (date.getMonth() !== month ? ' is-out' : '') +
          (iso === today ? ' is-today' : '');
        html += '<button type="button" class="' + className + '" data-date="' + iso + '"' +
          ' tabindex="' + (iso === focusIso ? '0' : '-1') + '"' +
          ' aria-pressed="' + (iso === selected ? 'true' : 'false') + '"' +
          (iso === today ? ' aria-current="date"' : '') +
          ' aria-label="' + dateAriaLabel(iso) + '">' + date.getDate() + '</button>';
      }

      datePicker.grid.innerHTML = html;
    }

    function positionDatePop() {
      if (!datePicker.pop || !datePicker.input) return;

      var rect = datePicker.input.getBoundingClientRect();
      var width = win.innerWidth || doc.documentElement.clientWidth;
      var height = win.innerHeight || doc.documentElement.clientHeight;
      var popWidth = datePicker.pop.offsetWidth || 316;
      var popHeight = datePicker.pop.offsetHeight || 360;
      var gap = 8;
      var edge = 12;
      var edgeY = 8;
      var left = Math.max(edge, Math.min(rect.left, width - popWidth - edge));
      var top = rect.bottom + gap;

      if (top + popHeight > height - edgeY) {
        var above = rect.top - popHeight - gap;
        top = above >= edgeY ? above : Math.max(edgeY, Math.round((height - popHeight) / 2));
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
      var date = fromISO(iso);
      var view = datePicker.view;
      if (!view || date.getFullYear() !== view.getFullYear() || date.getMonth() !== view.getMonth()) {
        datePicker.view = new Date(date.getFullYear(), date.getMonth(), 1);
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
      if (isOpenState(datePicker.pop) && datePicker.input !== input) closeDatePicker(false);
      cancelOverlay(datePicker.pop);

      var value = input.value;
      var base = isISODate(value) ? fromISO(value) : new Date();

      datePicker.input = input;
      datePicker.wrap = input.closest('.date-wrap');
      datePicker.view = new Date(base.getFullYear(), base.getMonth(), 1);
      datePicker.focusIso = isISODate(value) ? value : todayISO();
      datePicker.isOpen = true;

      input.setAttribute('aria-expanded', 'true');
      if (datePicker.wrap) datePicker.wrap.classList.add('is-open');
      setOpenState(datePicker.pop, true);
      renderDatePop();
      positionDatePop();
      focusDateCell(datePicker.focusIso);
    }

    function closeDatePicker(restoreFocus) {
      if (!datePicker.isOpen || !datePicker.pop) return;

      var input = datePicker.input;
      var wrap = datePicker.wrap;
      dismissOverlay(datePicker.pop);
      datePicker.isOpen = false;
      setOpenState(datePicker.pop, false);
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
      input.dispatchEvent(createEvent('input', { bubbles: true }));
      input.dispatchEvent(createEvent('change', { bubbles: true }));
      input.focus({ preventScroll: true });
    }

    function onDatePopClick(event) {
      var button = event.target.closest('button');
      if (!button || !datePicker.pop.contains(button)) return;

      var nav = button.getAttribute('data-nav');
      if (nav) {
        shiftDateMonth(Number(nav));
        return;
      }

      var action = button.getAttribute('data-act');
      if (action === 'clear') { commitDate(''); return; }
      if (action === 'today') { commitDate(todayISO()); return; }

      var cell = button.closest('.date-cell');
      if (cell) commitDate(cell.getAttribute('data-date'));
    }

    function onDatePopKeydown(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeDatePicker(true);
        return;
      }

      var cell = event.target.closest('.date-cell');
      if (!cell) return;

      var iso = cell.getAttribute('data-date');
      var date = fromISO(iso);
      var offset = (date.getDay() + 6) % 7;
      var delta = 0;

      if (event.key === 'ArrowLeft') delta = -1;
      else if (event.key === 'ArrowRight') delta = 1;
      else if (event.key === 'ArrowUp') delta = -7;
      else if (event.key === 'ArrowDown') delta = 7;
      else if (event.key === 'Home') delta = -offset;
      else if (event.key === 'End') delta = 6 - offset;
      else if (event.key === 'PageUp' || event.key === 'PageDown') {
        event.preventDefault();
        var monthDelta = event.key === 'PageUp' ? -1 : 1;
        var target = new Date(date.getFullYear(), date.getMonth() + monthDelta, 1);
        var day = Math.min(date.getDate(), daysInMonth(target.getFullYear(), target.getMonth()));
        moveDateFocus(toISO(new Date(target.getFullYear(), target.getMonth(), day)));
        return;
      } else {
        return;
      }

      event.preventDefault();
      moveDateFocus(dayAdd(iso, delta));
    }

    function initDatePicker() {
      buildDatePop();

      queryAll('.date-wrap').forEach(function (wrap) {
        var input = query('input[type="date"]', wrap);
        var trigger = query('.date-trigger', wrap);
        if (!input || !trigger) return;

        trigger.addEventListener('click', function (event) {
          event.preventDefault();
          if (datePicker.isOpen && datePicker.input === input) {
            closeDatePicker(true);
            return;
          }
          openDatePicker(input);
        });

        input.addEventListener('click', function (event) {
          event.preventDefault();
          if (datePicker.isOpen && datePicker.input === input) {
            closeDatePicker(true);
            return;
          }
          openDatePicker(input);
        });

        input.addEventListener('keydown', function (event) {
          if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown' || event.key === 'F4') {
            event.preventDefault();
            openDatePicker(input);
          } else if (event.key === 'Escape' && datePicker.isOpen && datePicker.input === input) {
            event.preventDefault();
            event.stopPropagation();
            closeDatePicker(true);
          }
        });
      });

      queryAll('label[for]').forEach(function (label) {
        var input = doc.getElementById(label.getAttribute('for'));
        if (!input || input.type !== 'date') return;
        label.addEventListener('click', function (event) {
          event.preventDefault();
          openDatePicker(input);
        });
      });

      doc.addEventListener('pointerdown', function (event) {
        if (!datePicker.isOpen) return;
        if (datePicker.pop.contains(event.target)) return;
        if (datePicker.input === event.target) return;
        if (datePicker.wrap && datePicker.wrap.contains(event.target)) return;
        closeDatePicker(false);
      });

      doc.addEventListener('focusin', function (event) {
        if (!datePicker.isOpen) return;
        if (datePicker.pop.contains(event.target)) return;
        if (datePicker.input === event.target) return;
        if (datePicker.wrap && datePicker.wrap.contains(event.target)) return;
        closeDatePicker(false);
      });

      win.addEventListener('scroll', function (event) {
        if (!datePicker.isOpen) return;
        if (datePicker.pop.contains(event.target)) return;
        closeDatePicker(false);
      }, true);
      win.addEventListener('resize', function () {
        if (datePicker.isOpen) closeDatePicker(false);
      });
    }

    var categoryPicker = {
      pop: null,
      trigger: null,
      wrap: null,
      isOpen: false
    };

    function syncCategoryDisplay() {
      if (!elements.mCategory) return;
      if (elements.mCategoryTrigger) {
        var option = elements.mCategory.options[elements.mCategory.selectedIndex];
        var name = option ? option.text : '选择分类';
        var category = categoryMap[elements.mCategory.value];
        if (elements.mCategoryValue) elements.mCategoryValue.textContent = name;
        if (elements.mCategoryDot) {
          elements.mCategoryDot.style.backgroundColor = category ? category.color : 'var(--muted)';
        }
      }
    }

    function buildCategoryPop() {
      if (categoryPicker.pop) return;

      var pop = doc.createElement('div');
      pop.className = 'select-pop';
      pop.id = 'categoryPop';
      pop.hidden = true;
      pop.setAttribute('aria-label', '选择分类');
      pop.setAttribute('popover', 'manual');
      pop.innerHTML = categories.map(function (category) {
        return '<button type="button" class="select-option" role="option" data-cat="' + category.id + '"' +
          ' aria-selected="false" tabindex="-1">' +
          '<span class="dot" style="background:' + category.color + '"></span>' +
          '<span>' + escapeHTML(category.name) + '</span>' +
          '<svg class="select-check" viewBox="0 0 24 24" width="14" height="14" fill="none" ' +
          'stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<path d="m5 12 4 4 10-10"/></svg>' +
          '</button>';
      }).join('');

      doc.body.appendChild(pop);
      categoryPicker.pop = pop;
      pop.addEventListener('click', onCategoryPopClick);
      pop.addEventListener('keydown', onCategoryPopKeydown);
    }

    function renderCategoryOptions() {
      if (!categoryPicker.pop || !elements.mCategory) return;
      var selected = elements.mCategory.value;
      var options = queryAll('.select-option', categoryPicker.pop);
      var hasFocus = false;

      options.forEach(function (button) {
        var active = button.getAttribute('data-cat') === selected;
        button.setAttribute('aria-selected', active ? 'true' : 'false');
        button.tabIndex = active ? 0 : -1;
        if (active) hasFocus = true;
      });
      if (!hasFocus && options[0]) options[0].tabIndex = 0;
    }

    function positionCategoryPop() {
      if (!categoryPicker.pop || !categoryPicker.trigger) return;

      var rect = categoryPicker.trigger.getBoundingClientRect();
      var widthBounds = win.innerWidth || doc.documentElement.clientWidth;
      var heightBounds = win.innerHeight || doc.documentElement.clientHeight;
      var width = Math.max(220, Math.round(rect.width));
      width = Math.min(width, widthBounds - 24);
      categoryPicker.pop.style.width = width + 'px';

      categoryPicker.pop.style.maxHeight = '';
      var popHeight = categoryPicker.pop.offsetHeight || 300;
      var gap = 4;
      var edge = 12;
      var edgeY = 6;
      var left = Math.max(edge, Math.min(rect.left, widthBounds - width - edge));
      var spaceBelow = heightBounds - edgeY - (rect.bottom + gap);
      var spaceAbove = rect.top - gap - edgeY;
      var useBelow = spaceBelow >= Math.min(popHeight, 240) || spaceBelow >= spaceAbove;
      var maxHeight = Math.min(popHeight, Math.max(useBelow ? spaceBelow : spaceAbove, 140));
      var top = useBelow ? rect.bottom + gap : rect.top - maxHeight - gap;

      if (maxHeight < popHeight) {
        var firstOption = categoryPicker.pop.querySelector('.select-option');
        var rowHeight = firstOption ? firstOption.offsetHeight : 0;
        if (rowHeight > 0) {
          var chromeHeight = 12;
          var rows = Math.max(2, Math.floor((maxHeight - chromeHeight) / rowHeight));
          var snapped = rows * rowHeight + chromeHeight;
          if (snapped >= 100 && snapped <= maxHeight) maxHeight = snapped;
        }
      }

      top = Math.max(edgeY, Math.min(top, heightBounds - edgeY - maxHeight));

      categoryPicker.pop.style.left = Math.round(left) + 'px';
      categoryPicker.pop.style.top = Math.round(top) + 'px';
      categoryPicker.pop.style.maxHeight = Math.round(maxHeight) + 'px';
    }

    function focusCategoryOption(category) {
      if (!categoryPicker.pop) return;
      var button = categoryPicker.pop.querySelector('[data-cat="' + category + '"]');
      if (!button) button = categoryPicker.pop.querySelector('.select-option');
      if (button) {
        button.focus({ preventScroll: true });
        button.scrollIntoView({ block: 'nearest' });
      }
    }

    function openCategoryPop() {
      if (!elements.mCategory || !elements.mCategoryTrigger) return;
      closeDatePicker(false);
      closeTimePop(false);
      buildCategoryPop();
      cancelOverlay(categoryPicker.pop);

      categoryPicker.trigger = elements.mCategoryTrigger;
      categoryPicker.wrap = elements.mCategoryTrigger.closest('.select-wrap');
      categoryPicker.isOpen = true;

      elements.mCategoryTrigger.setAttribute('aria-expanded', 'true');
      setOpenState(categoryPicker.pop, true);
      renderCategoryOptions();
      positionCategoryPop();
      focusCategoryOption(elements.mCategory.value);
    }

    function closeCategoryPop(restoreFocus) {
      if (!categoryPicker.isOpen || !categoryPicker.pop) return;

      var trigger = categoryPicker.trigger;
      dismissOverlay(categoryPicker.pop);
      categoryPicker.isOpen = false;
      setOpenState(categoryPicker.pop, false);
      categoryPicker.trigger = null;
      categoryPicker.wrap = null;

      if (trigger) {
        trigger.setAttribute('aria-expanded', 'false');
        if (restoreFocus) trigger.focus({ preventScroll: true });
      }
    }

    function chooseCategory(category) {
      if (!elements.mCategory) return;
      closeCategoryPop(true);
      elements.mCategory.value = category;
      syncCategoryDisplay();
      elements.mCategory.dispatchEvent(createEvent('change', { bubbles: true }));
    }

    function moveCategoryFocus(delta) {
      if (!categoryPicker.pop) return;
      var options = queryAll('.select-option', categoryPicker.pop);
      if (!options.length) return;

      var index = options.indexOf(doc.activeElement);
      if (index < 0) index = options.indexOf(categoryPicker.pop.querySelector('[aria-selected="true"]'));
      if (index < 0) index = 0;
      var next = options[(index + delta + options.length) % options.length];
      options.forEach(function (button) { button.tabIndex = -1; });
      next.tabIndex = 0;
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: 'nearest' });
    }

    function focusCategoryNeighbor(backward) {
      var trigger = categoryPicker.trigger || elements.mCategoryTrigger;
      var root = elements.modal && !elements.modal.hidden ? elements.modal : doc;
      var nodes = queryAll('button, input, select, textarea, a[href], [tabindex]', root)
        .filter(function (node) {
          return node.tabIndex >= 0 && !node.disabled && node.offsetParent !== null;
        });
      var index = nodes.indexOf(trigger);
      var next = index >= 0 ? nodes[index + (backward ? -1 : 1)] : null;
      if (!next) next = backward ? nodes[nodes.length - 1] : nodes[0];

      closeCategoryPop(false);
      if (next) next.focus({ preventScroll: true });
      else if (trigger) trigger.focus({ preventScroll: true });
    }

    function onCategoryPopClick(event) {
      var button = event.target.closest('.select-option');
      if (!button || !categoryPicker.pop.contains(button)) return;
      chooseCategory(button.getAttribute('data-cat'));
    }

    function onCategoryPopKeydown(event) {
      if (event.key === 'Tab') {
        event.preventDefault();
        focusCategoryNeighbor(event.shiftKey);
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeCategoryPop(true);
        return;
      }

      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        moveCategoryFocus(event.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        var options = queryAll('.select-option', categoryPicker.pop);
        if (options.length) {
          options.forEach(function (button) { button.tabIndex = -1; });
          var target = event.key === 'Home' ? options[0] : options[options.length - 1];
          target.tabIndex = 0;
          target.focus({ preventScroll: true });
          target.scrollIntoView({ block: 'nearest' });
        }
      }
    }

    function initCategoryPicker() {
      if (elements.mCategory && !elements.mCategoryTrigger) return;
      buildCategoryPop();
      syncCategoryDisplay();
      if (!elements.mCategoryTrigger) return;

      elements.mCategoryTrigger.addEventListener('click', function () {
      if (isOpenState(categoryPicker.pop)) closeCategoryPop(true);
        else openCategoryPop();
      });

      elements.mCategoryTrigger.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          if (isOpenState(categoryPicker.pop)) closeCategoryPop(true);
          else openCategoryPop();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (isOpenState(categoryPicker.pop)) moveCategoryFocus(event.key === 'ArrowDown' ? 1 : -1);
          else openCategoryPop();
        } else if (event.key === 'Escape' && isOpenState(categoryPicker.pop)) {
          event.preventDefault();
          event.stopPropagation();
          closeCategoryPop(true);
        }
      });

      doc.addEventListener('pointerdown', function (event) {
        if (!isOpenState(categoryPicker.pop)) return;
        if (categoryPicker.pop.contains(event.target)) return;
        if (categoryPicker.trigger === event.target) return;
        if (categoryPicker.wrap && categoryPicker.wrap.contains(event.target)) return;
        closeCategoryPop(false);
      });

      doc.addEventListener('focusin', function (event) {
        if (!isOpenState(categoryPicker.pop)) return;
        if (categoryPicker.pop.contains(event.target)) return;
        if (categoryPicker.trigger === event.target) return;
        if (categoryPicker.wrap && categoryPicker.wrap.contains(event.target)) return;
        closeCategoryPop(false);
      });

      win.addEventListener('scroll', function (event) {
        if (!isOpenState(categoryPicker.pop)) return;
        if (categoryPicker.pop.contains(event.target)) return;
        closeCategoryPop(false);
      }, true);
      win.addEventListener('resize', function () {
        if (isOpenState(categoryPicker.pop)) closeCategoryPop(false);
      });
    }

    var timePicker = {
      pop: null,
      input: null,
      wrap: null,
      isOpen: false,
      hour: 0,
      minute: 0,
      focusUnit: 'hour'
    };

    function buildTimePop() {
      if (timePicker.pop) return;

      function cells(unit, count) {
        var html = '';
        for (var index = 0; index < count; index++) {
          html += '<button type="button" class="time-cell" role="option" data-unit="' + unit +
            '" data-value="' + index + '" aria-selected="false" tabindex="-1">' + pad2(index) + '</button>';
        }
        return html;
      }

      var pop = doc.createElement('div');
      pop.className = 'time-pop';
      pop.id = 'timePop';
      pop.hidden = true;
      pop.setAttribute('aria-label', '选择时间');
      pop.setAttribute('popover', 'manual');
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

      doc.body.appendChild(pop);
      timePicker.pop = pop;
      pop.addEventListener('click', onTimePopClick);
      pop.addEventListener('keydown', onTimePopKeydown);
    }

    function renderTimeSelection() {
      if (!timePicker.pop) return;
      var preview = query('.time-pop-preview', timePicker.pop);
      if (preview) preview.textContent = timeText(timePicker.hour, timePicker.minute);

      queryAll('.time-cell', timePicker.pop).forEach(function (button) {
        var unit = button.getAttribute('data-unit');
        var value = Number(button.getAttribute('data-value'));
        var active = value === (unit === 'hour' ? timePicker.hour : timePicker.minute);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
        button.tabIndex = (unit === timePicker.focusUnit && active) ? 0 : -1;
      });
    }

    function scrollTimeColumn(unit, value) {
      if (!timePicker.pop) return;
      var column = timePicker.pop.querySelector('.time-col[data-unit="' + unit + '"]');
      var cell = column && column.querySelector('[data-value="' + value + '"]');
      if (!column || !cell) return;
      var top = cell.getBoundingClientRect().top - column.getBoundingClientRect().top + column.scrollTop;
      column.scrollTop = Math.max(0, top - (column.clientHeight - cell.offsetHeight) / 2);
    }

    function focusTimeCell(unit, value) {
      if (!timePicker.pop) return;
      timePicker.focusUnit = unit;
      renderTimeSelection();
      var column = timePicker.pop.querySelector('.time-col[data-unit="' + unit + '"]');
      var cell = column && column.querySelector('[data-value="' + value + '"]');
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
        input.dispatchEvent(createEvent('input', { bubbles: true }));
        input.dispatchEvent(createEvent('change', { bubbles: true }));
      }
      focusTimeCell(unit, value);
    }

    function positionTimePop() {
      if (!timePicker.pop || !timePicker.input) return;

      var rect = timePicker.input.getBoundingClientRect();
      var width = win.innerWidth || doc.documentElement.clientWidth;
      var height = win.innerHeight || doc.documentElement.clientHeight;
      var popWidth = timePicker.pop.offsetWidth || 224;
      var popHeight = timePicker.pop.offsetHeight || 360;
      var gap = 8;
      var edge = 12;
      var edgeY = 8;
      var left = Math.max(edge, Math.min(rect.left, width - popWidth - edge));
      var top = rect.bottom + gap;

      if (top + popHeight > height - edgeY) {
        var above = rect.top - popHeight - gap;
        top = above >= edgeY ? above : Math.max(edgeY, Math.round((height - popHeight) / 2));
      }

      timePicker.pop.style.left = Math.round(left) + 'px';
      timePicker.pop.style.top = Math.round(top) + 'px';
    }

    function openTimePicker(input) {
      if (!input) return;
      closeDatePicker(false);
      closeCategoryPop(false);
      buildTimePop();
      cancelOverlay(timePicker.pop);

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
      setOpenState(timePicker.pop, true);
      renderTimeSelection();
      positionTimePop();
      focusTimeCell('hour', parts.hour);
      scrollTimeColumn('minute', parts.minute);
    }

    function closeTimePop(restoreFocus) {
      if (!timePicker.isOpen || !timePicker.pop) return;

      var input = timePicker.input;
      var wrap = timePicker.wrap;
      dismissOverlay(timePicker.pop);
      timePicker.isOpen = false;
      setOpenState(timePicker.pop, false);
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
      input.dispatchEvent(createEvent('input', { bubbles: true }));
      input.dispatchEvent(createEvent('change', { bubbles: true }));
      input.focus({ preventScroll: true });
    }

    function onTimePopClick(event) {
      var button = event.target.closest('button');
      if (!button || !timePicker.pop.contains(button)) return;

      var action = button.getAttribute('data-act');
      if (action === 'clear') { commitTime(''); return; }
      if (action === 'now') { commitTime(nowTime()); return; }
      if (action === 'done') { commitTime(timeText(timePicker.hour, timePicker.minute)); return; }

      var cell = button.closest('.time-cell');
      if (!cell) return;
      applyTimePart(cell.getAttribute('data-unit'), Number(cell.getAttribute('data-value')));
    }

    function focusTimeNeighbor(backward) {
      var trigger = timePicker.input || elements.mTime;
      var root = elements.modal && !elements.modal.hidden ? elements.modal : doc;
      var nodes = queryAll('button, input, select, textarea, a[href], [tabindex]', root)
        .filter(function (node) {
          return node.tabIndex >= 0 && !node.disabled && node.offsetParent !== null;
        });
      var index = nodes.indexOf(trigger);
      var next = index >= 0 ? nodes[index + (backward ? -1 : 1)] : null;
      if (!next) next = backward ? nodes[nodes.length - 1] : nodes[0];

      closeTimePop(false);
      if (next) next.focus({ preventScroll: true });
      else if (trigger) trigger.focus({ preventScroll: true });
    }

    function onTimePopKeydown(event) {
      if (event.key === 'Tab') {
        event.preventDefault();
        focusTimeNeighbor(event.shiftKey);
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeTimePop(true);
        return;
      }

      var cell = event.target.closest('.time-cell');
      if (!cell) return;

      var unit = cell.getAttribute('data-unit');
      var value = Number(cell.getAttribute('data-value'));
      var max = unit === 'hour' ? 24 : 60;

      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        var step = event.key === 'ArrowDown' ? 1 : -1;
        applyTimePart(unit, (value + step + max) % max);
        return;
      }

      if (event.key === 'PageUp' || event.key === 'PageDown') {
        event.preventDefault();
        var jump = unit === 'hour' ? 1 : 5;
        var direction = event.key === 'PageDown' ? 1 : -1;
        applyTimePart(unit, (value + direction * jump + max) % max);
        return;
      }

      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        applyTimePart(unit, event.key === 'Home' ? 0 : max - 1);
        return;
      }

      if (event.key === 'ArrowLeft' && unit === 'minute') {
        event.preventDefault();
        focusTimeCell('hour', timePicker.hour);
      } else if (event.key === 'ArrowRight' && unit === 'hour') {
        event.preventDefault();
        focusTimeCell('minute', timePicker.minute);
      }
    }

    function initTimePicker() {
      buildTimePop();

      queryAll('.time-wrap').forEach(function (wrap) {
        var input = query('input[type="time"]', wrap);
        var trigger = query('.time-trigger', wrap);
        if (!input || !trigger) return;

        trigger.addEventListener('click', function (event) {
          event.preventDefault();
          if (timePicker.isOpen && timePicker.input === input) closeTimePop(true);
          else openTimePicker(input);
        });

        input.addEventListener('click', function (event) {
          event.preventDefault();
          if (timePicker.isOpen && timePicker.input === input) closeTimePop(true);
          else openTimePicker(input);
        });

        input.addEventListener('keydown', function (event) {
          if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown' || event.key === 'F4') {
            event.preventDefault();
            openTimePicker(input);
          } else if (event.key === 'Escape' && timePicker.isOpen && timePicker.input === input) {
            event.preventDefault();
            event.stopPropagation();
            closeTimePop(true);
          }
        });
      });

      queryAll('label[for]').forEach(function (label) {
        var input = doc.getElementById(label.getAttribute('for'));
        if (!input || input.type !== 'time') return;
        label.addEventListener('click', function (event) {
          event.preventDefault();
          openTimePicker(input);
        });
      });

      doc.addEventListener('pointerdown', function (event) {
        if (!timePicker.isOpen) return;
        if (timePicker.pop.contains(event.target)) return;
        if (timePicker.input === event.target) return;
        if (timePicker.wrap && timePicker.wrap.contains(event.target)) return;
        closeTimePop(false);
      });

      doc.addEventListener('focusin', function (event) {
        if (!timePicker.isOpen) return;
        if (timePicker.pop.contains(event.target)) return;
        if (timePicker.input === event.target) return;
        if (timePicker.wrap && timePicker.wrap.contains(event.target)) return;
        closeTimePop(false);
      });

      win.addEventListener('scroll', function (event) {
        if (!timePicker.isOpen) return;
        if (timePicker.pop.contains(event.target)) return;
        closeTimePop(false);
      }, true);
      win.addEventListener('resize', function () {
        if (timePicker.isOpen) closeTimePop(false);
      });
    }

    var moduleApi = {
      initDatePicker: initDatePicker,
      initCategoryPicker: initCategoryPicker,
      initTimePicker: initTimePicker,
      openDatePicker: openDatePicker,
      closeDatePicker: closeDatePicker,
      commitDate: commitDate,
      openCategoryPop: openCategoryPop,
      closeCategoryPop: closeCategoryPop,
      chooseCategory: chooseCategory,
      syncCategoryDisplay: syncCategoryDisplay,
      openTimePicker: openTimePicker,
      closeTimePop: closeTimePop,
      commitTime: commitTime,
      parseTimeValue: parseTimeValue,
      timeText: timeText,
      isDateOpen: function () { return datePicker.isOpen; },
      isCategoryOpen: function () { return categoryPicker.isOpen; },
      isTimeOpen: function () { return timePicker.isOpen; }
    };
    if (layer && typeof layer.bind === 'function') layer.bind(moduleApi);
    return moduleApi;
  }

  return {
    createPickerModule: createPickerModule,
    parseTimeValue: parseTimeValue,
    timeText: timeText
  };
});
