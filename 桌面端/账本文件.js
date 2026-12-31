'use strict';

var fs = require('node:fs');
var path = require('node:path');

var core = require('./账本核心.js');

var ENVELOPE_VERSION = 1;
var MAX_BOOK_BYTES = 50 * 1024 * 1024;
var BOOK_VERSION = core.BOOK_VERSION;
var makeError = core.makeError;
var normalizeBook = core.normalizeBook;
var migrateBookV4ToV5 = core.migrateBookV4ToV5;
var normalizeDeletedIds = core.normalizeDeletedIds;

// 迁移是可以重试的：备份或写盘失败时原 v4 文件仍在磁盘上，
// 用这两个错误码把「环境问题」和「账本内容损坏」区分开，避免上层把账本永久锁死。
var MIGRATION_RETRY_HINT = '原始 v4 账本文件未被覆盖，可以稍后重试，或先导出一份原始数据';

// 测试注入点：默认就是 fs.renameSync，只在模拟"新文件就位失败 + 回滚也失败"时替换，
// 业务行为不受影响。
function renameSync(from, to) {
  return fs.renameSync(from, to);
}

function setRenameForTesting(next) {
  renameSync = typeof next === 'function' ? next : function (from, to) { return fs.renameSync(from, to); };
}

function migrationError(code, summary, cause, envelope) {
  var detail = cause && cause.message ? cause.message : '未知错误';
  var error = makeError(code, summary + '：' + detail + '；' + MIGRATION_RETRY_HINT);
  error.retryable = true;
  error.migrationFromVersion = 4;
  if (envelope && envelope.raw !== undefined) error.raw = envelope.raw;
  return error;
}

function readEnvelope(filePath) {
  var stat;
  try {
    stat = fs.statSync(filePath);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
  if (stat.size > MAX_BOOK_BYTES) {
    throw makeError('BOOK_CORRUPT', '账本文件超过 ' + Math.floor(MAX_BOOK_BYTES / 1024 / 1024) + ' MB 上限');
  }
  var originalBytes;
  var raw;
  try {
    originalBytes = fs.readFileSync(filePath);
    raw = originalBytes.toString('utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
  raw = raw.replace(/^\uFEFF/, '');
  var envelope;
  try {
    envelope = JSON.parse(raw);
  } catch (error) {
    throw makeError('BOOK_CORRUPT', '账本文件无法解析', { raw: raw });
  }
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw makeError('BOOK_CORRUPT', '账本文件结构不正确', { raw: raw });
  }
  if (envelope.version !== ENVELOPE_VERSION || !isFinite(Number(envelope.revision)) ||
      Number(envelope.revision) < 1) {
    throw makeError('BOOK_CORRUPT', '账本版本或修订号不正确', { raw: raw });
  }
  var book;
  var deletedEntries;
  var deletedPlans;
  var deletedAccounts;
  var sourceVersion = envelope.book && envelope.book.v;
  try {
    if (!envelope.book || (sourceVersion !== 4 && sourceVersion !== BOOK_VERSION)) {
      throw makeError('BOOK_INVALID', '账本版本不正确');
    }
    book = sourceVersion === 4
      ? migrateBookV4ToV5(envelope.book, { strict: true })
      : normalizeBook(envelope.book, { strict: true });
    deletedEntries = normalizeDeletedIds(envelope.deletedEntries, '已删除账目');
    deletedPlans = normalizeDeletedIds(envelope.deletedPlans, '已删除计划');
    deletedAccounts = normalizeDeletedIds(envelope.deletedAccounts, '已删除账户');
  } catch (error) {
    throw makeError('BOOK_CORRUPT', error.message || '账本内容损坏', { raw: raw });
  }
  var result = {
    version: ENVELOPE_VERSION,
    revision: Number(envelope.revision),
    updatedAt: String(envelope.updatedAt || ''),
    book: book,
    deletedEntries: deletedEntries,
    deletedPlans: deletedPlans,
    deletedAccounts: deletedAccounts,
    sourceVersion: sourceVersion,
    needsMigration: sourceVersion === 4,
    raw: raw
  };
  if (result.needsMigration) result.originalBytes = originalBytes;
  return result;
}

function writeMigrationBackup(filePath, bytes) {
  var base = filePath + '.v4.bak';
  for (var index = 0; index < 10000; index++) {
    var candidate = index ? base + '-' + index : base;
    try {
      var existing = fs.readFileSync(candidate);
      if (Buffer.compare(existing, bytes) === 0) return candidate;
      continue;
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
    var fd = fs.openSync(candidate, 'wx');
    var writeError = null;
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } catch (error) {
      writeError = error;
    } finally {
      try { fs.closeSync(fd); } catch (ignored) {}
    }
    if (writeError) {
      try { fs.unlinkSync(candidate); } catch (ignored) {}
      throw writeError;
    }
    return candidate;
  }
  throw makeError('MIGRATION_BACKUP_FAILED', '无法为旧账本创建安全备份');
}

function writeEnvelope(filePath, revision, book, deletedEntries, deletedPlans, deletedAccounts) {
  var directory = path.dirname(filePath);
  var temporary = filePath + '.tmp-' + process.pid;
  var backup = filePath + '.bak';
  var envelope = {
    version: ENVELOPE_VERSION,
    revision: Number(revision),
    updatedAt: new Date().toISOString(),
    book: book,
    deletedEntries: (deletedEntries || []).slice(),
    deletedPlans: (deletedPlans || []).slice(),
    deletedAccounts: (deletedAccounts || []).slice()
  };
  fs.mkdirSync(directory, { recursive: true });
  var serialized = JSON.stringify(envelope);
  var fd = fs.openSync(temporary, 'w');
  try {
    fs.writeFileSync(fd, serialized, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    try { fs.closeSync(fd); } catch (ignored) {}
  }
  // 旧文件直接改名成 .bak：一次保存只写一遍账本，不再额外复制一份整本。
  // 改名失败（例如被杀毒软件占用）时退回原来的复制方案，语义不变。
  var backupRenamed = false;
  if (fs.existsSync(filePath)) {
    try {
      renameSync(filePath, backup);
      backupRenamed = true;
    } catch (error) {
      try {
        fs.copyFileSync(filePath, backup);
      } catch (copyError) {
        try { fs.unlinkSync(temporary); } catch (ignored) {}
        throw copyError;
      }
    }
  }
  try {
    renameSync(temporary, filePath);
  } catch (error) {
    // 主文件已经被挪成备份但新文件没就位：先把旧文件还回去，避免主文件缺失
    if (backupRenamed) {
      try { renameSync(backup, filePath); } catch (ignored) {}
    }
    try { fs.unlinkSync(temporary); } catch (ignored) {}
    throw error;
  }
  envelope.raw = serialized;
  return envelope;
}

function migrateV4File(filePath, envelope) {
  if (!envelope || !envelope.needsMigration) return envelope;
  var bytes = envelope.originalBytes || fs.readFileSync(filePath);
  var backupPath;
  try {
    backupPath = writeMigrationBackup(filePath, bytes);
  } catch (error) {
    if (error && error.code === 'MIGRATION_BACKUP_FAILED') {
      error.retryable = true;
      error.migrationFromVersion = 4;
      if (error.raw === undefined && envelope.raw !== undefined) error.raw = envelope.raw;
      throw error;
    }
    throw migrationError('MIGRATION_BACKUP_FAILED', '旧账本迁移备份写入失败', error, envelope);
  }
  var written;
  try {
    written = writeEnvelope(
      filePath,
      envelope.revision + 1,
      envelope.book,
      envelope.deletedEntries,
      envelope.deletedPlans,
      envelope.deletedAccounts
    );
  } catch (error) {
    if (fs.existsSync(backupPath)) {
      throw migrationError(
        'MIGRATION_WRITE_FAILED',
        '旧账本迁移写入失败（迁移备份已保存在 ' + path.basename(backupPath) + '）',
        error,
        envelope
      );
    }
    throw migrationError('MIGRATION_WRITE_FAILED', '旧账本迁移写入失败', error, envelope);
  }
  written.migratedFromVersion = 4;
  written.migrationBackupPath = backupPath;
  return written;
}

module.exports = {
  ENVELOPE_VERSION: ENVELOPE_VERSION,
  MAX_BOOK_BYTES: MAX_BOOK_BYTES,
  readEnvelope: readEnvelope,
  writeEnvelope: writeEnvelope,
  migrateV4File: migrateV4File,
  writeMigrationBackup: writeMigrationBackup,
  setRenameForTesting: setRenameForTesting
};
