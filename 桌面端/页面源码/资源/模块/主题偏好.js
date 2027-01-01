'use strict';

/* 主题偏好纯规则：统一存储键、迁移、首屏解析与根节点应用。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TallyThemePreference = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  var THEME_KEY = 'xiaozhangben.theme.v1';
  var THEME_MIGRATION_KEY = 'tally.theme.migration.v2';
  var THEME_MODES = ['auto', 'light', 'dark'];
  var THEME_BACKGROUNDS = ['default', 'pixel-ocean', 'pixel-city', 'pixel-graph', 'pixel-clouds'];

  function normalizeMode(mode) {
    return THEME_MODES.indexOf(mode) >= 0 ? mode : '';
  }

  function normalizeBackground(background) {
    return THEME_BACKGROUNDS.indexOf(background) >= 0 ? background : 'default';
  }

  function parseMode(raw) {
    if (!raw) return { mode: 'light', background: 'default', invalid: false };
    try {
      var parsed = JSON.parse(raw);
      var mode = parsed && normalizeMode(parsed.mode);
      var background = normalizeBackground(parsed && parsed.background);
      return { mode: mode || 'light', background: background, invalid: false };
    } catch (error) {
      return { mode: 'light', background: 'default', invalid: true, error: error };
    }
  }

  function resolveStorage(options, phase) {
    var settings = options || {};
    if (typeof settings.getStorage === 'function') {
      try {
        return settings.getStorage();
      } catch (error) {
        if (phase === 'read' && typeof settings.onReadError === 'function') settings.onReadError(error);
        if (phase === 'write' && typeof settings.onWriteError === 'function') settings.onWriteError(error);
        return null;
      }
    }
    return settings.storage || null;
  }

  function saveMode(mode, options) {
    var normalized = normalizeMode(mode) || 'light';
    var background = normalizeBackground(options && options.background);
    var settings = options || {};
    var storage = resolveStorage(settings, 'write');
    if (!storage || typeof storage.setItem !== 'function') {
      return false;
    }
    try {
      var saved = { mode: normalized };
      if (background !== 'default') saved.background = background;
      storage.setItem(THEME_KEY, JSON.stringify(saved));
      return true;
    } catch (error) {
      if (typeof settings.onWriteError === 'function') settings.onWriteError(error);
      return false;
    }
  }

  function load(options) {
    var settings = options || {};
    var storage = resolveStorage(settings, 'read');
    var migrated = false;
    var raw = '';

    if (storage && typeof storage.getItem === 'function') {
      try {
        migrated = storage.getItem(THEME_MIGRATION_KEY) === '1';
      } catch (error) { /* 迁移标记读取失败时按未迁移处理 */ }
      try {
        raw = storage.getItem(THEME_KEY) || '';
      } catch (error) {
        if (typeof settings.onReadError === 'function') settings.onReadError(error);
      }
    }

    var parsed = parseMode(raw);
    if (parsed.invalid && typeof settings.onReadError === 'function') {
      settings.onReadError(parsed.error);
    }
    var mode = parsed.mode;
    var background = parsed.background;
    var needsMigration = !migrated;
    if (needsMigration && (mode === 'auto' || mode === 'dark')) mode = 'light';

    var wroteMigration = false;
    if (needsMigration && settings.migrate !== false) {
      saveMode(mode, Object.assign({}, settings, { background: background }));
      var writeStorage = resolveStorage(settings, 'silent');
      if (writeStorage && typeof writeStorage.setItem === 'function') {
        try { writeStorage.setItem(THEME_MIGRATION_KEY, '1'); } catch (error) { /* 忽略 */ }
      }
      wroteMigration = true;
    }

    return {
      mode: mode,
      background: background,
      migrated: migrated,
      needsMigration: needsMigration,
      wroteMigration: wroteMigration
    };
  }

  function systemPrefersDark(options) {
    var settings = options || {};
    var win = settings.window;
    try {
      return !!(win && typeof win.matchMedia === 'function' &&
        win.matchMedia('(prefers-color-scheme: dark)').matches);
    } catch (error) {
      return false;
    }
  }

  function isDark(mode, prefersDark) {
    return mode === 'dark' || (mode === 'auto' && !!prefersDark);
  }

  function applyToRoot(root, mode, dark, options) {
    if (!root) return;
    var settings = options || {};
    var variables = Array.isArray(settings.clearVariables) ? settings.clearVariables : [];
    if (root.style) {
      variables.forEach(function (name) {
        if (typeof root.style.removeProperty === 'function') root.style.removeProperty(name);
      });
    }
    if (root.classList) {
      root.classList.remove('is-dark');
      if (dark) root.classList.add('is-dark');
    } else {
      var classes = String(root.className || '').split(/\s+/).filter(function (name) {
        return name && name !== 'is-dark';
      });
      if (dark) classes.push('is-dark');
      root.className = classes.join(' ');
    }
    if (typeof root.setAttribute === 'function') root.setAttribute('data-theme', mode);
    if (typeof root.setAttribute === 'function') {
      root.setAttribute('data-background', normalizeBackground(settings.background));
    }
    if (root.style) root.style.colorScheme = dark ? 'dark' : 'light';
  }

  function markDesktop(root, bridge) {
    if (!root || !bridge || !bridge.isDesktop) return;
    if (root.classList) {
      root.classList.add('is-desktop');
      return;
    }
    var classes = String(root.className || '').split(/\s+/).filter(Boolean);
    if (classes.indexOf('is-desktop') < 0) classes.push('is-desktop');
    root.className = classes.join(' ');
  }

  function applyInitial(options) {
    var settings = options || {};
    var win = settings.window;
    var doc = settings.document;
    var loaded = load({
      getStorage: settings.getStorage,
      storage: settings.storage,
      migrate: false,
      onReadError: settings.onReadError
    });
    var dark = isDark(loaded.mode, systemPrefersDark({ window: win }));
    var root = doc && doc.documentElement;
    applyToRoot(root, loaded.mode, dark, { background: loaded.background });
    markDesktop(root, settings.desktopBridge || (win && win.tallyDesktop));
    return {
      mode: loaded.mode,
      background: loaded.background,
      dark: dark,
      migrated: loaded.migrated,
      needsMigration: loaded.needsMigration
    };
  }

  return {
    THEME_KEY: THEME_KEY,
    THEME_MIGRATION_KEY: THEME_MIGRATION_KEY,
    THEME_MODES: THEME_MODES,
    THEME_BACKGROUNDS: THEME_BACKGROUNDS,
    normalizeMode: normalizeMode,
    normalizeBackground: normalizeBackground,
    parseMode: parseMode,
    load: load,
    saveMode: saveMode,
    systemPrefersDark: systemPrefersDark,
    isDark: isDark,
    applyToRoot: applyToRoot,
    markDesktop: markDesktop,
    applyInitial: applyInitial
  };
});
