/* ==========================================================================
   构建页面：把 桌面端/页面源码/页面.html + 桌面端/页面源码/资源/* 合并成一个自包含的 HTML
   用法：node 桌面工具/构建单文件.js
   产物：桌面端/页面/小账本.html（由 Electron 桌面端加载）
         手机端/页面/index.html（由 Android 手机版加载，额外注入版本信息）
   ========================================================================== */
'use strict';

var fs = require('fs');
var path = require('path');

var ROOT = path.resolve(__dirname, '..');
var SRC = path.join(ROOT, '桌面端', '页面源码');   // 源码：页面.html + 资源/
var DIST = path.join(ROOT, '桌面端', '页面');      // 产物：单文件 HTML
var OUT_NAME = '小账本.html';
var MOBILE_DIST = path.join(ROOT, '手机端', '页面'); // 手机版产物：Capacitor 的 webDir
var MOBILE_OUT_NAME = 'index.html';
var PIXEL_BACKGROUNDS = {
  '--pixel-bg-ocean': '资源/像素背景/04-ocean.png',
  '--pixel-bg-city': '资源/像素背景/05-neon-city.png',
  '--pixel-bg-graph': '资源/像素背景/10-graph-paper.png',
  '--pixel-bg-clouds': '资源/像素背景/11-pastel-clouds.png'
};

function read(rel) {
  return fs.readFileSync(path.join(SRC, rel), 'utf8');
}

function pixelBackgroundVariables() {
  var lines = [':root {'];
  Object.keys(PIXEL_BACKGROUNDS).forEach(function (name) {
    var relative = PIXEL_BACKGROUNDS[name];
    var image = fs.readFileSync(path.join(SRC, relative)).toString('base64');
    lines.push('  ' + name + ': url("data:image/png;base64,' + image + '");');
  });
  lines.push('}');
  return lines.join('\n') + '\n';
}

function escapeForInlineScript(code) {
  // 理论上不会出现，兜底防止内联脚本被提前闭合
  return code.replace(/<\/script/gi, '<\\/script');
}

var SCRIPT_SRC_RE = /(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;

function readScriptSource(attributes) {
  var match = String(attributes || '').match(SCRIPT_SRC_RE);
  if (!match) return '';
  return match[1] !== undefined ? match[1] : (match[2] !== undefined ? match[2] : match[3]);
}

function isExternalScript(ref) {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(String(ref || ''));
}

function resolveLocalScript(ref, sourceDir, projectRoot) {
  if (!ref) throw new Error('本地脚本 src 不能为空');
  var root = path.resolve(projectRoot);
  var filePath = path.resolve(sourceDir, ref);
  var relative = path.relative(root, filePath);
  if (!relative || relative === '..' || relative.indexOf('..' + path.sep) === 0 ||
      path.isAbsolute(relative)) {
    throw new Error('脚本路径越出项目目录：' + ref);
  }
  return {
    filePath: filePath,
    relativePath: relative.replace(/\\/g, '/')
  };
}

function inlineLocalScripts(pageHtml, sourceDir, projectRoot) {
  var report = [];
  var scriptCount = 0;
  var output = String(pageHtml || '').replace(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/gi,
    function (match, attributes) {
      var ref = readScriptSource(attributes);
      if (!ref || isExternalScript(ref)) return match;
      var resolved = resolveLocalScript(ref, sourceDir, projectRoot);
      var code = fs.readFileSync(resolved.filePath, 'utf8');
      var cleanAttributes = String(attributes || '')
        .replace(SCRIPT_SRC_RE, '')
        .replace(/\s+/g, ' ')
        .trim();
      scriptCount++;
      report.push(resolved.relativePath + '  → 内联 <script>');
      return '<script' + (cleanAttributes ? ' ' + cleanAttributes : '') + '>\n' +
        '/* ---- ' + resolved.relativePath + ' ---- */\n' +
        escapeForInlineScript(code) + '\n</script>';
    }
  );
  if (!scriptCount) throw new Error('页面未声明任何本地脚本');

  var uninlined = [];
  output.replace(/<script\b([^>]*)>[\s\S]*?<\/script>/gi, function (match, attributes) {
    var ref = readScriptSource(attributes);
    if (ref && !isExternalScript(ref)) uninlined.push(ref);
    return match;
  });
  if (uninlined.length) {
    throw new Error('仍有本地脚本未内联：' + uninlined.join('、'));
  }
  return { html: output, report: report, count: scriptCount };
}

function main() {
var html = read('页面.html');
var css = read('资源/样式.css') + '\n' +
  pixelBackgroundVariables() + read('资源/像素背景.css');
var appVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

var report = [];

// 1) 内联样式表
var linkRe = /<link rel="stylesheet" href="资源\/样式\.css">/;
if (!linkRe.test(html)) throw new Error('未找到样式表引用，页面.html 结构可能已变更');
html = html.replace(linkRe, function () {
  report.push('资源/样式.css  → 内联 <style>');
  return '<style>\n/* ---- 资源/样式.css ---- */\n' + css + '\n</style>';
});

// 2) 按页面中的声明顺序内联所有本地脚本，页面顺序即唯一模块清单
var inlined = inlineLocalScripts(html, SRC, ROOT);
html = inlined.html;
report = report.concat(inlined.report);

// 3) 移除外链自检脚本（单文件内联后不存在"资源缺失"这一情况）
var guardRe = /<script id="asset-guard">[\s\S]*?<\/script>\s*/;
if (guardRe.test(html)) {
  html = html.replace(guardRe, '');
  report.push('asset-guard 自检脚本  → 已移除（单文件无需）');
} else {
  report.push('警告：未找到 asset-guard 自检脚本，可能已被移除过');
}

function withHeader(pageHtml, label) {
  return pageHtml.replace('<!DOCTYPE html>',
    '<!DOCTYPE html>\n<!-- ' + label + '：由 桌面工具/构建单文件.js 自动生成，请勿直接编辑。\n' +
    '     源文件：桌面端/页面源码/页面.html、样式及页面中声明的本地脚本\n' +
    '     重新构建：node 桌面工具/构建单文件.js -->');
}

// 4) 产物自检
function assertNoAssetRefs(pageHtml) {
  var leftovers = pageHtml.match(/(?:="|='|url\((?:'|")?)(?:assets|资源)\//g) || [];
  if (leftovers.length) {
    throw new Error('仍存在资源外链引用，构建失败：' + leftovers.length + ' 处');
  }
}

function writeOutput(pageHtml, dir, name) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  var filePath = path.join(dir, name);
  fs.writeFileSync(filePath, pageHtml, 'utf8');
  return Buffer.byteLength(pageHtml, 'utf8') / 1024;
}

function normalizeForCompare(text) {
  return String(text).replace(/\r\n/g, '\n');
}

function checkOutput(pageHtml, dir, name) {
  var filePath = path.join(dir, name);
  if (!fs.existsSync(filePath)) {
    console.error('  ✗ 缺少生成页：' + filePath);
    return false;
  }
  var actual = normalizeForCompare(fs.readFileSync(filePath, 'utf8'));
  var expected = normalizeForCompare(pageHtml);
  if (actual === expected) {
    console.log('  ✓ ' + path.relative(ROOT, filePath) + ' 与源码一致');
    return true;
  }
  var actualLines = actual.split('\n');
  var expectedLines = expected.split('\n');
  var line = 0;
  while (line < actualLines.length && line < expectedLines.length &&
         actualLines[line] === expectedLines[line]) {
    line++;
  }
  console.error('  ✗ ' + path.relative(ROOT, filePath) + ' 与源码不一致，首个差异在第 ' + (line + 1) + ' 行');
  console.error('    已跟踪：' + String(actualLines[line] || '').slice(0, 160));
  console.error('    重新构建：' + String(expectedLines[line] || '').slice(0, 160));
  return false;
}

// 5) 生成两份页面（先构建到内存，--check 模式只比对不写盘）
var desktopHtml = withHeader(html, '桌面页面');
assertNoAssetRefs(desktopHtml);

var buildInfo = '<script>window.__TALLY_BUILD__=' +
  JSON.stringify({ version: appVersion, platform: 'android' }) + ';</script>';
var mobileHtml = withHeader(html, '手机页面');
if (mobileHtml.indexOf('<head>') < 0) throw new Error('页面.html 缺少 <head>，无法注入构建信息');
mobileHtml = mobileHtml.replace('<head>', '<head>\n' + buildInfo);
assertNoAssetRefs(mobileHtml);
report.push('手机版已注入版本信息 v' + appVersion);

if (process.argv.indexOf('--check') !== -1) {
  var desktopOk = checkOutput(desktopHtml, DIST, OUT_NAME);
  var mobileOk = checkOutput(mobileHtml, MOBILE_DIST, MOBILE_OUT_NAME);
  if (!desktopOk || !mobileOk) process.exit(1);
  console.log('生成页与源码一致。');
  process.exit(0);
}

var desktopKB = writeOutput(desktopHtml, DIST, OUT_NAME);
var mobileKB = writeOutput(mobileHtml, MOBILE_DIST, MOBILE_OUT_NAME);

report.forEach(function (r) { console.log('  ✓ ' + r); });
console.log('\n产物：桌面端/页面/' + OUT_NAME + '（' + desktopKB.toFixed(1) + ' KB）');
console.log('产物：手机端/页面/' + MOBILE_OUT_NAME + '（' + mobileKB.toFixed(1) + ' KB）');
console.log('外链残留：0 处，桌面端与手机端均可直接加载。');
}

module.exports = {
  inlineLocalScripts: inlineLocalScripts,
  resolveLocalScript: resolveLocalScript
};

if (require.main === module) main();
