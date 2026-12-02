/* ==========================================================================
   构建桌面页面：把 桌面端/页面源码/页面.html + 桌面端/页面源码/资源/* 合并成一个自包含的 HTML
   用法：node 桌面工具/构建单文件.js
   产物：桌面端/页面/小账本.html（由 Electron 桌面端加载）
   ========================================================================== */
'use strict';

var fs = require('fs');
var path = require('path');

var ROOT = path.resolve(__dirname, '..');
var SRC = path.join(ROOT, '桌面端', '页面源码');   // 源码：页面.html + 资源/
var DIST = path.join(ROOT, '桌面端', '页面');      // 产物：单文件 HTML
var OUT_NAME = '小账本.html';

function read(rel) {
  return fs.readFileSync(path.join(SRC, rel), 'utf8');
}

function escapeForInlineScript(code) {
  // 理论上不会出现，兜底防止内联脚本被提前闭合
  return code.replace(/<\/script/gi, '<\\/script');
}

var html = read('页面.html');
var css = read('资源/样式.css');
var appJs = read('资源/脚本.js');

var report = [];

// 1) 内联样式表
var linkRe = /<link rel="stylesheet" href="资源\/样式\.css">/;
if (!linkRe.test(html)) throw new Error('未找到样式表引用，页面.html 结构可能已变更');
html = html.replace(linkRe, function () {
  report.push('资源/样式.css  → 内联 <style>');
  return '<style>\n/* ---- 资源/样式.css ---- */\n' + css + '\n</style>';
});

// 2) 内联脚本
['资源/脚本.js'].forEach(function (file) {
  var code = appJs;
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
  '<!DOCTYPE html>\n<!-- 桌面页面：由 桌面工具/构建单文件.js 自动生成，请勿直接编辑。\n' +
  '     源文件：桌面端/页面源码/页面.html + 桌面端/页面源码/资源/样式.css + 桌面端/页面源码/资源/脚本.js\n' +
  '     重新构建：node 桌面工具/构建单文件.js -->');

// 5) 产物自检
var leftovers = html.match(/="(?:assets|资源)\//g) || [];
if (leftovers.length) {
  throw new Error('仍存在资源外链引用，构建失败：' + leftovers.length + ' 处');
}

if (!fs.existsSync(DIST)) fs.mkdirSync(DIST, { recursive: true });
var outPath = path.join(DIST, OUT_NAME);
fs.writeFileSync(outPath, html, 'utf8');

report.forEach(function (r) { console.log('  ✓ ' + r); });
console.log('\n产物：' + OUT_NAME + '（' + (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1) + ' KB）');
console.log('外链残留：0 处，桌面端可直接加载。');
