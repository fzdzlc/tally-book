'use strict';

(function (global) {
  var RIPPLE_SELECTOR = [
    '.btn',
    '.tab-item',
    '.chip',
    '.cat-chip',
    '.cat-pick',
    '.progress-add-btn',
    '.confirm-btn',
    '.sound-preset',
    '.month-step'
  ].join(',');
  var TILT_SELECTOR = '.hero';
  var NUMBER_SELECTOR = [
    '#heroAmount',
    '#heroCount',
    '#heroAvg',
    '#heroMax',
    '#statsTotal',
    '#statsCount',
    '#checkinStreak',
    '#ckTotal',
    '#ckMonth',
    '#ckBest',
    '#plansPendingCount',
    '#plansDoneCount',
    '#planNavCount',
    '#pendingGroupCount',
    '#doneGroupCount'
  ].join(',');
  var EXIT_DURATION = 300;
  var MAX_BURST_DOTS = 12;

  function createMotion(options) {
    var settings = options || {};
    var win = settings.window || global;
    var doc = settings.document;
    if (!doc || !doc.documentElement) return null;

    var root = doc.documentElement;
    var motionQuery = typeof win.matchMedia === 'function'
      ? win.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
    var fineQuery = typeof win.matchMedia === 'function'
      ? win.matchMedia('(hover: hover) and (pointer: fine)')
      : null;
    var transparencyQuery = typeof win.matchMedia === 'function'
      ? win.matchMedia('(prefers-reduced-transparency: reduce)')
      : null;
    var animatedNumbers = Object.create(null);
    var numberNodes = typeof WeakSet === 'function' ? new WeakSet() : null;
    var observedOverlays = typeof WeakSet === 'function' ? new WeakSet() : null;
    var listeners = [];
    var cleanups = [];
    var observers = [];
    var exitEntries = Object.create(null);
    var exitSequence = 0;
    var tiltState = null;
    var observed = typeof WeakSet === 'function' ? new WeakSet() : null;
    var cleanupBound = false;
    var destroyed = false;

    root.classList.add('fx-enabled');
    if (motionQuery) root.classList.toggle('fx-motion-ok', !motionQuery.matches);
    if (transparencyQuery) root.classList.toggle('fx-solid-exits', transparencyQuery.matches);
    if (fineQuery && typeof fineQuery.addEventListener === 'function') {
      fineQuery.addEventListener('change', handleMediaChange);
    } else if (fineQuery && typeof fineQuery.addListener === 'function') {
      fineQuery.addListener(handleMediaChange);
    }

    function reduced() {
      return !!(motionQuery && motionQuery.matches);
    }

    function pointerFine() {
      return documentElementPointerFine() && !reduced();
    }

    function syncTransparency() {
      if (transparencyQuery) root.classList.toggle('fx-solid-exits', transparencyQuery.matches);
    }

    function documentElementPointerFine() {
      if (!fineQuery || !fineQuery.matches) return false;
      if (typeof win.innerWidth === 'number' && win.innerWidth <= 760) return false;
      return true;
    }

    function safeRaf(fn) {
      if (typeof win.requestAnimationFrame === 'function') return win.requestAnimationFrame(fn);
      return win.setTimeout(fn, 16);
    }

    function safeCancel(id) {
      if (!id) return;
      if (typeof win.cancelAnimationFrame === 'function') win.cancelAnimationFrame(id);
      else win.clearTimeout(id);
    }

    function listen(target, eventName, handler, passive) {
      if (!target || typeof target.addEventListener !== 'function') return;
      var options = passive ? { passive: true } : undefined;
      target.addEventListener(eventName, handler, options);
      listeners.push({ target: target, eventName: eventName, handler: handler, options: options });
    }

    function addCleanup(cleanup) {
      cleanups.push(cleanup);
    }

    function runCleanups() {
      cleanups.slice().forEach(function (cleanup) {
        try { cleanup(); } catch (error) {}
      });
      cleanups.length = 0;
    }

    function removeListeners() {
      listeners.forEach(function (entry) {
        try {
          if (typeof entry.target.removeEventListener === 'function') {
            entry.target.removeEventListener(entry.eventName, entry.handler, entry.options);
          }
        } catch (error) {}
      });
      listeners.length = 0;
    }

    function selectorMatches(target, selector) {
      if (!target) return null;
      var node = target;
      if (typeof node.closest === 'function') {
        try { return node.closest(selector); }
        catch (error) { return null; }
      }
      return null;
    }

    function addRipple(event) {
      if (reduced() || !event || event.defaultPrevented || event.isComposing) return;
      if (event && event.button !== undefined && event.button !== 0) return;
      if (event.isPrimary === false) return;
      var target = selectorMatches(event && event.target, '.row-open');
      if (!target) target = selectorMatches(event && event.target, RIPPLE_SELECTOR);
      if (!target || target.disabled || target.getAttribute('aria-disabled') === 'true') return;
      if (target.classList && (target.classList.contains('danger-text') ||
          target.classList.contains('update-btn') || target.querySelector('.tab-badge'))) return;
      if (target.closest && target.closest('.danger-text, .action-confirm-card.is-danger')) return;
      var selection = typeof win.getSelection === 'function' ? win.getSelection() : null;
      if (selection && !selection.isCollapsed && String(selection).trim()) return;
      if (target.__fxRippleCleanup) target.__fxRippleCleanup();
      var rect;
      try { rect = target.getBoundingClientRect(); }
      catch (error) { return; }
      if (!rect || !rect.width || !rect.height) return;

      var x = typeof event.clientX === 'number' && event.clientX > 0
        ? event.clientX - rect.left
        : rect.width / 2;
      var y = typeof event.clientY === 'number' && event.clientY > 0
        ? event.clientY - rect.top
        : rect.height / 2;
      x = Math.max(0, Math.min(rect.width, x));
      y = Math.max(0, Math.min(rect.height, y));

      var layer = doc.createElement('span');
      var size = Math.ceil(Math.max(rect.width, rect.height) * 1.65);
      layer.className = 'fx-ripple';
      layer.setAttribute('aria-hidden', 'true');
      layer.style.width = size + 'px';
      layer.style.height = size + 'px';
      layer.style.left = (x - size / 2) + 'px';
      layer.style.top = (y - size / 2) + 'px';
      target.classList.add('fx-ripple-host');
      target.appendChild(layer);
      var cleaned = false;
      function remove() {
        if (cleaned) return;
        cleaned = true;
        if (layer.parentNode) layer.parentNode.removeChild(layer);
        if (!target.querySelector || !target.querySelector('.fx-ripple')) {
          target.classList.remove('fx-ripple-host');
        }
      }
      var timer = 0;
      var onRelease = null;
      function cleanup() {
        win.clearTimeout(timer);
        if (onRelease) {
          try {
            if (typeof target.removeEventListener === 'function') {
              target.removeEventListener('pointerup', onRelease, true);
              target.removeEventListener('pointercancel', onRelease, true);
            }
          } catch (error) {}
        }
        remove();
        if (target.__fxRippleCleanup === cleanup) target.__fxRippleCleanup = null;
        var index = cleanups.indexOf(cleanup);
        if (index >= 0) cleanups.splice(index, 1);
      }
      onRelease = function () {
        layer.classList.add('is-releasing');
      timer = win.setTimeout(cleanup, 460);
      };
      target.__fxRippleCleanup = cleanup;
      cleanups.push(cleanup);
      if (typeof target.addEventListener === 'function') {
        target.addEventListener('pointerup', onRelease, true);
        target.addEventListener('pointercancel', onRelease, true);
      }
      layer.addEventListener('animationend', cleanup, { once: true });
      timer = win.setTimeout(onRelease, 420);
    }

    function pulse(target, className, duration) {
      if (!target || reduced()) return;
      if (!target.classList) return;
      var previous = target.__fxPulse && target.__fxPulse[className];
      if (previous) previous();
      target.classList.remove(className);
      target.classList.add(className);
      var timer = win.setTimeout(function () {
        if (target.classList) target.classList.remove(className);
        if (target.__fxPulse) delete target.__fxPulse[className];
      }, duration || 720);
      function cleanup() {
        win.clearTimeout(timer);
        if (target.classList) target.classList.remove(className);
        if (target.__fxPulse) delete target.__fxPulse[className];
      }
      if (!target.__fxPulse) target.__fxPulse = Object.create(null);
      target.__fxPulse[className] = cleanup;
    }

    function burst(target, count) {
      if (!target || reduced()) return;
      var total = Math.max(3, Math.min(MAX_BURST_DOTS, Number(count) || MAX_BURST_DOTS));
      var host = doc.createElement('span');
      host.className = 'fx-burst';
      host.setAttribute('aria-hidden', 'true');
      for (var i = 0; i < total; i++) {
        var angle = (Math.PI * 2 * i) / total;
        var radius = 36 + (i % 3) * 12;
        var dot = doc.createElement('i');
        dot.style.setProperty('--fx-x', (Math.cos(angle) * radius).toFixed(1) + 'px');
        dot.style.setProperty('--fx-y', (Math.sin(angle) * radius).toFixed(1) + 'px');
        dot.style.setProperty('--fx-delay', ((i % 4) * 18) + 'ms');
        host.appendChild(dot);
      }
      target.classList.add('fx-burst-host');
      target.appendChild(host);
      var timer = win.setTimeout(function () {
        if (host.parentNode) host.parentNode.removeChild(host);
        target.classList.remove('fx-burst-host');
      }, 980);
      addCleanup(function () {
        win.clearTimeout(timer);
        if (host.parentNode) host.parentNode.removeChild(host);
        target.classList.remove('fx-burst-host');
      });
    }

    function celebrate(target) {
      if (!target || reduced()) return;
      var row = selectorMatches(target, '.plan-item') || target;
      var anchor = row.querySelector ? row.querySelector('.plan-check') : null;
      if (!anchor) anchor = selectorMatches(target, '.plan-check')
        || selectorMatches(target, '.plan-delete');
      if (anchor) {
        burst(anchor, MAX_BURST_DOTS);
        pulse(row || target, 'fx-jelly', 820);
      }
    }

    function readNumberText(text) {
      var source = String(text == null ? '' : text);
      var match = source.match(/[0-9]+(?:\.[0-9]+)?/);
      if (!match) return null;
      return {
        text: source,
        value: Number(match[0]),
        prefix: source.slice(0, match.index),
        suffix: source.slice(match.index + match[0].length),
        decimals: match[0].indexOf('.') > 0 ? match[0].split('.')[1].length : 0
      };
    }

    function finishNumberNode(node, writeFinal) {
      if (!node || typeof node.__fxNumberFinish !== 'function') return;
      node.__fxNumberFinish(writeFinal !== false);
    }

    function animateNumber(node) {
      if (!node || reduced() || !animatedNumbers) return;
      var text = String(node.textContent == null ? '' : node.textContent);
      var parsedNext = readNumberText(text);
      if (!parsedNext || !isFinite(parsedNext.value)) return;
      var nodeState = animatedNumbers[node.__tallyNodeId];
      if (!nodeState || !nodeState.valid || nodeState.text === text) {
        if (nodeState) {
          nodeState.text = text;
          nodeState.value = parsedNext.value;
          nodeState.valid = true;
        }
        node.__fxNumberValue = parsedNext.value;
        return;
      }
      var from = isFinite(node.__fxNumberValue) ? Number(node.__fxNumberValue) : nodeState.value;
      var to = parsedNext.value;
      if (!isFinite(from) || from === to) {
        nodeState.text = text;
        nodeState.value = to;
        nodeState.valid = true;
        node.__fxNumberValue = to;
        return;
      }
      finishNumberNode(node, true);
      if (!node.parentNode || doc.hidden) {
        nodeState.text = text;
        nodeState.value = to;
        nodeState.valid = true;
        node.__fxNumberValue = to;
        return;
      }

      var rect;
      var style;
      try {
        rect = node.getBoundingClientRect();
        style = win.getComputedStyle(node);
      } catch (error) {
        nodeState.text = text;
        nodeState.value = to;
        node.__fxNumberValue = to;
        return;
      }
      if (!rect || !rect.width || !rect.height || !style) {
        nodeState.text = text;
        nodeState.value = to;
        node.__fxNumberValue = to;
        return;
      }

      var overlay = doc.createElement('span');
      overlay.className = 'fx-number-roll';
      overlay.setAttribute('aria-hidden', 'true');
      overlay.style.left = rect.left + 'px';
      overlay.style.top = rect.top + 'px';
      overlay.style.width = rect.width + 'px';
      overlay.style.height = rect.height + 'px';
      overlay.style.fontFamily = style.fontFamily;
      overlay.style.fontSize = style.fontSize;
      overlay.style.fontWeight = style.fontWeight;
      overlay.style.letterSpacing = style.letterSpacing;
      overlay.style.lineHeight = style.lineHeight;
      overlay.style.color = style.color;
      overlay.textContent = parsedNext.prefix + from.toFixed(parsedNext.decimals) + parsedNext.suffix;
      node.classList.add('fx-number-source');
      doc.body.appendChild(overlay);

      var start = null;
      var duration = Math.min(780, 380 + Math.min(400, Math.abs(to - from) * 2));
      var frame = 0;
      var finished = false;
      node.__fxNumberRunning = true;
      node.setAttribute('data-fx-number', 'running');

      function finish(writeFinal) {
        if (finished) return;
        finished = true;
        if (frame) safeCancel(frame);
        frame = 0;
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        node.classList.remove('fx-number-source');
        node.removeAttribute('data-fx-number');
        if (writeFinal !== false) node.textContent = text;
        node.__fxNumberFinish = null;
        node.__fxNumberRunning = false;
        node.__fxNumberValue = to;
        nodeState.text = text;
        nodeState.value = to;
        nodeState.valid = true;
        nodeState.pendingText = '';
      }

      function step(timestamp) {
        if (!start) start = timestamp || 0;
        var progress = Math.min(1, Math.max(0, ((timestamp || 0) - start) / duration));
        var eased = 1 - Math.pow(1 - progress, 3);
        var value = from + (to - from) * eased;
        overlay.textContent = parsedNext.prefix + value.toFixed(parsedNext.decimals) + parsedNext.suffix;
        overlay.style.transform = 'translateY(' +
          ((1 - progress) * 7 * Math.sin(progress * Math.PI)).toFixed(2) + 'px)';
        if (progress < 1) {
          frame = safeRaf(step);
        } else {
          finish(true);
        }
      }
      node.__fxNumberFinish = finish;
      frame = safeRaf(step);
      addCleanup(function () { finish(true); });
    }

    var nextNodeId = 0;
    function observeNumbers() {
      if (destroyed) return;
      var nodes = doc.querySelectorAll(NUMBER_SELECTOR);
      Array.prototype.slice.call(nodes).forEach(function (node) {
        if (!node.__tallyNodeId) node.__tallyNodeId = ++nextNodeId;
        var text = String(node.textContent == null ? '' : node.textContent);
        var parsed = readNumberText(text);
        if (!animatedNumbers[node.__tallyNodeId]) {
          animatedNumbers[node.__tallyNodeId] = {
            text: text,
            value: parsed ? parsed.value : 0,
            valid: !!parsed && !!node.parentNode
          };
          node.__fxNumberValue = parsed ? parsed.value : 0;
        }
        if (numberNodes && numberNodes.has(node)) return;
        if (numberNodes) numberNodes.add(node);
        if (typeof win.MutationObserver !== 'function') return;
        var observer = new win.MutationObserver(function () {
          if (destroyed) return;
          var state = animatedNumbers[node.__tallyNodeId];
          if (!state) return;
          var nextText = String(node.textContent == null ? '' : node.textContent);
          if (node.__fxNumberRunning) {
            state.pendingText = nextText;
            return;
          }
          var nextParsed = readNumberText(nextText);
          if (!nextParsed || !isFinite(nextParsed.value)) {
            state.text = nextText;
            state.valid = false;
            node.__fxNumberValue = 0;
            return;
          }
          if (state.valid && state.value !== nextParsed.value) {
            node.__fxNumberValue = state.value;
            animateNumber(node);
            var animState = animatedNumbers[node.__tallyNodeId];
            animState.text = nextText;
            animState.value = nextParsed.value;
            animState.valid = true;
          } else {
            state.text = nextText;
            state.value = nextParsed.value;
            state.valid = true;
            node.__fxNumberValue = nextParsed.value;
          }
        });
        observer.observe(node, { childList: true, characterData: true, subtree: true });
        observers.push(observer);
      });
    }

    function findOverlayCard(overlay) {
      if (!overlay || !overlay.querySelector) return null;
      var modalCard = overlay.querySelector('.modal-card');
      if (modalCard) return modalCard;
      if (!overlay.classList) return null;
      return overlay.classList.contains('theme-pop') ||
        overlay.classList.contains('settings-pop') ||
        overlay.classList.contains('date-pop') ||
        overlay.classList.contains('select-pop') ||
        overlay.classList.contains('time-pop') ? overlay : null;
    }

    function observeModals() {
      if (destroyed || !observedOverlays || typeof win.MutationObserver !== 'function') return;
      var overlays = Array.prototype.slice.call(doc.querySelectorAll('.modal'));
      var popovers = doc.querySelectorAll('.theme-pop, .settings-pop, .date-pop, .select-pop, .time-pop');
      overlays = overlays.concat(Array.prototype.slice.call(popovers));
      overlays.forEach(function (overlay) {
        if (observedOverlays.has(overlay)) return;
        observedOverlays.add(overlay);
        var wasHidden = overlay.hidden;
        var observer = new win.MutationObserver(function () {
          if (destroyed) return;
          if (wasHidden && !overlay.hidden) {
            overlay.classList.remove('fx-entering');
            overlay.classList.add('fx-entering');
            if (overlay.classList.contains('confirm-modal')) overlay.classList.add('fx-enter-confirm');
            if (win.innerWidth <= 720) overlay.classList.add('fx-enter-mobile');
            var timer = win.setTimeout(function () {
              overlay.classList.remove('fx-entering', 'fx-enter-confirm', 'fx-enter-mobile');
            }, 400);
            addCleanup(function () {
              win.clearTimeout(timer);
              overlay.classList.remove('fx-entering', 'fx-enter-confirm', 'fx-enter-mobile');
            });
          } else if (!wasHidden && overlay.hidden) {
            overlay.classList.remove('fx-entering', 'fx-enter-confirm', 'fx-enter-mobile');
          }
          wasHidden = overlay.hidden;
        });
        observer.observe(overlay, { attributes: true, attributeFilter: ['hidden'] });
        observers.push(observer);
      });
    }

    function cancelDismiss(overlay) {
      if (!overlay) return;
      var key = overlay.__fxOverlayKey;
      if (!key || !exitEntries[key]) return;
      exitEntries[key].cleanup();
    }

    function dismiss(overlay) {
      if (!overlay || reduced() || !overlay.querySelector) return;
      cancelDismiss(overlay);
      var card = findOverlayCard(overlay);
      if (!card || !doc.body) return;

      var key = overlay.__fxOverlayKey || ('overlay-' + (++exitSequence));
      overlay.__fxOverlayKey = key;
      var clone = card.cloneNode(true);
      var layer = doc.createElement('div');
      layer.className = 'fx-exit-layer';
      layer.setAttribute('aria-hidden', 'true');
      layer.setAttribute('data-fx-overlay-key', key);
      if (root.classList.contains('fx-solid-exits')) layer.classList.add('fx-exit-solid');

      if (overlay.querySelector('.modal-card')) {
        clone.classList.add('fx-exit-card', 'fx-exit-modal');
        if (win.innerWidth <= 720) clone.classList.add('fx-exit-mobile');
        if (overlay.classList.contains('confirm-modal') || clone.classList.contains('action-confirm-card')) {
          clone.classList.add('fx-exit-confirm');
        }
      } else {
        clone.classList.add('fx-exit-card', 'fx-exit-pop');
        if (overlay.classList.contains('settings-pop')) clone.classList.add('fx-exit-settings');
        if (overlay.classList.contains('theme-pop')) clone.classList.add('fx-exit-theme');
        if (overlay.classList.contains('date-pop')) clone.classList.add('fx-exit-date');
        if (overlay.classList.contains('select-pop')) clone.classList.add('fx-exit-select');
        if (overlay.classList.contains('time-pop')) clone.classList.add('fx-exit-time');
      }
      clone.querySelectorAll('[id]').forEach(function (node) { node.removeAttribute('id'); });
      clone.querySelectorAll('input, button, select, textarea, a, [tabindex]').forEach(function (node) {
        node.setAttribute('tabindex', '-1');
        node.setAttribute('aria-hidden', 'true');
        if ('disabled' in node) node.disabled = true;
      });
      if (typeof clone.setAttribute === 'function') clone.setAttribute('inert', '');
      layer.appendChild(clone);
      doc.body.appendChild(layer);

      var entry = { layer: layer, timer: 0, cleanup: null };
      function cleanup() {
        if (entry.timer) win.clearTimeout(entry.timer);
        if (layer.parentNode) layer.parentNode.removeChild(layer);
        if (exitEntries[key] === entry) delete exitEntries[key];
        delete overlay.__fxOverlayKey;
        var index = cleanups.indexOf(cleanup);
        if (index >= 0) cleanups.splice(index, 1);
      }
      entry.cleanup = cleanup;
      exitEntries[key] = entry;
      layer.addEventListener('animationend', cleanup, { once: true });
      entry.timer = win.setTimeout(cleanup, EXIT_DURATION + 40);
      cleanups.push(cleanup);
    }

    function resetTilt() {
      if (!tiltState) return;
      tiltState.active = false;
      if (tiltState.frame) {
        safeCancel(tiltState.frame);
        tiltState.frame = 0;
      }
      var target = tiltState.target;
      if (!target) return;
      target.classList.remove('is-tilting');
      target.style.removeProperty('--fx-rx');
      target.style.removeProperty('--fx-ry');
      target.style.removeProperty('--fx-glow-x');
      target.style.removeProperty('--fx-glow-y');
      tiltState.pointer.x = 0;
      tiltState.pointer.y = 0;
    }

    function updateTilt() {
      if (!tiltState) return;
      tiltState.frame = 0;
      if (!pointerFine() || !tiltState.active || !tiltState.target.parentNode) {
        resetTilt();
        return;
      }
      var target = tiltState.target;
      var rect = target.getBoundingClientRect();
      if (!rect || !rect.width || !rect.height) {
        resetTilt();
        return;
      }
      var alongX = (tiltState.pointer.x - rect.left) / rect.width;
      var alongY = (tiltState.pointer.y - rect.top) / rect.height;
      var x = Math.max(0, Math.min(1, alongX));
      var y = Math.max(0, Math.min(1, alongY));
      var maxTilt = 6;
      target.style.setProperty('--fx-rx', ((0.5 - y) * maxTilt).toFixed(2) + 'deg');
      target.style.setProperty('--fx-ry', ((x - 0.5) * maxTilt).toFixed(2) + 'deg');
      target.style.setProperty('--fx-glow-x', (x * 100).toFixed(1) + '%');
      target.style.setProperty('--fx-glow-y', (y * 100).toFixed(1) + '%');
      target.classList.add('is-tilting');
    }

    function scheduleTilt() {
      if (!tiltState || tiltState.frame) return;
      tiltState.frame = safeRaf(updateTilt);
    }

    function removeTiltListeners() {
      if (!tiltState || !tiltState.listeners) return;
      tiltState.listeners.forEach(function (entry) {
        try {
          if (typeof entry.target.removeEventListener === 'function') {
            entry.target.removeEventListener(entry.eventName, entry.handler, entry.options);
          }
        } catch (error) {}
      });
      tiltState.listeners.length = 0;
    }

    function unbindTilt() {
      if (!tiltState) return;
      resetTilt();
      removeTiltListeners();
      tiltState = null;
    }

    function addTiltListener(target, eventName, handler, passive) {
      if (!target || !tiltState) return;
      var options = passive ? { passive: true } : undefined;
      target.addEventListener(eventName, handler, options);
      tiltState.listeners.push({
        target: target,
        eventName: eventName,
        handler: handler,
        options: options
      });
    }

    function bindTilt() {
      unbindTilt();
      if (!pointerFine()) return;
      var target = doc.querySelector(TILT_SELECTOR);
      if (!target) return;
      tiltState = {
        target: target,
        frame: 0,
        active: false,
        pointer: { x: 0, y: 0 },
        listeners: []
      };
      addTiltListener(target, 'pointerenter', function (event) {
        if (!event || event.pointerType !== 'mouse' || !pointerFine()) return;
        tiltState.active = true;
        tiltState.pointer.x = event.clientX;
        tiltState.pointer.y = event.clientY;
        scheduleTilt();
      }, true);
      addTiltListener(target, 'pointermove', function (event) {
        if (!event || event.pointerType !== 'mouse' || !pointerFine()) return;
        tiltState.active = true;
        tiltState.pointer.x = event.clientX;
        tiltState.pointer.y = event.clientY;
        scheduleTilt();
      }, true);
      addTiltListener(target, 'pointerleave', resetTilt, true);
      addTiltListener(target, 'pointercancel', resetTilt, true);
    }

    function finishAllNumbers() {
      var nodes = doc.querySelectorAll(NUMBER_SELECTOR);
      Array.prototype.slice.call(nodes).forEach(function (node) {
        finishNumberNode(node, true);
      });
    }

    function handleMediaChange() {
      root.classList.toggle('fx-motion-ok', !reduced());
      if (!pointerFine()) unbindTilt();
      else bindTilt();
      if (reduced()) {
        finishAllNumbers();
        runCleanups();
        Object.keys(exitEntries).forEach(function (key) {
          if (exitEntries[key]) exitEntries[key].cleanup();
        });
        Array.prototype.slice.call(doc.querySelectorAll('.fx-ripple')).forEach(function (node) {
          var parent = node.parentNode;
          if (parent) parent.removeChild(node);
          var host = parent && parent.closest ? parent.closest('.fx-ripple-host') : null;
          if (host) host.classList.remove('fx-ripple-host');
        });
      }
    }

    function init() {
      if (cleanupBound || destroyed) return;
      listen(doc, 'pointerdown', addRipple, true);
      listen(doc, 'click', function (event) {
        var toggle = selectorMatches(event && event.target, '[data-plan-toggle]');
        if (!toggle) return;
        var row = selectorMatches(toggle, '.plan-item');
        if (row) pulse(row, 'fx-row-pop', 420);
      }, true);
      listen(doc, 'click', function (event) {
        var tab = selectorMatches(event && event.target, '.tab-item');
        if (tab) pulse(tab, 'fx-tab-pulse', 420);
      }, true);
      listen(doc, 'click', function (event) {
        var button = selectorMatches(event && event.target, '.btn-primary');
        if (button) pulse(button, 'fx-sheen', 560);
      }, true);
      listen(doc, 'click', function (event) {
        var pressed = selectorMatches(event && event.target,
          '.chip[aria-pressed="true"], .cat-chip[aria-pressed="true"], [data-sound-preset][aria-checked="true"]');
        if (pressed && !selectorMatches(event.target, '.btn-primary')) pulse(pressed, 'fx-sheen', 560);
      }, true);
      listen(doc, 'click', function (event) {
        var step = selectorMatches(event && event.target, '.month-step');
        if (step) pulse(doc.querySelector('.month-current'), 'fx-number-pop', 360);
      }, true);
      listen(doc, 'click', function (event) {
        var row = selectorMatches(event && event.target, '.plan-item');
        if (row) pulse(row, 'fx-row-pop', 420);
      }, true);
      listen(doc, 'click', function (event) {
        var meter = selectorMatches(event && event.target, '.ck-cell.is-on');
        if (meter) pulse(meter, 'fx-meter-pop', 420);
      }, true);
      listen(doc, 'animationend', function (event) {
        var target = event && event.target;
        if (!target || !target.classList) return;
        ['fx-sheen', 'fx-jelly', 'fx-row-pop', 'fx-tab-pulse', 'fx-number-pop', 'fx-meter-pop'].forEach(function (name) {
          target.classList.remove(name);
        });
      }, true);
      listen(win, 'resize', function () {
        if (!pointerFine()) unbindTilt();
        else if (!tiltState) bindTilt();
        else resetTilt();
      }, true);
      bindTilt();
      observeNumbers();
      observeModals();
      listen(win, 'blur', resetTilt);
      listen(win, 'pagehide', function () { resetTilt(); finishAllNumbers(); });
      listen(doc, 'visibilitychange', function () {
        if (doc.hidden) {
          resetTilt();
          finishAllNumbers();
        }
      });
      if (motionQuery && typeof motionQuery.addEventListener === 'function') {
        listen(motionQuery, 'change', handleMediaChange);
      } else if (motionQuery && typeof motionQuery.addListener === 'function') {
        motionQuery.addListener(handleMediaChange);
      }
      if (transparencyQuery && typeof transparencyQuery.addEventListener === 'function') {
        listen(transparencyQuery, 'change', syncTransparency);
      } else if (transparencyQuery && typeof transparencyQuery.addListener === 'function') {
        transparencyQuery.addListener(syncTransparency);
      }
      cleanupBound = true;
    }

    function refresh() {
      observeNumbers();
      observeModals();
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      unbindTilt();
      finishAllNumbers();
      runCleanups();
      Object.keys(exitEntries).forEach(function (key) {
        if (exitEntries[key]) exitEntries[key].cleanup();
      });
      observers.forEach(function (observer) { observer.disconnect(); });
      observers.length = 0;
      removeListeners();
      cleanupBound = false;
      root.classList.remove('fx-enabled', 'fx-motion-ok', 'fx-solid-exits');
    }

    return {
      init: init,
      refresh: refresh,
      celebrate: celebrate,
      pulse: pulse,
      burst: burst,
      dismiss: dismiss,
      cancel: cancelDismiss,
      cancelDismiss: cancelDismiss,
      reduced: reduced,
      destroy: destroy,
      get bound() { return cleanupBound; }
    };
  }

  var api = {
    create: createMotion
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (global) global.TallyMotion = api;
})(typeof window !== 'undefined' ? window : globalThis);
