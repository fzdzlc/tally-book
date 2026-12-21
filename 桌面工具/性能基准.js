'use strict';

var fs = require('node:fs');
var os = require('node:os');
var path = require('node:path');
var bookStoreModule = require('../桌面端/账本存储.js');

var tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-book-bench-'));

function entry(id, amount, note) {
  return {
    id: id,
    amount: amount,
    merchant: '',
    date: '2026-11-23',
    time: '12:30',
    category: 'food',
    note: note || '性能基准',
    source: 'manual',
    edited: false,
    createdAt: 1
  };
}

function ms(from) {
  return Number(process.hrtime.bigint() - from) / 1e6;
}

function makeEntries(count) {
  var list = [];
  for (var i = 0; i < count; i++) {
    list.push(entry('bench-' + i, 1 + (i % 100), '基准记录 ' + i));
  }
  return list;
}

function measure(label, count) {
  var store = bookStoreModule.createBookStore({
    filePath: path.join(tempRoot, 'bench-' + count, '账本.json')
  });
  var entries = makeEntries(count);
  var started = process.hrtime.bigint();
  store.initialize({ v: 4, entries: entries, checkins: [], plans: [] });
  var initializeMs = ms(started);

  started = process.hrtime.bigint();
  store.applyPatch({
    entries: { add: [{ value: entry('bench-added', 9) }], update: [], remove: [] },
    plans: { add: [], update: [], remove: [] }
  });
  var saveMs = ms(started);

  started = process.hrtime.bigint();
  for (var i = 0; i < 20; i++) store.read();
  var readAvgMs = ms(started) / 20;

  var filePath = store.filePath;
  var bytes = fs.statSync(filePath).size;
  return {
    label: label,
    entries: count,
    initializeMs: Number(initializeMs.toFixed(2)),
    saveOneMs: Number(saveMs.toFixed(2)),
    cachedReadAvgMs: Number(readAvgMs.toFixed(3)),
    fileBytes: bytes,
    fileMB: Number((bytes / 1024 / 1024).toFixed(2))
  };
}

try {
  var results = [];
  results.push(measure('1k', 1000));
  results.push(measure('10k', 10000));
  results.push(measure('50k', 50000));
  var summary = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: process.platform + ' ' + process.arch,
    note: '仅测主进程账本存储；UI 渲染/启动/轮询需在 Electron 中另行测量。',
    results: results
  };
  console.log(JSON.stringify(summary, null, 2));
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
