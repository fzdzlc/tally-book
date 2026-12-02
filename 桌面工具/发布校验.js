'use strict';

var crypto = require('crypto');
var fs = require('fs');
var path = require('path');

var root = path.resolve(__dirname, '..');
var pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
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
if (updateManifest.indexOf('version: ' + pkg.version) === -1) {
  throw new Error('latest.yml 版本与 package.json 不一致');
}
if (updateManifest.indexOf(fileName) === -1) {
  throw new Error('latest.yml 没有指向当前安装包');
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
  if (!manifestSha512 || manifestSha512[1] !== digest512) {
    throw new Error('latest.yml 的 SHA-512 与安装包不一致');
  }

  var report = {
    name: fileName,
    version: pkg.version,
    bytes: stat.size,
    megabytes: Number((stat.size / 1024 / 1024).toFixed(2)),
    sha256: digest,
    releaseUrl: 'https://github.com/fzdzlc/tally-book/releases/tag/v' + pkg.version
  };
  fs.writeFileSync(
    path.join(root, '发布包', '安装包信息.json'),
    JSON.stringify(report, null, 2) + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(root, '发布包', 'SHA256.txt'),
    digest + '  ' + fileName + '\n',
    'utf8'
  );

  console.log('安装包：' + fileName);
  console.log('体积：' + report.megabytes + ' MB');
  console.log('SHA-256：' + digest);
  console.log('校验文件：发布包/安装包信息.json、发布包/SHA256.txt');
});
