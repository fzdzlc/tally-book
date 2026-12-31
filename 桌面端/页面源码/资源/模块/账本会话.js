'use strict';

/* 页面账本会话：统一管理当前仓库、revision、保存互斥和远程连接代数。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TallyBookSession = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  var BOOK_VERSION = 5;
  var DEFAULT_ACCOUNT_ID = 'account-default';

  function defaultAccount() {
    return { id: DEFAULT_ACCOUNT_ID, name: '默认账户', initialBalance: 0, createdAt: 1 };
  }

  function emptyBook() {
    return { v: BOOK_VERSION, entries: [], checkins: [], plans: [], accounts: [defaultAccount()] };
  }

  function createBookSession(options) {
    var settings = options || {};
    var repositories = {};
    var getBook = typeof settings.getBook === 'function'
      ? settings.getBook
      : function () { return emptyBook(); };
    var setBook = typeof settings.setBook === 'function'
      ? settings.setBook
      : function () {};

    var meta = {
      mode: 'local',
      raw: '',
      revision: 0,
      lastBook: null,
      remoteConfig: null,
      remoteOnline: true,
      remoteGeneration: 0,
      saving: false,
      desktopRefreshPending: false
    };

    function configure(nextRepositories) {
      repositories = nextRepositories || {};
    }

    function currentBook() {
      var book = getBook();
      return {
        v: BOOK_VERSION,
        entries: book && Array.isArray(book.entries) ? book.entries : [],
        plans: book && Array.isArray(book.plans) ? book.plans : [],
        accounts: book && Array.isArray(book.accounts) && book.accounts.length
          ? book.accounts
          : [defaultAccount()]
      };
    }

    function parseRawBook(raw) {
      if (!raw) return null;
      try {
        var parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
            !Array.isArray(parsed.entries)) return null;
        return {
          v: BOOK_VERSION,
          entries: parsed.entries,
          plans: Array.isArray(parsed.plans) ? parsed.plans : [],
          accounts: Array.isArray(parsed.accounts) && parsed.accounts.length
            ? parsed.accounts
            : [defaultAccount()]
        };
      } catch (error) {
        return null;
      }
    }

    function previousSnapshot(mode) {
      if (mode === 'local') return { raw: meta.raw, revision: meta.revision };
      return {
        raw: meta.raw,
        revision: meta.revision,
        book: parseRawBook(meta.raw) || meta.lastBook || emptyBook()
      };
    }

    function rollback() {
      setBook(parseRawBook(meta.raw) || meta.lastBook || emptyBook());
    }

    function acceptBook(book, revision, raw) {
      meta.revision = Number(revision) || 0;
      if (raw === undefined || raw === null) {
        meta.lastBook = book || emptyBook();
        meta.raw = JSON.stringify(meta.lastBook);
      } else {
        meta.lastBook = null;
        meta.raw = String(raw);
      }
    }

    function applyResultMeta(result, fallbackBook) {
      if (!result || !result.ok) return result;
      if (result.online !== undefined) meta.remoteOnline = !!result.online;
      acceptBook(
        result.book || fallbackBook || meta.lastBook || emptyBook(),
        result.revision === undefined ? meta.revision : result.revision,
        result.raw
      );
      return result;
    }

    function finishShared(result, mode, generation, nextBook) {
      if (result && result.online !== undefined) meta.remoteOnline = !!result.online;
      if (meta.mode !== mode || (mode === 'remote' && meta.remoteGeneration !== generation)) {
        if (!result || !result.ok) return result;
        return { ok: false, code: 'STALE_SESSION', silent: true };
      }
      if (!result || !result.ok) {
        rollback();
        return result || { ok: false, code: 'FAILED' };
      }
      applyResultMeta(result, nextBook);
      return result;
    }

    function loadLocal() {
      meta.mode = 'local';
      var result = repositories.local.load();
      if (result.ok) {
        acceptBook(result.book, 0, result.raw);
      } else {
        meta.raw = result.raw === null ? '' : (result.raw === undefined ? meta.raw : String(result.raw));
      }
      return result;
    }

    function loadDesktop() {
      meta.mode = 'desktop';
      var result = repositories.desktop.load();
      return Promise.resolve(result).then(function (loaded) {
        if (meta.mode !== 'desktop') return { ok: false, code: 'STALE_SESSION', silent: true };
        if (loaded.ok) {
          acceptBook(loaded.book, loaded.revision, loaded.raw);
        } else if (loaded.raw !== undefined) {
          meta.raw = loaded.raw === null ? '' : String(loaded.raw);
        }
        return loaded;
      });
    }

    function loadRemote(config) {
      meta.mode = 'remote';
      meta.remoteConfig = config || null;
      meta.remoteOnline = false;
      var generation = meta.remoteGeneration;
      var result = repositories.remote.load(config);
      return Promise.resolve(result).then(function (loaded) {
        if (meta.mode !== 'remote' || meta.remoteGeneration !== generation) {
          return { ok: false, code: 'STALE_SESSION', silent: true };
        }
        if (loaded.online !== undefined) meta.remoteOnline = !!loaded.online;
        if (loaded.ok) acceptBook(loaded.book, loaded.revision, loaded.raw);
        return loaded;
      });
    }

    function commit(nextBook, commitOptions) {
      var options = commitOptions || {};
      if (options.locked) {
        return { ok: false, code: 'LOCKED' };
      }
      var book = nextBook || currentBook();
      var previous = previousSnapshot(meta.mode);

      if (meta.mode === 'local') {
        var localResult = repositories.local.commit(previous, book);
        if (!localResult.ok) {
          rollback();
          return localResult;
        }
        applyResultMeta(localResult, book);
        return localResult;
      }

      if (meta.saving) return { ok: false, code: 'BUSY' };
      if (meta.mode === 'remote' && !meta.remoteOnline) {
        return {
          ok: false,
          online: false,
          code: 'OFFLINE',
          message: '电脑连接已断开，这次没有保存；请确认电脑开机并重试'
        };
      }
      var mode = meta.mode;
      var repository = repositories[mode];
      if (!repository || typeof repository.commit !== 'function') {
        return { ok: false, code: 'NO_REPOSITORY' };
      }
      meta.saving = true;
      var generation = meta.remoteGeneration;
      var context = {
        shouldContinue: function () {
          return meta.mode === mode && (mode !== 'remote' || meta.remoteGeneration === generation);
        }
      };
      var operation;
      try {
        operation = mode === 'remote'
          ? repository.commit(meta.remoteConfig, previous, book, context)
          : repository.commit(previous, book, context);
      } catch (error) {
        operation = { ok: false, code: 'FAILED', message: error && error.message ? error.message : '保存失败' };
      }
      return Promise.resolve(operation).then(function (result) {
        return finishShared(result, mode, generation, book);
      }, function (error) {
        return finishShared({
          ok: false,
          code: 'FAILED',
          message: error && error.message ? error.message : '保存失败'
        }, mode, generation, book);
      }).then(function (result) {
        meta.saving = false;
        return result;
      });
    }

    function clear() {
      if (meta.mode === 'local') return { ok: false, code: 'NOT_SHARED' };
      if (meta.saving) return { ok: false, code: 'BUSY' };
      var mode = meta.mode;
      var repository = repositories[mode];
      if (!repository || typeof repository.clear !== 'function') {
        return { ok: false, code: 'NO_REPOSITORY' };
      }
      meta.saving = true;
      var generation = meta.remoteGeneration;
      var context = {
        shouldContinue: function () {
          return meta.mode === mode && (mode !== 'remote' || meta.remoteGeneration === generation);
        }
      };
      var operation;
      try {
        operation = mode === 'remote'
          ? repository.clear(meta.remoteConfig, meta.revision, context)
          : repository.clear(meta.revision, context);
      } catch (error) {
        operation = { ok: false, code: 'FAILED', message: error && error.message ? error.message : '清空失败' };
      }
      return Promise.resolve(operation).then(function (result) {
        if (meta.mode !== mode || (mode === 'remote' && meta.remoteGeneration !== generation)) {
          return { ok: false, code: 'STALE_SESSION', silent: true };
        }
        if (result.online !== undefined) meta.remoteOnline = !!result.online;
        if (result.ok) acceptBook(result.book || emptyBook(), result.revision, result.raw);
        else if (result.code === 'BOOK_STALE' && result.book) {
          acceptBook(result.book, result.revision, JSON.stringify(result.book));
        }
        return result;
      }, function (error) {
        return { ok: false, code: 'FAILED', message: error && error.message ? error.message : '清空失败' };
      }).then(function (result) {
        meta.saving = false;
        return result;
      });
    }

    function refreshDesktop() {
      if (meta.mode !== 'desktop') return Promise.resolve({ ok: false, code: 'WRONG_REPOSITORY' });
      var operation = repositories.desktop.read();
      return Promise.resolve(operation).then(function (result) {
        if (!result.ok) return result;
        if (!result.exists || Number(result.revision) <= meta.revision) {
          return { ok: true, applied: false, stale: true };
        }
        if (meta.saving) {
          meta.desktopRefreshPending = true;
          return { ok: true, applied: false, pending: true };
        }
        acceptBook(result.book, result.revision, result.raw);
        return {
          ok: true,
          applied: true,
          book: result.book,
          revision: result.revision,
          raw: result.raw
        };
      });
    }

    function handleDesktopChange(info) {
      if (!info || Number(info.revision) <= meta.revision) {
        return { ok: true, applied: false, stale: true };
      }
      if (meta.saving) {
        meta.desktopRefreshPending = true;
        return { ok: true, applied: false, pending: true };
      }
      if (info.book && Array.isArray(info.book.entries)) {
        acceptBook(info.book, info.revision, JSON.stringify(info.book));
        return {
          ok: true,
          applied: true,
          book: info.book,
          revision: info.revision,
          raw: JSON.stringify(info.book)
        };
      }
      return { ok: true, applied: false, needsRefresh: true };
    }

    function acceptExternal(book, revision, raw) {
      if (meta.saving) return { ok: true, applied: false, busy: true };
      if (Number(revision) <= meta.revision) return { ok: true, applied: false, stale: true };
      acceptBook(book, revision, raw);
      return { ok: true, applied: true, book: book, revision: Number(revision), raw: raw };
    }

    function beginRemoteGeneration() {
      meta.remoteGeneration++;
      return meta.remoteGeneration;
    }

    function isRemoteGeneration(generation) {
      return meta.remoteGeneration === generation;
    }

    function setMode(mode) {
      meta.mode = mode;
    }

    function setRemoteConfig(config) {
      meta.remoteConfig = config || null;
    }

    function setRemoteOnline(online) {
      meta.remoteOnline = !!online;
    }

    function setRaw(raw) {
      meta.raw = raw === null || raw === undefined ? '' : String(raw);
    }

    function takeDesktopRefreshPending() {
      var pending = meta.desktopRefreshPending;
      meta.desktopRefreshPending = false;
      return pending;
    }

    function markDesktopRefreshPending() {
      meta.desktopRefreshPending = true;
    }

    function connectRemote(config, book, revision, raw) {
      meta.remoteConfig = config || null;
      meta.mode = 'remote';
      meta.remoteOnline = true;
      acceptBook(book, revision, raw);
    }

    function disconnectRemote() {
      meta.remoteGeneration++;
      meta.remoteConfig = null;
      meta.mode = 'local';
      meta.remoteOnline = true;
    }

    var api = {
      configure: configure,
      loadLocal: loadLocal,
      loadDesktop: loadDesktop,
      loadRemote: loadRemote,
      commit: commit,
      clear: clear,
      refreshDesktop: refreshDesktop,
      handleDesktopChange: handleDesktopChange,
      acceptExternal: acceptExternal,
      acceptBook: acceptBook,
      beginRemoteGeneration: beginRemoteGeneration,
      isRemoteGeneration: isRemoteGeneration,
      setMode: setMode,
      setRemoteConfig: setRemoteConfig,
      setRemoteOnline: setRemoteOnline,
      setRaw: setRaw,
      takeDesktopRefreshPending: takeDesktopRefreshPending,
      markDesktopRefreshPending: markDesktopRefreshPending,
      connectRemote: connectRemote,
      disconnectRemote: disconnectRemote,
      snapshot: function () {
        return {
          mode: meta.mode,
          raw: meta.raw,
          revision: meta.revision,
          remoteConfig: meta.remoteConfig ? Object.assign({}, meta.remoteConfig) : null,
          remoteOnline: meta.remoteOnline,
          remoteGeneration: meta.remoteGeneration,
          saving: meta.saving,
          desktopRefreshPending: meta.desktopRefreshPending
        };
      }
    };

    Object.defineProperties(api, {
      mode: { get: function () { return meta.mode; } },
      raw: { get: function () { return meta.raw; } },
      revision: { get: function () { return meta.revision; } },
      remoteConfig: { get: function () { return meta.remoteConfig; } },
      remoteOnline: { get: function () { return meta.remoteOnline; } },
      remoteGeneration: { get: function () { return meta.remoteGeneration; } },
      saving: { get: function () { return meta.saving; } }
    });

    return api;
  }

  return { createBookSession: createBookSession };
});
