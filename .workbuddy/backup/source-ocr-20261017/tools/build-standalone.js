/* ==========================================================================
   构建单文件版：把 index.html + assets/* 合并成一个自包含的 HTML
   用法：node tools/build-standalone.js
   产物：小账本-单文件版.html（可直接单独复制到任意位置，双击即用）
   ========================================================================== */
'use strict';

var fs = require('fs');
var path = require('path');

var ROOT = path.resolve(__dirname, '..');
var OUT_NAME = '小账本-单文件版.html';

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function escapeForInlineScript(code) {
  // 理论上不会出现，兜底防止内联脚本被提前闭合
  return code.replace(/<\/script/gi, '<\\/script');
}

var html = read('index.html');
var css = read('assets/style.css');
var ocrJs = read('assets/ocr.js');
var appJs = read('assets/app.js');

var report = [];

// 1) 内联样式表
var linkRe = /<link rel="stylesheet" href="assets\/style\.css">/;
if (!linkRe.test(html)) throw new Error('未找到样式表引用，index.html 结构可能已变更');
html = html.replace(linkRe, function () {
  report.push('style.css  → 内联 <style>');
  return '<style>\n/* ---- assets/style.css ---- */\n' + css + '\n</style>';
});

// 2) 内联脚本（顺序必须与原来一致：ocr.js 先于 app.js）
['assets/ocr.js', 'assets/app.js'].forEach(function (file) {
  var code = file.indexOf('ocr') > -1 ? ocrJs : appJs;
  var re = new RegExp('<script src="' + file.replace(/[./]/g, '\\$&') + '"></script>');
  if (!re.test(html)) throw new Error('未找到脚本引用：' + file);
  html = html.replace(re, function () {
    report.push(file + '  → 内联 <script>');
    return '<script>\n/* ---- ' + file + ' ---- */\n' + escapeForInlineScript(code) + '\n</script>';
  });
});

// 3) 移除外链自检脚本（单文件内联后不存在"资源缺失"这一情况）
var guardRe = /<script id="asset-guard">[\s\S]*?<\/script>\s*/;
if (guardRe.test(html)) {
  html = html.replace(guardRe, '');
  report.push('asset-guard 自检脚本  → 已移除（单文件无需）');
} else {
  report.push('警告：未找到 asset-guard 自检脚本，可能已被移除过');
}

// 4) 顶部加生成说明
html = html.replace('<!DOCTYPE html>',
  '<!DOCTYPE html>\n<!-- 单文件版：由 tools/build-standalone.js 自动生成，请勿直接编辑。\n' +
  '     源文件：index.html + assets/style.css + assets/ocr.js + assets/app.js\n' +
  '     重新构建：node tools/build-standalone.js -->');

// 5) 产物自检
var leftovers = html.match(/="assets\//g) || [];
if (leftovers.length) {
  throw new Error('仍存在 assets 外链引用，构建失败：' + leftovers.length + ' 处');
}

var outPath = path.join(ROOT, OUT_NAME);
fs.writeFileSync(outPath, html, 'utf8');

report.forEach(function (r) { console.log('  ✓ ' + r); });
console.log('\n产物：' + OUT_NAME + '（' + (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1) + ' KB）');
console.log('外链残留：0 处，可单文件随意复制。');
