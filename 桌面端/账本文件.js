'use strict';

var fs = require('node:fs');
var path = require('node:path');

var core = require('./账本核心.js');

var ENVELOPE_VERSION = 1;
var MAX_BOOK_BYTES = 50 * 1024 * 1024;
var BOOK_VERSION = core.BOOK_VERSION;
var makeError = core.makeError;
var normalizeBook = core.normalizeBook;
var normalizeDeletedIds = core.normalizeDeletedIds;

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
  var raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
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
  try {
    if (!envelope.book || envelope.book.v !== BOOK_VERSION) {
      throw makeError('BOOK_INVALID', '账本版本不正确');
    }
    book = normalizeBook(envelope.book, { strict: true });
    deletedEntries = normalizeDeletedIds(envelope.deletedEntries, '已删除账目');
    deletedPlans = normalizeDeletedIds(envelope.deletedPlans, '已删除计划');
  } catch (error) {
    throw makeError('BOOK_CORRUPT', error.message || '账本内容损坏', { raw: raw });
  }
  return {
    version: ENVELOPE_VERSION,
    revision: Number(envelope.revision),
    updatedAt: String(envelope.updatedAt || ''),
    book: book,
    deletedEntries: deletedEntries,
    deletedPlans: deletedPlans,
    raw: raw
  };
}

function writeEnvelope(filePath, revision, book, deletedEntries, deletedPlans) {
  var directory = path.dirname(filePath);
  var temporary = filePath + '.tmp-' + process.pid;
  var backup = filePath + '.bak';
  var envelope = {
    version: ENVELOPE_VERSION,
    revision: Number(revision),
    updatedAt: new Date().toISOString(),
    book: book,
    deletedEntries: (deletedEntries || []).slice(),
    deletedPlans: (deletedPlans || []).slice()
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
  if (fs.existsSync(filePath)) {
    try {
      fs.copyFileSync(filePath, backup);
    } catch (error) {
      try { fs.unlinkSync(temporary); } catch (ignored) {}
      throw error;
    }
  }
  try {
    fs.renameSync(temporary, filePath);
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch (ignored) {}
    throw error;
  }
  envelope.raw = serialized;
  return envelope;
}

module.exports = {
  ENVELOPE_VERSION: ENVELOPE_VERSION,
  MAX_BOOK_BYTES: MAX_BOOK_BYTES,
  readEnvelope: readEnvelope,
  writeEnvelope: writeEnvelope
};
