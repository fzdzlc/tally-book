'use strict';

/* 主题界面适配：显式接收页面依赖，负责 DOM、面板、键盘和平台同步。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./主题偏好.js'));
  } else {
    root.TallyThemeView = factory(root.TallyThemePreference);
  }
})(typeof window !== 'undefined' ? window : this, function (preferences) {
  var THEME_NAME = { auto: '跟随系统', light: '浅色', dark: '深色' };
  var BACKGROUND_NAME = {
    'default': '默认',
    'pixel-ocean': '海边午后',
    'pixel-city': '霓虹城市',
    'pixel-graph': '像素方格',
    'pixel-clouds': '马卡龙云层'
  };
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

  function hexToRgb(hex) {
    var value = String(hex || '').trim().replace('#', '');
    if (value.length === 3) {
      value = value.charAt(0) + value.charAt(0) +
        value.charAt(1) + value.charAt(1) + value.charAt(2) + value.charAt(2);
    }
    if (!/^[0-9a-fA-F]{6}$/.test(value)) return null;
    return {
      r: parseInt(value.slice(0, 2), 16),
      g: parseInt(value.slice(2, 4), 16),
      b: parseInt(value.slice(4, 6), 16)
    };
  }

  function rgbToHex(red, green, blue) {
    function component(value) {
      var hex = Math.max(0, Math.min(255, Math.round(value))).toString(16);
      return hex.length < 2 ? '0' + hex : hex;
    }
    return '#' + component(red) + component(green) + component(blue);
  }

  function normHex(value, fallback) {
    var text = String(value == null ? '' : value).trim();
    if (!text) return fallback;
    if (text.charAt(0) !== '#') {
      var match = text.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
      if (match) return rgbToHex(Number(match[1]), Number(match[2]), Number(match[3]));
      text = '#' + text.replace(/^#/, '');
    }
    var rgb = hexToRgb(text);
    return rgb ? rgbToHex(rgb.r, rgb.g, rgb.b) : fallback;
  }

  function queryAll(root, selector) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    return Array.prototype.slice.call(root.querySelectorAll(selector));
  }

  function queryOne(root, selector) {
    if (!root || typeof root.querySelector !== 'function') return null;
    return root.querySelector(selector);
  }

  function createThemeView(options) {
    var settings = options || {};
    var win = settings.window;
    var doc = settings.document;
    var elements = settings.elements || {};
    var desktopBridge = settings.desktopBridge || null;
    var nativePlugins = typeof settings.nativePlugins === 'function'
      ? settings.nativePlugins
      : function () { return null; };
    var debounce = typeof settings.debounce === 'function'
      ? settings.debounce
      : function (fn) { return fn; };
    var closeSettingsPop = typeof settings.closeSettingsPop === 'function'
      ? settings.closeSettingsPop
      : function () {};
    var dismissOverlay = typeof settings.dismissOverlay === 'function'
      ? settings.dismissOverlay
      : function () {};
    var cancelOverlay = typeof settings.cancelOverlay === 'function'
      ? settings.cancelOverlay
      : function () {};
    var isOpen = typeof settings.isOpen === 'function'
      ? settings.isOpen
      : function (node) { return !!node && !node.hidden; };
    var showOverlay = typeof settings.showOverlay === 'function'
      ? settings.showOverlay
      : function (node) { node.hidden = false; return true; };
    var hideOverlay = typeof settings.hideOverlay === 'function'
      ? settings.hideOverlay
      : function (node) { node.hidden = true; return true; };
    var getStorage = typeof settings.getStorage === 'function'
      ? settings.getStorage
      : function () { return null; };
    var getComputedStyle = typeof settings.getComputedStyle === 'function'
      ? settings.getComputedStyle
      : function (node) { return win.getComputedStyle(node); };
    var log = settings.console || { warn: function () {} };

    var state = { mode: 'light', background: 'default' };
    var lastDesktopThemeKey = '';

    function systemDark() {
      return preferences.systemPrefersDark({ window: win });
    }

    function updateMetaThemeColor() {
      var meta = queryOne(doc, 'meta[name="theme-color"]');
      if (!meta) return;
      var background = String(getComputedStyle(doc.documentElement).getPropertyValue('--bg') || '').trim();
      if (background) meta.setAttribute('content', background);
    }

    function syncDesktopWindowTheme() {
      if (!desktopBridge || typeof desktopBridge.setWindowTheme !== 'function') return;
      var root = doc.documentElement;
      var dark = !!(root.classList && root.classList.contains('is-dark'));
      var background = normHex(
        getComputedStyle(root).getPropertyValue('--bg'),
        dark ? '#0b0b12' : '#f2f2f7'
      );
      var key = (dark ? 'dark:' : 'light:') + background;
      if (key === lastDesktopThemeKey) return;
      lastDesktopThemeKey = key;
      desktopBridge.setWindowTheme({ dark: dark, background: background });
    }

    var syncDesktopWindowThemeSoon = debounce(syncDesktopWindowTheme, 80);

    function syncMobileSystemBars() {
      var plugins = nativePlugins();
      if (!plugins || !plugins.SystemBars || typeof plugins.SystemBars.setStyle !== 'function') return;
      var dark = !!(doc.documentElement.classList &&
        doc.documentElement.classList.contains('is-dark'));
      Promise.resolve(plugins.SystemBars.setStyle({ style: dark ? 'DARK' : 'LIGHT' })).catch(function () {});
    }

    function applyTheme() {
      var root = doc.documentElement;
      var mode = state.mode;
      var dark = preferences.isDark(mode, systemDark());
      preferences.applyToRoot(root, mode, dark, {
        clearVariables: THEME_VARS,
        background: state.background
      });
      updateMetaThemeColor();
      syncDesktopWindowThemeSoon();
      syncMobileSystemBars();
    }

    function saveTheme() {
      preferences.saveMode(state.mode, {
        getStorage: getStorage,
        background: state.background,
        onWriteError: function (error) { log.warn('主题保存失败', error); }
      });
    }

    function loadTheme() {
      var loaded = preferences.load({
        getStorage: getStorage,
        migrate: true,
        onReadError: function (error) { log.warn('主题读取失败，使用默认主题', error); },
        onWriteError: function (error) { log.warn('主题保存失败', error); }
      });
      state.mode = loaded.mode;
      state.background = loaded.background;
    }

    function syncThemeUI() {
      var button = elements.btnTheme;
      if (!button) return;
      if (elements.themeIcon) {
        elements.themeIcon.innerHTML = THEME_ICON[state.mode] || THEME_ICON.auto;
      }
      button.setAttribute('aria-label',
        '主题：' + (THEME_NAME[state.mode] || '跟随系统') +
        '，背景：' + (BACKGROUND_NAME[state.background] || '默认') + '（点击切换）');
      queryAll(elements.themePop, '.theme-mode').forEach(function (modeButton) {
        var active = modeButton.getAttribute('data-mode') === state.mode;
        modeButton.setAttribute('aria-checked', active ? 'true' : 'false');
        modeButton.setAttribute('tabindex', active ? '0' : '-1');
      });
      queryAll(elements.themePop, '.theme-background').forEach(function (backgroundButton) {
        var active = backgroundButton.getAttribute('data-background') === state.background;
        backgroundButton.setAttribute('aria-checked', active ? 'true' : 'false');
        backgroundButton.setAttribute('tabindex', active ? '0' : '-1');
      });
    }

    function setThemeMode(mode) {
      var normalized = preferences.normalizeMode(mode);
      if (!normalized) return state.mode;
      var previousDark = preferences.isDark(state.mode, systemDark());
      state.mode = normalized;
      var nextDark = preferences.isDark(state.mode, systemDark());
      applyTheme();
      saveTheme();
      syncThemeUI();
      if (previousDark !== nextDark && typeof settings.onThemeReveal === 'function') {
        settings.onThemeReveal();
      }
      return state.mode;
    }

    function setBackground(background) {
      state.background = preferences.normalizeBackground(background);
      applyTheme();
      saveTheme();
      syncThemeUI();
      return state.background;
    }

    function applyBackgroundButton(button) {
      setBackground(button.getAttribute('data-background'));
    }

    function openThemePop() {
      if (!elements.themePop) return;
      closeSettingsPop(false);
      cancelOverlay(elements.themePop);
      showOverlay(elements.themePop);
      if (elements.btnTheme) elements.btnTheme.setAttribute('aria-expanded', 'true');
      var active = queryOne(elements.themePop, '.theme-mode[aria-checked="true"]');
      if (active) active.focus();
    }

    function closeThemePop() {
      var themePop = elements.themePop;
      if (!themePop || themePop.hidden) return;
      dismissOverlay(themePop);
      hideOverlay(themePop);
      if (elements.btnTheme) elements.btnTheme.setAttribute('aria-expanded', 'false');
    }

    function init() {
      loadTheme();
      applyTheme();
      syncThemeUI();
      syncDesktopWindowTheme();
      var themeButton = elements.btnTheme;
      var themePop = elements.themePop;
      if (!themeButton || !themePop) return api;

      themeButton.addEventListener('click', function (event) {
        event.stopPropagation();
        if (!isOpen(themePop)) openThemePop(); else closeThemePop();
      });

      queryAll(themePop, '.theme-mode').forEach(function (modeButton) {
        modeButton.addEventListener('click', function () {
          setThemeMode(modeButton.getAttribute('data-mode'));
        });
      });

      queryAll(themePop, '.theme-background').forEach(function (backgroundButton) {
        backgroundButton.addEventListener('click', function () {
          applyBackgroundButton(backgroundButton);
        });
      });

      var modesBox = queryOne(themePop, '.theme-modes');
      if (modesBox) {
        modesBox.addEventListener('keydown', function (event) {
          if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].indexOf(event.key) < 0) return;
          event.preventDefault();
          var items = queryAll(themePop, '.theme-mode');
          var index = items.indexOf(doc.activeElement);
          if (index < 0) index = 0;
          var step = (event.key === 'ArrowRight' || event.key === 'ArrowDown') ? 1 : -1;
          var next = items[(index + step + items.length) % items.length];
          if (next) {
            setThemeMode(next.getAttribute('data-mode'));
            next.focus();
          }
        });
      }

      var backgroundsBox = queryOne(themePop, '.theme-backgrounds');
      if (backgroundsBox) {
        backgroundsBox.addEventListener('keydown', function (event) {
          if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].indexOf(event.key) < 0) return;
          event.preventDefault();
          var items = queryAll(themePop, '.theme-background');
          if (!items.length) return;
          if (event.key === 'Home') {
            applyBackgroundButton(items[0]);
            items[0].focus();
            return;
          }
          if (event.key === 'End') {
            applyBackgroundButton(items[items.length - 1]);
            items[items.length - 1].focus();
            return;
          }
          var index = items.indexOf(doc.activeElement);
          if (index < 0) index = 0;
          var step = (event.key === 'ArrowRight' || event.key === 'ArrowDown') ? 1 : -1;
          var next = items[(index + step + items.length) % items.length];
          if (next) {
            applyBackgroundButton(next);
            next.focus();
          }
        });
      }

      themePop.addEventListener('click', function (event) { event.stopPropagation(); });
      doc.addEventListener('click', function (event) {
        if (!isOpen(themePop)) return;
        if (event && event.target === themeButton) return;
        closeThemePop();
        if (event && event.target !== doc) themeButton.focus();
      });
      doc.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && isOpen(themePop)) {
          closeThemePop();
        }
      });

      if (win && typeof win.matchMedia === 'function') {
        var media = win.matchMedia('(prefers-color-scheme: dark)');
        var onChange = function () {
          if (state.mode === 'auto') {
            applyTheme();
            syncThemeUI();
          }
        };
        if (media && media.addEventListener) media.addEventListener('change', onChange);
        else if (media && media.addListener) media.addListener(onChange);
      }

      if (win) {
        win.TallyTheme = {
          get: function () { return { mode: state.mode, background: state.background }; },
          set: function (mode) {
            setThemeMode(mode);
            return state.mode;
          },
          setBackground: setBackground
        };
      }
      return api;
    }

    var api = {
      init: init,
      apply: applyTheme,
      load: loadTheme,
      save: saveTheme,
      syncUI: syncThemeUI,
      setMode: setThemeMode,
      openPop: openThemePop,
      closePop: closeThemePop,
      systemDark: systemDark,
      updateMetaThemeColor: updateMetaThemeColor,
      syncDesktopWindowTheme: syncDesktopWindowTheme,
      syncMobileSystemBars: syncMobileSystemBars,
      getMode: function () { return state.mode; },
      setBackground: setBackground,
      getBackground: function () { return state.background; },
      getState: function () {
        return {
          mode: state.mode,
          background: state.background,
          dark: preferences.isDark(state.mode, systemDark())
        };
      },
      colors: {
        hexToRgb: hexToRgb,
        rgbToHex: rgbToHex,
        normHex: normHex
      }
    };
    return api;
  }

  return {
    createThemeView: createThemeView,
    colors: {
      hexToRgb: hexToRgb,
      rgbToHex: rgbToHex,
      normHex: normHex
    }
  };
});
