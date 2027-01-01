'use strict';

var fs = require('node:fs');
var path = require('node:path');

function waitForLoad(contents) {
  return new Promise(function (resolve, reject) {
    function cleanup() {
      contents.removeListener('did-finish-load', onFinish);
      contents.removeListener('did-fail-load', onFail);
    }
    function onFinish() {
      cleanup();
      resolve();
    }
    function onFail(event, code, description) {
      cleanup();
      reject(new Error('页面加载失败：' + code + ' ' + description));
    }
    contents.once('did-finish-load', onFinish);
    contents.once('did-fail-load', onFail);
  });
}

function readBookSnapshot(bookStore) {
  try {
    return bookStore.read();
  } catch (error) {
    return {
      exists: false,
      revision: 0,
      book: null,
      error: {
        code: error && error.code ? error.code : 'INTERNAL',
        message: error && error.message ? error.message : '账本读取失败'
      }
    };
  }
}

async function waitForBookSnapshot(bookStore, check, timeoutMs, label) {
  var deadline = Date.now() + timeoutMs;
  var snapshot = null;
  while (Date.now() < deadline) {
    snapshot = readBookSnapshot(bookStore);
    if (check(snapshot)) return snapshot;
    await new Promise(function (resolve) { setTimeout(resolve, 50); });
  }
  throw new Error(label + '超时：' + JSON.stringify(snapshot && snapshot.book ? {
    revision: snapshot.revision,
    entries: snapshot.book.entries.length,
    plans: snapshot.book.plans.length
  } : snapshot));
}

function localToday() {
  var date = new Date();
  function pad(value) { return value < 10 ? '0' + value : String(value); }
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
}

async function runSmokeTest(window, context) {
  var contents = window.webContents;
  var app = context.app;
  var bookStore = context.bookStore;
  var desktopShell = context.desktopShell;

  try {
    var firstPass = await contents.executeJavaScript([
      '(async function () {',
      '  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }',
      '  for (var i = 0; i < 60 && !document.querySelector("#catPicker .cat-pick"); i++) await wait(50);',
      '  var category = document.querySelector("#catPicker .cat-pick");',
      '  if (!category) throw new Error("分类按钮未加载");',
      '  category.click();',
      '  var amount = document.querySelector("#entryAmount");',
      '  amount.value = "12+8-3";',
      '  amount.dispatchEvent(new Event("input", { bubbles: true }));',
      '  document.querySelector("#entryForm").requestSubmit();',
      '  for (var entryTry = 0; entryTry < 120 && !document.querySelector("#recordList [data-id]"); entryTry++) await wait(50);',
      '  document.querySelector("#navPlans").click();',
      '  var planInput = document.querySelector("#planInput");',
      '  planInput.value = "Windows 桌面冒烟测试";',
      '  document.querySelector("#planForm").requestSubmit();',
      '  for (var planTry = 0; planTry < 120 && !document.querySelector("#pendingPlanList .plan-text"); planTry++) await wait(50);',
      '  var overlay = navigator.windowControlsOverlay;',
      '  var overlayRect = overlay && overlay.getTitlebarAreaRect ? overlay.getTitlebarAreaRect() : null;',
      '  window.TallyTheme.set("dark");',
      '  await wait(120);',
      '  var darkApplied = document.documentElement.classList.contains("is-dark");',
      '  var darkBackground = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();',
      '  window.TallyTheme.set("light");',
      '  await wait(120);',
      '  var lightApplied = !document.documentElement.classList.contains("is-dark");',
      '  var scrollBefore = window.scrollY;',
      '  window.scrollBy(0, 120);',
      '  var rootScrolls = window.scrollY > scrollBefore;',
      '  window.scrollTo(0, scrollBefore);',
      '  return {',
      '    title: document.title,',
      '    plansViewVisible: !document.querySelector("#plansView").hidden,',
      '    planText: document.querySelector("#pendingPlanList .plan-text").textContent,',
      '    desktopBridge: !!(window.tallyDesktop && window.tallyDesktop.isDesktop),',
      '    storeNote: document.querySelector("#storeNote").textContent,',
      '    dataNote: document.querySelector("#dataNote").textContent,',
      '    desktopClass: document.documentElement.classList.contains("is-desktop"),',
      '    windowControlsOverlayVisible: !!(overlay && overlay.visible),',
      '    titlebarRect: overlayRect ? {',
      '      x: overlayRect.x, y: overlayRect.y, width: overlayRect.width, height: overlayRect.height',
      '    } : null,',
      '    topbarActionsRight: document.querySelector(".topbar-actions").getBoundingClientRect().right,',
      '    windowRadius: getComputedStyle(document.documentElement).getPropertyValue("--window-radius").trim(),',
      '    rootScrollbarHidden: getComputedStyle(document.documentElement).scrollbarWidth === "none",',
      '    rootScrollable: document.documentElement.scrollHeight > document.documentElement.clientHeight,',
      '    rootScrolls: rootScrolls,',
      '    darkApplied: darkApplied,',
      '    darkBackground: darkBackground,',
      '    lightApplied: lightApplied,',
      '    updateButtonVisible: !document.querySelector("#btnUpdate").hidden,',
      '    updateModalOpens: (function () {',
      '      document.querySelector("#btnUpdate").click();',
      '      return !document.querySelector("#updateModal").hidden;',
      '    })()',
      '  };',
      '})()'
    ].join('\n'), true);
    var nativeDialogReady = await contents.executeJavaScript([
      '(function () {',
      '  var dialog = document.createElement("dialog");',
      '  var pop = document.createElement("div");',
      '  pop.setAttribute("popover", "manual");',
      '  document.body.appendChild(dialog);',
      '  document.body.appendChild(pop);',
      '  dialog.showModal();',
      '  var modalOpen = dialog.open;',
      '  dialog.close();',
      '  pop.showPopover();',
      '  var popoverOpen = pop.matches(":popover-open");',
      '  pop.hidePopover();',
      '  dialog.remove();',
      '  pop.remove();',
      '  return modalOpen && popoverOpen;',
      '})()'
    ].join('\n'), true);
    if (!nativeDialogReady) throw new Error('Electron 原生 dialog/popover 能力不可用');
    var customSelectReady = await contents.executeJavaScript([
      '(function () {',
      '  return !!(window.CSS && CSS.supports("appearance", "base-select") && CSS.supports("selector(::picker(select))"));',
      '})()'
    ].join('\n'), true);
    if (!customSelectReady) throw new Error('Electron 可定制原生 select 能力不可用');
    var dialogRestored = await contents.executeJavaScript([
      '(async function () {',
      '  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }',
      '  var first = document.querySelector("#modal");',
      '  first.showModal();',
      '  first.close();',
      '  await wait(20);',
      '  document.querySelector("#navLedger").click();',
      '  var row = document.querySelector("#recordList .row");',
      '  if (!row) return { ok: false, reason: "no-row" };',
      '  row.querySelector("[data-row-edit]").click();',
      '  await wait(40);',
      '  var dialog = document.querySelector("#modal");',
      '  var opened = dialog.open && !dialog.hidden && dialog.contains(document.activeElement);',
      '  var select = document.querySelector("#mCategory");',
      '  var selected = select.value;',
      '  dialog.close();',
      '  await wait(30);',
      '  return { ok: opened && selected === "food", dialogOpen: dialog.open, hidden: dialog.hidden, selected: selected };',
      '})()'
    ].join('\n'), true);
    if (!dialogRestored || !dialogRestored.ok) {
      throw new Error('原生 dialog 与可定制 select 冒烟失败：' + JSON.stringify(dialogRestored));
    }

    var firstBook = await waitForBookSnapshot(bookStore, function (snapshot) {
      return snapshot.exists && snapshot.book &&
        snapshot.book.entries.length === 1 && snapshot.book.plans.length === 1;
    }, 10000, '桌面首次保存');
    if (firstBook.book.entries[0].amount !== 17) throw new Error('金额算式结果不正确');
    if (!firstBook.book.checkins.length) throw new Error('记账后未写入签到');
    if (!firstPass.plansViewVisible) throw new Error('计划视图未显示');
    if (firstPass.planText !== 'Windows 桌面冒烟测试') throw new Error('计划未显示');
    if (!firstPass.desktopBridge) throw new Error('桌面安全桥未加载');
    // 顶栏状态小字常态必须为空，避免顶栏出现常驻文案；保存位置与备份提示改由数据卡承担
    if (firstPass.storeNote !== '') throw new Error('顶栏状态小字常态应为空');
    if (firstPass.dataNote.indexOf('账目') === -1 || firstPass.dataNote.indexOf('备份') === -1) {
      throw new Error('桌面数据说明缺少保存位置或备份提示');
    }
    if (!firstPass.desktopClass) throw new Error('桌面窗口样式类未加载');
    if (!firstPass.windowControlsOverlayVisible) throw new Error('窗口控件覆盖层未启用');
    if (!firstPass.titlebarRect || Math.abs(firstPass.titlebarRect.height - context.titlebarHeight) > 1) {
      throw new Error('窗口控件区高度与顶栏不一致');
    }
    if (firstPass.topbarActionsRight > firstPass.titlebarRect.x + firstPass.titlebarRect.width - 2) {
      throw new Error('顶栏按钮侵入了窗口控件区');
    }
    if (firstPass.windowRadius !== '16px') throw new Error('桌面窗口圆角变量未生效');
    if (!firstPass.rootScrollbarHidden) throw new Error('桌面根滚动条未隐藏');
    if (!firstPass.rootScrollable || !firstPass.rootScrolls) throw new Error('桌面页面无法滚动');
    if (!firstPass.darkApplied || firstPass.darkBackground !== '#0b0b12') throw new Error('深色主题未生效');
    if (!firstPass.lightApplied) throw new Error('浅色主题未恢复');
    var lastWindowTheme = desktopShell.getLastWindowTheme();
    if (!lastWindowTheme || lastWindowTheme.dark || lastWindowTheme.background !== '#f2f2f7') {
      throw new Error('窗口标题栏主题未同步');
    }
    if (!firstPass.updateButtonVisible) throw new Error('更新入口未显示');
    if (!firstPass.updateModalOpens) throw new Error('更新窗口无法打开');
    await contents.executeJavaScript('document.querySelector("[data-update-close]").click()');

    var normalBounds = window.getBounds();
    window.setOpacity(0);
    window.setPosition(40, 40);
    window.showInactive();
    window.setSize(360, 640);
    await new Promise(function (resolve) { setTimeout(resolve, 300); });
    var compactPass = await contents.executeJavaScript([
      '(async function () {',
      '  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }',
      '  var overlay = navigator.windowControlsOverlay;',
      '  var overlayRect = overlay.getTitlebarAreaRect();',
      '  document.querySelector("#btnShare").click();',
      '  for (var i = 0; i < 80 && !document.querySelector("#shareModalActions button"); i++) await wait(50);',
      '  var shareCard = document.querySelector("#shareModal .modal-card");',
      '  var shareRect = shareCard.getBoundingClientRect();',
      '  var shareFits = !document.querySelector("#shareModal").hidden &&',
      '    shareRect.left >= -1 && shareRect.right <= window.innerWidth + 1 &&',
      '    document.documentElement.scrollWidth <= window.innerWidth;',
      '  var shareClose = document.querySelector("#shareModal [data-share-close]");',
      '  if (shareClose) shareClose.click();',
      '  return {',
      '    titlebarRight: overlayRect.x + overlayRect.width,',
      '    actionsRight: document.querySelector(".topbar-actions").getBoundingClientRect().right,',
      '    noteHidden: getComputedStyle(document.querySelector(".topbar-note")).display === "none",',
      '    themeTextHidden: getComputedStyle(document.querySelector("#btnTheme .theme-btn-text")).display === "none",',
      '    tabbarVisible: getComputedStyle(document.querySelector("#tabbar")).display !== "none",',
      '    brandTextHidden: getComputedStyle(document.querySelector(".mobile-brand .brand-text")).display === "none",',
      '    noHorizontalOverflow: document.documentElement.scrollWidth <= window.innerWidth,',
      '    shareFits: shareFits',
      '  };',
      '})()'
    ].join('\n'), true);
    if (!compactPass.noteHidden || !compactPass.themeTextHidden) {
      throw new Error('窄窗口未收起顶栏文字');
    }
    if (!compactPass.tabbarVisible || !compactPass.brandTextHidden) {
      throw new Error('窄窗口底部导航或品牌区未正确显示');
    }
    if (compactPass.actionsRight > compactPass.titlebarRight - 2) {
      throw new Error('窄窗口顶栏按钮侵入了窗口控件区：' + JSON.stringify(compactPass));
    }
    if (!compactPass.noHorizontalOverflow) throw new Error('窄窗口出现横向溢出');
    if (!compactPass.shareFits) throw new Error('窄窗口手机共用弹窗超出可视区域');
    window.maximize();
    await new Promise(function (resolve) { setTimeout(resolve, 300); });
    var maximizedClass = await contents.executeJavaScript(
      'document.documentElement.classList.contains("is-window-maximized")');
    if (!maximizedClass) throw new Error('最大化状态未同步到页面');
    window.unmaximize();
    await new Promise(function (resolve) { setTimeout(resolve, 300); });
    var restoredClass = await contents.executeJavaScript(
      'document.documentElement.classList.contains("is-window-maximized")');
    if (restoredClass) throw new Error('窗口还原后圆角状态未恢复');
    window.setOpacity(1);
    window.hide();
    window.setBounds(normalBounds);
    await new Promise(function (resolve) { setTimeout(resolve, 150); });

    await contents.executeJavaScript('document.querySelector("#btnExport").click()');
    var exportDeadline = Date.now() + 4000;
    var exportedFiles = [];
    while (Date.now() < exportDeadline) {
      exportedFiles = fs.existsSync(context.smokeDownloadDir)
        ? fs.readdirSync(context.smokeDownloadDir).filter(function (file) { return /\.json$/.test(file); })
        : [];
      if (exportedFiles.length) break;
      await new Promise(function (resolve) { setTimeout(resolve, 100); });
    }
    if (!exportedFiles.length) throw new Error('桌面导出没有生成备份文件');
    var exported = JSON.parse(fs.readFileSync(path.join(context.smokeDownloadDir, exportedFiles[0]), 'utf8'));
    if (exported.version !== 5 || exported.entries.length !== 1 || exported.plans.length !== 1) {
      throw new Error('桌面导出的备份内容不完整');
    }

    var reloaded = waitForLoad(contents);
    contents.reload();
    await reloaded;

    var secondPass = await contents.executeJavaScript([
      '(async function () {',
      '  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }',
      '  for (var i = 0; i < 60 && !document.querySelector("#navPlans"); i++) await wait(50);',
      '  document.querySelector("#navPlans").click();',
      '  for (var j = 0; j < 120; j++) {',
      '    var text = document.querySelector("#pendingPlanList .plan-text");',
      '    if (text && text.textContent === "Windows 桌面冒烟测试") break;',
      '    await wait(50);',
      '  }',
      '  return {',
      '    planText: document.querySelector("#pendingPlanList .plan-text") ?',
      '      document.querySelector("#pendingPlanList .plan-text").textContent : ""',
      '  };',
      '})()'
    ].join('\n'), true);

    var secondBook = readBookSnapshot(bookStore);
    if (!secondBook.exists) throw new Error('重启页面后账本丢失');
    if (secondBook.book.entries.length !== 1) throw new Error('重启页面后记录未保留');
    if (secondBook.book.plans[0].text !== 'Windows 桌面冒烟测试') throw new Error('重启页面后计划未保留');
    if (secondPass.planText !== 'Windows 桌面冒烟测试') throw new Error('重启页面后计划未显示');

    var shareUi = await contents.executeJavaScript([
      '(async function () {',
      '  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }',
      '  var button = document.querySelector("#btnShare");',
      '  if (!button || button.hidden) throw new Error("手机共用入口未显示");',
      '  button.click();',
      '  for (var i = 0; i < 100 && document.querySelector("#shareModal").hidden; i++) await wait(50);',
      '  var enable = null;',
      '  for (var j = 0; j < 100; j++) {',
      '    enable = Array.prototype.slice.call(document.querySelectorAll("#shareModalActions button")).filter(function (item) {',
      '      return item.textContent === "开启手机共用";',
      '    })[0];',
      '    if (enable) break;',
      '    await wait(50);',
      '  }',
      '  if (enable) enable.click();',
      '  for (var k = 0; k < 160; k++) {',
      '    var result = await window.tallyDesktop.getShareState();',
      '    var body = document.querySelector("#shareModalBody");',
      '    var actions = Array.prototype.slice.call(document.querySelectorAll("#shareModalActions button"));',
      '    var refresh = actions.filter(function (item) { return item.textContent === "刷新地址"; })[0];',
      '    if (result && result.ok && result.state && result.state.running && result.state.pairingCode &&',
      '        body && body.textContent.indexOf("推荐地址") >= 0 && refresh) {',
      '      refresh.click();',
      '      for (var r = 0; r < 80; r++) {',
      '        await wait(50);',
      '        var current = Array.prototype.slice.call(document.querySelectorAll("#shareModalActions button")).filter(function (item) {',
      '          return item.textContent === "刷新地址";',
      '        })[0];',
      '        if (current && !current.disabled) break;',
      '      }',
      '      var finalState = await window.tallyDesktop.getShareState();',
      '      return {',
      '        state: finalState.state,',
      '        body: document.querySelector("#shareModalBody").textContent,',
      '        actions: Array.prototype.slice.call(document.querySelectorAll("#shareModalActions button")).map(function (item) {',
      '          return item.textContent;',
      '        })',
      '      };',
      '    }',
      '    await wait(50);',
      '  }',
      '  throw new Error("手机共用未能开启");',
      '})()'
    ].join('\n'), true);
    var shareState = shareUi.state;
    if (shareUi.body.indexOf('校园网限制一号一设备时') < 0) throw new Error('手机共用弹窗缺少热点说明');
    if (shareUi.actions.indexOf('刷新地址') < 0) throw new Error('手机共用弹窗缺少刷新地址入口');
    if (shareUi.actions.indexOf('正在刷新…') >= 0) throw new Error('刷新地址后按钮未恢复');
    if (shareUi.actions.indexOf('复制连接串') < 0) throw new Error('手机共用弹窗缺少复制连接串入口');
    if (shareState.recommendedUrl &&
        shareUi.body.indexOf(shareState.recommendedUrl + '#' + shareState.pairingCode) < 0) {
      throw new Error('手机共用弹窗的连接串与推荐地址或配对码不一致');
    }

    var pairResponse = await fetch('http://127.0.0.1:' + shareState.port + '/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tally-Book-Version': '5' },
      body: JSON.stringify({ code: shareState.pairingCode, deviceName: 'Electron 冒烟手机' })
    });
    if (pairResponse.status !== 200) throw new Error('手机配对失败：HTTP ' + pairResponse.status);
    var paired = await pairResponse.json();

    var phoneEntry = {
      id: 'smoke-phone-entry',
      amount: 42.5,
      type: 'expense',
      accountId: 'account-default',
      merchant: '',
      date: localToday(),
      time: '',
      category: 'food',
      note: '手机共用冒烟测试',
      source: 'manual',
      edited: false,
      createdAt: Date.now()
    };
    var phoneApply = await fetch('http://127.0.0.1:' + shareState.port + '/api/book/apply', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Tally-Book-Version': '5',
        Authorization: 'Bearer ' + paired.token
      },
      body: JSON.stringify({
        patch: {
          entries: { add: [{ value: phoneEntry }], update: [], remove: [] },
          plans: { add: [], update: [], remove: [] }
        }
      })
    });
    if (phoneApply.status !== 200) throw new Error('手机写入失败：HTTP ' + phoneApply.status);
    var phoneBook = await waitForBookSnapshot(bookStore, function (snapshot) {
      return snapshot.exists && snapshot.book && snapshot.book.entries.some(function (entry) {
        return entry.id === 'smoke-phone-entry';
      });
    }, 10000, '手机写入账本');
    if (phoneBook.revision <= secondBook.revision) throw new Error('手机写入未增加账本修订号');
    await contents.executeJavaScript(
      'document.querySelector("#navLedger").click(); true'
    );

    var phoneVisible = await contents.executeJavaScript([
      '(async function () {',
      '  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }',
      '  for (var i = 0; i < 120; i++) {',
      '    var list = document.querySelector("#recordList");',
      '    if (list && list.textContent.indexOf("手机共用冒烟测试") >= 0) return true;',
      '    await wait(50);',
      '  }',
      '  return false;',
      '})()'
    ].join('\n'), true);
    if (!phoneVisible) throw new Error('电脑页面未自动显示手机新增记录');

    console.log('[smoke-ok] ' + JSON.stringify({
      title: firstPass.title,
      entries: phoneBook.book.entries.length,
      checkins: phoneBook.book.checkins.length,
      plans: phoneBook.book.plans.length,
      exported: true,
      persistedAfterReload: true,
      sharedPhoneWrite: true
    }));
    app.exit(0);
  } catch (error) {
    console.error('[smoke-fail] ' + (error && error.stack ? error.stack : error));
    app.exit(1);
  }
}

async function runCloseUiTest(window, context) {
  var contents = window.webContents;
  var app = context.app;
  var desktopShell = context.desktopShell;
  var tray = desktopShell.getTray();

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  async function capture(name) {
    var target = process.env[name];
    if (!target) return;
    var image = await contents.capturePage();
    fs.writeFileSync(target, image.toPNG());
  }

  function resetCloseRequest() {
    desktopShell.setSmokeCloseRequested(false);
  }

  function closeRequested() {
    return desktopShell.getSmokeCloseRequested();
  }

  try {
    window.showInactive();
    await wait(120);
    if (!tray) throw new Error('系统托盘图标未创建');
    var initial = await contents.executeJavaScript([
      '(function () {',
      '  return {',
      '    settingsVisible: !!document.querySelector("#btnSettings") && !document.querySelector("#btnSettings").hidden,',
      '    dialogHidden: document.querySelector("#closeConfirmModal").hidden,',
      '    promptChecked: document.querySelector("#settingClosePrompt").checked,',
      '    soundEnabled: document.querySelector("#settingSoundEnabled").checked,',
      '    soundPreset: document.querySelector("#soundPresets [aria-checked=\\"true\\"]").getAttribute("data-sound-preset"),',
      '    soundVolume: document.querySelector("#settingSoundVolume").value',
      '  };',
      '})()'
    ].join('\n'), true);
    if (!initial.settingsVisible) throw new Error('左下角设置入口未显示');
    if (!initial.dialogHidden) throw new Error('关闭确认框初始应收起');
    if (!initial.promptChecked) throw new Error('关闭确认初始应开启：' + JSON.stringify(initial));
    if (!initial.soundEnabled || initial.soundPreset !== 'chime' || initial.soundVolume !== '60') {
      throw new Error('任务完成音效初始设置不正确');
    }
    var minimizedToTray = false;
    function onMinimizeHide() { minimizedToTray = true; }
    window.once('hide', onMinimizeHide);
    window.minimize();
    await wait(180);
    window.removeListener('hide', onMinimizeHide);
    if (!window.isMinimized()) throw new Error('标题栏最小化按钮未最小化窗口');
    if (minimizedToTray) throw new Error('最小化后窗口被隐藏，任务栏图标会消失');
    desktopShell.showMainWindow();
    await wait(180);
    if (window.isMinimized() || !window.isVisible()) throw new Error('最小化后无法恢复窗口');

    await contents.executeJavaScript('document.querySelector("#btnSettings").click()', true);
    await wait(160);
    var settingsPanel = await contents.executeJavaScript([
      '(function () {',
      '  var panel = document.querySelector("#settingsPop");',
      '  var rect = panel.getBoundingClientRect();',
      '  return {',
      '    hidden: panel.hidden,',
      '    width: rect.width,',
      '    height: rect.height,',
      '    left: rect.left,',
      '    right: rect.right,',
      '    top: rect.top,',
      '    bottom: rect.bottom,',
      '    viewport: window.innerHeight,',
      '    viewportWidth: window.innerWidth,',
      '    zIndex: getComputedStyle(panel).zIndex,',
      '    scrollable: panel.scrollHeight > panel.clientHeight,',
      '    startupDisabled: document.querySelector("#settingStartupEnabled").disabled,',
      '    startupHint: document.querySelector("#settingsStartupHint").textContent,',
      '    onTop: (function () {',
      '      var hit = document.elementFromPoint(rect.left + 16, rect.top + 16);',
      '      return !!hit && panel.contains(hit);',
      '    })()',
      '  };',
      '})()'
    ].join('\n'), true);
    if (await contents.executeJavaScript(
      '!document.querySelector("#settingsPop").matches(":popover-open")', true)) {
      throw new Error('设置弹层未进入原生 popover 顶层');
    }
    if (settingsPanel.hidden || settingsPanel.width <= 0 || settingsPanel.height <= 0) {
      throw new Error('左下角设置弹层未显示：' + JSON.stringify(settingsPanel));
    }
    if (settingsPanel.top < 0 || settingsPanel.bottom > settingsPanel.viewport + 1) {
      throw new Error('左下角设置弹层超出窗口：' + JSON.stringify(settingsPanel));
    }
    if (settingsPanel.left < 0 || settingsPanel.right > settingsPanel.viewportWidth + 1) {
      throw new Error('左下角设置弹层横向超出窗口：' + JSON.stringify(settingsPanel));
    }
    if (!settingsPanel.onTop) throw new Error('左下角设置弹层被其他界面遮挡');
    if (!settingsPanel.startupDisabled) throw new Error('开发版开机自启开关应禁用');
    if (settingsPanel.startupHint.indexOf('仅安装版') === -1) {
      throw new Error('开发版开机自启说明不正确：' + settingsPanel.startupHint);
    }
    await capture('TALLY_SETTINGS_SCREENSHOT');
    await contents.executeJavaScript([
      '(function () {',
      '  var box = document.querySelector("#settingClosePrompt");',
      '  box.checked = false;',
      '  box.dispatchEvent(new Event("change", { bubbles: true }));',
      '  var volume = document.querySelector("#settingSoundVolume");',
      '  volume.value = "0";',
      '  volume.dispatchEvent(new Event("input", { bubbles: true }));',
      '  document.querySelector("[data-sound-preset=\\"star\\"]").click();',
      '  volume.value = "30";',
      '  volume.dispatchEvent(new Event("input", { bubbles: true }));',
      '  var soundBox = document.querySelector("#settingSoundEnabled");',
      '  soundBox.checked = false;',
      '  soundBox.dispatchEvent(new Event("change", { bubbles: true }));',
      '  document.querySelector("#btnSettings").click();',
      '})()'
    ].join('\n'), true);
    var disabled = await contents.executeJavaScript([
      '(function () {',
      '  var raw = localStorage.getItem(' + JSON.stringify('xiaozhangben.v1_desktop_close') + ');',
      '  var closeKey = ' + JSON.stringify('xiaozhangben.v1_desktop_close') + ';',
      '  var soundRaw = localStorage.getItem(closeKey.replace(/_desktop_close$/, "_sound"));',
      '  return {',
      '    pref: raw ? JSON.parse(raw) : null,',
      '    hint: document.querySelector("#settingsCloseHint").textContent,',
      '    soundPref: soundRaw ? JSON.parse(soundRaw) : null,',
      '    soundHint: document.querySelector("#settingsSoundHint").textContent,',
      '    volumeText: document.querySelector("#settingsSoundVolumeText").textContent',
      '  };',
      '})()'
    ].join('\n'), true);
    if (!disabled.pref || disabled.pref.prompt !== false || disabled.pref.action !== 'exit') {
      throw new Error('设置关闭确认后偏好未保存');
    }
    if (!disabled.soundPref || disabled.soundPref.enabled !== false ||
        disabled.soundPref.preset !== 'star' || disabled.soundPref.volume !== 30) {
      throw new Error('任务完成音效偏好未保存');
    }
    if (disabled.soundHint.indexOf('已关闭') === -1 || disabled.volumeText !== '30%') {
      throw new Error('任务完成音效设置提示未同步');
    }

    var audioProbe = await contents.executeJavaScript([
      '(function () {',
      '  var Ctor = window.AudioContext || window.webkitAudioContext;',
      '  if (!Ctor || !Ctor.prototype || typeof Ctor.prototype.createOscillator !== "function") {',
      '    return Promise.resolve({ available: false, count: 0 });',
      '  }',
      '  var original = Ctor.prototype.createOscillator;',
      '  var count = 0;',
      '  Ctor.prototype.createOscillator = function () {',
      '    count++;',
      '    return original.apply(this, arguments);',
      '  };',
      '  var volume = document.querySelector("#settingSoundVolume");',
      '  volume.value = "1";',
      '  volume.dispatchEvent(new Event("input", { bubbles: true }));',
      '  document.querySelector("#btnPreviewSound").click();',
      '  return new Promise(function (resolve) {',
      '    setTimeout(function () {',
      '      Ctor.prototype.createOscillator = original;',
      '      volume.value = "30";',
      '      volume.dispatchEvent(new Event("input", { bubbles: true }));',
      '      resolve({ available: true, count: count });',
      '    }, 300);',
      '  });',
      '})()'
    ].join('\n'), true);
    if (!audioProbe.available || audioProbe.count <= 0) {
      throw new Error('真实音频上下文未创建提示音：' + JSON.stringify(audioProbe));
    }

    var planFeedback = await contents.executeJavaScript([
      '(async function () {',
      '  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }',
      '  document.querySelector("#navPlans").click();',
      '  var input = document.querySelector("#planInput");',
      '  input.value = "任务完成动效测试";',
      '  document.querySelector("#planForm").requestSubmit();',
      '  var row = null;',
      '  for (var i = 0; i < 120; i++) {',
      '    row = document.querySelector("#pendingPlanList [data-plan-id]");',
      '    if (row) break;',
      '    await wait(50);',
      '  }',
      '  var toggle = row && row.querySelector("[data-plan-toggle]");',
      '  if (!toggle) return { ok: false, reason: "计划未保存" };',
      '  toggle.click();',
      '  var done = null;',
      '  for (var j = 0; j < 80; j++) {',
      '    done = document.querySelector("#donePlanList .plan-item.just-completed");',
      '    if (done) break;',
      '    await wait(30);',
      '  }',
      '  return {',
      '    ok: true,',
      '    animated: !!done,',
      '    text: done ? done.querySelector(".plan-text").textContent : ""',
      '  };',
      '})()'
    ].join('\n'), true);
    if (!planFeedback.ok || !planFeedback.animated || planFeedback.text !== '任务完成动效测试') {
      throw new Error('完成任务后未显示勾选动效');
    }
    await wait(1800);
    var animationCleared = await contents.executeJavaScript(
      'document.querySelectorAll("#donePlanList .plan-item.just-completed").length === 0', true);
    if (!animationCleared) throw new Error('任务完成动效未自动清除');

    resetCloseRequest();
    window.close();
    await wait(180);
    if (!closeRequested()) throw new Error('关闭确认关闭后未直接执行退出');

    await contents.executeJavaScript([
      '(function () {',
      '  document.querySelector("#btnSettings").click();',
      '  var box = document.querySelector("#settingClosePrompt");',
      '  box.checked = true;',
      '  box.dispatchEvent(new Event("change", { bubbles: true }));',
      '  document.querySelector("#btnSettings").click();',
      '})()'
    ].join('\n'), true);
    resetCloseRequest();
    window.close();
    await wait(180);
    var prompted = await contents.executeJavaScript([
      '(function () {',
      '  var modal = document.querySelector("#closeConfirmModal");',
      '  var style = getComputedStyle(modal);',
      '  var rect = modal.getBoundingClientRect();',
      '  return {',
      '    visible: !modal.hidden,',
      '    display: style.display,',
      '    opacity: style.opacity,',
      '    zIndex: style.zIndex,',
      '    width: rect.width,',
      '    height: rect.height,',
      '    title: document.querySelector("#closeConfirmTitle").textContent,',
      '    minimizeText: document.querySelector("#btnCloseMinimize").textContent,',
      '    exitText: document.querySelector("#btnCloseExit").textContent,',
      '    settingsOpen: !document.querySelector("#settingsPop").hidden',
      '  };',
      '})()'
    ].join('\n'), true);
    if (!await contents.executeJavaScript(
      'document.querySelector("#closeConfirmModal").open', true)) {
      throw new Error('关闭确认框未使用原生 dialog 模态状态');
    }
    if (!prompted.visible || prompted.settingsOpen) throw new Error('点关闭后未显示主题确认框');
    if (prompted.display === 'none' || prompted.opacity === '0' || prompted.width <= 0 || prompted.height <= 0) {
      throw new Error('关闭确认框不可见：' + JSON.stringify(prompted));
    }
    if (prompted.minimizeText !== '最小化到托盘' || prompted.exitText !== '直接退出') {
      throw new Error('关闭确认按钮文案不正确');
    }
    await wait(120);
    await capture('TALLY_CLOSE_SCREENSHOT');

    await contents.executeJavaScript('document.querySelector("[data-close-confirm]").click()', true);
    await wait(80);
    var cancelled = await contents.executeJavaScript('document.querySelector("#closeConfirmModal").hidden', true);
    if (!cancelled) throw new Error('关闭确认取消后仍然显示');

    resetCloseRequest();
    window.close();
    await wait(180);
    await contents.executeJavaScript([
      '(function () {',
      '  document.querySelector("#closeRemember").checked = true;',
      '  document.querySelector("#btnCloseMinimize").click();',
      '})()'
    ].join('\n'), true);
    await wait(250);
    if (window.isVisible()) throw new Error('关闭确认选择最小化后窗口未隐藏到托盘');
    var savedMinimize = await contents.executeJavaScript([
      '(function () {',
      '  var raw = localStorage.getItem(' + JSON.stringify('xiaozhangben.v1_desktop_close') + ');',
      '  return { pref: raw ? JSON.parse(raw) : null, visible: !document.querySelector("#closeConfirmModal").hidden };',
      '})()'
    ].join('\n'), true);
    if (!savedMinimize.pref || savedMinimize.pref.prompt !== false ||
        savedMinimize.pref.action !== 'minimize' || savedMinimize.visible) {
      throw new Error('以后不再提示未记住最小化选择');
    }
    desktopShell.showMainWindow();
    await wait(180);
    if (!window.isVisible()) throw new Error('托盘恢复后窗口未显示');

    resetCloseRequest();
    window.close();
    await wait(220);
    if (window.isVisible()) throw new Error('已记住的最小化动作未自动执行');
    desktopShell.showMainWindow();
    await wait(180);

    await contents.executeJavaScript([
      '(function () {',
      '  document.querySelector("#btnSettings").click();',
      '  var box = document.querySelector("#settingClosePrompt");',
      '  box.checked = true;',
      '  box.dispatchEvent(new Event("change", { bubbles: true }));',
      '  document.querySelector("#btnSettings").click();',
      '})()'
    ].join('\n'), true);
    resetCloseRequest();
    window.close();
    await wait(180);
    if (closeRequested()) throw new Error('恢复确认后仍直接退出');

    await contents.executeJavaScript('document.querySelector("[data-close-confirm]").click()', true);
    await wait(80);
    window.setSize(360, 640);
    await wait(350);
    await contents.executeJavaScript('document.querySelector("#btnSettings").click()', true);
    await wait(180);
    await capture('TALLY_COMPACT_SETTINGS_SCREENSHOT');
    var compactSettings = await contents.executeJavaScript([
      '(function () {',
      '  var panel = document.querySelector("#settingsPop");',
      '  var rect = panel.getBoundingClientRect();',
      '  return {',
      '    hidden: panel.hidden,',
      '    width: rect.width,',
      '    height: rect.height,',
      '    left: rect.left,',
      '    right: rect.right,',
      '    top: rect.top,',
      '    bottom: rect.bottom,',
      '    viewportWidth: window.innerWidth,',
      '    viewportHeight: window.innerHeight,',
      '    overflowX: document.documentElement.scrollWidth > window.innerWidth,',
      '    scrollable: panel.scrollHeight > panel.clientHeight,',
      '    onTop: (function () {',
      '      var hit = document.elementFromPoint(rect.left + 16, rect.top + 16);',
      '      return !!hit && panel.contains(hit);',
      '    })()',
      '  };',
      '})()'
    ].join('\n'), true);
    if (compactSettings.hidden || compactSettings.left < 0 ||
        compactSettings.right > compactSettings.viewportWidth + 1 ||
        compactSettings.top < 0 || compactSettings.bottom > compactSettings.viewportHeight + 1 ||
        compactSettings.overflowX || !compactSettings.onTop) {
      throw new Error('360px 窗口下设置弹层溢出：' + JSON.stringify(compactSettings));
    }
    await contents.executeJavaScript('document.querySelector("#btnSettings").click()', true);
    await wait(240);

    resetCloseRequest();
    window.close();
    await wait(180);
    if (closeRequested()) throw new Error('窄窗口恢复确认后仍直接退出');

    await contents.executeJavaScript([
      '(function () {',
      '  document.querySelector("#closeRemember").checked = true;',
      '  document.querySelector("#btnCloseExit").click();',
      '})()'
    ].join('\n'), true);
    await wait(180);
    if (!closeRequested()) throw new Error('直接退出未触发关闭动作');

    // 托盘释放内存：隐藏 → 释放页面 → 再打开必须重建窗口并重新加载账本页面
    desktopShell.setReleaseMemory(true);
    desktopShell.minimizeWindowToTray({ draft: false, busy: false });
    await wait(150);
    desktopShell.releaseMemoryNow();
    if (!desktopShell.isMemoryReleased()) throw new Error('托盘后没有释放页面内存');
    if (desktopShell.getWindow()) throw new Error('释放后仍然持有窗口引用');
    desktopShell.showMainWindow();
    await wait(1600);
    var rebuilt = desktopShell.getWindow();
    if (!rebuilt || rebuilt.isDestroyed()) throw new Error('点托盘后没有重建窗口');
    var rebuiltTitle = await rebuilt.webContents.executeJavaScript('document.title', true);
    if (!rebuiltTitle || rebuiltTitle.indexOf('小账本') < 0) {
      throw new Error('重建窗口没有加载账本页面：' + rebuiltTitle);
    }

    console.log('[close-smoke-ok] 开机自启说明、设置、音效、完成动效、确认、取消、标题栏最小化保留任务栏、关闭后最小化到托盘、记住选择与恢复、托盘释放内存后重建窗口均通过');
    app.exit(0);
  } catch (error) {
    console.error('[close-smoke-fail] ' + (error && error.stack ? error.stack : error));
    app.exit(1);
  }
}

module.exports = {
  runSmokeTest: runSmokeTest,
  runCloseUiTest: runCloseUiTest
};
