/* ==========================================================================
   打包安卓 APK：同步版本号 → cap sync → Gradle 调试构建 → 复制产物到 发布包/
   用法：node 手机工具/打包APK.js
   依赖：仓库内 .tools/ 已装好 JDK 21 与 Android SDK（见 使用说明.md）
   ========================================================================== */
'use strict';

var crypto = require('crypto');
var fs = require('fs');
var path = require('path');
var childProcess = require('child_process');

var ROOT = path.resolve(__dirname, '..');
var ANDROID = path.join(ROOT, 'android');
var TOOLS = path.join(ROOT, '.tools');
var JDK = path.join(TOOLS, 'jdk21');
var SDK = path.join(TOOLS, 'android-sdk');
var GRADLE_HOME = path.join(TOOLS, 'gradle-home');
var LOCAL_GRADLE = path.join(TOOLS, 'gradle', 'bin', 'gradle.bat');
var APK_SOURCE = path.join(ANDROID, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
var IS_WIN = process.platform === 'win32';

function requireDir(dir, hint) {
  if (!fs.existsSync(dir)) throw new Error('缺少 ' + dir + '\n' + hint);
}

var pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
var version = String(pkg.version);
var parts = version.split('.').map(Number);
if (parts.length !== 3 || parts.some(function (n) { return !Number.isInteger(n) || n < 0; })) {
  throw new Error('版本号必须形如 x.y.z：' + version);
}
var versionCode = parts[0] * 10000 + parts[1] * 100 + parts[2];

requireDir(JDK, '请先按 使用说明.md 把 JDK 21 装到 .tools/jdk21');
requireDir(path.join(SDK, 'platforms'), '请先按 使用说明.md 把 Android SDK 装到 .tools/android-sdk');
requireDir(ANDROID, '缺少 android/ 工程，请先运行 npx cap add android');

// 1) 把 package.json 的版本同步进安卓工程
var gradlePath = path.join(ANDROID, 'app', 'build.gradle');
var gradle = fs.readFileSync(gradlePath, 'utf8');
var nextGradle = gradle
  .replace(/versionCode \d+/, 'versionCode ' + versionCode)
  .replace(/versionName "[^"]*"/, 'versionName "' + version + '"');
if (nextGradle.indexOf('versionCode ' + versionCode) < 0 ||
    nextGradle.indexOf('versionName "' + version + '"') < 0) {
  throw new Error('未能在 android/app/build.gradle 中找到版本号字段');
}
fs.writeFileSync(gradlePath, nextGradle, 'utf8');
console.log('  ✓ 安卓版本号：versionName ' + version + ' / versionCode ' + versionCode);

// 2) 指向仓库内的 SDK，并把 Gradle 缓存也放进 .tools
fs.writeFileSync(path.join(ANDROID, 'local.properties'),
  'sdk.dir=' + SDK.replace(/\\/g, '/') + '\n', 'utf8');
fs.mkdirSync(GRADLE_HOME, { recursive: true });

var env = Object.assign({}, process.env, {
  JAVA_HOME: JDK,
  ANDROID_HOME: SDK,
  ANDROID_SDK_ROOT: SDK,
  GRADLE_USER_HOME: GRADLE_HOME
});

function run(command, args, cwd) {
  console.log('> ' + command + ' ' + args.join(' '));
  var result = IS_WIN
    ? childProcess.spawnSync(command + ' ' + args.join(' '), {
      cwd: cwd,
      env: env,
      stdio: 'inherit',
      shell: true
    })
    : childProcess.spawnSync(command, args, {
      cwd: cwd,
      env: env,
      stdio: 'inherit'
    });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error('命令失败（退出码 ' + result.status + '）：' + command + ' ' + args.join(' '));
  }
}

// 3) 同步网页资源与插件
run(IS_WIN ? 'npx.cmd' : 'npx', ['cap', 'sync', 'android'], ROOT);

// 4) Gradle 构建（调试签名，可直接安装）
//    优先用 .tools 里的本地 Gradle；没有时回退到工程自带的 gradlew
var gradleCommand = IS_WIN && fs.existsSync(LOCAL_GRADLE) ? LOCAL_GRADLE : (IS_WIN ? 'gradlew.bat' : './gradlew');
run(gradleCommand, ['assembleDebug', '--console=plain'], ANDROID);

if (!fs.existsSync(APK_SOURCE)) throw new Error('未找到 APK 产物：' + APK_SOURCE);

// 5) 复制到发布包
var dist = path.join(ROOT, '发布包');
fs.mkdirSync(dist, { recursive: true });
var target = path.join(dist, 'tally-book-' + version + '.apk');
fs.copyFileSync(APK_SOURCE, target);

var bytes = fs.statSync(target).size;
var hash = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
console.log('\nAPK：发布包/tally-book-' + version + '.apk');
console.log('体积：' + (bytes / 1024 / 1024).toFixed(2) + ' MB');
console.log('SHA-256：' + hash);
