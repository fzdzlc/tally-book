'use strict';

var crypto = require('crypto');
var fs = require('fs');
var path = require('path');

var root = path.resolve(__dirname, '..');
var pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
var requireAndroid = process.argv.indexOf('--android') !== -1;
var requireReleaseNotes = process.argv.indexOf('--release') !== -1;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 版本一致性：package.json、Android gradle、手机端生成页必须指向同一版本。
var gradlePath = path.join(root, 'android', 'app', 'build.gradle');
var gradle = fs.readFileSync(gradlePath, 'utf8');
var gradleVersion = (gradle.match(/versionName\s+"([^"]+)"/) || [])[1];
if (gradleVersion !== pkg.version) {
  throw new Error('android/app/build.gradle 版本与 package.json 不一致：' + gradleVersion);
}
var expectedCode = pkg.version.split('.').reduce(function (sum, part, index) {
  return sum + Number(part) * Math.pow(100, 2 - index);
}, 0);
var gradleCode = Number((gradle.match(/versionCode\s+(\d+)/) || [])[1]);
if (gradleCode !== expectedCode) {
  throw new Error('android versionCode 与版本号不一致：' + gradleCode + ' != ' + expectedCode);
}
var mobilePagePath = path.join(root, '手机端', '页面', 'index.html');
var mobilePage = fs.readFileSync(mobilePagePath, 'utf8');
if (mobilePage.indexOf('"version":"' + pkg.version + '"') < 0) {
  throw new Error('手机端生成页版本与 package.json 不一致，请先运行 build:ui');
}

var fileName = String(pkg.build.artifactName || 'tally-book-setup-${version}.${ext}')
  .replace(/\$\{version\}/g, pkg.version)
  .replace(/\$\{ext\}/g, 'exe');
var artifactPath = path.join(root, '发布包', fileName);
var blockmapPath = artifactPath + '.blockmap';
var updateManifestPath = path.join(root, '发布包', 'latest.yml');
var appUpdatePath = path.join(root, '发布包', 'win-unpacked', 'resources', 'app-update.yml');

if (!fs.existsSync(artifactPath)) throw new Error('未找到安装包：' + artifactPath);
if (!fs.existsSync(blockmapPath)) throw new Error('未找到自动更新差分文件：' + blockmapPath);
if (!fs.existsSync(updateManifestPath)) throw new Error('未找到自动更新清单：' + updateManifestPath);
if (!fs.existsSync(appUpdatePath)) throw new Error('安装包缺少自动更新配置：' + appUpdatePath);

var updateManifest = fs.readFileSync(updateManifestPath, 'utf8');
if (!new RegExp('^version: ' + escapeRegExp(pkg.version) + '$', 'm').test(updateManifest)) {
  throw new Error('latest.yml 版本与 package.json 不一致');
}
if (!new RegExp('^path: ' + escapeRegExp(fileName) + '$', 'm').test(updateManifest)) {
  throw new Error('latest.yml 没有指向当前安装包');
}
var manifestSize = Number((updateManifest.match(/^[ \t]*size:\s*(\d+)/m) || [])[1]);
if (!isFinite(manifestSize) || manifestSize !== fs.statSync(artifactPath).size) {
  throw new Error('latest.yml 的文件大小与安装包不一致');
}
var manifestSha512 = updateManifest.match(/sha512:\s*([^\s]+)/);

var appUpdateConfig = fs.readFileSync(appUpdatePath, 'utf8');
if (appUpdateConfig.indexOf('provider: github') === -1 ||
    appUpdateConfig.indexOf('owner: fzdzlc') === -1 ||
    appUpdateConfig.indexOf('repo: tally-book') === -1) {
  throw new Error('app-update.yml 的 GitHub 发布配置不正确');
}

var stat = fs.statSync(artifactPath);
if (stat.size < 10 * 1024 * 1024) throw new Error('安装包体积异常：' + stat.size + ' 字节');

var apkName = 'tally-book-' + pkg.version + '.apk';
var apkPath = path.join(root, '发布包', apkName);
var apkInfo = null;
if (fs.existsSync(apkPath)) {
  var apkStat = fs.statSync(apkPath);
  if (apkStat.size < 1024 * 1024) throw new Error('APK 体积异常：' + apkStat.size + ' 字节');
  var apkDigest = crypto.createHash('sha256').update(fs.readFileSync(apkPath)).digest('hex');
  apkInfo = {
    name: apkName,
    bytes: apkStat.size,
    megabytes: Number((apkStat.size / 1024 / 1024).toFixed(2)),
    sha256: apkDigest
  };
} else if (requireAndroid) {
  throw new Error('未找到 Android 安装包：' + apkPath);
}

var header = Buffer.alloc(2);
var fd = fs.openSync(artifactPath, 'r');
fs.readSync(fd, header, 0, 2, 0);
fs.closeSync(fd);
if (header.toString('ascii') !== 'MZ') throw new Error('安装包不是有效的 Windows EXE');

var hash = crypto.createHash('sha256');
var hash512 = crypto.createHash('sha512');
var stream = fs.createReadStream(artifactPath);

stream.on('data', function (chunk) {
  hash.update(chunk);
  hash512.update(chunk);
});
stream.on('error', function (error) { throw error; });
stream.on('end', function () {
  var digest = hash.digest('hex');
  var digest512 = hash512.digest('base64');
  if (requireReleaseNotes) {
    var notesPath = path.join(root, '发布说明-v' + pkg.version + '.md');
    if (!fs.existsSync(notesPath)) throw new Error('未找到发布说明：' + notesPath);
    var notes = fs.readFileSync(notesPath, 'utf8');
    if (notes.indexOf(digest) < 0) throw new Error('发布说明缺少当前 EXE 的 SHA-256');
    if (notes.indexOf(fileName) < 0) throw new Error('发布说明缺少安装包文件名');
    if (apkInfo && (notes.indexOf(apkInfo.sha256) < 0 || notes.indexOf(apkInfo.name) < 0)) {
      throw new Error('发布说明缺少当前 APK 的文件名或 SHA-256');
    }
  }
  if (!manifestSha512 || manifestSha512[1] !== digest512) {
    throw new Error('latest.yml 的 SHA-512 与安装包不一致');
  }

  var report = {
    name: fileName,
    version: pkg.version,
    bytes: stat.size,
    megabytes: Number((stat.size / 1024 / 1024).toFixed(2)),
    sha256: digest,
    android: apkInfo,
    releaseUrl: 'https://github.com/fzdzlc/tally-book/releases/tag/v' + pkg.version
  };
  fs.writeFileSync(
    path.join(root, '发布包', '安装包信息.json'),
    JSON.stringify(report, null, 2) + '\n',
    'utf8'
  );
  var shaText = digest + '  ' + fileName + '\n';
  if (apkInfo) shaText += apkInfo.sha256 + '  ' + apkInfo.name + '\n';
  fs.writeFileSync(
    path.join(root, '发布包', 'SHA256.txt'),
    shaText,
    'utf8'
  );

  console.log('安装包：' + fileName);
  console.log('体积：' + report.megabytes + ' MB');
  console.log('SHA-256：' + digest);
  if (apkInfo) {
    console.log('APK：' + apkInfo.name + '（' + apkInfo.megabytes + ' MB）');
    console.log('APK SHA-256：' + apkInfo.sha256);
  }
  console.log('校验文件：发布包/安装包信息.json、发布包/SHA256.txt');
});
