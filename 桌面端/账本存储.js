'use strict';

var fs = require('node:fs');
var path = require('node:path');

var core = require('./账本核心.js');
var changes = require('./账本变更.js');
var fileStore = require('./账本文件.js');

var makeError = core.makeError;
var normalizeBook = core.normalizeBook;
var migrateBookV4ToV5 = core.migrateBookV4ToV5;
var normalizeEntry = core.normalizeEntry;
var normalizePlan = core.normalizePlan;
var checkinDates = core.checkinDates;
var isISODate = core.isISODate;
var readEnvelope = fileStore.readEnvelope;
var writeEnvelope = fileStore.writeEnvelope;
var migrateV4File = fileStore.migrateV4File;

function createBookStore(options) {
  options = options || {};
  var filePath = path.resolve(String(options.filePath || ''));
  if (!filePath) throw new Error('账本文件路径不能为空');
  var cachedEnvelope = null;
  var cachedStamp = '';

  function fileStamp() {
    try {
      var stat = fs.statSync(filePath);
      return stat.size + ':' + stat.mtimeMs;
    } catch (error) {
      return 'missing';
    }
  }

  function remember(envelope) {
    cachedEnvelope = envelope;
    cachedStamp = fileStamp();
  }

  function snapshotOf(envelope, recoveredFromBackup) {
    return {
      exists: true,
      revision: envelope.revision,
      updatedAt: envelope.updatedAt,
      book: envelope.book,
      deletedEntries: envelope.deletedEntries,
      deletedPlans: envelope.deletedPlans,
      deletedAccounts: envelope.deletedAccounts || [],
      raw: envelope.raw,
      recoveredFromBackup: recoveredFromBackup,
      migratedFromVersion: envelope.migratedFromVersion || 0,
      migrationBackupPath: envelope.migrationBackupPath || ''
    };
  }

  function exists() {
    return fs.existsSync(filePath) || fs.existsSync(filePath + '.bak');
  }

  function read() {
    var stamp = fileStamp();
    if (cachedEnvelope && cachedStamp === stamp) return snapshotOf(cachedEnvelope, false);
    var envelope = readEnvelope(filePath);
    if (envelope && envelope.needsMigration) envelope = migrateV4File(filePath, envelope);
    var recoveredFromBackup = false;
    if (!envelope) {
      var backupPath = filePath + '.bak';
      if (fs.existsSync(backupPath)) {
        var backupEnvelope = readEnvelope(backupPath);
        if (backupEnvelope) {
          try { fs.copyFileSync(backupPath, filePath); } catch (ignored) {}
          if (backupEnvelope.needsMigration) backupEnvelope = migrateV4File(filePath, backupEnvelope);
          envelope = backupEnvelope;
          recoveredFromBackup = true;
        }
      }
    }
    if (envelope) remember(envelope);
    return envelope ? snapshotOf(envelope, recoveredFromBackup) : {
      exists: false,
      revision: 0,
      updatedAt: '',
      book: null,
      deletedEntries: [],
      deletedPlans: [],
      deletedAccounts: [],
      raw: '',
      recoveredFromBackup: false,
      migratedFromVersion: 0,
      migrationBackupPath: ''
    };
  }

  function initialize(rawBook) {
    var current = read();
    if (current.exists) return current;
    var book = rawBook && rawBook.v === 4
      ? migrateBookV4ToV5(rawBook)
      : normalizeBook(rawBook);
    var envelope = writeEnvelope(filePath, 1, book, [], []);
    remember(envelope);
    return snapshotOf(envelope, false);
  }

  function applyPatch(patch, options) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw makeError('PATCH_INVALID', '同步补丁格式不正确');
    }
    var current = read();
    if (!current.exists) throw makeError('BOOK_MISSING', '电脑上还没有可共用的账本');
    var next = changes.applyPatchToBook(current, patch, options);
    if (!next.changed) {
      return {
        ok: true,
        changed: false,
        revision: current.revision,
        book: next.book,
        deletedEntries: next.deletedEntries,
        deletedPlans: next.deletedPlans,
        deletedAccounts: next.deletedAccounts,
        effects: next.effects
      };
    }
    var envelope = writeEnvelope(
      filePath,
      current.revision + 1,
      next.book,
      next.deletedEntries,
      next.deletedPlans,
      next.deletedAccounts
    );
    remember(envelope);
    return {
      ok: true,
      changed: true,
      revision: envelope.revision,
      updatedAt: envelope.updatedAt,
      book: envelope.book,
      deletedEntries: envelope.deletedEntries,
      deletedPlans: envelope.deletedPlans,
      deletedAccounts: envelope.deletedAccounts,
      effects: next.effects
    };
  }

  function clear(expectedRevision) {
    var current = read();
    if (!current.exists) throw makeError('BOOK_MISSING', '电脑上还没有可共用的账本');
    var next = changes.clearBook(current, expectedRevision);
    var envelope = writeEnvelope(
      filePath,
      current.revision + 1,
      next.book,
      next.deletedEntries,
      next.deletedPlans,
      next.deletedAccounts
    );
    remember(envelope);
    return {
      ok: true,
      changed: true,
      revision: envelope.revision,
      updatedAt: envelope.updatedAt,
      book: envelope.book,
      deletedEntries: envelope.deletedEntries,
      deletedPlans: envelope.deletedPlans,
      deletedAccounts: envelope.deletedAccounts
    };
  }

  return {
    filePath: filePath,
    exists: exists,
    read: read,
    initialize: initialize,
    applyPatch: applyPatch,
    clear: clear,
    fingerprint: changes.fingerprint
  };
}

module.exports = {
  createBookStore: createBookStore,
  normalizeBook: normalizeBook,
  normalizeEntry: normalizeEntry,
  normalizePlan: normalizePlan,
  migrateBookV4ToV5: migrateBookV4ToV5,
  fingerprint: changes.fingerprint,
  checkinDates: checkinDates,
  isISODate: isISODate
};
