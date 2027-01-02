'use strict';

var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var vm = require('vm');
var rules = require('../桌面端/页面源码/资源/模块/账本规则.js');
var storage = require('../桌面端/页面源码/资源/模块/存储适配器.js');
var sessions = require('../桌面端/页面源码/资源/模块/账本会话.js');
var themePreferences = require('../桌面端/页面源码/资源/模块/主题偏好.js');
var themeViews = require('../桌面端/页面源码/资源/模块/主题界面.js');
var pickers = require('../桌面端/页面源码/资源/模块/选择器.js');
var motion = require('../桌面端/页面源码/资源/模块/动效.js');
var builder = require('./构建单文件.js');

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

function memoryStorage(initial) {
  var values = Object.assign({}, initial || {});
  return {
    values: values,
    getItem: function (key) { return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null; },
    setItem: function (key, value) { values[key] = String(value); },
    removeItem: function (key) { delete values[key]; }
  };
}

function entry(id, amount, date) {
  return {
    id: id,
    amount: amount,
    merchant: '',
    date: date || '2026-11-23',
    time: '',
    category: 'food',
    note: '',
    source: 'manual',
    edited: false,
    createdAt: 1
  };
}

test('纯规则统一日期、补丁和导入计算', function () {
  assert.deepStrictEqual(rules.parseEntryDate('2026年11月23日 08:30'), { ok: true, date: '2026-11-23' });
  assert.strictEqual(rules.calcAmount('１２＋８－３').value, 17);
  var patch = rules.buildBookPatch(
    { entries: [entry('old', 3)], plans: [] },
    { entries: [entry('old', 4), entry('new', 5)], plans: [] }
  );
  assert.deepStrictEqual(patch.entries.add.map(function (item) { return item.value.id; }), ['new']);
  assert.deepStrictEqual(patch.entries.update.map(function (item) { return item.id; }), ['old']);
  assert.strictEqual(rules.patchMatchesRemoteBook(
    { entries: [entry('old', 4), entry('new', 5)], plans: [] },
    patch
  ), true);
});

test('本地仓库负责规范化、冲突拒绝和损坏原始数据保留', function () {
  var store = memoryStorage();
  var repository = storage.createLocalBookRepository({
    storage: store,
    storeKey: 'book',
    recoveryKey: 'recovery',
    getToday: function () { return '2026-11-23'; }
  });
  var first = repository.commit({ raw: '', revision: 0 }, { entries: [entry('a', 8)], plans: [] });
  assert.strictEqual(first.ok, true);
  var saved = JSON.parse(store.values.book);
  assert.deepStrictEqual(saved.checkins, ['2026-11-23']);

  var conflict = repository.commit(
    { raw: '', revision: 0 },
    { entries: [entry('b', 9)], plans: [] }
  );
  assert.strictEqual(conflict.code, 'STORAGE_CONFLICT');

  store.values.book = '{broken';
  var corrupt = repository.load();
  assert.strictEqual(corrupt.code, 'BOOK_CORRUPT');
  assert.strictEqual(store.values.recovery, '{broken');
  assert.strictEqual(store.values.book, '{broken');
});

test('远程仓库只在请求仍属当前会话时落缓存', async function () {
  var writes = [];
  var clears = 0;
  var cache = {
    write: function (config, book, revision) { writes.push({ book: book, revision: revision }); },
    read: function () { return null; },
    clear: function () { clears++; }
  };
  var applyAttempts = 0;
  var transport = {
    request: async function (config, pathname, method) {
      if (pathname === '/api/book/apply') {
        applyAttempts++;
        if (applyAttempts === 1) throw new Error('response lost');
        return {
          status: 200,
          data: { book: { entries: [entry('a', 5)], plans: [] }, revision: 2, effects: {} }
        };
      }
      if (pathname === '/api/book?since=0') {
        return {
          status: 200,
          data: {
            bookVersion: 5,
            book: { v: 5, entries: [entry('a', 5)], plans: [] },
            revision: 2
          }
        };
      }
      return { status: 401, data: { message: 'expired' } };
    }
  };
  var repository = storage.createRemoteBookRepository({ transport: transport, cache: cache });
  // 页面只在配对/加载确认过 v5 协议后才允许写入，这里先模拟已确认。
  repository.markServerVerified(true);
  var config = { url: 'http://192.168.1.2:47831', token: 't', serverId: 's' };
  var result = await repository.commit(
    config,
    { book: { entries: [], plans: [] }, revision: 1, raw: '{}' },
    { entries: [entry('a', 5)], plans: [] },
    { shouldContinue: function () { return true; } }
  );
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.recoveredSave, true);
  assert.strictEqual(writes.length, 1);

  var stale = await repository.commit(
    config,
    { book: { entries: [], plans: [] }, revision: 1, raw: '{}' },
    { entries: [entry('b', 6)], plans: [] },
    { shouldContinue: function () { return false; } }
  );
  assert.strictEqual(stale.code, 'STALE_SESSION');
  assert.strictEqual(writes.length, 1);
  assert.strictEqual(clears, 0);
});

test('账本会话统一保存互斥、失败回滚和远程代数丢弃', async function () {
  var uiBook = { entries: [], plans: [] };
  var pendingResolve;
  var repository = {
    commit: function () {
      return new Promise(function (resolve) { pendingResolve = resolve; });
    },
    load: async function () {
      return { ok: true, book: { entries: [], plans: [] }, revision: 0, raw: '{}' };
    }
  };
  var session = sessions.createBookSession({
    getBook: function () { return uiBook; },
    setBook: function (book) { uiBook = book; }
  });
  session.configure({ local: repository, desktop: repository, remote: repository });
  session.setMode('remote');
  session.setRemoteConfig({ url: 'http://192.168.1.2:47831', token: 't', serverId: 's' });
  session.setRemoteOnline(true);
  var baseBook = { entries: [entry('base', 1)], plans: [] };
  session.acceptBook(baseBook, 1, JSON.stringify({ v: 4, entries: baseBook.entries, plans: [] }));

  uiBook = { entries: [entry('next', 2)], plans: [] };
  var first = session.commit();
  assert.strictEqual(session.saving, true);
  var busy = session.commit();
  assert.strictEqual(busy.code, 'BUSY');
  pendingResolve({ ok: false, code: 'FAILED', online: true });
  var failed = await first;
  assert.strictEqual(failed.ok, false);
  assert.strictEqual(session.saving, false);
  assert.deepStrictEqual(uiBook.entries.map(function (item) { return item.id; }), ['base']);

  pendingResolve = null;
  var second = session.commit();
  session.beginRemoteGeneration();
  pendingResolve({ ok: true, book: uiBook, revision: 2, raw: '{}', online: true });
  var stale = await second;
  assert.strictEqual(stale.code, 'STALE_SESSION');
});

test('会话提交不深拷贝整本账本且本地不常驻克隆快照', async function () {
  var reads = 0;
  var bookEntry = entry('watched', 3);
  Object.defineProperty(bookEntry, 'note', {
    enumerable: true,
    get: function () {
      reads++;
      return '只应在仓库真正读取时访问';
    }
  });
  var uiBook = { entries: [bookEntry], plans: [] };
  var seenPrevious = null;
  var repository = {
    commit: function (previous, nextBook) {
      seenPrevious = previous;
      return {
        ok: true,
        raw: '{"v":4,"entries":[],"plans":[]}',
        book: nextBook,
        revision: 1
      };
    }
  };
  var session = sessions.createBookSession({
    getBook: function () { return uiBook; },
    setBook: function (book) { uiBook = book; }
  });
  session.configure({ local: repository, desktop: repository, remote: repository });
  session.setMode('local');
  var localResult = session.commit();
  assert.strictEqual(localResult.ok, true);
  assert.strictEqual(reads, 0, '本地提交不应因会话克隆读取整本账本');
  assert.strictEqual('baseBook' in session.snapshot(), false);

  var saved = { v: 4, entries: [entry('saved', 1)], plans: [] };
  session.setMode('desktop');
  session.acceptBook(saved, 4, JSON.stringify(saved));
  var sharedResult = await session.commit();
  assert.strictEqual(sharedResult.ok, true);
  assert.strictEqual(reads, 0, '共享提交只解析旧原始串，不应序列化或深拷贝当前整本账本');
  assert.deepStrictEqual(
    seenPrevious.book.entries.map(function (item) { return item.id; }),
    ['saved']
  );
});

test('构建器支持常见脚本属性与引号并拒绝越界路径', function () {
  var temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-build-test-'));
  try {
    var sourceDir = path.join(temp, '源码');
    fs.mkdirSync(sourceDir);
    fs.writeFileSync(path.join(sourceDir, '规则.js'), "window.__loaded = 'ok';", 'utf8');
    var result = builder.inlineLocalScripts([
      '<script data-module="规则" src=\'规则.js\' defer></script>',
      '<script type="text/javascript"\n src="https://example.com/external.js"></script>'
    ].join('\n'), sourceDir, temp);
    assert.strictEqual(result.count, 1);
    assert.ok(result.html.indexOf("window.__loaded = 'ok';") >= 0);
    assert.ok(result.html.indexOf('data-module="规则"') >= 0);
    assert.ok(result.html.indexOf('defer>') >= 0);
    assert.ok(result.html.indexOf('src=\'规则.js\'') < 0);
    assert.ok(result.html.indexOf('https://example.com/external.js') >= 0);
    assert.throws(function () {
      builder.inlineLocalScripts(
        '<script src="../越界.js"></script>',
        path.join(temp, '嵌套'),
        path.join(temp, '嵌套', '项目')
      );
    }, /越出项目目录/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('主题偏好统一键、旧偏好迁移和存储抛错容错', function () {
  var writes = [];
  var values = {};
  var store = {
    getItem: function (key) {
      return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null;
    },
    setItem: function (key, value) {
      values[key] = String(value);
      writes.push({ key: key, value: String(value) });
    }
  };
  values[themePreferences.THEME_KEY] = JSON.stringify({ mode: 'dark' });
  var migrated = themePreferences.load({ storage: store, migrate: true });
  assert.strictEqual(migrated.mode, 'light');
  assert.strictEqual(migrated.wroteMigration, true);
  assert.deepStrictEqual(JSON.parse(values[themePreferences.THEME_KEY]), { mode: 'light' });
  assert.strictEqual(values[themePreferences.THEME_MIGRATION_KEY], '1');
  var writeCount = writes.length;
  var second = themePreferences.load({ storage: store, migrate: true });
  assert.strictEqual(second.mode, 'light');
  assert.strictEqual(second.migrated, true);
  assert.strictEqual(writes.length, writeCount);

  values[themePreferences.THEME_KEY] = JSON.stringify({ mode: 'auto' });
  assert.strictEqual(themePreferences.load({ storage: store, migrate: false }).mode, 'auto');
  values[themePreferences.THEME_KEY] = JSON.stringify({ mode: 'custom' });
  assert.strictEqual(themePreferences.load({ storage: store }).mode, 'light');
  assert.strictEqual(themePreferences.saveMode('dark', {
    storage: store,
    background: 'pixel-graph'
  }), true);
  assert.deepStrictEqual(JSON.parse(values[themePreferences.THEME_KEY]), {
    mode: 'dark',
    background: 'pixel-graph'
  });
  assert.strictEqual(themePreferences.load({ storage: store, migrate: false }).background, 'pixel-graph');

  var readErrors = [];
  var writeErrors = [];
  var blocked = themePreferences.load({
    getStorage: function () { throw new Error('storage blocked'); },
    migrate: true,
    onReadError: function (error) { readErrors.push(error.message); },
    onWriteError: function (error) { writeErrors.push(error.message); }
  });
  assert.strictEqual(blocked.mode, 'light');
  assert.deepStrictEqual(readErrors, ['storage blocked']);
  assert.deepStrictEqual(writeErrors, ['storage blocked']);
});

test('首屏主题同步应用且 localStorage 抛错时保持浅色和桌面标记', function () {
  function createRoot() {
    var classes = Object.create(null);
    return {
      attrs: {},
      style: { colorScheme: '' },
      classList: {
        add: function (name) { classes[name] = true; },
        remove: function (name) { delete classes[name]; },
        contains: function (name) { return !!classes[name]; }
      },
      setAttribute: function (name, value) { this.attrs[name] = String(value); }
    };
  }
  var root = createRoot();
  var initial = themePreferences.applyInitial({
    window: {
      matchMedia: function () { return { matches: true }; },
      tallyDesktop: { isDesktop: true }
    },
    document: { documentElement: root },
    getStorage: function () { throw new Error('blocked'); }
  });
  assert.deepStrictEqual(
    { mode: initial.mode, dark: initial.dark },
    { mode: 'light', dark: false }
  );
  assert.strictEqual(root.attrs['data-theme'], 'light');
  assert.strictEqual(root.attrs['data-background'], 'default');
  assert.strictEqual(root.style.colorScheme, 'light');
  assert.strictEqual(root.classList.contains('is-dark'), false);
  assert.strictEqual(root.classList.contains('is-desktop'), true);

  var autoRoot = createRoot();
  var autoValues = {
    [themePreferences.THEME_KEY]: JSON.stringify({ mode: 'auto' }),
    [themePreferences.THEME_MIGRATION_KEY]: '1'
  };
  var auto = themePreferences.applyInitial({
    window: { matchMedia: function () { return { matches: true }; } },
    document: { documentElement: autoRoot },
    storage: {
      getItem: function (key) { return autoValues[key] || null; },
      setItem: function () {}
    }
  });
  assert.strictEqual(auto.mode, 'auto');
  assert.strictEqual(auto.dark, true);
  assert.strictEqual(autoRoot.classList.contains('is-dark'), true);
  assert.strictEqual(autoRoot.attrs['data-theme'], 'auto');
  assert.strictEqual(autoRoot.attrs['data-background'], 'default');
  assert.strictEqual(autoRoot.style.colorScheme, 'dark');

  var pixelRoot = createRoot();
  var pixel = themePreferences.applyInitial({
    window: { matchMedia: function () { return { matches: false }; } },
    document: { documentElement: pixelRoot },
    storage: {
      getItem: function (key) {
        if (key === themePreferences.THEME_KEY) {
          return JSON.stringify({ mode: 'light', background: 'pixel-clouds' });
        }
        if (key === themePreferences.THEME_MIGRATION_KEY) return '1';
        return null;
      },
      setItem: function () {}
    }
  });
  assert.strictEqual(pixel.background, 'pixel-clouds');
  assert.strictEqual(pixelRoot.attrs['data-background'], 'pixel-clouds');
});

test('首屏预置同步调用偏好模块且页面不再复制主题键与迁移逻辑', function () {
  var pageHtml = fs.readFileSync(path.join(
    __dirname, '..', '桌面端', '页面源码', '页面.html'), 'utf8');
  var moduleTag = '<script src="资源/模块/主题偏好.js"></script>';
  var moduleIndex = pageHtml.indexOf(moduleTag);
  var callIndex = pageHtml.indexOf('api.applyInitial({');
  assert.ok(moduleIndex >= 0, '首屏必须先声明主题偏好模块');
  assert.ok(callIndex > moduleIndex, '首屏内联脚本必须在模块之后同步调用');
  assert.strictEqual(/<script[^>]*\b(?:async|defer)\b/i.test(moduleTag), false);
  assert.strictEqual(pageHtml.indexOf(themePreferences.THEME_KEY), -1);
  assert.strictEqual(pageHtml.indexOf(themePreferences.THEME_MIGRATION_KEY), -1);
  assert.ok(pageHtml.indexOf("script-src 'self' 'unsafe-inline'") >= 0);
});

test('动效入口按系统偏好初始化且无动画时不创建装饰层', function () {
  function media(matches) {
    return { matches: matches, addEventListener: function () {} };
  }
  function node() {
    var classes = Object.create(null);
    var attrs = {};
    var listeners = {};
    return {
      attrs: attrs,
      style: {
        setProperty: function (name, value) { attrs[name] = value; },
        removeProperty: function (name) { delete attrs[name]; }
      },
      classList: {
        add: function (name) { classes[name] = true; },
        remove: function (name) { delete classes[name]; },
        toggle: function (name, force) {
          if (force) classes[name] = true;
          else delete classes[name];
        },
        contains: function (name) { return !!classes[name]; }
      },
      setAttribute: function (name, value) { attrs[name] = String(value); },
      getAttribute: function (name) { return attrs[name] || null; },
      removeAttribute: function (name) { delete attrs[name]; },
      addEventListener: function (name, handler) {
        (listeners[name] || (listeners[name] = [])).push(handler);
      },
      emit: function (name, event) {
        (listeners[name] || []).forEach(function (handler) { handler(event); });
      }
    };
  }

  var root = node();
  var dialog = node();
  dialog.hidden = false;
  dialog.classList.add('confirm-modal');
  var card = node();
  card.classList.add('action-confirm-card');
  dialog.querySelector = function (selector) {
    return selector === '.modal-card' ? card : null;
  };
  var appended = [];
  var doc = {
    body: { appendChild: function (item) { appended.push(item); } },
    documentElement: root,
    hidden: false,
    querySelector: function () { return null; },
    querySelectorAll: function () { return [dialog]; },
    createElement: function () { return node(); }
  };
  var win = {
    innerWidth: 1440,
    matchMedia: function (query) {
      return media(query.indexOf('reduce') >= 0);
    },
    setTimeout: function () { return 1; },
    clearTimeout: function () {}
  };
  var view = motion.create({ window: win, document: doc });
  assert.strictEqual(typeof view.init, 'function');
  assert.strictEqual(root.classList.contains('fx-enabled'), true);
  assert.strictEqual(root.classList.contains('fx-motion-ok'), false);
  assert.strictEqual(view.reduced(), true);
  view.dismiss(dialog);
  assert.strictEqual(appended.length, 0);
  view.pulse(dialog, 'fx-test', 100);
  assert.strictEqual(dialog.classList.contains('fx-test'), false);
  assert.strictEqual(view.burst(dialog, 8), undefined);
});

test('动效控制器支持动态媒体切换、单波纹与退场层幂等清理', function () {
  function media(matches) {
    var listeners = [];
    return {
      matches: matches,
      addEventListener: function (name, handler) {
        if (name === 'change') listeners.push(handler);
      },
      set: function (next) {
        this.matches = next;
        listeners.forEach(function (handler) { handler({ matches: next }); });
      }
    };
  }
  function classList() {
    var values = Object.create(null);
    return {
      add: function (name) { values[name] = true; },
      remove: function (name) { delete values[name]; },
      toggle: function (name, force) {
        if (force) values[name] = true;
        else delete values[name];
      },
      contains: function (name) { return !!values[name]; }
    };
  }
  function element(attrs) {
    var listeners = Object.create(null);
    var properties = Object.assign({}, attrs || {});
    var node = {
      attrs: properties,
      hidden: false,
      children: [],
      parentNode: null,
      style: {
        setProperty: function (name, value) { properties[name] = value; },
        removeProperty: function (name) { delete properties[name]; },
        getPropertyValue: function (name) { return properties[name] || ''; }
      },
      classList: classList(),
      appendChild: function (child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild: function (child) {
        var index = this.children.indexOf(child);
        if (index >= 0) this.children.splice(index, 1);
        child.parentNode = null;
      },
      cloneNode: function () {
        var copy = element(Object.assign({}, properties));
        copy.hidden = false;
        return copy;
      },
      querySelector: function () { return null; },
      querySelectorAll: function () { return []; },
      addEventListener: function (name, handler) {
        (listeners[name] || (listeners[name] = [])).push(handler);
      },
      removeEventListener: function (name, handler) {
        listeners[name] = (listeners[name] || []).filter(function (item) { return item !== handler; });
      },
      dispatch: function (name, event) {
        (listeners[name] || []).slice().forEach(function (handler) { handler(event); });
      },
      setAttribute: function (name, value) { properties['attr:' + name] = String(value); },
      getAttribute: function (name) { return properties['attr:' + name] || null; },
      removeAttribute: function (name) { delete properties['attr:' + name]; },
      matches: function () { return false; },
      closest: function () { return null; },
      getBoundingClientRect: function () {
        return { left: 0, top: 0, right: 120, bottom: 40, width: 120, height: 40 };
      }
    };
    return node;
  }

  var root = element();
  var body = element();
  var listenerMap = Object.create(null);
  var doc = {
    documentElement: root,
    body: body,
    hidden: false,
    querySelector: function () { return null; },
    querySelectorAll: function () { return []; },
    createElement: function () { return element(); },
    addEventListener: function (name, handler) {
      (listenerMap[name] || (listenerMap[name] = [])).push(handler);
    },
    removeEventListener: function (name, handler) {
      listenerMap[name] = (listenerMap[name] || []).filter(function (item) { return item !== handler; });
    },
    dispatch: function (name, event) {
      (listenerMap[name] || []).slice().forEach(function (handler) { handler(event); });
    }
  };
  var motionMedia = media(false);
  var fineMedia = media(true);
  var windowListeners = Object.create(null);
  var rafs = [];
  var win = {
    innerWidth: 1440,
    matchMedia: function (query) {
      return query.indexOf('reduce') >= 0 ? motionMedia : fineMedia;
    },
    setTimeout: function () { return 1; },
    clearTimeout: function () {},
    requestAnimationFrame: function (fn) { rafs.push(fn); return rafs.length; },
    cancelAnimationFrame: function () {},
    addEventListener: function (name, handler) {
      (windowListeners[name] || (windowListeners[name] = [])).push(handler);
    },
    removeEventListener: function (name, handler) {
      windowListeners[name] = (windowListeners[name] || []).filter(function (item) { return item !== handler; });
    }
  };
  var view = motion.create({ window: win, document: doc });
  view.init();
  assert.strictEqual(root.classList.contains('fx-motion-ok'), true);

  motionMedia.set(true);
  assert.strictEqual(root.classList.contains('fx-motion-ok'), false);
  motionMedia.set(false);
  assert.strictEqual(root.classList.contains('fx-motion-ok'), true);

  var button = element();
  button.getAttribute = function (name) {
    return name === 'aria-disabled' ? 'false' : null;
  };
  button.closest = function (selector) {
    return String(selector).split(/\s*,\s*/).indexOf('.btn') >= 0 ? button : null;
  };
  button.querySelectorAll = function () { return []; };
  button.querySelector = function (selector) {
    if (selector === '.fx-ripple') {
      return button.children.filter(function (node) {
        return (node.classList && node.classList.contains('fx-ripple')) ||
          node.className === 'fx-ripple';
      })[0] || null;
    }
    return null;
  };
  var pointer = {
    button: 0,
    clientX: 20,
    clientY: 15,
    pointerType: 'mouse',
    target: button
  };
  doc.dispatch('pointerdown', pointer);
  doc.dispatch('pointerdown', pointer);
  assert.strictEqual(button.children.filter(function (node) {
    return (node.classList && node.classList.contains('fx-ripple')) ||
      node.className === 'fx-ripple';
  }).length, 1);
  view.destroy();
  assert.strictEqual(button.children.length, 0);
  assert.strictEqual(button.classList.contains('fx-ripple-host'), false);
  assert.strictEqual(root.classList.contains('fx-enabled'), false);

  var second = motion.create({ window: win, document: doc });
  var modal = element();
  var card = element();
  modal.querySelector = function (selector) {
    if (selector === '.modal-card') return card;
    return null;
  };
  modal.querySelectorAll = function () { return []; };
  modal.hidden = false;
  second.dismiss(modal);
  second.dismiss(modal);
  assert.strictEqual(body.children.length, 1);
  assert.strictEqual(body.children[0].className, 'fx-exit-layer');
  second.cancel(modal);
  assert.strictEqual(body.children.length, 0);
});

test('动效控制器新增聚光灯、星火、滚动进度与低帧率降级且再少动态下全部停用', function () {
  function media(matches) {
    var listeners = [];
    return {
      matches: matches,
      addEventListener: function (name, handler) {
        if (name === 'change') listeners.push(handler);
      },
      set: function (next) {
        this.matches = next;
        listeners.forEach(function (handler) { handler({ matches: next }); });
      }
    };
  }
  function makeClassList() {
    var values = Object.create(null);
    return {
      add: function (name) { values[name] = true; },
      remove: function (name) { delete values[name]; },
      toggle: function (name, force) {
        if (force) values[name] = true;
        else delete values[name];
      },
      contains: function (name) { return !!values[name]; }
    };
  }
  function makeNode(tagName) {
    var listeners = Object.create(null);
    var styleValues = Object.create(null);
    var node = {
      tagName: tagName || 'DIV',
      children: [],
      parentNode: null,
      hidden: false,
      className: '',
      classList: makeClassList(),
      style: {
        setProperty: function (name, value) { styleValues[name] = String(value); },
        removeProperty: function (name) { delete styleValues[name]; },
        getPropertyValue: function (name) { return styleValues[name] || ''; },
        transition: ''
      },
      appendChild: function (child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      insertBefore: function (child, before) {
        child.parentNode = this;
        var index = this.children.indexOf(before);
        if (index < 0) this.children.push(child);
        else this.children.splice(index, 0, child);
        return child;
      },
      removeChild: function (child) {
        var index = this.children.indexOf(child);
        if (index >= 0) this.children.splice(index, 1);
        child.parentNode = null;
      },
      setAttribute: function () {},
      getAttribute: function () { return null; },
      removeAttribute: function () {},
      addEventListener: function (name, handler) {
        (listeners[name] || (listeners[name] = [])).push(handler);
      },
      removeEventListener: function (name, handler) {
        listeners[name] = (listeners[name] || []).filter(function (item) { return item !== handler; });
      },
      getBoundingClientRect: function () {
        return { left: 0, top: 0, right: 120, bottom: 40, width: 120, height: 40 };
      },
      closest: function () { return null; },
      querySelector: function () { return null; },
      querySelectorAll: function () { return []; },
      get firstChild() { return this.children[0] || null; },
      get offsetWidth() { return 100; }
    };
    return node;
  }

  var root = makeNode('HTML');
  root.scrollHeight = 2000;
  var body = makeNode('BODY');
  var bgScene = makeNode('SVG');
  bgScene.className = 'bg-scene';
  var hero = makeNode('SECTION');
  var plansHero = makeNode('SECTION');
  var tabbar = makeNode('NAV');
  var navLedger = makeNode('BUTTON');
  navLedger.classList.add('tab-item', 'is-active');
  tabbar.appendChild(navLedger);
  var scrollProgress = makeNode('DIV');
  scrollProgress.className = 'scroll-progress';
  var themeReveal = makeNode('DIV');

  var queryMap = {
    '.bg-scene': bgScene,
    '.hero': hero,
    '.hero, .card, .plans-card': [hero, plansHero],
    '#tabbar': tabbar,
    '#scrollProgress': scrollProgress,
    '#themeReveal': themeReveal
  };
  var docListeners = Object.create(null);
  var doc = {
    documentElement: root,
    body: body,
    hidden: false,
    getElementById: function (id) {
      if (id === 'scrollProgress') return scrollProgress;
      return null;
    },
    querySelector: function (selector) {
      if (selector === '.hero' && queryMap['.hero'].__removed) return null;
      return queryMap[selector] || null;
    },
    querySelectorAll: function (selector) {
      if (selector === '#tabbar .tab-item') return [navLedger];
      if (selector === '.hero') return [hero, plansHero];
      if (selector === '.hero, .card, .plans-card') return [hero, plansHero];
      if (selector.indexOf('.bg-particles') >= 0) {
        return [].concat(body.children, hero.children, tabbar.children).filter(function (node) {
          return node.className === 'bg-particles' || node.className === 'fx-hero-aura' || node.className === 'fx-sparkles' || node.className === 'fx-spark' || node.className === 'tab-thumb';
        });
      }
      if (selector.indexOf('.fx-ripple') >= 0) return [];
      return [];
    },
    createElement: function (tag) { return makeNode(tag); },
    addEventListener: function (name, handler) {
      (docListeners[name] || (docListeners[name] = [])).push(handler);
    },
    removeEventListener: function (name, handler) {
      docListeners[name] = (docListeners[name] || []).filter(function (item) { return item !== handler; });
    }
  };
  var winListeners = Object.create(null);
  var rafQueue = [];
  function drainRaf(limit) {
    var n = 0;
    while (rafQueue.length && n < limit) { rafQueue.shift()(); n++; }
  }
  var win = {
    innerWidth: 1440,
    innerHeight: 900,
    pageYOffset: 0,
    matchMedia: function (query) {
      if (query.indexOf('reduce') >= 0) return reduceMedia;
      return fineMedia;
    },
    setTimeout: function (fn) { return 1; },
    clearTimeout: function () {},
    requestAnimationFrame: function (fn) { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame: function () {},
    addEventListener: function (name, handler) {
      (winListeners[name] || (winListeners[name] = [])).push(handler);
    },
    removeEventListener: function (name, handler) {
      winListeners[name] = (winListeners[name] || []).filter(function (item) { return item !== handler; });
    }
  };
  var reduceMedia = media(false);
  var fineMedia = media(true);

  var view = motion.create({ window: win, document: doc });
  assert.strictEqual(typeof view.playThemeReveal, 'function');
  view.init();

  // 卡片高光：装饰层插入 hero，但不会给文字节点写入 3D 倾角状态
  assert.strictEqual(hero.classList.contains('sp-card'), true);
  assert.strictEqual(plansHero.classList.contains('sp-card'), true);
  assert.ok(hero.children.some(function (child) { return child.className === 'fx-hero-aura'; }));
  assert.ok(hero.children.some(function (child) { return child.className === 'fx-sparkles'; }));
  assert.ok(plansHero.children.some(function (child) { return child.className === 'fx-hero-aura'; }));
  assert.ok(plansHero.children.some(function (child) { return child.className === 'fx-sparkles'; }));
  assert.strictEqual(hero.classList.contains('is-tilting'), false);

  // 背景微粒：真实页面才注入
  assert.ok(body.children.some(function (child) { return child.className === 'bg-particles'; }));

  // 标签栏滑块：插入指示器并跟随激活项
  assert.ok(tabbar.children.some(function (child) { return child.className === 'tab-thumb'; }));

  // 滚动进度：滚动后写入比例
  win.pageYOffset = 450;
  (winListeners.scroll || []).forEach(function (handler) { handler({}); });
  drainRaf(5);
  assert.ok(Number(scrollProgress.style.getPropertyValue('--fx-progress')) > 0);
  assert.strictEqual(scrollProgress.classList.contains('is-on'), true);

  // 点击星火：按下主按钮生成 6 条光线，定时器回调后清理
  var sparkButton = makeNode('BUTTON');
  sparkButton.className = 'btn btn-primary';
  sparkButton.closest = function (selector) {
    return String(selector).split(/\s*,\s*/).indexOf('.btn-primary') >= 0 ? sparkButton : null;
  };
  (docListeners.pointerdown || []).forEach(function (handler) {
    handler({ button: 0, clientX: 200, clientY: 120, pointerType: 'mouse', target: sparkButton, defaultPrevented: false, isPrimary: true });
  });
  assert.ok(body.children.some(function (child) { return child.className === 'fx-spark'; }));

  // 主题揭幕：写入起点并挂上播放 class
  view.playThemeReveal(320, 64);
  drainRaf(5);
  assert.strictEqual(themeReveal.style.getPropertyValue('--fx-reveal-x'), '320px');
  assert.strictEqual(themeReveal.style.getPropertyValue('--fx-reveal-y'), '64px');
  assert.strictEqual(themeReveal.classList.contains('is-playing'), true);

  // 低帧率降级：连续慢帧后挂上 fx-low-power
  // 连续慢帧：直接调用已入队的帧预算回调（每帧间隔 50ms > 24ms 阈值）
  var watcher = rafQueue.pop();
  var stamp = 0;
  for (var f = 0; f < 40; f++) {
    stamp += 50;
    var next = rafQueue.pop();
    watcher(stamp);
    watcher = next || watcher;
    if (root.classList.contains('fx-low-power')) break;
  }
  assert.strictEqual(root.classList.contains('fx-low-power'), true);

  // 减少动态：所有新装饰停止且不创建
  reduceMedia.set(true);
  assert.strictEqual(root.classList.contains('fx-motion-ok'), false);
  view.destroy();
  assert.strictEqual(root.classList.contains('fx-enabled'), false);
  assert.strictEqual(root.classList.contains('fx-low-power'), false);
  assert.strictEqual(body.children.filter(function (child) { return child.className === 'bg-particles'; }).length, 0);
});

test('悬浮清晰度规则禁止文字继承 3D、裁切和缩放', function () {
  var css = fs.readFileSync(path.join(
    __dirname, '..', '桌面端', '页面源码', '资源', '样式.css'), 'utf8');
  var motionSource = fs.readFileSync(path.join(
    __dirname, '..', '桌面端', '页面源码', '资源', '模块', '动效.js'), 'utf8');
  assert.strictEqual(/\.hero\.is-tilting|translateZ\(|background-clip:\s*text|-webkit-text-fill-color:\s*transparent/.test(css), false);
  assert.strictEqual(/\.hero:hover\s+\.hero-chip\s*\{[^}]*transform/.test(css), false);
  assert.strictEqual(/\.stats:hover,[\s\S]*?\.checkin:hover\s*\{[^}]*transform/.test(css), false);
  assert.strictEqual(/\bTILT_SELECTOR\b|is-tilting|--fx-rx|--fx-ry/.test(motionSource), false);
});

test('像素主题只给未选中分类铺半透明底，选中态保持品牌色可读', function () {
  var pixelCss = fs.readFileSync(path.join(
    __dirname, '..', '桌面端', '页面源码', '资源', '像素背景.css'), 'utf8');
  var baseCss = fs.readFileSync(path.join(
    __dirname, '..', '桌面端', '页面源码', '资源', '样式.css'), 'utf8');
  var pickerSelectors = [];
  pixelCss.replace(/(^|\})\s*([^{}]+)\{/g, function (match, brace, selector) {
    selector.split(',').forEach(function (part) {
      if (/\.card\s+\.cat-pick\b/.test(part)) pickerSelectors.push(part.trim());
    });
    return match;
  });
  assert.ok(pickerSelectors.length >= 2, '像素主题应同时约束浅色与深色分类按钮底色');
  pickerSelectors.forEach(function (selector) {
    assert.ok(/:not\(\[aria-checked="true"\]\)/.test(selector), '像素主题底色规则不应覆盖选中态：' + selector);
  });
  assert.ok(/\.cat-pick\[aria-checked="true"\]\s*\{[^}]*background:\s*var\(--brand\)[^}]*color:\s*var\(--on-brand\)/.test(baseCss));
});

test('主题界面工厂显式接线面板、键盘、系统变化与平台同步', function () {
  function eventTarget() {
    var listeners = {};
    return {
      listeners: listeners,
      addEventListener: function (name, handler) {
        (listeners[name] || (listeners[name] = [])).push(handler);
      },
      emit: function (name, event) {
        (listeners[name] || []).forEach(function (handler) { handler(event); });
      }
    };
  }
  function element(attributes) {
    var target = eventTarget();
    var attrs = Object.assign({}, attributes || {});
    target.attrs = attrs;
    target.setAttribute = function (name, value) { attrs[name] = String(value); };
    target.getAttribute = function (name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    };
    target.focus = function () { doc.activeElement = target; };
    return target;
  }

  var classes = Object.create(null);
  var removedVariables = [];
  var root = {
    style: {
      colorScheme: '',
      removeProperty: function (name) { removedVariables.push(name); }
    },
    classList: {
      add: function (name) { classes[name] = true; },
      remove: function (name) { delete classes[name]; },
      contains: function (name) { return !!classes[name]; }
    },
    attrs: {},
    setAttribute: function (name, value) { this.attrs[name] = String(value); }
  };
  var meta = element();
  var themeButton = element();
  var themeIcon = element();
  var modesBox = element();
  var modeButtons = ['auto', 'light', 'dark'].map(function (mode) {
    return element({ 'data-mode': mode });
  });
  var backgroundsBox = element();
  var backgroundButtons = ['default', 'pixel-ocean', 'pixel-city', 'pixel-graph', 'pixel-clouds'].map(function (background) {
    return element({ 'data-background': background });
  });
  var themePop = element();
  themePop.hidden = true;
  themePop.querySelectorAll = function (selector) {
    if (selector === '.theme-mode') return modeButtons;
    if (selector === '.theme-background') return backgroundButtons;
    if (selector === '.theme-mode[aria-checked="true"]') {
      return modeButtons.filter(function (button) {
        return button.getAttribute('aria-checked') === 'true';
      });
    }
    return [];
  };
  themePop.querySelector = function (selector) {
    if (selector === '.theme-modes') return modesBox;
    if (selector === '.theme-backgrounds') return backgroundsBox;
    return themePop.querySelectorAll(selector)[0] || null;
  };
  var docTarget = eventTarget();
  var doc = {
    documentElement: root,
    activeElement: null,
    addEventListener: docTarget.addEventListener,
    listeners: docTarget.listeners,
    emit: docTarget.emit,
    querySelector: function (selector) {
      return selector === 'meta[name="theme-color"]' ? meta : null;
    }
  };
  var media = {
    matches: true,
    listeners: [],
    addEventListener: function (name, handler) {
      if (name === 'change') this.listeners.push(handler);
    },
    change: function (matches) {
      this.matches = matches;
      this.listeners.forEach(function (handler) { handler({ matches: matches }); });
    }
  };
  var win = {
    matchMedia: function () { return media; },
    TallyTheme: null
  };
  var desktopCalls = [];
  var systemBarCalls = [];
  var settingsClosed = [];
  var overlayEvents = [];
  var values = {
    [themePreferences.THEME_KEY]: JSON.stringify({ mode: 'auto' }),
    [themePreferences.THEME_MIGRATION_KEY]: '1'
  };
  var store = {
    getItem: function (key) { return values[key] || null; },
    setItem: function (key, value) { values[key] = String(value); }
  };
  var view = themeViews.createThemeView({
    window: win,
    document: doc,
    elements: {
      btnTheme: themeButton,
      themeIcon: themeIcon,
      themePop: themePop
    },
    desktopBridge: {
      setWindowTheme: function (theme) { desktopCalls.push(theme); }
    },
    nativePlugins: function () {
      return {
        SystemBars: {
          setStyle: function (style) {
            systemBarCalls.push(style.style);
            return Promise.resolve();
          }
        }
      };
    },
    debounce: function (fn) { return fn; },
    closeSettingsPop: function (restoreFocus) { settingsClosed.push(restoreFocus); },
    dismissOverlay: function (target) { overlayEvents.push({ type: 'dismiss', target: target }); },
    cancelOverlay: function (target) { overlayEvents.push({ type: 'cancel', target: target }); },
    getStorage: function () { return store; },
    getComputedStyle: function () {
      return {
        getPropertyValue: function () {
          return root.classList.contains('is-dark') ? '#0b0b12' : '#f2f2f7';
        }
      };
    },
    console: { warn: function () {} }
  });

  view.init();
  assert.strictEqual(root.attrs['data-theme'], 'auto');
  assert.strictEqual(root.attrs['data-background'], 'default');
  assert.strictEqual(root.classList.contains('is-dark'), true);
  assert.strictEqual(root.style.colorScheme, 'dark');
  assert.strictEqual(removedVariables.length, 21);
  assert.strictEqual(meta.attrs.content, '#0b0b12');
  assert.ok(desktopCalls.some(function (call) { return call.dark && call.background === '#0b0b12'; }));
  assert.ok(systemBarCalls.indexOf('DARK') >= 0);
  assert.deepStrictEqual(win.TallyTheme.get(), { mode: 'auto', background: 'default' });

  win.TallyTheme.set('light');
  assert.strictEqual(root.attrs['data-theme'], 'light');
  assert.strictEqual(root.classList.contains('is-dark'), false);
  assert.deepStrictEqual(JSON.parse(values[themePreferences.THEME_KEY]), { mode: 'light' });
  assert.ok(themeButton.getAttribute('aria-label').indexOf('浅色') >= 0);

  assert.strictEqual(win.TallyTheme.setBackground('pixel-ocean'), 'pixel-ocean');
  assert.strictEqual(root.attrs['data-background'], 'pixel-ocean');
  assert.deepStrictEqual(JSON.parse(values[themePreferences.THEME_KEY]), {
    mode: 'light',
    background: 'pixel-ocean'
  });
  assert.strictEqual(backgroundButtons[1].getAttribute('aria-checked'), 'true');

  doc.activeElement = backgroundButtons[1];
  backgroundsBox.emit('keydown', {
    key: 'ArrowRight',
    preventDefault: function () {}
  });
  assert.strictEqual(win.TallyTheme.get().background, 'pixel-city');
  assert.strictEqual(doc.activeElement, backgroundButtons[2]);
  win.TallyTheme.setBackground('default');

  themeButton.emit('click', { stopPropagation: function () {} });
  assert.strictEqual(themePop.hidden, false);
  assert.deepStrictEqual(settingsClosed, [false]);
  assert.strictEqual(themeButton.getAttribute('aria-expanded'), 'true');
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].type, 'cancel');
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].target, themePop);
  doc.emit('click', {});
  assert.strictEqual(themePop.hidden, true);
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].type, 'dismiss');
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].target, themePop);

  win.TallyTheme.set('light');
  doc.activeElement = modeButtons[1];
  modesBox.emit('keydown', {
    key: 'ArrowRight',
    preventDefault: function () {}
  });
  assert.strictEqual(win.TallyTheme.get().mode, 'dark');
  assert.strictEqual(doc.activeElement, modeButtons[2]);

  win.TallyTheme.set('auto');
  media.change(false);
  assert.strictEqual(root.classList.contains('is-dark'), false);
  media.change(true);
  assert.strictEqual(root.classList.contains('is-dark'), true);
  assert.strictEqual(win.TallyTheme.set('invalid'), 'auto');
  assert.strictEqual(themeViews.colors.normHex('rgb(242, 242, 247)', '#000000'), '#f2f2f7');
});

var coreSource = fs.readFileSync(path.join(__dirname, '..', '桌面端', '账本核心.js'), 'utf8');
var rulesSource = fs.readFileSync(path.join(
  __dirname, '..', '桌面端', '页面源码', '资源', '模块', '账本规则.js'), 'utf8');
var storageSource = fs.readFileSync(path.join(
  __dirname, '..', '桌面端', '页面源码', '资源', '模块', '存储适配器.js'), 'utf8');
var sessionSource = fs.readFileSync(path.join(
  __dirname, '..', '桌面端', '页面源码', '资源', '模块', '账本会话.js'), 'utf8');
var themePreferenceSource = fs.readFileSync(path.join(
  __dirname, '..', '桌面端', '页面源码', '资源', '模块', '主题偏好.js'), 'utf8');
var themeViewSource = fs.readFileSync(path.join(
  __dirname, '..', '桌面端', '页面源码', '资源', '模块', '主题界面.js'), 'utf8');
var pickerSource = fs.readFileSync(path.join(
  __dirname, '..', '桌面端', '页面源码', '资源', '模块', '选择器.js'), 'utf8');
var pageSource = fs.readFileSync(path.join(
  __dirname, '..', '桌面端', '页面源码', '资源', '脚本.js'), 'utf8');
pageSource = pageSource.replace(/\}\)\(\);\s*$/, [
  '  globalThis.__test = {',
  '    load: load,',
  '    loadRemoteBook: loadRemoteBook,',
  '    state: state,',
  '    isLocked: function () { return bookLocked; }',
  '  };',
  '})();'
].join('\n'));

function bootPageWithBlockedStorage(extraWindow) {
  var windowObject = Object.assign({ addEventListener: function () {} }, extraWindow || {});
  Object.defineProperty(windowObject, 'localStorage', {
    configurable: true,
    get: function () { throw new Error('storage blocked'); }
  });
  var context = {
    console: { warn: function () {}, error: function () {}, log: function () {} },
    document: { readyState: 'loading', addEventListener: function () {} },
    window: windowObject,
    setTimeout: function () {},
    clearTimeout: function () {},
    setInterval: function () {},
    fetch: windowObject.fetch,
    Date: Date,
    JSON: JSON,
    Math: Math,
    WeakMap: WeakMap,
    isFinite: isFinite
  };
  vm.createContext(context);
  vm.runInContext(coreSource, context);
  vm.runInContext(rulesSource, context);
  vm.runInContext(storageSource, context);
  vm.runInContext(sessionSource, context);
  vm.runInContext(themePreferenceSource, context);
  vm.runInContext(themeViewSource, context);
  vm.runInContext(pickerSource, context);
  vm.runInContext(pageSource, context);
  return context;
}

test('localStorage 读取抛错时本地结构化锁定，桌面与远程仍可初始化', async function () {
  var localContext = bootPageWithBlockedStorage();
  assert.doesNotThrow(function () { localContext.__test.load(); });
  assert.strictEqual(localContext.__test.isLocked(), true);

  var desktopContext = bootPageWithBlockedStorage({
    tallyDesktop: {
      getBook: async function () {
        return {
          ok: true,
          exists: true,
          book: { v: 4, entries: [entry('desktop', 2)], plans: [] },
          revision: 3
        };
      }
    }
  });
  await desktopContext.__test.load();
  assert.deepStrictEqual(
    desktopContext.__test.state.entries.map(function (item) { return item.id; }),
    ['desktop']
  );

  var remoteContext = bootPageWithBlockedStorage({
    fetch: async function () {
      return {
        status: 200,
        text: async function () {
          return JSON.stringify({
            bookVersion: 5,
            book: {
              v: 5,
              entries: [Object.assign(entry('remote', 4), {
                type: 'expense',
                accountId: 'account-default'
              })],
              plans: [],
              accounts: [{ id: 'account-default', name: '默认账户', initialBalance: 0, createdAt: 1 }]
            },
            revision: 5
          });
        }
      };
    }
  });
  await remoteContext.__test.loadRemoteBook({
    url: 'http://192.168.1.2:47831',
    token: 'token',
    serverId: 'server',
    serverName: '电脑'
  });
  assert.deepStrictEqual(
    remoteContext.__test.state.entries.map(function (item) { return item.id; }),
    ['remote']
  );
});

test('选择器纯规则解析并格式化时间', function () {
  assert.deepStrictEqual(pickers.parseTimeValue('09:35'), { hour: 9, minute: 35 });
  assert.deepStrictEqual(pickers.parseTimeValue('9:5'), { hour: 9, minute: 5 });
  assert.strictEqual(pickers.parseTimeValue('24:00'), null);
  assert.strictEqual(pickers.parseTimeValue('12:60'), null);
  assert.strictEqual(pickers.parseTimeValue(''), null);
  assert.strictEqual(pickers.timeText(9, 5), '09:05');
});

test('选择器工厂只通过显式依赖完成日期/分类/时间键盘与提交契约', function () {
  var overlayEvents = [];
  function createElement(attributes) {
    var listeners = {};
    var attrs = Object.assign({}, attributes || {});
    var classes = Object.create(null);
    var element = {
      attrs: attrs,
      events: [],
      listeners: listeners,
      hidden: false,
      style: {},
      textContent: '',
      value: '',
      tabIndex: -1,
      offsetWidth: 224,
      offsetHeight: 360,
      clientHeight: 240,
      scrollTop: 0,
      classList: {
        add: function (name) { classes[name] = true; },
        remove: function (name) { delete classes[name]; },
        contains: function (name) { return !!classes[name]; }
      },
      addEventListener: function (name, handler) {
        (listeners[name] || (listeners[name] = [])).push(handler);
      },
      emit: function (name, event) {
        (listeners[name] || []).forEach(function (handler) { handler(event); });
      },
      setAttribute: function (name, value) { attrs[name] = String(value); },
      getAttribute: function (name) {
        return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
      },
      dispatchEvent: function (event) { element.events.push(event); return true; },
      getBoundingClientRect: function () {
        return element._rect || { left: 40, top: 80, bottom: 112, right: 140, width: 100, height: 32 };
      },
      focus: function () {
        element.focused = true;
        if (element.ownerDocument) element.ownerDocument.activeElement = element;
      },
      scrollIntoView: function () { element.scrolled = true; },
      contains: function () { return true; }
    };
    element.closest = function () { return null; };
    return element;
  }

  function createDocument() {
    var listeners = {};
    var doc = {
      activeElement: null,
      body: {
        children: [],
        appendChild: function (node) {
          node.ownerDocument = doc;
          this.children.push(node);
        }
      },
      documentElement: { clientWidth: 1200, clientHeight: 800 },
      listeners: listeners,
      addEventListener: function (name, handler) {
        (listeners[name] || (listeners[name] = [])).push(handler);
      },
      emit: function (name, event) {
        (listeners[name] || []).forEach(function (handler) { handler(event); });
      },
      createElement: function () {
        var node = createElement();
        node.ownerDocument = doc;
        return node;
      },
      getElementById: function () { return null; }
    };
    return doc;
  }

  function eventOptions(key) {
    return {
      key: key,
      shiftKey: false,
      preventDefaulted: false,
      stopped: false,
      preventDefault: function () { this.preventDefaulted = true; },
      stopPropagation: function () { this.stopped = true; }
    };
  }

  var doc = createDocument();
  var winListeners = {};
  var win = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: function (name, handler) {
      (winListeners[name] || (winListeners[name] = [])).push(handler);
    }
  };
  var fixedRules = Object.assign({}, rules, {
    todayISO: function () { return '2026-11-23'; }
  });
  var categories = [
    { id: 'food', name: '餐饮', color: '#ff0000' },
    { id: 'transport', name: '交通', color: '#0000ff' }
  ];
  var categoryMap = { food: categories[0], transport: categories[1] };
  var dateInput = createElement({ type: 'date' });
  dateInput.value = '2026-11-23';
  var dateWrap = createElement();
  var dateTrigger = createElement();
  dateInput.closest = function (selector) { return selector === '.date-wrap' ? dateWrap : null; };
  dateInput._rect = { left: 50, top: 90, bottom: 120, right: 150, width: 100, height: 30 };
  var datePop = null;
  var categoryPop = null;
  var timePop = null;
  var categoryOptions = {};
  var timeStructure = null;

  function ensureDatePop(pop) {
    if (pop._grid) return pop;
    pop._title = createElement();
    pop._grid = createElement();
    pop._grid.querySelector = function (selector) {
      var match = /^\[data-date="(.+)"\]$/.exec(selector);
      if (!match) return null;
      var cell = createElement({ 'data-date': match[1] });
      cell.ownerDocument = doc;
      return cell;
    };
    pop.style = {};
    pop.offsetWidth = 316;
    pop.offsetHeight = 360;
    return pop;
  }

  function ensureCategoryPop(pop) {
    if (pop._options) return pop;
    pop._options = categories.map(function (category) {
      return createElement({ 'data-cat': category.id, 'aria-selected': 'false' });
    });
    pop._options.forEach(function (option) { option.ownerDocument = doc; });
    pop.offsetHeight = 120;
    pop.querySelector = function (selector) {
      if (selector === '.select-option') return pop._options[0];
      if (selector === '[aria-selected="true"]') {
        return pop._options.filter(function (option) {
          return option.getAttribute('aria-selected') === 'true';
        })[0] || null;
      }
      var match = /^\[data-cat="(.+)"\]$/.exec(selector);
      return match ? pop._options.filter(function (option) {
        return option.getAttribute('data-cat') === match[1];
      })[0] || null : null;
    };
    return pop;
  }

  function ensureTimePop(pop) {
    if (timeStructure) return pop;
    function cellsFor(unit, count) {
      var cells = [];
      for (var value = 0; value < count; value++) {
        var cell = createElement({ 'data-unit': unit, 'data-value': value });
        cell.ownerDocument = doc;
        cell.offsetHeight = 24;
        cell.getBoundingClientRect = function () {
          return { top: Number(this.getAttribute('data-value')) * 24 };
        };
        cells.push(cell);
      }
      return cells;
    }
    var hourCells = cellsFor('hour', 24);
    var minuteCells = cellsFor('minute', 60);
    var columns = {
      hour: {
        scrollTop: 0,
        clientHeight: 240,
        getBoundingClientRect: function () { return { top: 0 }; },
        querySelector: function (selector) {
          var match = /^\[data-value="(\d+)"\]$/.exec(selector);
          return match ? hourCells[Number(match[1])] : null;
        }
      },
      minute: {
        scrollTop: 0,
        clientHeight: 240,
        getBoundingClientRect: function () { return { top: 0 }; },
        querySelector: function (selector) {
          var match = /^\[data-value="(\d+)"\]$/.exec(selector);
          return match ? minuteCells[Number(match[1])] : null;
        }
      }
    };
    pop._preview = createElement();
    pop._cells = hourCells.concat(minuteCells);
    pop.querySelector = function (selector) {
      var match = /^\.time-col\[data-unit="(hour|minute)"\]$/.exec(selector);
      return match ? columns[match[1]] : null;
    };
    pop.style = {};
    pop.offsetWidth = 224;
    pop.offsetHeight = 360;
    timeStructure = {
      pop: pop,
      preview: pop._preview,
      cells: pop._cells,
      hour: hourCells,
      minute: minuteCells,
      columns: columns
    };
    return pop;
  }

  var originalCreate = doc.createElement;
  doc.createElement = function () {
    var node = originalCreate();
    node.querySelector = function () { return null; };
    node.ownerDocument = doc;
    return node;
  };

  var query = function (selector, root) {
    if (root && root === doc.body.children[0]) {
      ensureDatePop(root);
      if (selector === '.date-grid') return root._grid;
      if (selector === '.date-pop-title') return root._title;
      datePop = root;
    }
    if (root && selector === '.date-grid') return root._grid;
    if (root && selector === '.date-pop-title') return root._title;
    if (root === dateWrap && selector === 'input[type="date"]') return dateInput;
    if (root === dateWrap && selector === '.date-trigger') return dateTrigger;
    if (selector === '.select-option' && root) return ensureCategoryPop(root)._options[0];
    if (selector === '.time-pop-preview' && root) return ensureTimePop(root)._preview;
    if (root && root.classList && root.classList._kind === 'category') return null;
    if (root && root.id === 'categoryPop') return ensureCategoryPop(root).querySelector(selector);
    return null;
  };

  var queryAll = function (selector, root) {
    if (selector === '.date-wrap') return [dateWrap];
    if (selector === 'label[for]') return [];
    if (selector === '.time-wrap') return [timeWrap];
    if (selector === '.time-cell' && root) return ensureTimePop(root)._cells;
    if (selector === '.select-option' && root) return ensureCategoryPop(root)._options;
    if (root && selector === '.time-cell') return ensureTimePop(root)._cells;
    return [];
  };

  var dateModule = pickers.createPickerModule({
    window: win,
    document: doc,
    elements: {},
    query: query,
    queryAll: queryAll,
    core: require('../桌面端/账本核心.js'),
    rules: fixedRules,
    categories: categories,
    categoryMap: categoryMap,
    dismissOverlay: function (target) { overlayEvents.push({ type: 'dismiss', target: target }); },
    cancelOverlay: function (target) { overlayEvents.push({ type: 'cancel', target: target }); },
    escapeHTML: function (value) { return String(value); },
    createEvent: function (type, init) { return { type: type, bubbles: !!(init && init.bubbles) }; }
  });
  dateModule.initDatePicker();
  dateTrigger.emit('click', eventOptions('Enter'));
  datePop = doc.body.children[0];
  ensureDatePop(datePop);
  assert.strictEqual(datePop.hidden, false);
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].type, 'cancel');
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].target, datePop);
  assert.ok(datePop._grid.innerHTML.indexOf('2026年11月23日 周一，今天') >= 0);
  var dateCell = createElement({ 'data-date': '2026-11-23' });
  dateCell.closest = function (selector) { return selector === '.date-cell' ? this : null; };
  var arrowEvent = eventOptions('ArrowRight');
  arrowEvent.target = dateCell;
  datePop.emit('keydown', arrowEvent);
  assert.strictEqual(arrowEvent.preventDefaulted, true);
  assert.ok(/data-date="2026-11-24"[^>]*tabindex="0"/.test(datePop._grid.innerHTML));
  var clickedDate = createElement({ 'data-date': '2026-11-25' });
  clickedDate.closest = function (selector) {
    return selector === 'button' || selector === '.date-cell' ? this : null;
  };
  datePop.emit('click', { target: clickedDate });
  assert.strictEqual(dateInput.value, '2026-11-25');
  assert.deepStrictEqual(dateInput.events.map(function (event) { return event.type; }), ['input', 'change']);
  assert.strictEqual(datePop.hidden, true);
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].type, 'dismiss');
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].target, datePop);

  var categorySelect = createElement();
  categorySelect.options = [{ text: '餐饮' }, { text: '交通' }];
  categorySelect.selectedIndex = 0;
  var selectedCategory = 'food';
  Object.defineProperty(categorySelect, 'value', {
    get: function () { return selectedCategory; },
    set: function (value) {
      selectedCategory = value;
      categorySelect.selectedIndex = value === 'transport' ? 1 : 0;
    }
  });
  var categoryTrigger = createElement();
  var categoryWrap = createElement();
  categoryTrigger.closest = function (selector) { return selector === '.select-wrap' ? categoryWrap : null; };
  var categoryValue = createElement();
  var categoryDot = createElement();
  var modal = createElement();
  modal.hidden = true;
  var categoryQuery = function (selector, root) {
    if (root && root.id === 'categoryPop') return ensureCategoryPop(root).querySelector(selector);
    return null;
  };
  var categoryQueryAll = function (selector, root) {
    if (selector === '.select-option' && root) return ensureCategoryPop(root)._options;
    return [];
  };
  var categoryModule = pickers.createPickerModule({
    window: win,
    document: doc,
    elements: {
      mCategory: categorySelect,
      mCategoryTrigger: categoryTrigger,
      mCategoryValue: categoryValue,
      mCategoryDot: categoryDot,
      modal: modal
    },
    query: categoryQuery,
    queryAll: categoryQueryAll,
    core: require('../桌面端/账本核心.js'),
    rules: fixedRules,
    categories: categories,
    categoryMap: categoryMap,
    dismissOverlay: function (target) { overlayEvents.push({ type: 'dismiss', target: target }); },
    cancelOverlay: function (target) { overlayEvents.push({ type: 'cancel', target: target }); },
    escapeHTML: function (value) { return String(value); },
    createEvent: function (type, init) { return { type: type, bubbles: !!(init && init.bubbles) }; }
  });
  categoryModule.initCategoryPicker();
  assert.strictEqual(categoryValue.textContent, '餐饮');
  categoryTrigger.emit('keydown', eventOptions('ArrowDown'));
  categoryPop = doc.body.children[1];
  assert.strictEqual(categoryPop.hidden, false);
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].type, 'cancel');
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].target, categoryPop);
  assert.strictEqual(categoryPop._options[0].focused, true);
  categoryTrigger.emit('keydown', eventOptions('ArrowDown'));
  assert.strictEqual(categoryPop._options[1].focused, true);
  var categoryClick = categoryPop._options[1];
  categoryClick.closest = function (selector) { return selector === '.select-option' ? this : null; };
  categoryPop.emit('click', { target: categoryClick });
  assert.strictEqual(categorySelect.value, 'transport');
  assert.strictEqual(categoryValue.textContent, '交通');
  assert.strictEqual(categoryDot.style.backgroundColor, '#0000ff');
  assert.deepStrictEqual(categorySelect.events.map(function (event) { return event.type; }), ['change']);
  assert.strictEqual(categoryPop.hidden, true);
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].type, 'dismiss');
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].target, categoryPop);

  var timeInput = createElement({ type: 'time' });
  timeInput.value = '10:30';
  var timeWrap = createElement();
  var timeTrigger = createElement();
  timeInput.closest = function (selector) { return selector === '.time-wrap' ? timeWrap : null; };
  timeInput._rect = { left: 50, top: 120, bottom: 152, right: 130, width: 80, height: 32 };
  var timeQuery = function (selector, root) {
    if (selector === '.time-pop-preview' && root) return ensureTimePop(root)._preview;
    if (root === timeWrap && selector === 'input[type="time"]') return timeInput;
    if (root === timeWrap && selector === '.time-trigger') return timeTrigger;
    return null;
  };
  var timeQueryAll = function (selector, root) {
    if (selector === '.time-wrap') return [timeWrap];
    if (selector === 'label[for]') return [];
    if (selector === '.time-cell' && root) return ensureTimePop(root)._cells;
    return [];
  };
  var timeModule = pickers.createPickerModule({
    window: win,
    document: doc,
    elements: { mTime: timeInput, modal: modal },
    query: timeQuery,
    queryAll: timeQueryAll,
    core: require('../桌面端/账本核心.js'),
    rules: fixedRules,
    categories: categories,
    categoryMap: categoryMap,
    dismissOverlay: function (target) { overlayEvents.push({ type: 'dismiss', target: target }); },
    cancelOverlay: function (target) { overlayEvents.push({ type: 'cancel', target: target }); },
    escapeHTML: function (value) { return String(value); },
    createEvent: function (type, init) { return { type: type, bubbles: !!(init && init.bubbles) }; }
  });
  timeModule.initTimePicker();
  timeTrigger.emit('click', eventOptions('Enter'));
  timePop = doc.body.children[2];
  ensureTimePop(timePop);
  assert.strictEqual(timePop.hidden, false);
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].type, 'cancel');
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].target, timePop);
  assert.strictEqual(timeStructure.preview.textContent, '10:30');
  assert.strictEqual(timeStructure.hour[10].getAttribute('aria-selected'), 'true');
  assert.strictEqual(timeStructure.minute[30].getAttribute('aria-selected'), 'true');
  assert.strictEqual(timeStructure.hour[10].focused, true);
  assert.ok(timeStructure.columns.minute.scrollTop > 0);

  function timeCellEvent(key, unit, value) {
    var cell = (unit === 'hour' ? timeStructure.hour : timeStructure.minute)[value];
    cell.closest = function (selector) { return selector === '.time-cell' ? this : null; };
    var event = eventOptions(key);
    event.target = cell;
    return event;
  }

  timePop.emit('keydown', timeCellEvent('ArrowUp', 'hour', 10));
  assert.strictEqual(timeInput.value, '09:30');
  assert.strictEqual(timeStructure.hour[9].focused, true);
  timePop.emit('keydown', timeCellEvent('PageDown', 'minute', 30));
  assert.strictEqual(timeInput.value, '09:35');
  assert.strictEqual(timeStructure.minute[35].focused, true);
  var doneButton = createElement({ 'data-act': 'done' });
  doneButton.closest = function (selector) { return selector === 'button' ? this : null; };
  timePop.emit('click', { target: doneButton });
  assert.strictEqual(timePop.hidden, true);
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].type, 'dismiss');
  assert.strictEqual(overlayEvents[overlayEvents.length - 1].target, timePop);
  assert.strictEqual(timeInput.focused, true);
  assert.deepStrictEqual(
    timeInput.events.map(function (event) { return event.type; }),
    ['input', 'change', 'input', 'change', 'input', 'change']
  );
});

function v5Book(entries) {
  return {
    v: 5,
    entries: entries || [],
    plans: [],
    accounts: [{ id: 'account-default', name: '默认账户', initialBalance: 0, createdAt: 1 }]
  };
}

function remoteHarness(responses) {
  var queue = responses.slice();
  var calls = [];
  var writes = [];
  var transport = {
    request: async function (config, pathname, method) {
      calls.push((method || 'GET') + ' ' + pathname);
      if (!queue.length) throw new Error('没有更多预设响应：' + pathname);
      var next = queue.shift();
      if (next instanceof Error) throw next;
      return next;
    }
  };
  var cache = {
    write: function (config, book, revision) { writes.push({ book: book, revision: revision }); },
    read: function () { return null; },
    clear: function () {}
  };
  return {
    repository: storage.createRemoteBookRepository({ transport: transport, cache: cache }),
    calls: calls,
    writes: writes,
    config: { url: 'http://192.168.1.2:47831', token: 't', serverId: 's' },
    context: { shouldContinue: function () { return true; } }
  };
}

test('电脑端缺少 bookVersion 或返回 v4 账本时手机端拒绝连接', async function () {
  var harness = remoteHarness([
    // 旧电脑：200 但没有声明 bookVersion
    { status: 200, data: { book: v5Book([]), revision: 3 } },
    // 旧电脑：声明了版本但账本还是 v4
    { status: 200, data: { bookVersion: 4, book: { v: 4, entries: [], plans: [] }, revision: 4 } },
    // 老接口：直接 404
    { status: 404, data: { error: 'NOT_FOUND' } }
  ]);
  for (var index = 0; index < 3; index++) {
    var result = await harness.repository.load(harness.config);
    assert.strictEqual(result.ok, false, '第 ' + (index + 1) + ' 种旧电脑必须拒绝');
    assert.strictEqual(result.code, 'VERSION_MISMATCH');
    assert.strictEqual(result.fromCache, undefined, '版本不一致时不许退回缓存继续用旧账本');
    assert.ok(result.message.indexOf('升级') >= 0, '失败原因必须提示先升级另一端');
  }
  assert.strictEqual(harness.writes.length, 0, '不兼容的电脑不得写入缓存');
});

test('手机端在确认电脑版本之前不会发起任何写入', async function () {
  var harness = remoteHarness([]);
  var result = await harness.repository.commit(
    harness.config,
    { book: v5Book([]), revision: 0, raw: '{}' },
    v5Book([entry('a', 5)]),
    harness.context
  );
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.code, 'VERSION_MISMATCH');
  assert.deepStrictEqual(harness.calls, [], '未确认版本时连请求都不该发出去');
});

test('电脑端拒绝旧客户端时手机端锁定并保留升级提示', async function () {
  var harness = remoteHarness([
    { status: 409, data: { error: 'CLIENT_OUTDATED', bookVersion: 5, readOnly: true, message: '当前客户端不支持账本 v5，已拒绝写入；请更新手机端后再试' } }
  ]);
  harness.repository.markServerVerified(true);
  var result = await harness.repository.commit(
    harness.config,
    { book: v5Book([]), revision: 1, raw: '{}' },
    v5Book([entry('a', 6)]),
    harness.context
  );
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.code, 'CLIENT_OUTDATED');
  assert.strictEqual(result.fatal, true);
  assert.ok(result.message.indexOf('更新手机端') >= 0, '必须带上服务端的升级提示');
  assert.strictEqual(harness.writes.length, 0);
  assert.strictEqual(harness.repository.isServerVerified(), false, '被判定过旧后要停用写入');
});

test('清空的 409 先认出 CLIENT_OUTDATED 再处理 BOOK_STALE', async function () {
  var harness = remoteHarness([
    { status: 409, data: { error: 'CLIENT_OUTDATED', bookVersion: 5, readOnly: true, message: '请更新手机端后再试' } },
    { status: 409, data: { error: 'BOOK_STALE', revision: 9, book: v5Book([]) } }
  ]);
  harness.repository.markServerVerified(true);
  var outdated = await harness.repository.clear(harness.config, 1, harness.context);
  assert.strictEqual(outdated.code, 'CLIENT_OUTDATED');
  assert.strictEqual(outdated.fatal, true);

  harness.repository.markServerVerified(true);
  var stale = await harness.repository.clear(harness.config, 1, harness.context);
  assert.strictEqual(stale.code, 'BOOK_STALE');
  assert.strictEqual(stale.book.v, 5);
});

test('手机端保存遇到业务拒绝时显示电脑端的真实原因', async function () {
  var harness = remoteHarness([
    { status: 409, data: { error: 'ACCOUNT_IN_USE', message: '这个账户还有账目，请先改选其他账户' } },
    { status: 400, data: { error: 'PATCH_INVALID', message: '账户内容不完整' } }
  ]);
  harness.repository.markServerVerified(true);
  var used = await harness.repository.commit(
    harness.config,
    { book: v5Book([]), revision: 1, raw: '{}' },
    v5Book([entry('a', 7)]),
    harness.context
  );
  assert.strictEqual(used.ok, false);
  assert.strictEqual(used.code, 'ACCOUNT_IN_USE');
  assert.strictEqual(used.message, '这个账户还有账目，请先改选其他账户');
  assert.notStrictEqual(used.code, 'UNCONFIRMED');

  var invalid = await harness.repository.commit(
    harness.config,
    { book: v5Book([]), revision: 1, raw: '{}' },
    v5Book([entry('b', 8)]),
    harness.context
  );
  assert.strictEqual(invalid.code, 'PATCH_INVALID');
  assert.strictEqual(invalid.message, '账户内容不完整');
});

test('轮询只接受版本一致的 v5 账本', function () {
  var newer = storage.remotePollOutcome(
    { status: 200, data: { bookVersion: 5, book: v5Book([entry('a', 5)]), revision: 7 } },
    3
  );
  assert.strictEqual(newer.action, 'apply');
  assert.strictEqual(newer.revision, 7);

  assert.strictEqual(storage.remotePollOutcome({ status: 204, data: {} }, 3).action, 'unchanged');
  assert.strictEqual(
    storage.remotePollOutcome({ status: 200, data: { bookVersion: 5, book: v5Book([]), revision: 3 } }, 3).action,
    'unchanged'
  );
  // 旧电脑/旧端点返回的账本一律不应用
  assert.strictEqual(
    storage.remotePollOutcome({ status: 404, data: { error: 'NOT_FOUND' } }, 3).action,
    'mismatch'
  );
  assert.strictEqual(
    storage.remotePollOutcome({ status: 200, data: { book: v5Book([]), revision: 9 } }, 3).action,
    'mismatch'
  );
  assert.strictEqual(
    storage.remotePollOutcome({ status: 200, data: { bookVersion: 5, book: { v: 4, entries: [] }, revision: 9 } }, 3).action,
    'mismatch'
  );
  assert.strictEqual(storage.remotePollOutcome({ status: 401, data: {} }, 3).action, 'unauthorized');
});

(async function run() {
  var failed = 0;
  for (var index = 0; index < tests.length; index++) {
    try {
      await tests[index].fn();
      console.log('✓ ' + tests[index].name);
    } catch (error) {
      failed++;
      console.error('✗ ' + tests[index].name);
      console.error(error && error.stack ? error.stack : error);
    }
  }
  if (failed) process.exitCode = 1;
  else console.log('\n通过 ' + tests.length + '/' + tests.length + ' 项页面分层测试');
})();
