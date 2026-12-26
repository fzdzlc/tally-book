'use strict';

/* 页面存储适配器：只负责与本地存储、桌面桥、HTTP 交互，不操作 DOM。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./账本规则.js'), require('../../../账本核心.js'));
  } else {
    root.TallyStorage = factory(root.TallyRules, root.TallyCore);
  }
})(typeof window !== 'undefined' ? window : this, function (rules, core) {
  var REMOTE_NETWORK_ERROR = '连不上电脑，请确认两台设备连接同一个 Wi-Fi 或个人热点、电脑开着小账本，并允许 Windows 防火墙访问';

  function emptyBook() {
    return { v: 4, entries: [], checkins: [], plans: [] };
  }

  function serializeBook(book, today) {
    var entries = Array.isArray(book && book.entries) ? book.entries : [];
    var plans = Array.isArray(book && book.plans) ? book.plans : [];
    return JSON.stringify({
      v: 4,
      entries: entries,
      checkins: rules.checkinDates(entries, today),
      plans: plans
    });
  }

  function releaseThumbs(entries) {
    var withThumb = (Array.isArray(entries) ? entries : [])
      .filter(function (entry) { return entry && entry.thumb; })
      .sort(function (left, right) { return (left.createdAt || 0) - (right.createdAt || 0); });
    var count = Math.min(withThumb.length, 30);
    for (var index = 0; index < count; index++) withThumb[index].thumb = '';
    return count;
  }

  function createLocalBookRepository(options) {
    var storage = options.storage;
    var storeKey = options.storeKey;
    var recoveryKey = options.recoveryKey;
    var getToday = options.getToday || function () { return rules.todayISO(); };

    function load() {
      var raw = '';
      try {
        raw = storage.getItem(storeKey) || '';
        if (!raw) {
          return {
            ok: true,
            exists: false,
            migrated: false,
            book: emptyBook(),
            revision: 0,
            raw: ''
          };
        }
      } catch (error) {
        return {
          ok: false,
          code: 'READ_FAILED',
          raw: null,
          message: '当前浏览器不允许读取本地账本，保存已停用'
        };
      }

      try {
        var data = JSON.parse(raw);
        if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.entries)) {
          throw new Error('账本结构不完整');
        }
        var migrated = false;
        var normalizedEntries = rules.normalizeLocalEntries(data.entries);
        if (normalizedEntries.badIds) {
          return {
            ok: false,
            code: 'BAD_IDS',
            raw: raw,
            message: '本地账本存在缺失或重复的记录 ID，已锁定保存；请先导出原始数据'
          };
        }
        if (normalizedEntries.changed) migrated = true;
        var entries = normalizedEntries.entries;
        var dates = rules.checkinDates(entries, getToday());
        if (!Array.isArray(data.checkins) ||
            rules.normalizeCheckins(data.checkins).join(',') !== dates.join(',')) {
          migrated = true;
        }
        var plans;
        if (Array.isArray(data.plans)) {
          plans = core.normalizePlans(data.plans);
          if (JSON.stringify(plans) !== JSON.stringify(data.plans)) migrated = true;
        } else {
          plans = [];
          migrated = true;
        }
        if (Number(data.v) !== 4) migrated = true;
        return {
          ok: true,
          exists: true,
          migrated: migrated,
          book: { v: 4, entries: entries, checkins: dates, plans: plans },
          revision: 0,
          raw: raw
        };
      } catch (error) {
        try {
          storage.setItem(recoveryKey, raw);
        } catch (backupError) { /* 原始主键保持不变 */ }
        return {
          ok: false,
          code: 'BOOK_CORRUPT',
          raw: raw,
          message: '账本读取异常，已禁止覆盖；请先导出原始数据'
        };
      }
    }

    function commit(previous, nextBook) {
      var payload = serializeBook(nextBook, getToday());
      var current;
      try {
        current = storage.getItem(storeKey) || '';
      } catch (error) {
        return { ok: false, code: 'STORAGE_UNAVAILABLE', message: '当前浏览器不允许本地存储，数据无法保存' };
      }
      if (current !== (previous && previous.raw ? previous.raw : '')) {
        return { ok: false, code: 'STORAGE_CONFLICT' };
      }
      try {
        storage.setItem(storeKey, payload);
        return { ok: true, raw: payload, book: nextBook, revision: Number(previous && previous.revision) || 0 };
      } catch (error) {
        var dropped = releaseThumbs(nextBook && nextBook.entries);
        if (dropped) {
          try {
            var retryPayload = serializeBook(nextBook, getToday());
            var retryCurrent = storage.getItem(storeKey) || '';
            if (retryCurrent !== (previous && previous.raw ? previous.raw : '')) {
              return { ok: false, code: 'STORAGE_CONFLICT' };
            }
            storage.setItem(storeKey, retryPayload);
            return {
              ok: true,
              raw: retryPayload,
              book: nextBook,
              revision: Number(previous && previous.revision) || 0,
              effects: { droppedThumbs: dropped },
              message: '存储空间不足，已清理 ' + dropped + ' 条历史截图（记账记录仍在）'
            };
          } catch (retryError) { /* 仍然失败 */ }
        }
        return { ok: false, code: 'STORAGE_FULL', message: '本地存储已满，建议先导出备份再清理旧记录' };
      }
    }

    return { load: load, commit: commit };
  }

  function createDesktopBookRepository(options) {
    var bridge = options.bridge;
    var readLegacyRaw = options.readLegacyRaw || function () { return ''; };
    var prepareLegacyBook = options.prepareLegacyBook || rules.prepareLegacyBookForStorage;

    async function read() {
      var result;
      try {
        result = await bridge.getBook();
      } catch (error) {
        return {
          ok: false,
          code: 'READ_FAILED',
          message: '无法读取电脑账本：' + (error && error.message ? error.message : '未知错误')
        };
      }
      if (!result || !result.ok) {
        return {
          ok: false,
          code: result && result.code ? result.code : 'READ_FAILED',
          raw: result && result.raw,
          message: result && result.message ? result.message : '电脑账本读取失败'
        };
      }
      if (!result.exists) {
        return { ok: true, exists: false, book: emptyBook(), revision: 0, raw: '' };
      }
      return {
        ok: true,
        exists: true,
        book: result.book,
        revision: Number(result.revision) || 0,
        raw: JSON.stringify(result.book)
      };
    }

    async function load() {
      var result = await read();
      if (!result.ok || result.exists) return result;

      var raw;
      try {
        raw = readLegacyRaw();
      } catch (error) {
        return {
          ok: false,
          code: 'LEGACY_READ_FAILED',
          message: '当前系统不允许读取旧账本，未创建新的空账本'
        };
      }
      var legacyBook = emptyBook();
      if (raw) {
        try {
          legacyBook = prepareLegacyBook(JSON.parse(raw));
        } catch (error) {
          return {
            ok: false,
            code: 'LEGACY_INVALID',
            raw: raw,
            message: '旧账本读取异常，未创建新的空账本：' +
              (error && error.message ? error.message : '未知错误') + '；请先导出原始数据'
          };
        }
      }
      var initialized;
      try {
        initialized = await bridge.initializeBook(legacyBook);
      } catch (error) {
        initialized = {
          ok: false,
          message: error && error.message ? error.message : '账本初始化失败'
        };
      }
      if (!initialized || !initialized.ok) {
        return {
          ok: false,
          code: 'INITIALIZE_FAILED',
          raw: raw,
          message: initialized && initialized.message ? initialized.message : '账本初始化失败'
        };
      }
      return {
        ok: true,
        exists: false,
        initialized: true,
        book: initialized.book,
        revision: Number(initialized.revision) || 0,
        raw: JSON.stringify(initialized.book)
      };
    }

    async function commit(previous, nextBook) {
      var patch = rules.buildBookPatch(previous && previous.book, nextBook);
      if (rules.patchIsEmpty(patch)) {
        return {
          ok: true,
          nochange: true,
          book: nextBook,
          revision: Number(previous && previous.revision) || 0,
          raw: previous && previous.raw
        };
      }
      var result;
      try {
        result = await bridge.applyBookPatch(patch);
      } catch (error) {
        return {
          ok: false,
          code: 'FAILED',
          message: '电脑账本保存失败：' + (error && error.message ? error.message : '未知错误')
        };
      }
      if (!result || !result.ok) {
        return {
          ok: false,
          code: result && result.code ? result.code : 'FAILED',
          raw: result && result.raw,
          message: result && result.message ? result.message : '电脑账本保存失败'
        };
      }
      return {
        ok: true,
        book: result.book,
        revision: Number(result.revision) || 0,
        raw: JSON.stringify(result.book),
        effects: result.effects || {}
      };
    }

    async function clear(expectedRevision) {
      var result;
      try {
        result = await bridge.clearBook(expectedRevision);
      } catch (error) {
        return { ok: false, code: 'FAILED', message: error && error.message ? error.message : '清空失败' };
      }
      if (!result || !result.ok) {
        return {
          ok: false,
          code: result && result.code ? result.code : 'FAILED',
          book: result && result.book,
          revision: result && result.revision,
          message: result && result.message ? result.message : '清空失败'
        };
      }
      return {
        ok: true,
        book: result.book,
        revision: Number(result.revision) || 0,
        raw: JSON.stringify(result.book)
      };
    }

    function subscribe(listener) {
      if (!bridge || typeof bridge.onBookChanged !== 'function') return function () {};
      return bridge.onBookChanged(listener);
    }

    return { read: read, load: load, commit: commit, clear: clear, subscribe: subscribe };
  }

  function createRemoteTransport(options) {
    var getNativePlugins = options.getNativePlugins || function () { return null; };
    var fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    var AbortControllerImpl = options.AbortController || (typeof AbortController === 'function' ? AbortController : null);
    var setTimer = options.setTimeout || setTimeout;
    var clearTimer = options.clearTimeout || clearTimeout;

    function parseResponse(response) {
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

    function request(config, pathname, method, body, options) {
      if (!config || !config.url) return Promise.reject(new Error('尚未连接电脑'));
      var requestOptions = options && typeof options === 'object' ? options : {};
      var connectTimeoutMs = Number(requestOptions.connectTimeoutMs) > 0
        ? Number(requestOptions.connectTimeoutMs)
        : 4000;
      // 长轮询会刻意让服务端挂起更久，读取超时必须随之放大，否则每次都被本地掐断。
      var readTimeoutMs = Number(requestOptions.readTimeoutMs) > 0
        ? Number(requestOptions.readTimeoutMs)
        : 8000;
      var url = config.url + pathname;
      var headers = { Accept: 'application/json' };
      if (body !== undefined && body !== null) headers['Content-Type'] = 'application/json';
      if (config.token) headers.Authorization = 'Bearer ' + config.token;
      var plugins = getNativePlugins();
      if (plugins && plugins.CapacitorHttp && typeof plugins.CapacitorHttp.request === 'function') {
        return plugins.CapacitorHttp.request({
          url: url,
          method: method || 'GET',
          headers: headers,
          data: body === undefined ? undefined : body,
          responseType: 'json',
          connectTimeout: connectTimeoutMs,
          readTimeout: readTimeoutMs,
          disableRedirects: true
        }).then(parseResponse, function () {
          throw new Error(REMOTE_NETWORK_ERROR);
        });
      }
      if (!fetchImpl) return Promise.reject(new Error(REMOTE_NETWORK_ERROR));
      var controller = AbortControllerImpl ? new AbortControllerImpl() : null;
      var timer = controller ? setTimer(function () { controller.abort(); }, readTimeoutMs) : null;
      var fetchOptions = {
        method: method || 'GET',
        headers: headers,
        body: body === undefined || body === null ? undefined : JSON.stringify(body),
        cache: 'no-store'
      };
      if (controller) fetchOptions.signal = controller.signal;
      return fetchImpl(url, fetchOptions).then(function (response) {
        if (timer) clearTimer(timer);
        if (response.status === 204) return { status: 204, data: {} };
        return response.text().then(function (text) {
          var data = {};
          if (text) {
            try { data = JSON.parse(text); } catch (error) { data = { message: text }; }
          }
          return { status: response.status, data: data };
        });
      }, function () {
        if (timer) clearTimer(timer);
        throw new Error(REMOTE_NETWORK_ERROR);
      });
    }

    return { request: request };
  }

  function createRemoteConfigStore(options) {
    var storage = options.storage;
    var key = options.key;
    var normalizeAddress = options.normalizeAddress;

    function read() {
      try {
        var raw = storage.getItem(key);
        if (!raw) return null;
        var config = JSON.parse(raw);
        if (!config || !config.url || !config.token || !config.serverId) return null;
        var normalized = normalizeAddress(config.url);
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

    function persist(config) {
      try {
        if (config) storage.setItem(key, JSON.stringify(config));
        else storage.removeItem(key);
      } catch (error) { /* 连接失败时仍可本次使用 */ }
    }

    return { read: read, persist: persist };
  }

  function createRemoteCacheStore(options) {
    var storage = options.storage;
    var key = options.key;
    var now = options.now || function () { return Date.now(); };

    function write(config, book, revision) {
      try {
        storage.setItem(key, JSON.stringify({
          revision: Number(revision) || 0,
          serverId: config ? String(config.serverId || '') : '',
          url: config ? String(config.url || '') : '',
          book: book,
          savedAt: now()
        }));
      } catch (error) { /* 缓存失败不影响连接 */ }
    }

    function read(config) {
      try {
        var raw = storage.getItem(key);
        var cached = raw ? JSON.parse(raw) : null;
        if (!cached || !cached.book || !Array.isArray(cached.book.entries)) return null;
        if (config) {
          if (cached.serverId && String(cached.serverId) !== String(config.serverId)) return null;
          if (cached.url && String(cached.url) !== String(config.url)) return null;
        }
        return cached;
      } catch (error) {
        return null;
      }
    }

    function clear() {
      try { storage.removeItem(key); } catch (error) { /* 忽略清理失败 */ }
    }

    return { read: read, write: write, clear: clear };
  }

  function createRemoteBookRepository(options) {
    var transport = options.transport;
    var cache = options.cache;
    var rulesApi = options.rules || rules;

    async function load(config) {
      try {
        var response = await transport.request(config, '/api/book?since=0', 'GET');
        if (response.status === 200 && response.data && response.data.book) {
          cache.write(config, response.data.book, response.data.revision);
          return {
            ok: true,
            online: true,
            book: response.data.book,
            revision: Number(response.data.revision) || 0,
            raw: JSON.stringify(response.data.book)
          };
        }
        if (response.status === 401) {
          cache.clear();
          return {
            ok: false,
            online: false,
            code: 'UNAUTHORIZED',
            message: '电脑已取消这台手机的配对'
          };
        }
        throw new Error(response.data && response.data.message
          ? response.data.message
          : '电脑没有返回账本');
      } catch (error) {
        var cached = cache.read(config);
        return {
          ok: !!cached,
          online: false,
          fromCache: !!cached,
          book: cached ? cached.book : emptyBook(),
          revision: cached ? Number(cached.revision) || 0 : 0,
          raw: cached ? JSON.stringify(cached.book) : '',
          code: cached ? 'CACHE' : 'OFFLINE',
          message: error && error.message ? error.message : '无法连接电脑'
        };
      }
    }

    function stillCurrent(context) {
      return !context || typeof context.shouldContinue !== 'function' || context.shouldContinue();
    }

    async function commit(config, previous, nextBook, context) {
      var patch = rulesApi.buildBookPatch(previous && previous.book, nextBook);
      if (rulesApi.patchIsEmpty(patch)) {
        return {
          ok: true,
          nochange: true,
          online: true,
          book: nextBook,
          revision: Number(previous && previous.revision) || 0,
          raw: previous && previous.raw
        };
      }
      try {
        var response = await transport.request(config, '/api/book/apply', 'POST', { patch: patch });
        if (!stillCurrent(context)) return { ok: false, code: 'STALE_SESSION', silent: true };
        if (response.status === 401) {
          cache.clear();
          return {
            ok: false,
            online: false,
            code: 'UNAUTHORIZED',
            message: '电脑已取消这台手机的配对，请重新连接'
          };
        }
        if (response.status !== 200 || !response.data || !response.data.book) {
          throw new Error(response.data && response.data.message
            ? response.data.message
            : '电脑没有确认保存');
        }
        cache.write(config, response.data.book, response.data.revision);
        return {
          ok: true,
          online: true,
          book: response.data.book,
          revision: Number(response.data.revision) || 0,
          raw: JSON.stringify(response.data.book),
          effects: response.data.effects || {}
        };
      } catch (error) {
        if (!stillCurrent(context)) return { ok: false, code: 'STALE_SESSION', silent: true };
        try {
          var latest = await transport.request(config, '/api/book?since=0', 'GET');
          if (!stillCurrent(context)) return { ok: false, code: 'STALE_SESSION', silent: true };
          if (latest.status === 401) {
            cache.clear();
            return {
              ok: false,
              online: false,
              code: 'UNAUTHORIZED',
              message: '电脑已取消这台手机的配对，请重新连接'
            };
          }
          if (latest.status === 200 && latest.data && latest.data.book &&
              rulesApi.patchMatchesRemoteBook(latest.data.book, patch)) {
            cache.write(config, latest.data.book, latest.data.revision);
            return {
              ok: true,
              online: true,
              recoveredSave: true,
              book: latest.data.book,
              revision: Number(latest.data.revision) || 0,
              raw: JSON.stringify(latest.data.book)
            };
          }
          return {
            ok: false,
            online: true,
            code: 'UNCONFIRMED',
            message: '电脑连接已恢复，但这次保存没有落盘；请重试'
          };
        } catch (verifyError) {
          return {
            ok: false,
            online: false,
            code: 'OFFLINE',
            message: '电脑连接中断，无法确认这次保存；请确认电脑开着并已连接同一个 Wi-Fi 或个人热点'
          };
        }
      }
    }

    async function clear(config, expectedRevision, context) {
      try {
        var response = await transport.request(
          config,
          '/api/book/clear',
          'POST',
          { expectedRevision: expectedRevision }
        );
        if (!stillCurrent(context)) return { ok: false, code: 'STALE_SESSION', silent: true };
        if (response.status === 409) {
          return {
            ok: false,
            online: true,
            code: 'BOOK_STALE',
            revision: response.data.revision,
            book: response.data.book
          };
        }
        if (response.status === 401) {
          cache.clear();
          return {
            ok: false,
            online: false,
            code: 'UNAUTHORIZED',
            message: '电脑已取消这台手机的配对'
          };
        }
        if (response.status !== 200 || !response.data || !response.data.book) {
          return {
            ok: false,
            online: true,
            code: 'FAILED',
            message: response.data && response.data.message
              ? response.data.message
              : '电脑没有确认清空'
          };
        }
        cache.write(config, response.data.book, response.data.revision);
        return {
          ok: true,
          online: true,
          book: response.data.book,
          revision: Number(response.data.revision) || 0,
          raw: JSON.stringify(response.data.book)
        };
      } catch (error) {
        return {
          ok: false,
          online: false,
          code: 'OFFLINE',
          message: error && error.message ? error.message : '清空失败'
        };
      }
    }

    return { load: load, commit: commit, clear: clear };
  }

  return {
    REMOTE_NETWORK_ERROR: REMOTE_NETWORK_ERROR,
    emptyBook: emptyBook,
    serializeBook: serializeBook,
    createLocalBookRepository: createLocalBookRepository,
    createDesktopBookRepository: createDesktopBookRepository,
    createRemoteTransport: createRemoteTransport,
    createRemoteConfigStore: createRemoteConfigStore,
    createRemoteCacheStore: createRemoteCacheStore,
    createRemoteBookRepository: createRemoteBookRepository
  };
});
