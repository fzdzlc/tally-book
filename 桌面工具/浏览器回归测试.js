'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var http = require('http');

var STORE_KEY = 'xiaozhangben.v1';
var KEY_JSON = JSON.stringify(STORE_KEY);
var debugPort = Number(process.env.TALLY_DEBUG_PORT || 9223);
var pageUrl = 'file:///' + path.join(__dirname, '..', '桌面端', '页面', '小账本.html')
  .replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');

function getJson(url) {
  return new Promise(function (resolve, reject) {
    http.get(url, function (response) {
      var body = '';
      response.on('data', function (chunk) { body += chunk; });
      response.on('end', function () {
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    }).on('error', reject);
  });
}

function delay(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

async function main() {
  var pages = await getJson('http://127.0.0.1:' + debugPort + '/json/list');
  var page = pages.filter(function (item) { return item.type === 'page'; })[0];
  if (!page) throw new Error('未找到隔离 Edge 的测试页');

  var socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(function (resolve, reject) {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  var nextId = 0;
  var pending = new Map();
  socket.addEventListener('message', function (event) {
    var message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    var handlers = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) handlers.reject(new Error(message.error.message));
    else handlers.resolve(message.result);
  });
  function send(method, params) {
    return new Promise(function (resolve, reject) {
      var id = ++nextId;
      pending.set(id, { resolve: resolve, reject: reject });
      socket.send(JSON.stringify({ id: id, method: method, params: params || {} }));
    });
  }
  async function evaluate(expression) {
    var result = await send('Runtime.evaluate', {
      expression: expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception && result.exceptionDetails.exception.description ||
        result.exceptionDetails.text);
    }
    return result.result.value;
  }
  async function waitFor(expression, timeoutMs) {
    var end = Date.now() + (timeoutMs || 2500);
    while (Date.now() < end) {
      if (await evaluate(expression)) return true;
      await delay(80);
    }
    throw new Error('等待条件超时：' + expression);
  }
  async function navigate() {
    await send('Page.navigate', { url: pageUrl });
    for (var i = 0; i < 60; i++) {
      await delay(100);
      if (await evaluate('document.readyState === "complete" && ' +
        '!!document.querySelector("#entryForm") && !!document.querySelector("#catRow .cat-chip")')) {
        await delay(80);
        return;
      }
    }
    throw new Error('页面加载超时');
  }
  async function setViewport(width, height, mobile) {
    await send('Emulation.setDeviceMetricsOverride', {
      width: width,
      height: height,
      deviceScaleFactor: 1,
      mobile: mobile
    });
    await navigate();
  }
  async function seed(raw) {
    await evaluate('localStorage.clear(); localStorage.setItem(' + KEY_JSON + ', ' + JSON.stringify(raw) + ');');
    await navigate();
  }
  async function injectBackup(backup) {
    await evaluate('(function () {' +
      'var file = new File([' + JSON.stringify(JSON.stringify(backup)) + '], "测试备份.json", { type: "application/json" });' +
      'var transfer = new DataTransfer(); transfer.items.add(file);' +
      'var input = document.querySelector("#importInput"); input.files = transfer.files;' +
      'input.dispatchEvent(new Event("change", { bubbles: true }));' +
    '})()');
    await delay(250);
  }
  async function assertNoOverflow(label) {
    var size = await evaluate('({sw: document.documentElement.scrollWidth, iw: window.innerWidth})');
    assert.ok(size.sw <= size.iw, label + ' 出现横向溢出：' + size.sw + ' > ' + size.iw);
  }
  function assertNear(actual, expected, label) {
    assert.ok(Math.abs(actual - expected) <= 2, label + '：' + actual + ' ≠ ' + expected);
  }
  async function waitActionConfirm() {
    await waitFor('!document.querySelector("#actionConfirmModal").hidden');
  }
  async function answerActionConfirm(ok) {
    await evaluate('document.querySelector("' + (ok ? '#btnActionConfirmOk' : '#btnActionConfirmCancel') + '").click()');
    await delay(60);
  }
  async function pressEnter() {
    await send('Page.bringToFront');
    await send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown', key: 'Enter', code: 'Enter',
      windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13
    });
    await send('Input.dispatchKeyEvent', {
      type: 'char', key: 'Enter', code: 'Enter', text: '\r', unmodifiedText: '\r',
      windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'Enter', code: 'Enter',
      windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13
    });
    await delay(100);
  }
  async function pressSpace() {
    await send('Page.bringToFront');
    await send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown', key: ' ', code: 'Space',
      windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32
    });
    await send('Input.dispatchKeyEvent', {
      type: 'char', key: ' ', code: 'Space', text: ' ', unmodifiedText: ' ',
      windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: ' ', code: 'Space',
      windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32
    });
    await delay(100);
  }
  async function pressKey(key, code, virtualKeyCode) {
    await send('Page.bringToFront');
    await send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown', key: key, code: code,
      windowsVirtualKeyCode: virtualKeyCode, nativeVirtualKeyCode: virtualKeyCode
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: key, code: code,
      windowsVirtualKeyCode: virtualKeyCode, nativeVirtualKeyCode: virtualKeyCode
    });
    await delay(80);
  }
  async function clickShareAction(label) {
    await evaluate('(function () {' +
      'var button = Array.prototype.slice.call(document.querySelectorAll("#shareModalActions button")).filter(function (item) {' +
        'return item.textContent === ' + JSON.stringify(label) + ';' +
      '})[0];' +
      'if (!button) throw new Error("未找到共用按钮：' + label + '");' +
      'button.click();' +
    '})()');
  }

  try {
    await send('Page.enable');
    await send('Runtime.enable');
    await setViewport(1440, 900, false);

    var seedV3 = JSON.stringify({
      v: 3,
      entries: [{
        id: 'old', amount: 8, date: '2026-10-05', category: 'food', note: '旧记录', createdAt: 1
      }],
      checkins: ['2026-10-05']
    });
    await seed(seedV3);

    var migrated = await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + '))');
    assert.strictEqual(migrated.v, 5);
    assert.strictEqual(migrated.entries.length, 1);
    assert.strictEqual(migrated.entries[0].id, 'old');
    assert.strictEqual(migrated.entries[0].type, 'expense');
    assert.strictEqual(migrated.entries[0].accountId, 'account-default');
    assert.strictEqual(migrated.accounts.length, 1);
    assert.strictEqual(migrated.accounts[0].name, '默认账户');
    assert.deepStrictEqual(migrated.checkins, ['2026-10-05']);
    assert.deepStrictEqual(migrated.plans, []);
    assert.strictEqual(await evaluate('TallyCheckin.stats().total'), 1);
    assert.strictEqual(await evaluate('document.querySelector("#btnBackfill") === null'), true);
    assert.strictEqual(await evaluate('document.querySelector("#ckModal") === null'), true);

    var desktop = await evaluate('(function () {' +
      'var tabbar = document.querySelector("#tabbar");' +
      'var ledger = document.querySelector("#ledgerView");' +
      'var records = ledger.querySelector(".records");' +
      'var modules = ledger.querySelectorAll(".layout .card");' +
      'return {' +
        'tabPosition: getComputedStyle(tabbar).position,' +
        'tabVisible: getComputedStyle(tabbar).display !== "none",' +
        'tabFits: tabbar.getBoundingClientRect().right <= window.innerWidth && tabbar.getBoundingClientRect().left >= 0,' +
        'sidebarGone: document.querySelector("#sidebar") === null && document.querySelector("#btnMenu") === null,' +
        'ledgerVisible: !document.querySelector("#ledgerView").hidden,' +
        'plansHidden: document.querySelector("#plansView").hidden,' +
        'navCount: document.querySelector("#planNavCount").textContent,' +
        'recordsLast: ledger.lastElementChild === records,' +
        'recordsBelowModules: Array.prototype.every.call(modules, function (module) {' +
          'return records.getBoundingClientRect().top > module.getBoundingClientRect().bottom;' +
        '})' +
      '};' +
    '})()');
    assert.strictEqual(desktop.tabPosition, 'fixed');
    assert.strictEqual(desktop.tabVisible, true);
    assert.strictEqual(desktop.tabFits, true);
    assert.strictEqual(desktop.sidebarGone, true);
    assert.strictEqual(desktop.ledgerVisible, true);
    assert.strictEqual(desktop.plansHidden, true);
    assert.strictEqual(desktop.navCount, '0');
    assert.strictEqual(desktop.recordsLast, true);
    assert.strictEqual(desktop.recordsBelowModules, true);
    await assertNoOverflow('桌面账本');
    console.log('✓ 旧 v3 自动迁移到 v5，默认支出/账户、底部 Tab 栏与默认账本视图正确');

    // v5 收支与账户：收入/支出/结余、账户余额、表单类型与账户、引用账户删除保护
    var v5Now = new Date();
    var v5Month = v5Now.getFullYear() + '-' +
      String(v5Now.getMonth() + 1).padStart(2, '0');
    var v5Seed = {
      v: 5,
      entries: [
        {
          id: 'seed-expense', amount: 10, type: 'expense', accountId: 'cash',
          date: v5Month + '-15', time: '', category: 'food', note: '测试支出',
          source: 'manual', edited: false, createdAt: 1
        },
        {
          id: 'seed-income', amount: 100, type: 'income', accountId: 'bank',
          date: v5Month + '-16', time: '', category: 'other', note: '测试收入',
          source: 'manual', edited: false, createdAt: 2
        }
      ],
      checkins: [],
      plans: [],
      accounts: [
        { id: 'cash', name: '现金', initialBalance: 20, createdAt: 1 },
        { id: 'bank', name: '银行卡', initialBalance: 100, createdAt: 2 }
      ]
    };
    await seed(JSON.stringify(v5Seed));
    var v5Summary = await evaluate('(function () {' +
      'return {' +
        'heroIncome: document.querySelector("#heroIncome").textContent,' +
        'heroExpense: document.querySelector("#heroExpense").textContent,' +
        'heroBalance: document.querySelector("#heroBalance").textContent,' +
        'statsIncome: document.querySelector("#statsIncome").textContent,' +
        'statsExpense: document.querySelector("#statsExpense").textContent,' +
        'statsBalance: document.querySelector("#statsBalance").textContent,' +
        'accounts: document.querySelector("#accountList").textContent' +
      '};' +
    '})()');
    assert.strictEqual(v5Summary.heroIncome, '¥100.00');
    assert.strictEqual(v5Summary.heroExpense, '¥10.00');
    assert.strictEqual(v5Summary.heroBalance, '¥90.00');
    assert.strictEqual(v5Summary.statsIncome, '¥100.00');
    assert.strictEqual(v5Summary.statsExpense, '¥10.00');
    assert.strictEqual(v5Summary.statsBalance, '¥90.00');
    assert.ok(v5Summary.accounts.indexOf('现金') >= 0);
    assert.ok(v5Summary.accounts.indexOf('¥10.00') >= 0, '现金余额应为初始 20 − 支出 10');
    assert.ok(v5Summary.accounts.indexOf('银行卡') >= 0);
    assert.ok(v5Summary.accounts.indexOf('¥200.00') >= 0, '银行卡余额应为初始 100 + 收入 100');

    await evaluate('document.querySelector("#entryTypeSwitch [data-entry-type=income]").click()');
    assert.strictEqual(await evaluate(
      'document.querySelector("#entryTypeSwitch [data-entry-type=income]").getAttribute("aria-checked")'
    ), 'true');
    await evaluate('(function () {' +
      'var amount = document.querySelector("#entryAmount");' +
      'amount.value = "25"; amount.dispatchEvent(new Event("input", { bubbles: true }));' +
      'document.querySelector(".cat-pick[data-cat=food]").click();' +
      'var account = document.querySelector("#entryAccount");' +
      'account.value = "cash"; account.dispatchEvent(new Event("change", { bubbles: true }));' +
    '})()');
    await evaluate('document.querySelector("#btnSaveEntry").click()');
    await waitFor('(function () {' +
      'var book = JSON.parse(localStorage.getItem(' + KEY_JSON + '));' +
      'return book.entries.some(function (entry) {' +
        'return entry.amount === 25 && entry.type === "income" && entry.accountId === "cash";' +
      '});' +
    '}())');
    var savedV5 = await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + '))');
    assert.strictEqual(savedV5.entries.filter(function (entry) {
      return entry.amount === 25;
    })[0].type, 'income');
    assert.strictEqual(savedV5.entries.filter(function (entry) {
      return entry.amount === 25;
    })[0].accountId, 'cash');

    await evaluate('document.querySelector("#btnAddAccount").click()');
    await evaluate('(function () {' +
      'document.querySelector("#accountName").value = "零钱";' +
      'document.querySelector("#accountInitialBalance").value = "5.50";' +
      'document.querySelector("#accountSave").click();' +
    '})()');
    await waitFor('JSON.parse(localStorage.getItem(' + KEY_JSON + ')).accounts.some(function (account) {' +
      'return account.name === "零钱" && account.initialBalance === 5.5;' +
    '})');
    var addedAccountId = await evaluate('(function () {' +
      'var book = JSON.parse(localStorage.getItem(' + KEY_JSON + '));' +
      'return book.accounts.filter(function (account) { return account.name === "零钱"; })[0].id;' +
    '})()');
    await evaluate('(function () {' +
      'var item = Array.prototype.slice.call(document.querySelectorAll("[data-account-id]")).filter(function (node) {' +
        'return node.getAttribute("data-account-id") === ' + JSON.stringify(addedAccountId) + ';' +
      '})[0];' +
      'item.querySelector("[data-account-edit]").click();' +
    '})()');
    await evaluate('(function () {' +
      'document.querySelector("#accountName").value = "零钱账户";' +
      'document.querySelector("#accountInitialBalance").value = "6";' +
      'document.querySelector("#accountSave").click();' +
    '})()');
    await waitFor('JSON.parse(localStorage.getItem(' + KEY_JSON + ')).accounts.some(function (account) {' +
      'return account.name === "零钱账户" && account.initialBalance === 6;' +
    '})');
    assert.strictEqual(await evaluate(
      'document.querySelector("[data-account-id=cash] [data-account-delete]").disabled'
    ), true, '被引用账户的删除按钮必须禁用');
    assert.strictEqual(await evaluate(
      'JSON.parse(localStorage.getItem(' + KEY_JSON + ')).accounts.some(function (account) { return account.id === "cash"; })'
    ), true, '被引用账户不能产生孤儿数据');
    await seed(JSON.stringify({
      v: 5,
      entries: [{
        id: 'old', amount: 8, type: 'expense', accountId: 'account-default',
        date: '2026-10-05', time: '', category: 'food', note: '旧记录',
        source: 'manual', edited: false, createdAt: 1
      }],
      checkins: ['2026-10-05'],
      plans: [],
      accounts: [{ id: 'account-default', name: '默认账户', initialBalance: 0, createdAt: 1 }]
    }));
    console.log('✓ v5 收支结余、账户余额、收支表单与引用账户删除保护正确');

    await setViewport(981, 900, false);
    var narrowDesktop = await evaluate('(function () {' +
      'return {' +
        'tabPosition: getComputedStyle(document.querySelector("#tabbar")).position,' +
        'tabFits: document.querySelector("#tabbar").getBoundingClientRect().right <= window.innerWidth' +
      '};' +
    '})()');
    assert.strictEqual(narrowDesktop.tabPosition, 'fixed');
    assert.strictEqual(narrowDesktop.tabFits, true);
    await assertNoOverflow('981px 桌面账本');
    console.log('✓ 981px 桌面断点保持底部 Tab 栏且无横向溢出');

    // 大屏三档：2560 / 1920 / 1440，宽度、计划双栏与明细高度都要跟着放大
    await setViewport(2560, 1440, false);
    var wide2560 = await evaluate('(function () {' +
      'var layout = document.querySelector(".layout");' +
      'return {' +
        'wrap: Math.round(document.querySelector(".wrap").getBoundingClientRect().width),' +
        'entry: Math.round(document.querySelector(".entry-card").getBoundingClientRect().width),' +
        'stats: Math.round(document.querySelector(".stats").getBoundingClientRect().width),' +
        'checkin: Math.round(document.querySelector(".checkin").getBoundingClientRect().width),' +
        'data: Math.round(document.querySelector(".data-card").getBoundingClientRect().width),' +
        'layoutWidth: Math.round(layout.getBoundingClientRect().width),' +
        'recordsMax: parseFloat(getComputedStyle(document.querySelector(".records")).maxHeight),' +
        'layoutCols: getComputedStyle(layout).gridTemplateColumns.split(" ").length' +
      '};' +
    '})()');
    assertNear(wide2560.wrap, 1880, '2560 内容宽度');
    assertNear(wide2560.entry, 595, '2560 记一笔宽度');
    assertNear(wide2560.stats, 595, '2560 消费统计宽度');
    assertNear(wide2560.checkin, 595, '2560 每日签到宽度');
    assertNear(wide2560.data, wide2560.layoutWidth, '2560 数据卡横跨整行');
    assertNear(wide2560.recordsMax, 1120, '2560 明细最大高度');
    assert.strictEqual(wide2560.layoutCols, 12);
    await evaluate('document.querySelector("#navPlans").click()');
    var plans2560 = await evaluate('(function () {' +
      'var card = document.querySelector(".plans-card");' +
      'var groups = document.querySelector(".plan-groups");' +
      'return {' +
        'plans: Math.round(document.querySelector("#plansView").getBoundingClientRect().width),' +
        'cardDisplay: getComputedStyle(card).display,' +
        'groupsDisplay: getComputedStyle(groups).display,' +
        'groupCols: getComputedStyle(groups).gridTemplateColumns.split(" ").length,' +
        'listOverflow: getComputedStyle(document.querySelector(".plan-list")).overflowY,' +
        'overflowX: document.documentElement.scrollWidth > window.innerWidth' +
      '};' +
    '})()');
    assertNear(plans2560.plans, 1600, '2560 计划页宽度');
    assert.strictEqual(plans2560.cardDisplay, 'block');
    assert.strictEqual(plans2560.groupsDisplay, 'grid');
    assert.strictEqual(plans2560.groupCols, 2);
    assert.strictEqual(plans2560.listOverflow, 'auto');
    assert.strictEqual(plans2560.overflowX, false);

    await setViewport(1920, 1080, false);
    var wide1920 = await evaluate('(function () {' +
      'return {' +
        'wrap: Math.round(document.querySelector(".wrap").getBoundingClientRect().width),' +
        'entry: Math.round(document.querySelector(".entry-card").getBoundingClientRect().width),' +
        'stats: Math.round(document.querySelector(".stats").getBoundingClientRect().width),' +
        'checkin: Math.round(document.querySelector(".checkin").getBoundingClientRect().width)' +
      '};' +
    '})()');
    assertNear(wide1920.wrap, 1680, '1920 内容宽度');
    assertNear(wide1920.entry, 528, '1920 记一笔宽度');
    assertNear(wide1920.stats, 528, '1920 消费统计宽度');
    assertNear(wide1920.checkin, 528, '1920 每日签到宽度');
    await evaluate('document.querySelector("#navPlans").click()');
    var plans1920 = await evaluate('(function () {' +
      'return {' +
        'plans: Math.round(document.querySelector("#plansView").getBoundingClientRect().width),' +
        'groupCols: getComputedStyle(document.querySelector(".plan-groups")).gridTemplateColumns.split(" ").length' +
      '};' +
    '})()');
    assertNear(plans1920.plans, 1440, '1920 计划页宽度');
    assert.strictEqual(plans1920.groupCols, 2);

    await setViewport(1440, 900, false);
    var wide1440 = await evaluate('(function () {' +
      'return {' +
        'wrap: Math.round(document.querySelector(".wrap").getBoundingClientRect().width),' +
        'entry: Math.round(document.querySelector(".entry-card").getBoundingClientRect().width),' +
        'stats: Math.round(document.querySelector(".stats").getBoundingClientRect().width),' +
        'checkin: Math.round(document.querySelector(".checkin").getBoundingClientRect().width)' +
      '};' +
    '})()');
    assertNear(wide1440.wrap, 1320, '1440 内容宽度');
    assertNear(wide1440.entry, 409, '1440 记一笔宽度');
    assertNear(wide1440.stats, 409, '1440 消费统计宽度');
    assertNear(wide1440.checkin, 409, '1440 每日签到宽度');
    await evaluate('document.querySelector("#navPlans").click()');
    var plans1440 = await evaluate('(function () {' +
      'var card = document.querySelector(".plans-card");' +
      'return {' +
        'plans: Math.round(document.querySelector("#plansView").getBoundingClientRect().width),' +
        'cardDisplay: getComputedStyle(card).display,' +
        'groupsDisplay: getComputedStyle(document.querySelector(".plan-groups")).display,' +
        'groupCols: getComputedStyle(document.querySelector(".plan-groups")).gridTemplateColumns.split(" ").length' +
      '};' +
    '})()');
    assertNear(plans1440.plans, 1200, '1440 计划页宽度');
    assert.strictEqual(plans1440.cardDisplay, 'block');
    assert.strictEqual(plans1440.groupsDisplay, 'grid');
    assert.strictEqual(plans1440.groupCols, 2);

    await setViewport(1280, 860, false);
    await assertNoOverflow('1280 账本');
    await evaluate('document.querySelector("#navPlans").click()');
    var base1280 = await evaluate('(function () {' +
      'return {' +
        'wrap: Math.round(document.querySelector(".wrap").getBoundingClientRect().width),' +
        'plans: Math.round(document.querySelector("#plansView").getBoundingClientRect().width),' +
        'cardDisplay: getComputedStyle(document.querySelector(".plans-card")).display' +
      '};' +
    '})()');
    assertNear(base1280.wrap, 1200, '1280 内容宽度保持');
    assertNear(base1280.plans, 980, '1280 计划页宽度保持');
    assert.strictEqual(base1280.cardDisplay, 'block');
    await assertNoOverflow('1280 桌面');
    await setViewport(1440, 900, false);
    console.log('✓ 大屏三档自适应：上方功能卡三张等宽分配，数据横跨整行，计划页顶部添加与双栏清单正常');

    await evaluate('document.querySelector("#navPlans").click()');
    assert.strictEqual(await evaluate('document.querySelector("#ledgerView").hidden'), true);
    assert.strictEqual(await evaluate('document.querySelector("#plansView").hidden'), false);
    assert.strictEqual(await evaluate('document.querySelector("#navPlans").getAttribute("aria-current")'), 'page');
    assert.strictEqual(await evaluate('document.querySelector("#pendingPlanList .plan-empty").textContent.includes("写下一件想完成的事")'), true);

    var beforeEmpty = await evaluate('localStorage.getItem(' + KEY_JSON + ')');
    await evaluate('(function () {' +
      'var input = document.querySelector("#planInput"); input.value = "   ";' +
      'document.querySelector("#planForm").requestSubmit();' +
    '})()');
    assert.strictEqual(await evaluate('localStorage.getItem(' + KEY_JSON + ')'), beforeEmpty);
    assert.strictEqual(await evaluate('document.querySelector("#planFormTip").textContent.length > 0'), true);

    await evaluate('(function () {' +
      'var input = document.querySelector("#planInput"); input.value = "第一件事";' +
      'document.querySelector("#btnAddPlan").click();' +
    '})()');
    await evaluate('(function () {' +
      'var input = document.querySelector("#planInput"); input.value = "第二件事"; input.focus();' +
    '})()');
    await pressEnter();
    var planData = await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + '))');
    assert.deepStrictEqual(planData.plans.map(function (plan) { return plan.text; }), ['第二件事', '第一件事']);
    assert.strictEqual(await evaluate('document.querySelector("#planNavCount").textContent'), '2');

    var longPlan = Array(106).join('长');
    await evaluate('(function () {' +
      'var input = document.querySelector("#planInput"); input.value = ' + JSON.stringify(longPlan) + ';' +
      'document.querySelector("#btnAddPlan").click();' +
    '})()');
    planData = await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + '))');
    assert.strictEqual(planData.plans[0].text.length, 100);
    await assertNoOverflow('桌面计划');
    console.log('✓ 计划空内容拦截、按钮/回车添加、新项置顶与 100 字限长正确');

    var pendingTimeline = await evaluate('(function () {' +
      'var rows = Array.prototype.slice.call(document.querySelectorAll("#pendingPlanList .plan-item"));' +
      'var row = rows.filter(function (item) { return item.querySelector(".plan-text").textContent === "第二件事"; })[0];' +
      'var timeline = row.querySelector(".plan-timeline");' +
      'var created = row.querySelector(".plan-node.is-created");' +
      'var pending = row.querySelector(".plan-node.is-pending");' +
      'var del = row.querySelector(".plan-delete");' +
      'var hoverMedia = matchMedia("(hover: hover) and (pointer: fine)").matches;' +
      'var opacityBefore = getComputedStyle(del).opacity;' +
      'return {' +
        'hasTimeline: !!timeline,' +
        'createdLabel: created && created.querySelector(".plan-node-label").textContent,' +
        'createdTime: created && created.querySelector(".plan-node-time").textContent,' +
        'createdDatetime: created && created.querySelector(".plan-node-time").getAttribute("datetime"),' +
        'pendingLabel: pending && pending.querySelector(".plan-node-label").textContent,' +
        'hasCompleted: !!row.querySelector(".plan-node.is-completed"),' +
        'deleteRadius: getComputedStyle(del).borderRadius,' +
        'deleteWidth: Math.round(del.getBoundingClientRect().width),' +
        'hoverMedia: hoverMedia,' +
        'opacityBefore: opacityBefore' +
      '};' +
    '})()');
    assert.strictEqual(pendingTimeline.hasTimeline, true);
    assert.strictEqual(pendingTimeline.createdLabel, '创建');
    assert.ok(pendingTimeline.createdTime.length > 0);
    assert.ok(pendingTimeline.createdDatetime.indexOf('T') > 0);
    assert.strictEqual(pendingTimeline.pendingLabel, '待完成');
    assert.strictEqual(pendingTimeline.hasCompleted, false);
    assert.strictEqual(pendingTimeline.deleteRadius, '50%');
    assert.strictEqual(pendingTimeline.deleteWidth, 30);
    if (pendingTimeline.hoverMedia) assert.strictEqual(pendingTimeline.opacityBefore, '0');
    await evaluate('document.querySelector("#pendingPlanList .plan-item .plan-delete").focus()');
    await delay(300);
    var deleteFocus = await evaluate('(function () {' +
      'var del = document.querySelector("#pendingPlanList .plan-item .plan-delete");' +
      'return {' +
        'opacity: getComputedStyle(del).opacity,' +
        'focused: document.activeElement === del' +
      '};' +
    '})()');
    assert.strictEqual(deleteFocus.focused, true);
    assert.strictEqual(deleteFocus.opacity, '1');
    await evaluate('document.activeElement.blur()');

    var selectionGuard = await evaluate('(function () {' +
      'var rows = Array.prototype.slice.call(document.querySelectorAll("#pendingPlanList .plan-item"));' +
      'var row = rows.filter(function (item) { return item.querySelector(".plan-text").textContent === "第二件事"; })[0];' +
      'var text = row.querySelector(".plan-text");' +
      'var range = document.createRange();' +
      'range.selectNodeContents(text);' +
      'var selection = window.getSelection();' +
      'selection.removeAllRanges();' +
      'selection.addRange(range);' +
      'text.click();' +
      'var result = {' +
        'selected: selection.toString(),' +
        'mainVisible: !document.querySelector("#plansMainView").hidden,' +
        'progressHidden: document.querySelector("#planProgressView").hidden' +
      '};' +
      'selection.removeAllRanges();' +
      'return result;' +
    '})()');
    assert.ok(selectionGuard.selected.length > 0);
    assert.strictEqual(selectionGuard.mainVisible, true);
    assert.strictEqual(selectionGuard.progressHidden, true);
    console.log('✓ 计划卡片显示创建时间轴与待完成节点，拖选文字不会误进进度页，删除按钮桌面悬停/聚焦显形');

    var textClick = await evaluate('(function () {' +
      'var rows = Array.prototype.slice.call(document.querySelectorAll("#pendingPlanList .plan-item"));' +
      'var row = rows.filter(function (item) { return item.querySelector(".plan-text").textContent === "第二件事"; })[0];' +
      'var before = localStorage.getItem(' + KEY_JSON + ');' +
      'row.querySelector(".plan-text").click();' +
      'return {' +
        'same: localStorage.getItem(' + KEY_JSON + ') === before,' +
        'checked: row.querySelector("[data-plan-toggle]").checked,' +
        'mainHidden: document.querySelector("#plansMainView").hidden,' +
        'progressVisible: !document.querySelector("#planProgressView").hidden,' +
        'title: document.querySelector("#planProgressTitle").textContent,' +
        'status: document.querySelector("#planProgressStatus").textContent,' +
        'focus: document.activeElement.id,' +
        'empty: document.querySelector("#planProgressChain").textContent.indexOf("还没有进度记录") >= 0' +
      '};' +
    '})()');
    assert.strictEqual(textClick.same, true);
    assert.strictEqual(textClick.checked, false);
    assert.strictEqual(textClick.mainHidden, true);
    assert.strictEqual(textClick.progressVisible, true);
    assert.strictEqual(textClick.title, '第二件事');
    assert.strictEqual(textClick.status, '待完成');
    assert.strictEqual(textClick.focus, 'planProgressTitle');
    assert.strictEqual(textClick.empty, true);

    assert.strictEqual(await evaluate(
      'document.querySelector("#planProgressChain [data-progress-add]").click();' +
      '!document.querySelector("#planProgressForm").hidden && document.activeElement.id === "planProgressInput"'
    ), true);
    await evaluate('(function () {' +
      'document.querySelector("#planProgressInput").value = "完成第一步";' +
      'document.querySelector("#planProgressForm").requestSubmit();' +
    '})()');
    planData = await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + '))');
    var progressPlan = planData.plans.filter(function (plan) { return plan.text === '第二件事'; })[0];
    assert.strictEqual(progressPlan.done, false);
    assert.strictEqual(progressPlan.progress.length, 1);
    assert.strictEqual(progressPlan.progress[0].text, '完成第一步');
    assert.ok(progressPlan.progress[0].createdAt > 0);
    var progressUi = await evaluate('(function () {' +
      'function paths(svg) {' +
        'return svg ? Array.prototype.map.call(svg.querySelectorAll("path"), function (path) {' +
          'return path.getAttribute("d");' +
        '}) : [];' +
      '}' +
      'var back = document.querySelector("#btnPlanProgressBack");' +
      'var backStyle = getComputedStyle(back);' +
      'var progressDelete = document.querySelector("#planProgressChain .progress-delete");' +
      'var planDelete = document.querySelector("#pendingPlanList .plan-delete");' +
      'var progressDeleteStyle = getComputedStyle(progressDelete);' +
      'var planDeleteStyle = getComputedStyle(planDelete);' +
      'return {' +
        'items: document.querySelectorAll("#planProgressChain .progress-item").length,' +
        'text: document.querySelector("#planProgressChain .progress-text").textContent,' +
        'time: document.querySelector("#planProgressChain .progress-time").textContent,' +
        'summary: document.querySelector("#planProgressSummary").textContent,' +
        'step: document.querySelector("#planProgressChain .progress-step-label").textContent,' +
        'latest: document.querySelector("#planProgressChain .progress-latest-badge").textContent,' +
        'itemClass: document.querySelector("#planProgressChain .progress-item").className,' +
        'entering: document.querySelector("#planProgressChain .progress-item").classList.contains("is-entering"),' +
        'deleteOpacity: progressDeleteStyle.opacity,' +
        'deleteWidth: Math.round(progressDelete.getBoundingClientRect().width),' +
        'deleteHeight: Math.round(progressDelete.getBoundingClientRect().height),' +
        'deleteRadius: progressDeleteStyle.borderRadius,' +
        'deleteBorder: progressDeleteStyle.borderTopWidth,' +
        'progressTrashPaths: paths(progressDelete.querySelector("svg")),' +
        'planTrashPaths: paths(planDelete.querySelector("svg")),' +
        'planDeleteWidth: planDeleteStyle.width,' +
        'planDeleteHeight: planDeleteStyle.height,' +
        'planDeleteRadius: planDeleteStyle.borderRadius,' +
        'backText: back.textContent.trim(),' +
        'backType: back.getAttribute("type"),' +
        'backHeight: Math.round(back.getBoundingClientRect().height),' +
        'backBackground: backStyle.backgroundColor,' +
        'backBorder: backStyle.borderTopWidth,' +
        'backRadius: backStyle.borderTopLeftRadius,' +
        'backIconHidden: back.querySelector(".plan-progress-back-icon").getAttribute("aria-hidden"),' +
        'hoverMedia: matchMedia("(hover: hover) and (pointer: fine)").matches' +
      '};' +
    '})()');
    assert.strictEqual(progressUi.items, 1);
    assert.strictEqual(progressUi.text, '完成第一步');
    assert.ok(progressUi.time.length > 0);
    assert.ok(progressUi.summary.indexOf('1 条') >= 0);
    assert.ok(progressUi.summary.indexOf('首次记录') >= 0);
    assert.ok(progressUi.summary.indexOf('最近更新') >= 0);
    assert.strictEqual(progressUi.step, '第 1 步');
    assert.strictEqual(progressUi.latest, '最新进度');
    assert.ok(progressUi.itemClass.indexOf('is-latest') >= 0);
    assert.strictEqual(progressUi.entering, true);
    assert.strictEqual(progressUi.deleteWidth + 'px', progressUi.planDeleteWidth);
    assert.strictEqual(progressUi.deleteHeight + 'px', progressUi.planDeleteHeight);
    assert.strictEqual(progressUi.deleteRadius, progressUi.planDeleteRadius);
    assert.strictEqual(progressUi.deleteBorder, '0px');
    assert.deepStrictEqual(progressUi.progressTrashPaths, progressUi.planTrashPaths);
    assert.strictEqual(progressUi.backText, '返回计划');
    assert.strictEqual(progressUi.backType, 'button');
    assert.strictEqual(progressUi.backHeight, 40);
    assert.notStrictEqual(progressUi.backBackground, 'rgba(0, 0, 0, 0)');
    assert.notStrictEqual(progressUi.backBorder, '0px');
    assert.strictEqual(progressUi.backIconHidden, 'true');
    if (progressUi.hoverMedia) assert.strictEqual(progressUi.deleteOpacity, '0');
    await evaluate('document.querySelector("#btnPlanProgressBack").focus()');
    var progressBackFocus = await evaluate('(function () {' +
      'var back = document.querySelector("#btnPlanProgressBack");' +
      'var style = getComputedStyle(back);' +
      'return {' +
        'focused: document.activeElement === back,' +
        'outlineStyle: style.outlineStyle,' +
        'outlineWidth: style.outlineWidth' +
      '};' +
    '})()');
    assert.strictEqual(progressBackFocus.focused, true);
    assert.notStrictEqual(progressBackFocus.outlineStyle, 'none');
    assert.notStrictEqual(progressBackFocus.outlineWidth, '0px');
    await evaluate('document.querySelector("#planProgressChain .progress-delete").focus()');
    await delay(300);
    var progressDeleteFocus = await evaluate('(function () {' +
      'var del = document.querySelector("#planProgressChain .progress-delete");' +
      'var style = getComputedStyle(del);' +
      'var hoverBackground = "";' +
      'Array.prototype.forEach.call(document.styleSheets, function (sheet) {' +
        'try {' +
          'Array.prototype.forEach.call(sheet.cssRules, function (rule) {' +
            'if (rule.selectorText && rule.selectorText.indexOf(".progress-delete:hover") >= 0) {' +
              'hoverBackground = rule.style.getPropertyValue("background");' +
            '}' +
          '});' +
        '} catch (error) {}' +
      '});' +
      'return {' +
        'focused: document.activeElement === del,' +
        'opacity: style.opacity,' +
        'color: style.color,' +
        'background: style.backgroundColor,' +
        'hoverBackground: hoverBackground' +
      '};' +
    '})()');
    assert.strictEqual(progressDeleteFocus.focused, true);
    assert.strictEqual(progressDeleteFocus.opacity, '1');
    assert.notStrictEqual(progressDeleteFocus.background, 'rgba(0, 0, 0, 0)');
    assert.strictEqual(progressDeleteFocus.hoverBackground, 'var(--danger-soft)');
    await evaluate('document.activeElement.blur()');

    await evaluate('document.querySelector("#planProgressChain [data-progress-add]").click()');
    await evaluate('(function () {' +
      'document.querySelector("#planProgressInput").value = "完成第二步";' +
      'document.querySelector("#planProgressForm").requestSubmit();' +
    '})()');
    planData = await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + '))');
    progressPlan = planData.plans.filter(function (plan) { return plan.text === '第二件事'; })[0];
    assert.strictEqual(progressPlan.progress.map(function (entry) { return entry.text; }).join('|'),
      '完成第一步|完成第二步');
    var progressHierarchy = await evaluate('(function () {' +
      'var items = Array.prototype.slice.call(document.querySelectorAll("#planProgressChain .progress-item"));' +
      'return {' +
        'steps: items.map(function (item) { return item.querySelector(".progress-step-label").textContent; }),' +
        'classes: items.map(function (item) { return item.className; }),' +
        'latestCount: document.querySelectorAll("#planProgressChain .progress-latest-badge").length,' +
        'summary: document.querySelector("#planProgressSummary").textContent' +
      '};' +
    '})()');
    assert.deepStrictEqual(progressHierarchy.steps, ['第 1 步', '第 2 步']);
    assert.ok(progressHierarchy.classes[0].indexOf('is-past') >= 0);
    assert.ok(progressHierarchy.classes[1].indexOf('is-latest') >= 0);
    assert.strictEqual(progressHierarchy.latestCount, 1);
    assert.ok(progressHierarchy.summary.indexOf('共 2 条记录') >= 0);

    await evaluate('document.querySelector("#btnPlanProgressBack").click()');
    var progressBack = await evaluate('(function () {' +
      'var rows = Array.prototype.slice.call(document.querySelectorAll("#pendingPlanList .plan-item"));' +
      'var row = rows.filter(function (item) { return item.querySelector(".plan-text").textContent === "第二件事"; })[0];' +
      'return {' +
        'mainVisible: !document.querySelector("#plansMainView").hidden,' +
        'progressHidden: document.querySelector("#planProgressView").hidden,' +
        'hint: row.querySelector(".plan-progress-link").textContent' +
      '};' +
    '})()');
    assert.strictEqual(progressBack.mainVisible, true);
    assert.strictEqual(progressBack.progressHidden, true);
    assert.ok(progressBack.hint.indexOf('2 条进度') >= 0);
    assert.strictEqual(planData.plans.filter(function (plan) {
      return plan.text === '第二件事';
    })[0].done, false);

    await evaluate('(function () {' +
      'var rows = Array.prototype.slice.call(document.querySelectorAll("#pendingPlanList .plan-item"));' +
      'var row = rows.filter(function (item) { return item.querySelector(".plan-text").textContent === "第二件事"; })[0];' +
      'row.querySelector("[data-plan-toggle]").focus();' +
    '})()');
    await pressSpace();
    planData = await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + '))');
    var keyboardDone = planData.plans.filter(function (plan) { return plan.text === '第二件事'; })[0];
    assert.strictEqual(keyboardDone.done, true);
    assert.strictEqual(keyboardDone.progress.length, 2);
    await evaluate('(function () {' +
      'var rows = Array.prototype.slice.call(document.querySelectorAll("#donePlanList .plan-item.is-done"));' +
      'var row = rows.filter(function (item) { return item.querySelector(".plan-text").textContent === "第二件事"; })[0];' +
      'row.querySelector("[data-plan-toggle]").click();' +
    '})()');
    planData = await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + '))');
    var keyboardRestored = planData.plans.filter(function (plan) { return plan.text === '第二件事'; })[0];
    assert.strictEqual(keyboardRestored.done, false);
    assert.strictEqual(keyboardRestored.progress.length, 2);

    await evaluate('(function () {' +
      'var rows = Array.prototype.slice.call(document.querySelectorAll("#pendingPlanList .plan-item"));' +
      'var row = rows.filter(function (item) { return item.querySelector(".plan-text").textContent === "第二件事"; })[0];' +
      'row.querySelector("[data-plan-toggle]").click();' +
    '})()');
    planData = await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + '))');
    var doneEntry = planData.plans.filter(function (plan) { return plan.text === '第二件事'; })[0];
    assert.strictEqual(doneEntry.done, true);
    assert.ok(doneEntry.completedAt > 0);
    assert.strictEqual(await evaluate('document.querySelector("#donePlanList .plan-item.is-done .plan-text").textContent'), '第二件事');

    var doneTimeline = await evaluate('(function () {' +
      'var row = document.querySelector("#donePlanList .plan-item.is-done");' +
      'var created = row.querySelector(".plan-node.is-created .plan-node-time");' +
      'var completed = row.querySelector(".plan-node.is-completed .plan-node-time");' +
      'var line = row.querySelector(".plan-timeline-line");' +
      'return {' +
        'created: created && created.textContent,' +
        'completed: completed && completed.textContent,' +
        'completedDatetime: completed && completed.getAttribute("datetime"),' +
        'arrow: getComputedStyle(line, "::after").clipPath !== "none"' +
      '};' +
    '})()');
    assert.ok(doneTimeline.created.length > 0);
    assert.ok(doneTimeline.completed.length > 0);
    assert.ok(doneTimeline.completedDatetime.indexOf('T') > 0);
    assert.strictEqual(doneTimeline.arrow, true);

    var doneTextClick = await evaluate('(function () {' +
      'var row = document.querySelector("#donePlanList .plan-item.is-done");' +
      'var probe = document.createElement("span");' +
      'probe.style.color = "var(--brand)";' +
      'document.body.appendChild(probe);' +
      'var brandColor = getComputedStyle(probe).color;' +
      'probe.remove();' +
      'var before = localStorage.getItem(' + KEY_JSON + ');' +
      'row.querySelector(".plan-text").click();' +
      'var items = Array.prototype.slice.call(document.querySelectorAll("#planProgressChain .progress-item"));' +
      'var last = items[items.length - 1];' +
      'return {' +
        'same: localStorage.getItem(' + KEY_JSON + ') === before,' +
        'checked: row.querySelector("[data-plan-toggle]").checked,' +
        'progressVisible: !document.querySelector("#planProgressView").hidden,' +
        'title: document.querySelector("#planProgressTitle").textContent,' +
        'status: document.querySelector("#planProgressStatus").textContent,' +
        'items: document.querySelectorAll("#planProgressChain .progress-item").length,' +
        'lastClass: last.className,' +
        'doneNodeColor: getComputedStyle(last.querySelector(".progress-node")).backgroundColor,' +
        'brandColor: brandColor' +
      '};' +
    '})()');
    assert.strictEqual(doneTextClick.same, true);
    assert.strictEqual(doneTextClick.checked, true);
    assert.strictEqual(doneTextClick.progressVisible, true);
    assert.strictEqual(doneTextClick.title, '第二件事');
    assert.strictEqual(doneTextClick.status, '已完成');
    assert.strictEqual(doneTextClick.items, 2);
    assert.ok(doneTextClick.lastClass.indexOf('is-done') < 0);
    assert.strictEqual(doneTextClick.doneNodeColor, doneTextClick.brandColor);

    await evaluate('document.querySelector("#planProgressChain .progress-delete").click()');
    await waitActionConfirm();
    var progressConfirm = await evaluate('(function () {' +
      'return {' +
        'title: document.querySelector("#actionConfirmTitle").textContent,' +
        'message: document.querySelector("#actionConfirmMessage").textContent,' +
        'focus: document.activeElement.id,' +
        'danger: document.querySelector(".action-confirm-card").classList.contains("is-danger")' +
      '};' +
    '})()');
    assert.strictEqual(progressConfirm.title, '删除这条进度？');
    assert.ok(progressConfirm.message.indexOf('完成第一步') >= 0);
    assert.strictEqual(progressConfirm.focus, 'btnActionConfirmCancel');
    assert.strictEqual(progressConfirm.danger, true);
    await answerActionConfirm(false);
    assert.strictEqual(await evaluate('document.querySelectorAll("#planProgressChain .progress-item").length'), 2);
    await evaluate('document.querySelector("#planProgressChain .progress-delete").click()');
    await waitActionConfirm();
    await answerActionConfirm(true);
    planData = await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + '))');
    var progressAfterDelete = planData.plans.filter(function (plan) { return plan.text === '第二件事'; })[0];
    assert.strictEqual(progressAfterDelete.done, true);
    assert.strictEqual(progressAfterDelete.progress.length, 1);
    assert.strictEqual(progressAfterDelete.progress[0].text, '完成第二步');
    assert.strictEqual(await evaluate('document.querySelectorAll("#planProgressChain .progress-item").length'), 1);
    await evaluate('document.querySelector("#btnPlanProgressBack").click()');
    assert.strictEqual(await evaluate('document.querySelector("#plansMainView").hidden'), false);

    await evaluate('document.querySelector("#donePlanList .plan-item.is-done [data-plan-toggle]").click()');
    planData = await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + '))');
    var restored = planData.plans.filter(function (plan) { return plan.text === '第二件事'; })[0];
    assert.strictEqual(restored.done, false);
    assert.strictEqual(restored.completedAt, null);
    assert.strictEqual(restored.progress.length, 1);
    assert.strictEqual(await evaluate('document.querySelector("#pendingPlanList .plan-item .plan-text").textContent'), longPlan.slice(0, 100));

    var beforePlanDelete = await evaluate('localStorage.getItem(' + KEY_JSON + ')');
    await evaluate('document.querySelector("#pendingPlanList .plan-delete").click()');
    await waitActionConfirm();
    var planConfirm = await evaluate('(function () {' +
      'return {' +
        'title: document.querySelector("#actionConfirmTitle").textContent,' +
        'message: document.querySelector("#actionConfirmMessage").textContent,' +
        'focus: document.activeElement.id,' +
        'danger: document.querySelector(".action-confirm-card").classList.contains("is-danger")' +
      '};' +
    '})()');
    assert.strictEqual(planConfirm.title, '删除这项计划？');
    assert.ok(planConfirm.message.indexOf('不可恢复') >= 0);
    assert.strictEqual(planConfirm.focus, 'btnActionConfirmCancel');
    assert.strictEqual(planConfirm.danger, true);
    await answerActionConfirm(false);
    assert.strictEqual(await evaluate('localStorage.getItem(' + KEY_JSON + ')'), beforePlanDelete);
    assert.strictEqual(await evaluate('document.querySelectorAll("#pendingPlanList .plan-item").length'), 3);
    await evaluate('document.querySelector("#pendingPlanList .plan-delete").click()');
    await waitActionConfirm();
    await answerActionConfirm(true);
    assert.strictEqual(await evaluate('document.querySelectorAll("#pendingPlanList .plan-item").length'), 2);
    console.log('✓ 计划进度链支持追加/删除记录，仅勾选框切换完成，计划删除确认正确');

    await navigate();
    assert.strictEqual(await evaluate('document.querySelector("#ledgerView").hidden'), false);
    assert.strictEqual(await evaluate('document.querySelector("#plansView").hidden'), true);
    assert.strictEqual(await evaluate('document.querySelector("#planNavCount").textContent'), '2');
    await evaluate('document.querySelector("#navPlans").click()');
    assert.deepStrictEqual(
      await evaluate('Array.prototype.slice.call(document.querySelectorAll("#pendingPlanList .plan-text")).map(function (node) { return node.textContent; })'),
      ['第二件事', '第一件事']
    );
    var persistedProgress = await evaluate('(function () {' +
      'var book = JSON.parse(localStorage.getItem(' + KEY_JSON + '));' +
      'var plan = book.plans.filter(function (item) { return item.text === "第二件事"; })[0];' +
      'var row = document.querySelector("#pendingPlanList .plan-item");' +
      'return {' +
        'count: plan.progress.length,' +
        'text: plan.progress[0].text,' +
        'hint: row.querySelector(".plan-progress-link").textContent' +
      '};' +
    '})()');
    assert.strictEqual(persistedProgress.count, 1);
    assert.strictEqual(persistedProgress.text, '完成第二步');
    assert.ok(persistedProgress.hint.indexOf('1 条进度') >= 0);
    console.log('✓ 刷新后计划与进度仍在，页面回到默认账本且未持久化当前视图');

    await evaluate('(function () {' +
      'window.__exportText = "";' +
      'window.__origCreateObjectURL = URL.createObjectURL;' +
      'window.__origAnchorClick = HTMLAnchorElement.prototype.click;' +
      'URL.createObjectURL = function (blob) {' +
        'blob.text().then(function (text) { window.__exportText = text; });' +
        'return window.__origCreateObjectURL.call(URL, blob);' +
      '};' +
      'HTMLAnchorElement.prototype.click = function () {};' +
      'document.querySelector("#btnExport").click();' +
    '})()');
    await waitFor('typeof window.__exportText === "string" && window.__exportText.length > 0');
    var exported = JSON.parse(await evaluate('window.__exportText'));
    assert.strictEqual(exported.version, 5);
    assert.strictEqual(exported.entries.length, 1);
    assert.strictEqual(exported.entries[0].type, 'expense');
    assert.strictEqual(exported.entries[0].accountId, 'account-default');
    assert.strictEqual(exported.accounts.length, 1);
    assert.strictEqual(exported.plans.length, 2);
    assert.strictEqual(exported.plans.filter(function (plan) {
      return plan.text === '第二件事';
    })[0].progress.length, 1);
    await evaluate('URL.createObjectURL = window.__origCreateObjectURL;' +
      'HTMLAnchorElement.prototype.click = window.__origAnchorClick;');
    console.log('✓ 导出备份包含计划与进度记录');

    var existingPlan = exported.plans.filter(function (plan) {
      return plan.text === '第二件事';
    })[0];
    var planBackup = {
      v: 4,
      plans: [
        {
          id: existingPlan.id, text: '不应覆盖', done: false,
          createdAt: existingPlan.createdAt, completedAt: null
        },
        {
          id: 'plan-new', text: '<img src=x onerror="window.__pwned=1">', done: true,
          createdAt: Date.now(), completedAt: Date.now(),
          progress: [{ id: 'import-p1', text: '备份里的进度', createdAt: 3 }]
        },
        { id: 'bad-plan', text: '', done: false, createdAt: Date.now(), completedAt: null }
      ]
    };
    var beforePreview = await evaluate('localStorage.getItem(' + KEY_JSON + ')');
    await injectBackup(planBackup);
    assert.strictEqual(await evaluate('!document.querySelector("#importModal").hidden'), true);
    assert.strictEqual(await evaluate('localStorage.getItem(' + KEY_JSON + ')'), beforePreview);
    var previewText = await evaluate('document.querySelector("#importModalBody").textContent');
    assert.ok(previewText.indexOf('新增计划') >= 0);
    assert.ok(previewText.indexOf('重复计划') >= 0);
    assert.ok(previewText.indexOf('异常计划') >= 0);
    await evaluate('document.querySelector("[data-import-close]").click()');
    assert.strictEqual(await evaluate('localStorage.getItem(' + KEY_JSON + ')'), beforePreview);

    await injectBackup(planBackup);
    await evaluate('document.querySelector("#importRun").click()');
    var merged = await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + '))');
    assert.strictEqual(merged.entries.length, 1);
    assert.deepStrictEqual(merged.checkins, ['2026-10-05']);
    assert.strictEqual(merged.plans.length, 3);
    assert.strictEqual(merged.plans.filter(function (plan) { return plan.id === existingPlan.id; })[0].text, existingPlan.text);
    assert.strictEqual(merged.plans.filter(function (plan) {
      return plan.id === existingPlan.id;
    })[0].progress.length, 1);
    assert.strictEqual(merged.plans.filter(function (plan) { return plan.id === 'plan-new'; })[0].text,
      '<img src=x onerror="window.__pwned=1">');
    assert.strictEqual(merged.plans.filter(function (plan) {
      return plan.id === 'plan-new';
    })[0].progress.length, 1);
    assert.strictEqual(await evaluate('document.querySelector("#planForm").closest(".view").querySelector(".plan-list img") === null'), true);
    assert.strictEqual(await evaluate('window.__pwned === undefined'), true);
    console.log('✓ 仅含计划的备份可预览合并，重复不覆盖，恶意 HTML 不执行');

    var conflictBase = await evaluate('localStorage.getItem(' + KEY_JSON + ')');
    var conflictObject = JSON.parse(conflictBase);
    conflictObject.external = 'other-tab';
    var externalRaw = JSON.stringify(conflictObject);
    var beforeConflictCount = await evaluate('document.querySelector("#planNavCount").textContent');
    await evaluate('(function () {' +
      'window.__playSoundCalls = 0;' +
      'window.AudioContext = function () {' +
        'return { createOscillator: function () { return { connect: function () {}, start: function () { window.__playSoundCalls++; }, stop: function () {}, frequency: {}, type: "" }; },' +
          'createGain: function () { return { connect: function () {}, gain: { setValueAtTime: function () {}, exponentialRampToValueAtTime: function () {} } }; },' +
          'currentTime: 0, destination: {}, close: function () {} };' +
      '};' +
    '})()');
    await evaluate('localStorage.setItem(' + KEY_JSON + ', ' + JSON.stringify(externalRaw) + ');' +
      'document.querySelector("#planInput").value = "冲突计划";' +
      'document.querySelector("#btnAddPlan").click();');
    await delay(100);
    assert.strictEqual(await evaluate('localStorage.getItem(' + KEY_JSON + ')'), externalRaw);
    assert.strictEqual(await evaluate('document.querySelector("#planNavCount").textContent'), beforeConflictCount);
    assert.strictEqual(await evaluate('document.querySelector("#planInput").value'), '冲突计划');
    assert.strictEqual(await evaluate('Array.prototype.slice.call(document.querySelectorAll(".toast")).some(function (node) {' +
      'return node.textContent.indexOf("已添加计划") >= 0; })'), false);

    await evaluate('document.querySelector("#pendingPlanList [data-plan-toggle]").click()');
    await delay(100);
    assert.strictEqual(await evaluate('document.querySelector("#pendingPlanList [data-plan-toggle]").checked'), false);
    assert.strictEqual(await evaluate('document.querySelector("#planNavCount").textContent'), beforeConflictCount);
    assert.strictEqual(await evaluate('localStorage.getItem(' + KEY_JSON + ')'), externalRaw);
    assert.strictEqual(await evaluate('document.querySelectorAll(".fx-jelly,.fx-burst").length'), 0);
    assert.strictEqual(await evaluate('window.__playSoundCalls'), 0);
    console.log('✓ 保存冲突时新增与勾选回滚，不显示假成功');

    await navigate();
    await evaluate('document.querySelector("#navPlans").click()');
    await send('Emulation.setEmulatedMedia', {
      media: 'screen',
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    assert.strictEqual(await evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches'), false);
    await evaluate('(function () {' +
      'window.__origCreateObjectURL = window.__origCreateObjectURL || URL.createObjectURL;' +
      'window.__origAnchorClick = window.__origAnchorClick || HTMLAnchorElement.prototype.click;' +
      'window.__playSoundCalls = 0;' +
      'window.AudioContext = function () {' +
        'return { createOscillator: function () { return { connect: function () {}, start: function () { window.__playSoundCalls++; }, stop: function () {}, frequency: { setValueAtTime: function () {} }, type: "" }; },' +
          'createGain: function () { return { connect: function () {}, gain: { setValueAtTime: function () {}, exponentialRampToValueAtTime: function () {} } }; },' +
          'currentTime: 0, destination: {}, close: function () {}, state: "running" };' +
      '};' +
      'var target = document.querySelector("#pendingPlanList [data-plan-toggle]");' +
      'target.click();' +
    '})()');
    await delay(100);
    await waitFor('!!document.querySelector("#donePlanList .plan-item.fx-jelly")');
    var celebrateProbe = await evaluate('(function () {' +
      'var target = document.querySelector("#donePlanList [data-plan-toggle]");' +
      'return {' +
        'checked: target.checked,' +
        'jelly: !!document.querySelector("#donePlanList .plan-item.fx-jelly"),' +
        'burst: document.querySelector("#donePlanList .fx-burst"),' +
        'dots: document.querySelectorAll("#donePlanList .fx-burst i").length,' +
        'soundCalls: window.__playSoundCalls,' +
        'focus: document.activeElement === document.querySelector("#donePlanList [data-plan-toggle]")' +
      '};' +
    '})()');
    assert.strictEqual(celebrateProbe.checked, true);
    assert.strictEqual(celebrateProbe.jelly, true);
    assert.strictEqual(!!celebrateProbe.burst, true);
    assert.ok(celebrateProbe.dots >= 3 && celebrateProbe.dots <= 12);
    assert.ok(celebrateProbe.soundCalls >= 1);
    assert.strictEqual(celebrateProbe.focus, true);
    await delay(1100);
    assert.strictEqual(await evaluate('document.querySelectorAll("#donePlanList .fx-jelly, #donePlanList .fx-burst").length'), 0);
    console.log('✓ 计划完成仅在保存成功后庆祝一次，焦点和清理正确');

    var beforeTx = await evaluate('localStorage.getItem(' + KEY_JSON + ')');
    var beforeTxCount = await evaluate('document.querySelector("#planNavCount").textContent');
    var txBackup = {
      v: 4,
      entries: [{
        id: 'tx-entry', amount: 4, date: '2026-11-24',
        category: 'food', note: '事务测试', createdAt: Date.now()
      }],
      plans: [{
        id: 'tx-plan', text: '事务计划', done: false,
        createdAt: Date.now(), completedAt: null
      }]
    };
    await injectBackup(txBackup);
    assert.strictEqual(await evaluate('document.querySelector("#importRun").disabled'), false);
    await evaluate('window.__origSetItem = Storage.prototype.setItem;' +
      'Storage.prototype.setItem = function (key, value) {' +
        'if (key === ' + KEY_JSON + ') throw new DOMException("Quota exceeded", "QuotaExceededError");' +
        'return window.__origSetItem.call(this, key, value);' +
      '};');
    await evaluate('document.querySelector("#importRun").click()');
    await delay(120);
    assert.strictEqual(await evaluate('localStorage.getItem(' + KEY_JSON + ')'), beforeTx);
    assert.strictEqual(await evaluate('document.querySelector("#planNavCount").textContent'), beforeTxCount);
    assert.strictEqual(await evaluate('document.querySelector("#pendingPlanList").textContent.indexOf("事务计划")'), -1);
    assert.strictEqual(await evaluate('document.querySelector("#recordList").textContent.indexOf("事务测试")'), -1);
    await evaluate('Storage.prototype.setItem = window.__origSetItem;' +
      'document.querySelector("[data-import-close]").click();');
    console.log('✓ 导入保存失败时账目、签到和计划整组回滚');

    var beforeClear = await evaluate('localStorage.getItem(' + KEY_JSON + ')');
    await evaluate('document.querySelector("#btnClear").click()');
    await waitActionConfirm();
    var clearConfirm = await evaluate('(function () {' +
      'return {' +
        'same: localStorage.getItem(' + KEY_JSON + ') === ' + JSON.stringify(beforeClear) + ',' +
        'title: document.querySelector("#actionConfirmTitle").textContent,' +
        'message: document.querySelector("#actionConfirmMessage").textContent,' +
        'focus: document.activeElement.id,' +
        'danger: document.querySelector(".action-confirm-card").classList.contains("is-danger")' +
      '};' +
    '})()');
    assert.strictEqual(clearConfirm.same, true);
    assert.strictEqual(clearConfirm.title, '清空全部数据？');
    assert.ok(clearConfirm.message.indexOf('项计划') >= 0);
    assert.ok(clearConfirm.message.indexOf('不可恢复') >= 0);
    assert.strictEqual(clearConfirm.focus, 'btnActionConfirmCancel');
    assert.strictEqual(clearConfirm.danger, true);
    await answerActionConfirm(false);
    assert.strictEqual(await evaluate('localStorage.getItem(' + KEY_JSON + ')'), beforeClear);
    await evaluate('document.querySelector("#btnClear").click()');
    await waitActionConfirm();
    await answerActionConfirm(true);
    var cleared = await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + '))');
    assert.deepStrictEqual(cleared.entries, []);
    assert.deepStrictEqual(cleared.checkins, []);
    assert.deepStrictEqual(cleared.plans, []);
    assert.strictEqual(await evaluate('document.querySelector("#planNavCount").textContent'), '0');
    console.log('✓ 清空取消不修改数据，确认后账目、签到和计划一并清空');

    await seed(JSON.stringify({
      v: 4,
      entries: [{
        id: 'legacy-date', amount: 18, date: '2026/10/17',
        category: 'food', note: '原始备注', createdAt: 1
      }],
      checkins: [], plans: []
    }));
    await evaluate('document.querySelector(".chip[data-range=all]").click();' +
      'document.querySelector(".row[data-id=legacy-date]").click();');
    assert.strictEqual(await evaluate('document.querySelector("#mDate").value'), '2026-10-17');
    await evaluate('document.querySelector("#mNote").value = "修改后的备注";' +
      'document.querySelector("#mSave").click();');
    var legacySaved = await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + ')).entries[0]');
    assert.strictEqual(legacySaved.date, '2026-10-17');
    assert.strictEqual(legacySaved.note, '修改后的备注');
    console.log('✓ 历史格式日期在编辑弹窗正确回显并在保存时标准化');

    await evaluate('(function () {' +
      'var button = document.querySelector(".row[data-id=legacy-date] [data-row-del]");' +
      'button.focus(); button.click();' +
    '})()');
    await waitActionConfirm();
    var rowConfirm = await evaluate('(function () {' +
      'return {' +
        'title: document.querySelector("#actionConfirmTitle").textContent,' +
        'message: document.querySelector("#actionConfirmMessage").textContent,' +
        'focus: document.activeElement.id,' +
        'danger: document.querySelector(".action-confirm-card").classList.contains("is-danger"),' +
        'editHidden: document.querySelector("#modal").hidden' +
      '};' +
    '})()');
    assert.strictEqual(rowConfirm.title, '删除这条记录？');
    assert.ok(rowConfirm.message.indexOf('2026-10-17') >= 0);
    assert.ok(rowConfirm.message.indexOf('18.00') >= 0);
    assert.strictEqual(rowConfirm.focus, 'btnActionConfirmCancel');
    assert.strictEqual(rowConfirm.danger, true);
    assert.strictEqual(rowConfirm.editHidden, true);
    await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
    await delay(60);
    assert.strictEqual(await evaluate('document.querySelector("#actionConfirmModal").hidden'), true);
    assert.strictEqual(await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + ')).entries.length'), 1);
    assert.strictEqual(await evaluate('document.activeElement.hasAttribute("data-row-del")'), true);
    await evaluate('document.querySelector(".row[data-id=legacy-date] [data-row-del]").click()');
    await waitActionConfirm();
    await answerActionConfirm(false);
    assert.strictEqual(await evaluate('JSON.parse(localStorage.getItem(' + KEY_JSON + ')).entries.length'), 1);
    await evaluate('document.querySelector(".row[data-id=legacy-date] [data-row-del]").click()');
    await waitActionConfirm();
    await answerActionConfirm(true);
    await waitFor('JSON.parse(localStorage.getItem(' + KEY_JSON + ')).entries.length === 0');
    assert.strictEqual(await evaluate('document.querySelector("#modal").hidden'), true);
    var undoBtn = await evaluate('(function () {' +
      'var btn = document.querySelector("#toastWrap .toast-action");' +
      'if (!btn) return false;' +
      'btn.click();' +
      'return true;' +
    '})()');
    assert.strictEqual(undoBtn, true);
    await waitFor('JSON.parse(localStorage.getItem(' + KEY_JSON + ')).entries.length === 1');
    console.log('✓ 明细行尾删除走确认与撤销，不触发整行编辑');

    await injectBackup({
      v: 4,
      entries: ['constructor', '__proto__', 'toString'].map(function (category, index) {
        return {
          id: 'prototype-category-' + index, amount: 6, date: '2026-11-20',
          category: category, note: '分类测试', createdAt: index + 2
        };
      })
    });
    await evaluate('document.querySelector("#importRun").click();');
    var categoryResult = await evaluate('(function () {' +
      'var book = JSON.parse(localStorage.getItem(' + KEY_JSON + '));' +
      'return {' +
        'categories: book.entries.map(function (entry) { return entry.category; }).sort(),' +
        'hero: document.querySelector("#heroTopCat").textContent,' +
        'legend: document.querySelector("#legend").textContent,' +
        'donut: document.querySelector("#donut").innerHTML,' +
        'rows: document.querySelector("#recordList").textContent' +
      '};' +
    '})()');
    assert.deepStrictEqual(categoryResult.categories, ['food', 'other', 'other', 'other']);
    assert.ok(categoryResult.hero.indexOf('Object') < 0);
    assert.ok(categoryResult.legend.indexOf('NaN') < 0);
    assert.ok(categoryResult.donut.indexOf('NaN') < 0);
    assert.ok(categoryResult.rows.indexOf('分类测试') >= 0);
    console.log('✓ 导入原型键分类归入其他且概览、图例与环形图无异常');

    var mobileSeed = {
      v: 4,
      entries: [{
        id: 'mobile-old', amount: 8, date: '2026-10-05', category: 'food', note: '旧记录', createdAt: 1
      }],
      checkins: ['2026-10-05'],
      plans: [
        {
          id: 'mobile-long', text: Array(101).join('长'), done: false,
          createdAt: 10, completedAt: null,
          progress: [
            { id: 'mobile-p1', text: '手机进度一', createdAt: 11 },
            { id: 'mobile-p2', text: '手机进度二', createdAt: 12 }
          ]
        },
        {
          id: 'mobile-done', text: '已经完成', done: true,
          createdAt: 5, completedAt: 6
        }
      ]
    };
    await evaluate('localStorage.setItem(' + KEY_JSON + ', ' + JSON.stringify(JSON.stringify(mobileSeed)) + ');');
    await send('Emulation.setEmulatedMedia', {
      media: 'screen',
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    await setViewport(390, 844, true);

    assert.strictEqual(await evaluate('window.innerWidth'), 390);
    var mobileLayout = await evaluate('(function () {' +
      'var ledger = document.querySelector("#ledgerView");' +
      'var records = ledger.querySelector(".records");' +
      'var modules = ledger.querySelectorAll(".layout .card");' +
      'return {' +
        'tabVisible: getComputedStyle(document.querySelector("#tabbar")).display !== "none",' +
        'tabFits: document.querySelector("#tabbar").getBoundingClientRect().right <= window.innerWidth &&' +
          ' document.querySelector("#tabbar").getBoundingClientRect().left >= 0,' +
        'tabHeight: Math.round(document.querySelector("#navPlans").getBoundingClientRect().height),' +
        'dateInputWidth: Math.round(document.querySelector("#entryDate").getBoundingClientRect().width),' +
        'sidebarGone: document.querySelector("#sidebar") === null && document.querySelector("#drawerScrim") === null,' +
        'appMargin: parseFloat(getComputedStyle(document.querySelector(".app-main")).marginLeft),' +
        'navCount: document.querySelector("#planNavCount").textContent,' +
        'recordsLast: ledger.lastElementChild === records,' +
        'recordsBelowModules: Array.prototype.every.call(modules, function (module) {' +
          'return records.getBoundingClientRect().top > module.getBoundingClientRect().bottom;' +
        '})' +
      '};' +
    '})()');
    assert.strictEqual(mobileLayout.tabVisible, true);
    assert.strictEqual(mobileLayout.tabFits, true);
    assert.ok(mobileLayout.tabHeight >= 44);
    assert.ok(mobileLayout.dateInputWidth >= 140, '手机日期输入宽度应完整显示日期：' + mobileLayout.dateInputWidth);
    assert.strictEqual(mobileLayout.sidebarGone, true);
    assert.strictEqual(mobileLayout.appMargin, 0);
    assert.strictEqual(mobileLayout.navCount, '1');
    assert.strictEqual(mobileLayout.recordsLast, true);
    assert.strictEqual(mobileLayout.recordsBelowModules, true);
    await assertNoOverflow('手机账本');
    assert.strictEqual(await evaluate(
      'document.documentElement.classList.contains("fx-enabled") && ' +
      'document.querySelectorAll(".fx-ripple,.fx-burst,.fx-exit-layer").length === 0'
    ), true);

    await evaluate('(function () {' +
      'document.querySelector("#entryAmount").value = "12.50";' +
      'var search = document.querySelector("#searchInput"); search.value = "旧";' +
      'search.dispatchEvent(new Event("input", { bubbles: true }));' +
    '})()');
    await delay(250);
    await evaluate('document.querySelector(".cat-chip[data-cat=food]").click();' +
      'document.querySelector("#monthPrev").click();');
    var monthBefore = await evaluate('document.querySelector("#monthCurrent").textContent');

    await evaluate('document.querySelector(".chip[data-range=all]").click()');
    await delay(80);
    await evaluate('document.querySelector(".row[data-id=mobile-old] [data-row-edit]").click()');
    await delay(80);
    var sheetState = await evaluate('(function () {' +
      'var card = document.querySelector("#modal .modal-card");' +
      'var rect = card.getBoundingClientRect();' +
      'var del = document.querySelector(".row[data-id=mobile-old] [data-row-del]");' +
      'return {' +
        'open: !document.querySelector("#modal").hidden,' +
        'bottomGap: Math.round(window.innerHeight - rect.bottom),' +
        'fullWidth: Math.round(rect.width) === window.innerWidth,' +
        'topRadius: getComputedStyle(card).borderTopLeftRadius,' +
        'delWidth: del.offsetWidth,' +
        'delHeight: del.offsetHeight,' +
        'anim: getComputedStyle(card).animationName' +
      '};' +
    '})()');
    assert.strictEqual(sheetState.open, true);
    assert.ok(sheetState.bottomGap <= 1, '编辑弹窗应贴底成 sheet：' + sheetState.bottomGap);
    assert.strictEqual(sheetState.fullWidth, true);
    assert.strictEqual(sheetState.topRadius, '28px');
    assert.strictEqual(sheetState.delWidth, 44);
    assert.strictEqual(sheetState.delHeight, 44);
    assert.strictEqual(sheetState.anim, 'sheetIn');
    await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
    var mobileExit = await evaluate('(function () {' +
      'var layers = document.querySelectorAll("body > .fx-exit-layer");' +
      'var layer = layers[layers.length - 1];' +
      'var card = layer && layer.querySelector(".fx-exit-card");' +
      'var rect = card && card.getBoundingClientRect();' +
      'return {' +
        'count: layers.length,' +
        'visible: !!card && rect.height > 0 && rect.width > 0,' +
        'fullWidth: !!rect && Math.round(rect.width) === window.innerWidth,' +
        'bottomGap: !!rect && Math.round(window.innerHeight - rect.bottom),' +
        'radius: card && getComputedStyle(card).borderTopLeftRadius,' +
        'pointerEvents: layer && getComputedStyle(layer).pointerEvents,' +
        'focusable: layer ? layer.querySelectorAll("button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex=\\"-1\\"])").length : -1' +
      '};' +
    '})()');
    assert.strictEqual(await evaluate('document.querySelector("#modal").hidden'), true);
    assert.strictEqual(mobileExit.count, 1);
    assert.strictEqual(mobileExit.visible, true);
    assert.strictEqual(mobileExit.fullWidth, true);
    assert.ok(mobileExit.bottomGap <= 1, '手机退场层应贴底：' + mobileExit.bottomGap);
    assert.strictEqual(mobileExit.radius, '28px');
    assert.strictEqual(mobileExit.pointerEvents, 'none');
    assert.strictEqual(mobileExit.focusable, 0);
    await delay(380);
    assert.strictEqual(await evaluate('document.querySelectorAll("body > .fx-exit-layer").length'), 0);

    await evaluate('document.querySelector(".row[data-id=mobile-old] [data-row-del]").click()');
    await waitActionConfirm();
    var mobileConfirm = await evaluate('(function () {' +
      'var card = document.querySelector("#actionConfirmModal .modal-card");' +
      'var rect = card.getBoundingClientRect();' +
      'return {' +
        'topGap: Math.round(rect.top),' +
        'bottomGap: Math.round(window.innerHeight - rect.bottom),' +
        'width: Math.round(rect.width),' +
        'radius: getComputedStyle(card).borderTopLeftRadius,' +
        'focus: document.activeElement.id' +
      '};' +
    '})()');
    assert.ok(mobileConfirm.topGap > 8 && mobileConfirm.bottomGap > 8,
      '手机确认框应居中显示：' + JSON.stringify(mobileConfirm));
    assert.ok(mobileConfirm.width <= 340);
    assert.strictEqual(mobileConfirm.radius, '28px');
    assert.strictEqual(mobileConfirm.focus, 'btnActionConfirmCancel');
    await answerActionConfirm(false);

    await evaluate('document.querySelector("#navPlans").click()');
    await delay(80);
    assert.strictEqual(await evaluate('document.querySelector("#plansView").hidden'), false);
    assert.strictEqual(await evaluate('document.querySelector("#ledgerView").hidden'), true);
    assert.strictEqual(await evaluate('document.querySelector("#navPlans").getAttribute("aria-current")'), 'page');
    await assertNoOverflow('手机计划');
    var planTargets = await evaluate('(function () {' +
      'var del = document.querySelector("#pendingPlanList .plan-delete");' +
      'var item = document.querySelector("#pendingPlanList .plan-item");' +
      'var text = document.querySelector("#pendingPlanList .plan-text");' +
      'var rowDel = document.querySelector("#recordList .row-btn-del svg");' +
      'var planDel = item.querySelector(".plan-delete svg");' +
      'function pathList(svg) {' +
        'return svg ? Array.prototype.map.call(svg.querySelectorAll("path"), function (path) {' +
          'return path.getAttribute("d");' +
        '}) : [];' +
      '}' +
      'return {' +
        'deleteWidth: Math.round(del.getBoundingClientRect().width),' +
        'deleteHeight: Math.round(del.getBoundingClientRect().height),' +
        'deleteOpacity: getComputedStyle(del).opacity,' +
        'timelineVisible: !!item.querySelector(".plan-timeline"),' +
        'rowTrashPaths: pathList(rowDel),' +
        'planTrashPaths: pathList(planDel),' +
        'itemHeight: Math.round(item.getBoundingClientRect().height),' +
        'textWrapped: text.scrollWidth <= text.clientWidth + 1' +
      '};' +
    '})()');
    assert.strictEqual(planTargets.deleteWidth, 44);
    assert.strictEqual(planTargets.deleteHeight, 44);
    assert.strictEqual(planTargets.deleteOpacity, '1');
    assert.strictEqual(planTargets.timelineVisible, true);
    assert.ok(planTargets.rowTrashPaths.length > 0);
    assert.deepStrictEqual(planTargets.rowTrashPaths, planTargets.planTrashPaths);
    assert.ok(planTargets.itemHeight >= 56);
    assert.strictEqual(planTargets.textWrapped, true);

    await evaluate('document.querySelector("#pendingPlanList .plan-text").click()');
    await assertNoOverflow('手机计划进度');
    var mobileProgressLayout = await evaluate('(function () {' +
      'function paths(svg) {' +
        'return svg ? Array.prototype.map.call(svg.querySelectorAll("path"), function (path) {' +
          'return path.getAttribute("d");' +
        '}) : [];' +
      '}' +
      'var progressDelete = document.querySelector("#planProgressChain .progress-delete");' +
      'var planDelete = document.querySelector("#pendingPlanList .plan-delete");' +
      'var back = document.querySelector("#btnPlanProgressBack");' +
      'return {' +
        'visible: !document.querySelector("#planProgressView").hidden,' +
        'items: document.querySelectorAll("#planProgressChain .progress-item").length,' +
        'backHeight: Math.round(back.getBoundingClientRect().height),' +
        'backText: back.textContent.trim(),' +
        'addHeight: Math.round(document.querySelector("#planProgressChain [data-progress-add]").getBoundingClientRect().height),' +
        'deleteWidth: Math.round(progressDelete.getBoundingClientRect().width),' +
        'deleteHeight: Math.round(progressDelete.getBoundingClientRect().height),' +
        'deleteOpacity: getComputedStyle(progressDelete).opacity,' +
        'deleteRadius: getComputedStyle(progressDelete).borderRadius,' +
        'deleteBorder: getComputedStyle(progressDelete).borderTopWidth,' +
        'progressTrashPaths: paths(progressDelete.querySelector("svg")),' +
        'planTrashPaths: paths(planDelete.querySelector("svg")),' +
        'planDeleteRadius: getComputedStyle(planDelete).borderRadius,' +
        'formHidden: document.querySelector("#planProgressForm").hidden,' +
        'textWrapped: (function () {' +
          'var text = document.querySelector("#planProgressChain .progress-text");' +
          'var original = text.textContent;' +
          'text.textContent = new Array(60).join("很长的进度文字");' +
          'var wrapped = text.scrollWidth <= text.clientWidth + 1;' +
          'text.textContent = original;' +
          'return wrapped;' +
        '})()' +
      '};' +
    '})()');
    assert.strictEqual(mobileProgressLayout.visible, true);
    assert.strictEqual(mobileProgressLayout.items, 2);
    assert.ok(mobileProgressLayout.backHeight >= 44);
    assert.strictEqual(mobileProgressLayout.backText, '返回计划');
    assert.ok(mobileProgressLayout.addHeight >= 44);
    assert.strictEqual(mobileProgressLayout.deleteWidth, 44);
    assert.strictEqual(mobileProgressLayout.deleteHeight, 44);
    assert.strictEqual(mobileProgressLayout.deleteOpacity, '1');
    assert.strictEqual(mobileProgressLayout.deleteRadius, mobileProgressLayout.planDeleteRadius);
    assert.strictEqual(mobileProgressLayout.deleteBorder, '0px');
    assert.deepStrictEqual(mobileProgressLayout.progressTrashPaths, mobileProgressLayout.planTrashPaths);
    assert.strictEqual(mobileProgressLayout.formHidden, true);
    assert.strictEqual(mobileProgressLayout.textWrapped, true);
    await evaluate('document.querySelector("#planProgressChain [data-progress-add]").click()');
    await assertNoOverflow('手机添加进度');
    var mobileProgressForm = await evaluate('(function () {' +
      'var input = document.querySelector("#planProgressInput");' +
      'var button = document.querySelector("#btnAddPlanProgress");' +
      'return {' +
        'visible: !document.querySelector("#planProgressForm").hidden,' +
        'inputHeight: Math.round(input.getBoundingClientRect().height),' +
        'inputFont: getComputedStyle(input).fontSize,' +
        'buttonHeight: Math.round(button.getBoundingClientRect().height),' +
        'focused: document.activeElement.id' +
      '};' +
    '})()');
    assert.strictEqual(mobileProgressForm.visible, true);
    assert.strictEqual(mobileProgressForm.inputHeight, 44);
    assert.strictEqual(mobileProgressForm.inputFont, '16px');
    assert.strictEqual(mobileProgressForm.buttonHeight, 44);
    assert.strictEqual(mobileProgressForm.focused, 'planProgressInput');
    await evaluate('document.querySelector("#btnCancelPlanProgress").click();' +
      'document.querySelector("#btnPlanProgressBack").click();');
    assert.strictEqual(await evaluate('document.querySelector("#plansMainView").hidden'), false);
    await assertNoOverflow('手机计划返回');

    await evaluate('document.querySelector("#navLedger").click()');
    await delay(80);
    var preserved = await evaluate('(function () {' +
      'return {' +
        'visible: !document.querySelector("#ledgerView").hidden,' +
        'amount: document.querySelector("#entryAmount").value,' +
        'search: document.querySelector("#searchInput").value,' +
        'category: document.querySelector(".cat-chip[data-cat=food]").getAttribute("aria-pressed"),' +
        'month: document.querySelector("#monthCurrent").textContent' +
      '};' +
    '})()');
    assert.strictEqual(preserved.visible, true);
    assert.strictEqual(preserved.amount, '12.50');
    assert.strictEqual(preserved.search, '旧');
    assert.strictEqual(preserved.category, 'true');
    assert.strictEqual(preserved.month, monthBefore);
    await assertNoOverflow('手机账本切回');
    console.log('✓ 手机底部 Tab 切换、编辑 sheet 贴底与 44px 行尾按钮');
    console.log('✓ 手机进度页、长计划换行、44px 触控目标及表单状态保留');

    var shareToday = new Date();
    shareToday = shareToday.getFullYear() + '-' +
      String(shareToday.getMonth() + 1).padStart(2, '0') + '-' +
      String(shareToday.getDate()).padStart(2, '0');
    function remoteEntry(id, amount, note) {
      return {
        id: id,
        amount: amount,
        type: 'expense',
        accountId: 'account-default',
        merchant: '',
        date: shareToday,
        time: '',
        category: 'food',
        note: note,
        source: 'manual',
        edited: false,
        createdAt: 1
      };
    }
    var shareConfigKey = STORE_KEY + '_computer_share';
    var shareCacheKey = STORE_KEY + '_computer_cache';
    var oldRemoteUrl = 'http://192.168.43.10:47831';
    var newRemoteUrl = 'http://192.168.137.1:47831';
    var firstRemoteBook = {
      v: 5,
      entries: [remoteEntry('hotspot-old', 11, '热点旧记录')],
      checkins: [],
      plans: [],
      accounts: [{ id: 'account-default', name: '默认账户', initialBalance: 0, createdAt: 1 }]
    };
    var updatedRemoteBook = {
      v: 5,
      entries: [
        remoteEntry('hotspot-old', 11, '热点旧记录'),
        remoteEntry('hotspot-new', 22, '新地址记录')
      ],
      checkins: [],
      plans: [],
      accounts: [{ id: 'account-default', name: '默认账户', initialBalance: 0, createdAt: 1 }]
    };
    var remoteConfig = {
      url: oldRemoteUrl,
      token: 'hotspot-token',
      serverId: 'server-hotspot',
      serverName: '宿舍电脑'
    };
    await evaluate('localStorage.setItem(' + JSON.stringify(shareConfigKey) + ', ' +
      JSON.stringify(JSON.stringify(remoteConfig)) + ');' +
      'localStorage.setItem(' + JSON.stringify(shareCacheKey) + ', ' +
      JSON.stringify(JSON.stringify({ revision: 3, book: firstRemoteBook, savedAt: 1 })) + ');');
    var shareMockSource = [
      'window.__shareCalls = [];',
      'window.__shareMode = "ok";',
      'window.__shareWait = "ok";',
      'window.__shareServerId = "server-hotspot";',
      'window.__shareBook = ' + JSON.stringify(firstRemoteBook) + ';',
      'window.__shareRevision = 3;',
      // 版本门禁：每个响应都要显式声明 bookVersion，"missing" 表示旧电脑压根没有这个字段
      'window.__shareHelloVersion = 5;',
      'window.__sharePairVersion = 5;',
      'window.__shareBookVersion = 5;',
      'window.__shareApplyMode = "ok";',
      'window.__shareClearMode = "ok";',
      'window.Capacitor = {',
      '  isNativePlatform: function () { return true; },',
      '  Plugins: {',
      '    CapacitorHttp: {',
      '      request: function (options) {',
      '        window.__shareCalls.push({',
      '          url: options.url,',
      '          method: options.method,',
      '          headers: options.headers || {},',
      '          data: options.data',
      '        });',
      '        if (window.__shareMode === "network") return Promise.reject(new Error("offline"));',
      '        if (options.url.slice(-10) === "/api/hello") {',
      '          var helloPayload = {',
      '            app: "小账本",',
      '            serverId: window.__shareServerId,',
      '            serverName: "宿舍电脑",',
      '            version: "2.0.0"',
      '          };',
      '          if (window.__shareHelloVersion !== "missing") helloPayload.bookVersion = window.__shareHelloVersion;',
      '          return Promise.resolve({ status: 200, data: helloPayload });',
      '        }',
      '        if (window.__shareMode === "401") return Promise.resolve({',
      '          status: 401,',
      '          data: { error: "UNAUTHORIZED", message: "需要先在电脑端配对" }',
      '        });',
      '        if (options.url.indexOf("/api/book/wait") >= 0) {',
      '          if (window.__shareWait === "return404") return Promise.resolve({',
      '            status: 404,',
      '            data: { error: "NOT_FOUND", message: "没有这个接口" }',
      '          });',
      '          return Promise.resolve({ status: 204, data: {} });',
      '        }',
      '        if (options.url.slice(-9) === "/api/pair") {',
      '          var pairPayload = {',
      '            token: "pasted-token",',
      '            serverId: window.__shareServerId,',
      '            serverName: "宿舍电脑",',
      '            version: "2.0.0"',
      '          };',
      '          if (window.__sharePairVersion !== "missing") pairPayload.bookVersion = window.__sharePairVersion;',
      '          return Promise.resolve({ status: 200, data: pairPayload });',
      '        }',
      '        if (options.url.indexOf("/api/book/apply") >= 0) {',
      '          if (window.__shareApplyMode === "outdated") return Promise.resolve({',
      '            status: 409,',
      '            data: {',
      '              error: "CLIENT_OUTDATED",',
      '              bookVersion: 5,',
      '              readOnly: true,',
      '              message: "当前客户端不支持账本 v5，已拒绝写入；请更新手机端后再试"',
      '            }',
      '          });',
      '          if (window.__shareApplyMode === "account") return Promise.resolve({',
      '            status: 409,',
      '            data: { error: "ACCOUNT_IN_USE", message: "这个账户还有账目，请先改选其他账户" }',
      '          });',
      '          return Promise.resolve({',
      '            status: 200,',
      '            data: {',
      '              bookVersion: 5,',
      '              revision: window.__shareRevision,',
      '              book: window.__shareBook,',
      '              effects: {}',
      '            }',
      '          });',
      '        }',
      '        if (options.url.indexOf("/api/book/clear") >= 0) {',
      '          if (window.__shareClearMode === "outdated") return Promise.resolve({',
      '            status: 409,',
      '            data: {',
      '              error: "CLIENT_OUTDATED",',
      '              bookVersion: 5,',
      '              readOnly: true,',
      '              message: "当前客户端不支持账本 v5，已拒绝写入；请更新手机端后再试"',
      '            }',
      '          });',
      '          return Promise.resolve({',
      '            status: 200,',
      '            data: {',
      '              bookVersion: 5,',
      '              revision: window.__shareRevision + 1,',
      '              book: {',
      '                v: 5,',
      '                entries: [],',
      '                plans: [],',
      '                accounts: [{ id: "account-default", name: "默认账户", initialBalance: 0, createdAt: 1 }]',
      '              }',
      '            }',
      '          });',
      '        }',
      '        return Promise.resolve({',
      '          status: 200,',
      '          data: {',
      '            exists: true,',
      '            bookVersion: window.__shareBookVersion,',
      '            revision: window.__shareRevision,',
      '            updatedAt: 1,',
      '            book: window.__shareBook,',
      '            deletedEntries: [],',
      '            deletedPlans: []',
      '          }',
      '        });',
      '      }',
      '    }',
      '  }',
      '};'
    ].join('\n');
    var shareMockScript = await send('Page.addScriptToEvaluateOnNewDocument', {
      source: shareMockSource
    });
    await navigate();
    await waitFor('!document.querySelector("#btnShare").hidden && ' +
      'document.querySelector("#recordList").textContent.indexOf("热点旧记录") >= 0');
    await evaluate('document.querySelector("#btnShare").click()');
    await waitFor('!document.querySelector("#shareModal").hidden && ' +
      'Array.prototype.some.call(document.querySelectorAll("#shareModalActions button"), function (item) {' +
        'return item.textContent === "更改电脑地址";' +
      '})');
    await clickShareAction('更改电脑地址');
    await waitFor('document.querySelector("#shareAddress") && ' +
      'document.querySelector("#shareModalTitle").textContent === "电脑共用 · 更改地址"');
    assert.strictEqual(await evaluate('document.querySelector("#shareAddress").value'), oldRemoteUrl);
    await assertNoOverflow('手机更改电脑地址');

    await evaluate('window.__shareBook = ' + JSON.stringify(updatedRemoteBook) + ';' +
      'window.__shareRevision = 4; window.__shareMode = "ok"; window.__shareCalls = [];' +
      'document.querySelector("#shareAddress").value = ' + JSON.stringify(newRemoteUrl) + ';');
    await clickShareAction('更新地址');
    await waitFor('JSON.parse(localStorage.getItem(' + JSON.stringify(shareConfigKey) + ')).url === ' +
      JSON.stringify(newRemoteUrl));
    await waitFor('document.querySelector("#recordList").textContent.indexOf("新地址记录") >= 0');
    var updatedShare = await evaluate('(function () {' +
      'return {' +
        'config: JSON.parse(localStorage.getItem(' + JSON.stringify(shareConfigKey) + ')),' +
        'cache: JSON.parse(localStorage.getItem(' + JSON.stringify(shareCacheKey) + ')),' +
        'calls: window.__shareCalls,' +
        'modalHidden: document.querySelector("#shareModal").hidden' +
      '};' +
    '})()');
    assert.strictEqual(updatedShare.config.url, newRemoteUrl);
    assert.strictEqual(updatedShare.config.token, 'hotspot-token');
    assert.strictEqual(updatedShare.config.serverId, 'server-hotspot');
    assert.strictEqual(updatedShare.cache.revision, 4);
    assert.ok(updatedShare.cache.book.entries.some(function (entry) { return entry.id === 'hotspot-new'; }));
    assert.ok(updatedShare.calls.some(function (call) {
      return call.method === 'GET' &&
        call.url === newRemoteUrl + '/api/book?since=0' &&
        call.headers.Authorization === 'Bearer hotspot-token';
    }), '更改地址应使用原设备令牌读取新地址');
    var helloCall = updatedShare.calls.filter(function (call) {
      return call.url === newRemoteUrl + '/api/hello';
    })[0];
    assert.ok(helloCall, '更改地址前应确认电脑身份');
    assert.ok(!helloCall.headers.Authorization, '确认电脑身份时不能发送设备令牌');
    assert.strictEqual(updatedShare.calls.some(function (call) {
      return call.url.indexOf('/api/pair') >= 0 || call.url.indexOf('/api/book/apply') >= 0;
    }), false, '更改地址不能重新配对或触发旧账本合并');
    assert.strictEqual(updatedShare.modalHidden, true);

    await evaluate('document.querySelector("#btnShare").click()');
    await waitFor('!document.querySelector("#shareModal").hidden && ' +
      'Array.prototype.some.call(document.querySelectorAll("#shareModalActions button"), function (item) {' +
        'return item.textContent === "更改电脑地址";' +
      '})');
    await clickShareAction('更改电脑地址');
    await waitFor('!!document.querySelector("#shareAddress")');
    await evaluate('window.__shareServerId = "server-other"; window.__shareMode = "ok"; window.__shareCalls = [];' +
      'document.querySelector("#shareAddress").value = "http://192.168.43.30:47831";');
    await clickShareAction('更新地址');
    await waitFor('document.querySelector("#shareModalBody").textContent.indexOf("这不是原来连接的电脑") >= 0');
    var wrongShare = await evaluate('(function () {' +
      'var update = Array.prototype.slice.call(document.querySelectorAll("#shareModalActions button")).filter(function (item) {' +
        'return item.textContent === "更新地址";' +
      '})[0];' +
      'return {' +
        'config: JSON.parse(localStorage.getItem(' + JSON.stringify(shareConfigKey) + ')),' +
        'updateReady: !!(update && !update.disabled),' +
        'calls: window.__shareCalls' +
      '};' +
    '})()');
    assert.strictEqual(wrongShare.config.url, newRemoteUrl);
    assert.strictEqual(wrongShare.updateReady, true);
    assert.strictEqual(wrongShare.calls.every(function (call) {
      return call.url === 'http://192.168.43.30:47831/api/hello' && !call.headers.Authorization;
    }), true, '不是原电脑时只能请求 hello，不能发送令牌或账本请求');

    await evaluate('window.__shareServerId = "server-hotspot"; window.__shareMode = "401"; window.__shareCalls = [];' +
      'document.querySelector("#shareAddress").value = "http://192.168.43.20:47831";');
    await clickShareAction('更新地址');
    await waitFor('document.querySelector("#shareModalBody").textContent.indexOf("电脑已取消这台手机的配对") >= 0');
    var revokedShare = await evaluate('(function () {' +
      'var update = Array.prototype.slice.call(document.querySelectorAll("#shareModalActions button")).filter(function (item) {' +
        'return item.textContent === "更新地址";' +
      '})[0];' +
      'return {' +
        'config: JSON.parse(localStorage.getItem(' + JSON.stringify(shareConfigKey) + ')),' +
        'modalHidden: document.querySelector("#shareModal").hidden,' +
        'updateReady: !!(update && !update.disabled),' +
        'calls: window.__shareCalls' +
      '};' +
    '})()');
    assert.strictEqual(revokedShare.config.url, newRemoteUrl);
    assert.strictEqual(revokedShare.modalHidden, false);
    assert.strictEqual(revokedShare.updateReady, true);
    assert.ok(revokedShare.calls.some(function (call) {
      return call.url === 'http://192.168.43.20:47831/api/book?since=0' &&
        call.headers.Authorization === 'Bearer hotspot-token';
    }));

    await evaluate('window.__shareMode = "network"; window.__shareCalls = [];' +
      'document.querySelector("#shareAddress").value = "http://172.20.10.3:47831";');
    await clickShareAction('更新地址');
    await waitFor('document.querySelector("#shareModalBody").textContent.indexOf("连不上电脑") >= 0');
    var offlineShare = await evaluate('(function () {' +
      'var update = Array.prototype.slice.call(document.querySelectorAll("#shareModalActions button")).filter(function (item) {' +
        'return item.textContent === "更新地址";' +
      '})[0];' +
      'return {' +
        'config: JSON.parse(localStorage.getItem(' + JSON.stringify(shareConfigKey) + ')),' +
        'body: document.querySelector("#shareModalBody").textContent,' +
        'updateReady: !!(update && !update.disabled)' +
      '};' +
    '})()');
    assert.strictEqual(offlineShare.config.url, newRemoteUrl);
    assert.strictEqual(offlineShare.updateReady, true);
    assert.ok(offlineShare.body.indexOf('个人热点') >= 0);
    assert.ok(offlineShare.body.indexOf('Windows 防火墙') >= 0);
    console.log('✓ 手机更改电脑地址保留令牌且不触发首次合并，失败后原配置不变');

    // 稳定连接改用长轮询；电脑端还是旧版本时自动回落普通轮询
    await send('Page.bringToFront', {});
    await delay(120);
    await evaluate('window.__shareMode = "ok"; window.__shareWait = "ok"; window.__shareCalls = [];');
    await evaluate('(function () {' +
      'var cancel = Array.prototype.slice.call(document.querySelectorAll("#shareModalActions button")).filter(function (item) {' +
        'return item.textContent === "取消";' +
      '})[0];' +
      'if (cancel) cancel.click();' +
    '})()');
    await clickShareAction('刷新状态');
    var waitCallSeen = null;
    for (var waitTry = 0; waitTry < 80; waitTry++) {
      waitCallSeen = await evaluate('window.__shareCalls.filter(function (call) {' +
        'return call.url.indexOf("/api/book/wait") >= 0; })' +
        '.map(function (call) { return { url: call.url, auth: call.headers.Authorization || "" }; })[0] || null');
      if (waitCallSeen) break;
      await delay(80);
    }
    if (!waitCallSeen) {
      var waitDiagnostics = await evaluate('(function () {' +
        'return {' +
          'visibility: document.visibilityState,' +
          'note: document.querySelector("#storeNote").textContent,' +
          'actions: Array.prototype.map.call(document.querySelectorAll("#shareModalActions button"), function (item) { return item.textContent; }),' +
          'calls: window.__shareCalls.map(function (call) { return call.method + " " + call.url + " " + (call.headers.Authorization || "-"); })' +
        '};' +
      '})()');
      throw new Error('稳定连接未发起长轮询：' + JSON.stringify(waitDiagnostics));
    }
    assert.ok(waitCallSeen.url.indexOf('since=') >= 0, '长轮询必须携带 since');
    assert.strictEqual(waitCallSeen.auth, 'Bearer hotspot-token', '长轮询必须复用设备令牌');
    // 电脑端是老端点（没有 /api/book/wait）：不许静默回落继续用旧账本，必须停下来要求升级
    await evaluate('window.__shareWait = "return404"; window.__shareCalls = [];');
    await waitFor('document.querySelector("#storeNote").textContent.indexOf("版本不一致") >= 0', 8000);
    var oldEndpointState = await evaluate('(function () {' +
      'return {' +
        'note: document.querySelector("#storeNote").textContent,' +
        'saveDisabled: document.querySelector("#btnSaveEntry").disabled,' +
        'bookSinceCalls: window.__shareCalls.filter(function (call) {' +
          'return call.url.indexOf("/api/book?since=") >= 0;' +
        '}).length' +
      '};' +
    '})()');
    assert.ok(oldEndpointState.note.indexOf('升级另一端') >= 0, '旧端点必须提示先升级另一端');
    assert.strictEqual(oldEndpointState.saveDisabled, true, '旧端点必须锁定保存');
    assert.strictEqual(oldEndpointState.bookSinceCalls, 0, '旧端点不许回落成普通轮询继续用旧账本');
    console.log('✓ 手机稳定连接走 /api/book/wait，旧端点直接锁定并提示升级');

    // 连接串：整段粘贴即可配对，配对码自动带出
    await evaluate('localStorage.removeItem(' + JSON.stringify(shareConfigKey) + ');' +
      'localStorage.removeItem(' + JSON.stringify(shareCacheKey) + ');' +
      'window.__shareMode = "ok"; window.__shareWait = "ok";');
    await navigate();
    await waitFor('!document.querySelector("#btnShare").hidden');
    await evaluate('document.querySelector("#btnShare").click()');
    await waitFor('!!document.querySelector("#shareAddress")');
    await assertNoOverflow('手机连接串表单');
    await evaluate('document.querySelector("#shareAddress").value = "http://192.168.43.10:47831#123456";');
    await clickShareAction('连接电脑');
    await waitFor('(function () {' +
      'var raw = localStorage.getItem(' + JSON.stringify(shareConfigKey) + ');' +
      'if (raw && JSON.parse(raw).token === "pasted-token") return true;' +
      'return Array.prototype.some.call(document.querySelectorAll("#shareModalActions button"), function (item) {' +
        'return item.textContent === "暂不合并，直接连接";' +
      '});' +
    '})()', 6000);
    var mergePending = await evaluate('Array.prototype.some.call(document.querySelectorAll("#shareModalActions button"), function (item) {' +
      'return item.textContent === "暂不合并，直接连接";' +
    '})');
    if (mergePending) await clickShareAction('暂不合并，直接连接');
    await waitFor('(function () {' +
      'var raw = localStorage.getItem(' + JSON.stringify(shareConfigKey) + ');' +
      'return !!(raw && JSON.parse(raw).token === "pasted-token");' +
    '})()', 6000);
    var pastedShare = await evaluate('(function () {' +
      'return {' +
        'config: JSON.parse(localStorage.getItem(' + JSON.stringify(shareConfigKey) + ')),' +
        'calls: window.__shareCalls' +
      '};' +
    '})()');
    assert.strictEqual(pastedShare.config.url, oldRemoteUrl);
    assert.strictEqual(pastedShare.config.token, 'pasted-token');
    var pastedPair = pastedShare.calls.filter(function (call) {
      return call.url.slice(-9) === '/api/pair';
    })[0];
    assert.ok(pastedPair, '连接串配对必须调用 /api/pair');
    assert.strictEqual(pastedPair.data.code, '123456', '连接串里的配对码必须自动带出');
    assert.strictEqual(await evaluate('document.querySelector("#shareModal").hidden'), true);
    console.log('✓ 手机粘贴连接串即可配对，配对码自动识出');
    // ---- 版本门禁：旧电脑、缺 bookVersion、v4 账本、CLIENT_OUTDATED 都不能写盘 ----
    var pairAddress = oldRemoteUrl + '#123456';
    async function resetShareMock(extra) {
      await evaluate('localStorage.removeItem(' + JSON.stringify(shareConfigKey) + ');' +
        'localStorage.removeItem(' + JSON.stringify(shareCacheKey) + ');');
      await navigate();
      await waitFor('!document.querySelector("#btnShare").hidden');
      // 页面重载后 mock 脚本会把开关重置成默认值，覆盖只能在重载之后做
      await evaluate('window.__shareMode = "ok"; window.__shareWait = "ok";' +
        'window.__shareHelloVersion = 5; window.__sharePairVersion = 5;' +
        'window.__shareBookVersion = 5; window.__shareApplyMode = "ok";' +
        'window.__shareClearMode = "ok"; window.__shareServerId = "server-hotspot";' +
        'window.__shareBook = ' + JSON.stringify(firstRemoteBook) + ';' +
        'window.__shareRevision = 3; window.__shareCalls = [];' + (extra || ''));
    }

    async function connectShareComputer() {
      await evaluate('document.querySelector("#btnShare").click()');
      await waitFor('!!document.querySelector("#shareAddress")');
      await evaluate('document.querySelector("#shareAddress").value = ' + JSON.stringify(pairAddress) + ';');
      await clickShareAction('连接电脑');
      await waitFor('(function () {' +
        'if (localStorage.getItem(' + JSON.stringify(shareConfigKey) + ')) return true;' +
        'return Array.prototype.some.call(document.querySelectorAll("#shareModalActions button"), function (item) {' +
          'return item.textContent === "暂不合并，直接连接";' +
        '});' +
      '}())', 8000);
      var mergePending = await evaluate('Array.prototype.some.call(' +
        'document.querySelectorAll("#shareModalActions button"), function (item) {' +
        'return item.textContent === "暂不合并，直接连接"; })');
      if (mergePending) await clickShareAction('暂不合并，直接连接');
      await waitFor('document.querySelector("#shareModal").hidden', 8000);
    }

    await resetShareMock('window.__sharePairVersion = "missing";');
    await evaluate('document.querySelector("#btnShare").click()');
    await waitFor('!!document.querySelector("#shareAddress")');
    await evaluate('document.querySelector("#shareAddress").value = ' + JSON.stringify(pairAddress) + ';');
    await clickShareAction('连接电脑');
    await waitFor('document.querySelector("#shareModalBody").textContent.indexOf("请先升级另一端") >= 0', 8000);
    var missingVersion = await evaluate('(function () {' +
      'return {' +
        'config: localStorage.getItem(' + JSON.stringify(shareConfigKey) + '),' +
        'cache: localStorage.getItem(' + JSON.stringify(shareCacheKey) + '),' +
        'bookCalls: window.__shareCalls.filter(function (call) {' +
          'return call.url.indexOf("/api/book") >= 0;' +
        '}).length' +
      '};' +
    '})()');
    assert.strictEqual(missingVersion.config, null, '缺 bookVersion 的电脑不能被配对');
    assert.strictEqual(missingVersion.cache, null, '缺 bookVersion 的电脑不能写缓存');
    assert.strictEqual(missingVersion.bookCalls, 0, '配对被拦下后不能再拉账本');
    console.log('✓ 电脑端缺 bookVersion 时提示先升级另一端，不配对也不拉账本');

    await resetShareMock('window.__shareBook = { v: 4, entries: [{' +
      ' id: "v4-old", amount: 9, merchant: "", date: ' + JSON.stringify(shareToday) + ',' +
      ' time: "", category: "food", note: "v4旧记录", source: "manual", edited: false, createdAt: 1' +
      '}], plans: [] };');
    await evaluate('document.querySelector("#btnShare").click()');
    await waitFor('!!document.querySelector("#shareAddress")');
    await evaluate('document.querySelector("#shareAddress").value = ' + JSON.stringify(pairAddress) + ';');
    await clickShareAction('连接电脑');
    await waitFor('document.querySelector("#shareModalBody").textContent.indexOf("请先升级另一端") >= 0', 8000);
    var v4BookState = await evaluate('(function () {' +
      'return {' +
        'config: localStorage.getItem(' + JSON.stringify(shareConfigKey) + '),' +
        'cache: localStorage.getItem(' + JSON.stringify(shareCacheKey) + '),' +
        'list: document.querySelector("#recordList").textContent' +
      '};' +
    '})()');
    assert.strictEqual(v4BookState.config, null, '返回 v4 账本的电脑不能被连接');
    assert.strictEqual(v4BookState.cache, null, 'v4 账本不能写进缓存');
    assert.ok(v4BookState.list.indexOf('v4旧记录') < 0, 'v4 账本不能应用到页面');
    console.log('✓ 电脑返回 v4 账本时不应用、不写缓存');

    await resetShareMock();
    await connectShareComputer();
    // 手机端连配对和首次拉取都要带版本头
    var connectHeaders = await evaluate('(function () {' +
      'function hasVersion(call) { return call.headers && call.headers["X-Tally-Book-Version"] === "5"; }' +
      'var calls = window.__shareCalls;' +
      'return {' +
        'pair: calls.filter(function (call) { return call.url.slice(-9) === "/api/pair"; }).every(hasVersion),' +
        'read: calls.filter(function (call) {' +
          'return call.url.indexOf("/api/book?since=0") >= 0;' +
        '}).every(hasVersion)' +
      '};' +
    '})()');
    assert.strictEqual(connectHeaders.pair, true, '配对请求必须带版本头');
    assert.strictEqual(connectHeaders.read, true, '首次拉取账本必须带版本头');
    await evaluate('window.__shareApplyMode = "outdated"; window.__shareCalls = [];');
    await evaluate('(function () {' +
      'var amount = document.querySelector("#entryAmount");' +
      'amount.value = "88.88"; amount.dispatchEvent(new Event("input", { bubbles: true }));' +
      'document.querySelector(".cat-pick[data-cat=food]").click();' +
    '})()');
    await evaluate('document.querySelector("#btnSaveEntry").click()');
    await waitFor('document.querySelector("#storeNote").textContent.indexOf("版本不一致") >= 0', 8000);
    var outdatedSave = await evaluate('(function () {' +
      'return {' +
        'note: document.querySelector("#storeNote").textContent,' +
        'saveDisabled: document.querySelector("#btnSaveEntry").disabled,' +
        'list: document.querySelector("#recordList").textContent,' +
        'applyCalls: window.__shareCalls.filter(function (call) {' +
          'return call.url.indexOf("/api/book/apply") >= 0;' +
        '}).length,' +
        'applyVersionHeader: window.__shareCalls.filter(function (call) {' +
          'return call.url.indexOf("/api/book/apply") >= 0;' +
        '}).every(function (call) { return call.headers["X-Tally-Book-Version"] === "5"; })' +
      '};' +
    '})()');
    assert.ok(outdatedSave.note.indexOf('升级另一端') >= 0, 'CLIENT_OUTDATED 必须提示先升级另一端');
    assert.strictEqual(outdatedSave.saveDisabled, true, '遇到 CLIENT_OUTDATED 必须锁定保存');
    assert.ok(outdatedSave.list.indexOf('88.88') < 0, '被拒绝的保存不能留在页面上');
    assert.strictEqual(outdatedSave.applyCalls, 1, '锁定后不能再发第二次写入');
    assert.strictEqual(outdatedSave.applyVersionHeader, true, '写入请求必须带版本头');
    console.log('✓ 手机端遇到 CLIENT_OUTDATED 锁定保存并提示升级');

    await resetShareMock();
    await connectShareComputer();
    await evaluate('window.__shareClearMode = "outdated"; window.__shareCalls = [];' +
      'document.querySelector("#btnClear").click();');
    await waitActionConfirm();
    await answerActionConfirm(true);
    await waitFor('document.querySelector("#storeNote").textContent.indexOf("版本不一致") >= 0', 8000);
    var outdatedClear = await evaluate('(function () {' +
      'return {' +
        'note: document.querySelector("#storeNote").textContent,' +
        'toast: document.querySelector("#toastWrap").textContent,' +
        'clearVersionHeader: window.__shareCalls.filter(function (call) {' +
          'return call.url.indexOf("/api/book/clear") >= 0;' +
        '}).every(function (call) { return call.headers["X-Tally-Book-Version"] === "5"; })' +
      '};' +
    '})()');
    assert.ok(outdatedClear.note.indexOf('升级另一端') >= 0, '清空遇到 CLIENT_OUTDATED 必须提示升级');
    assert.ok(outdatedClear.toast.indexOf('清空失败') < 0, '不能把升级提示误报成清空失败');
    assert.ok(outdatedClear.toast.indexOf('请重试') < 0, '不能把升级提示误报成请重试');
    assert.strictEqual(outdatedClear.clearVersionHeader, true, '清空请求必须带版本头');
    console.log('✓ 清空遇到 409 CLIENT_OUTDATED 优先提示升级，不误报清空失败');

    // 还原成离线状态，保持后续用例的初始条件
    await evaluate('localStorage.removeItem(' + JSON.stringify(shareConfigKey) + ');' +
      'localStorage.removeItem(' + JSON.stringify(shareCacheKey) + ');' +
      'window.__shareApplyMode = "ok"; window.__shareClearMode = "ok";' +
      'window.__shareMode = "network"; window.__shareWait = "ok";');
    await navigate();

    await send('Page.removeScriptToEvaluateOnNewDocument', {
      identifier: shareMockScript.identifier
    });
    await send('Emulation.setEmulatedMedia', {
      media: 'screen',
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    await evaluate('localStorage.removeItem(' + JSON.stringify(shareConfigKey) + ');' +
      'localStorage.removeItem(' + JSON.stringify(shareCacheKey) + ');');

    var legacyTheme = JSON.stringify({ mode: 'custom', custom: { brand: '#ff0000' }, dark: true, vars: { '--bg': '#ff0000' } });
    await evaluate('localStorage.setItem(' + JSON.stringify('xiaozhangben.theme.v1') + ', ' +
      JSON.stringify(JSON.stringify(legacyTheme)) + ');');
    await setViewport(1440, 900, false);
    var themeState = await evaluate('(function () {' +
      'return {' +
        'mode: window.TallyTheme.get().mode,' +
        'dark: document.documentElement.classList.contains("is-dark"),' +
        'inlineBg: document.documentElement.style.getPropertyValue("--bg"),' +
        'modes: document.querySelectorAll("#themePop .theme-mode").length,' +
        'customGone: document.querySelector("#themeCustom") === null' +
      '};' +
    '})()');
    assert.strictEqual(themeState.mode, 'light');
    assert.strictEqual(themeState.dark, false);
    assert.strictEqual(themeState.inlineBg, '');
    assert.strictEqual(themeState.modes, 3);
    assert.strictEqual(themeState.customGone, true);
    await evaluate('window.TallyTheme.set("dark")');
    assert.strictEqual(await evaluate('document.documentElement.classList.contains("is-dark")'), true);
    assert.strictEqual(await evaluate('getComputedStyle(document.documentElement).getPropertyValue("--bg").trim()'), '#0b0b12');
    await evaluate('window.TallyTheme.set("light")');
    assert.strictEqual(await evaluate('document.documentElement.classList.contains("is-dark")'), false);
    console.log('✓ 旧自定义主题回落浅色，主题面板仅三档且深浅切换生效');

    var backgroundState = await evaluate('(function () {' +
      'return {' +
        'count: document.querySelectorAll("#themePop .theme-background").length,' +
        'current: document.documentElement.getAttribute("data-background"),' +
        'selected: document.querySelector("#themePop .theme-background[aria-checked=true]").getAttribute("data-background")' +
      '};' +
    '})()');
    assert.strictEqual(backgroundState.count, 5);
    assert.strictEqual(backgroundState.current, 'default');
    assert.strictEqual(backgroundState.selected, 'default');
    await evaluate('document.querySelector("#themePop [data-background=pixel-ocean]").click()');
    await delay(100);
    var pixelBackground = await evaluate('(function () {' +
      'var stored = JSON.parse(localStorage.getItem(' + JSON.stringify('xiaozhangben.theme.v1') + '));' +
      'return {' +
        'current: document.documentElement.getAttribute("data-background"),' +
        'hasImage: getComputedStyle(document.body).backgroundImage.indexOf("data:image/png;base64,") >= 0,' +
        'saved: stored.background,' +
        'selected: window.TallyTheme.get().background,' +
        'checked: document.querySelector("#themePop [data-background=pixel-ocean]").getAttribute("aria-checked")' +
      '};' +
    '})()');
    assert.strictEqual(pixelBackground.current, 'pixel-ocean');
    assert.strictEqual(pixelBackground.hasImage, true);
    assert.strictEqual(pixelBackground.saved, 'pixel-ocean');
    assert.strictEqual(pixelBackground.selected, 'pixel-ocean');
    assert.strictEqual(pixelBackground.checked, 'true');
    await evaluate('window.TallyTheme.set("dark"); document.querySelector("#themePop [data-background=pixel-city]").click()');
    await delay(100);
    var cityPreset = await evaluate('(function () {' +
      'return {' +
        'mode: window.TallyTheme.get().mode,' +
        'background: window.TallyTheme.get().background,' +
        'dark: document.documentElement.classList.contains("is-dark")' +
      '};' +
    '})()');
    assert.strictEqual(cityPreset.mode, 'dark');
    assert.strictEqual(cityPreset.background, 'pixel-city');
    assert.strictEqual(cityPreset.dark, true);
    var cardSurfaces = await evaluate('(function () {' +
      'return [".entry-card", ".stats", ".checkin"].map(function (selector) {' +
        'return getComputedStyle(document.querySelector(selector)).backgroundColor;' +
      '});' +
    '})()');
    assert.strictEqual(cardSurfaces[0], cardSurfaces[1], '记一笔与统计卡表面颜色应一致');
    assert.strictEqual(cardSurfaces[1], cardSurfaces[2], '统计卡与签到卡表面颜色应一致');
    await evaluate('window.TallyTheme.setBackground("default")');
    await evaluate('window.TallyTheme.set("light")');
    console.log('✓ 像素背景可切换并持久化，默认背景可恢复');

    await send('Emulation.setEmulatedMedia', {
      media: 'screen',
      features: [
        { name: 'prefers-reduced-motion', value: 'no-preference' },
        { name: 'prefers-reduced-transparency', value: 'no-preference' }
      ]
    });
    await setViewport(1440, 900, false);
    await evaluate('document.querySelector("#btnTheme").click()');
    await delay(40);
    assert.strictEqual(await evaluate('document.querySelector("#themePop").hidden'), false);
    var themeExit = await evaluate('(function () {' +
      'document.querySelector("#btnTheme").click();' +
      'var layers = document.querySelectorAll("body > .fx-exit-layer");' +
      'var layer = layers[layers.length - 1];' +
      'var card = layer && layer.querySelector(".fx-exit-theme");' +
      'var rect = card && card.getBoundingClientRect();' +
      'return {' +
        'count: layers.length,' +
        'visible: !!card && rect.width > 0 && rect.height > 0,' +
        'pointerEvents: layer && getComputedStyle(layer).pointerEvents' +
      '};' +
    '})()');
    assert.strictEqual(themeExit.count, 1);
    assert.strictEqual(themeExit.visible, true);
    assert.strictEqual(themeExit.pointerEvents, 'none');
    await evaluate('document.querySelector("#btnTheme").click()');
    await delay(30);
    assert.strictEqual(await evaluate('document.querySelectorAll("body > .fx-exit-layer").length'), 0);
    await evaluate('document.querySelector("#btnTheme").click()');
    await delay(30);

    var firstCountText = await evaluate('document.querySelector("#heroCount").textContent');
    await evaluate('document.querySelector("#catPicker .cat-pick").click()');
    await evaluate('(function () {' +
      'document.querySelector("#entryAmount").value = "2";' +
      'document.querySelector("#entryForm").requestSubmit();' +
    '})()');
    await waitFor('JSON.parse(localStorage.getItem(' + KEY_JSON + ')).entries.some(function (entry) { return entry.amount === 2; })');
    await evaluate('(function () {' +
      'document.querySelector("#entryAmount").value = "4";' +
      'document.querySelector("#entryForm").requestSubmit();' +
    '})()');
    await waitFor('JSON.parse(localStorage.getItem(' + KEY_JSON + ')).entries.some(function (entry) { return entry.amount === 4; })');
    var countAfterRapid = await evaluate('document.querySelector("#heroCount").textContent');
    assert.strictEqual(countAfterRapid, String(Number(firstCountText) + 2));
    assert.strictEqual(await evaluate('document.querySelector("#heroAmount").hasAttribute("data-fx-number")'), true);
    await delay(620);
    assert.strictEqual(await evaluate('document.querySelectorAll(".fx-number-roll").length'), 0);
    assert.strictEqual(await evaluate('document.querySelector("#heroAmount").hasAttribute("data-fx-number")'), false);
    assert.strictEqual(await evaluate('document.querySelector("#heroAmount").classList.contains("fx-number-source")'), false);

    await evaluate('document.querySelector("#btnClear").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }))');
    assert.strictEqual(await evaluate('document.querySelectorAll(".fx-ripple").length'), 0);

    var spotInitial = await evaluate('(function () {' +
      'var node = document.querySelector("#spotlight");' +
      'var style = getComputedStyle(node);' +
      'return {' +
        'exists: !!node,' +
        'aria: node.getAttribute("aria-hidden"),' +
        'position: style.position,' +
        'pointerEvents: style.pointerEvents,' +
        'on: node.classList.contains("is-on"),' +
        'opacity: style.opacity' +
      '};' +
    '})()');
    assert.strictEqual(spotInitial.exists, true);
    assert.strictEqual(spotInitial.aria, 'true');
    assert.strictEqual(spotInitial.position, 'fixed');
    assert.strictEqual(spotInitial.pointerEvents, 'none');
    assert.strictEqual(spotInitial.on, false);
    assert.strictEqual(spotInitial.opacity, '0');

    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: 600, y: 400, button: 'none', pointerType: 'mouse'
    });
    await delay(80);
    var spotMoved = await evaluate('(function () {' +
      'var node = document.querySelector("#spotlight");' +
      'var rect = node.getBoundingClientRect();' +
      'return {' +
        'on: node.classList.contains("is-on"),' +
        'cx: Math.round(rect.left + rect.width / 2),' +
        'cy: Math.round(rect.top + rect.height / 2)' +
      '};' +
    '})()');
    assert.strictEqual(spotMoved.on, true);
    assert.ok(Math.abs(spotMoved.cx - 600) <= 1, '光斑中心 x 应跟随鼠标：' + spotMoved.cx);
    assert.ok(Math.abs(spotMoved.cy - 400) <= 1, '光斑中心 y 应跟随鼠标：' + spotMoved.cy);

    await evaluate('window.dispatchEvent(new Event("blur"))');
    await delay(30);
    assert.strictEqual(await evaluate('document.querySelector("#spotlight").classList.contains("is-on")'), false);

    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: 720, y: 430, button: 'none', pointerType: 'mouse'
    });
    await delay(40);
    assert.strictEqual(await evaluate('document.querySelector("#spotlight").classList.contains("is-on")'), true);

    await send('Emulation.setEmulatedMedia', {
      media: 'screen',
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    await navigate();
    var spotReduced = await evaluate('(function () {' +
      'var node = document.querySelector("#spotlight");' +
      'var style = getComputedStyle(node);' +
      'return { display: style.display, on: node.classList.contains("is-on") };' +
    '})()');
    assert.strictEqual(spotReduced.display, 'none');
    assert.strictEqual(spotReduced.on, false);
    assert.strictEqual(await evaluate('document.documentElement.classList.contains("fx-motion-ok")'), false);
    await evaluate('(function () {' +
      'var button = document.querySelector("#btnSaveEntry");' +
      'button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));' +
      'button.click();' +
    '})()');
    await delay(40);
    assert.strictEqual(await evaluate('document.querySelectorAll(".fx-ripple,.fx-burst,.fx-exit-layer").length'), 0);
    await send('Emulation.setEmulatedMedia', { media: 'screen', features: [] });
    await navigate();
    await assertNoOverflow('桌面聚光灯');
    console.log('✓ 鼠标聚光灯跟随指针、失焦隐藏并在减少动态时关闭');

    // ---- v1.8 精致动效层：滚动进度、主题揭幕、点击星火、交错入场与减少动态 ----
    await send('Emulation.setEmulatedMedia', {
      media: 'screen',
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    await setViewport(1440, 900, false);
    await delay(200);
    assert.strictEqual(await evaluate(
      'document.querySelector(".hero").classList.contains("sp-card") && ' +
      '!!document.querySelector(".hero .fx-hero-aura") && ' +
      '!!document.querySelector(".hero .fx-sparkles") && ' +
      '!!document.querySelector("#tabbar .tab-thumb.is-ready") && ' +
      'document.querySelectorAll(".bg-particles i").length > 0'
    ), true);

    var heroBefore = await evaluate('(function () {' +
      'var hero = document.querySelector(".hero");' +
      'var amount = document.querySelector("#heroAmount");' +
      'var chip = document.querySelector("#heroTopCat");' +
      'var rect = chip.getBoundingClientRect();' +
      'return {' +
        'x: Math.round(rect.left + rect.width / 2),' +
        'y: Math.round(rect.top + rect.height / 2),' +
        'transform: getComputedStyle(hero).transform,' +
        'amountTransform: getComputedStyle(amount).transform,' +
        'chipTransform: getComputedStyle(chip).transform,' +
        'clip: getComputedStyle(amount).backgroundClip || getComputedStyle(amount).webkitBackgroundClip,' +
        'chipRect: [rect.left, rect.top, rect.width, rect.height]' +
      '};' +
    '})()');
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: heroBefore.x, y: heroBefore.y, button: 'none', pointerType: 'mouse'
    });
    await delay(180);
    var heroHover = await evaluate('(function () {' +
      'var hero = document.querySelector(".hero");' +
      'var amount = document.querySelector("#heroAmount");' +
      'var chip = document.querySelector("#heroTopCat");' +
      'var rect = chip.getBoundingClientRect();' +
      'return {' +
        'tilting: hero.classList.contains("is-tilting"),' +
        'rx: hero.style.getPropertyValue("--fx-rx"),' +
        'transform: getComputedStyle(hero).transform,' +
        'amountTransform: getComputedStyle(amount).transform,' +
        'chipTransform: getComputedStyle(chip).transform,' +
        'clip: getComputedStyle(amount).backgroundClip || getComputedStyle(amount).webkitBackgroundClip,' +
        'fill: getComputedStyle(amount).webkitTextFillColor,' +
        'chipRect: [rect.left, rect.top, rect.width, rect.height]' +
      '};' +
    '})()');
    assert.strictEqual(heroBefore.transform, 'none');
    assert.strictEqual(heroBefore.amountTransform, 'none');
    assert.strictEqual(heroBefore.chipTransform, 'none');
    assert.strictEqual(heroHover.tilting, false);
    assert.strictEqual(heroHover.rx, '');
    assert.strictEqual(heroHover.transform, 'none');
    assert.strictEqual(heroHover.amountTransform, 'none');
    assert.strictEqual(heroHover.chipTransform, 'none');
    assert.notStrictEqual(heroHover.clip, 'text');
    assert.notStrictEqual(heroHover.fill, 'rgba(0, 0, 0, 0)');
    assert.deepStrictEqual(heroHover.chipRect, heroBefore.chipRect);

    await evaluate('window.scrollTo(0, 600)');
    await delay(160);
    var scrollFx = await evaluate('(function () {' +
      'var node = document.querySelector("#scrollProgress");' +
      'return {' +
        'on: node.classList.contains("is-on"),' +
        'progress: Number(node.style.getPropertyValue("--fx-progress")),' +
        'bar: getComputedStyle(node.querySelector("i")).transform' +
      '};' +
    '})()');
    assert.strictEqual(scrollFx.on, true);
    assert.ok(scrollFx.progress > 0.1 && scrollFx.progress <= 1, '滚动进度应在 0–1 之间：' + scrollFx.progress);
    await evaluate('window.scrollTo(0, 0)');
    await delay(120);

    await evaluate('document.querySelector("#btnTheme").click()');
    await delay(120);
    await evaluate('document.querySelector("#themePop [data-mode=dark]").click()');
    await delay(60);
    var revealFx = await evaluate('(function () {' +
      'var node = document.querySelector("#themeReveal");' +
      'return {' +
        'playing: node.classList.contains("is-playing"),' +
        'x: node.style.getPropertyValue("--fx-reveal-x"),' +
        'y: node.style.getPropertyValue("--fx-reveal-y")' +
      '};' +
    '})()');
    assert.strictEqual(revealFx.playing, true);
    assert.ok(parseFloat(revealFx.x) > 0 && parseFloat(revealFx.y) >= 0);
    await delay(640);
    assert.strictEqual(await evaluate('document.querySelector("#themeReveal").classList.contains("is-playing")'), false);
    await evaluate('window.TallyTheme.set("light")');
    await delay(200);

    var savePoint = await evaluate('(function () {' +
      'var r = document.querySelector("#btnSaveEntry").getBoundingClientRect();' +
      'return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };' +
    '})()');
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: savePoint.x, y: savePoint.y, button: 'none', pointerType: 'mouse' });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: savePoint.x, y: savePoint.y, button: 'left', clickCount: 1, pointerType: 'mouse' });
    await delay(50);
    var sparkFx = await evaluate('document.querySelectorAll(".fx-spark i").length');
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: savePoint.x, y: savePoint.y, button: 'left', clickCount: 1, pointerType: 'mouse' });
    assert.ok(sparkFx >= 4 && sparkFx <= 8, '点击星火应为 4–8 条光线：' + sparkFx);
    await delay(760);
    assert.strictEqual(await evaluate('document.querySelectorAll(".fx-spark").length'), 0);

    await evaluate('document.querySelector(".chip[data-range=all]").click()');
    await delay(60);
    var staggerFx = await evaluate('(function () {' +
      'var list = document.querySelector("#recordList");' +
      'var rows = list.querySelectorAll(".row");' +
      'var marked = list.querySelectorAll(".row.is-stagger-item");' +
      'return {' +
        'marked: marked.length,' +
        'total: rows.length,' +
        'delay: marked.length > 1 ? getComputedStyle(marked[1]).animationDelay : ""' +
      '};' +
    '})()');
    assert.ok(staggerFx.marked > 0, '应只给首屏行标记入场动画：' + staggerFx.marked);
    assert.ok(staggerFx.marked <= staggerFx.total, '入场标记数不能超过行数');
    assert.notStrictEqual(staggerFx.delay, '0s');
    await delay(1000);
    assert.strictEqual(await evaluate('document.querySelectorAll("#recordList .row.is-stagger-item").length'), 0);

    await send('Emulation.setEmulatedMedia', {
      media: 'screen',
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    await navigate();
    await delay(260);
    var reducedFx = await evaluate('(function () {' +
      'var running = document.getAnimations().filter(function (a) { return a.playState === "running"; });' +
      'return {' +
        'particles: document.querySelectorAll(".bg-particles").length,' +
        'decor: document.querySelectorAll(".fx-hero-aura, .fx-sparkles, .tab-thumb").length,' +
        'reveal: getComputedStyle(document.querySelector("#themeReveal")).display,' +
        'scroll: getComputedStyle(document.querySelector("#scrollProgress")).display,' +
        'motionOk: document.documentElement.classList.contains("fx-motion-ok"),' +
        'infiniteAnims: running.filter(function (a) { return a.effect && a.effect.getComputedTiming && a.effect.getComputedTiming().iterations === Infinity; }).map(function (a) { return a.animationName || a.transitionProperty; })' +
      '};' +
    '})()');
    assert.strictEqual(reducedFx.particles, 0);
    assert.strictEqual(reducedFx.decor, 0);
    assert.strictEqual(reducedFx.reveal, 'none');
    assert.strictEqual(reducedFx.scroll, 'none');
    assert.strictEqual(reducedFx.motionOk, false);
    assert.deepStrictEqual(reducedFx.infiniteAnims, []);
    await send('Emulation.setEmulatedMedia', { media: 'screen', features: [] });
    await navigate();
    console.log('✓ 精致动效层：滚动进度、主题揭幕、点击星火、交错入场正常，减少动态时全部停用');

    await setViewport(1440, 900, false);
    var nativeSeed = JSON.stringify({
      v: 4,
      entries: [{
        id: 'native-entry', amount: 12, date: '2026-10-05',
        category: 'food', note: '原生控件', createdAt: 1
      }],
      checkins: ['2026-10-05'],
      plans: []
    });
    await seed(nativeSeed);
    await evaluate('document.querySelector(".chip[data-range=all]").click()');
    await delay(80);
    var nativeControls = await evaluate('(function () {' +
      'var ids = ["modal", "importModal", "shareModal", "updateModal", "closeConfirmModal", "actionConfirmModal"];' +
      'var modalsNative = ids.every(function (id) { return document.querySelector("#" + id).tagName === "DIALOG"; });' +
      'var innerRoles = ids.every(function (id) {' +
        'var card = document.querySelector("#" + id + " .modal-card");' +
        'return !card.getAttribute("role") && !card.hasAttribute("aria-modal");' +
      '});' +
      'var popIds = ["themePop", "settingsPop"];' +
      'var popoversNative = popIds.every(function (id) {' +
        'var node = document.querySelector("#" + id);' +
        'return node.getAttribute("popover") === "manual" && typeof node.showPopover === "function";' +
      '});' +
      'document.querySelector(".row[data-id=native-entry] [data-row-edit]").click();' +
      'var select = document.querySelector("#mCategory");' +
      'return {' +
        'modalsNative: modalsNative,' +
        'innerRoles: innerRoles,' +
        'popoversNative: popoversNative,' +
        'customSelect: CSS.supports("appearance", "base-select") && !!select.querySelector("button selectedcontent"),' +
        'oldTriggerGone: document.querySelector("#mCategoryTrigger") === null,' +
        'oldCategoryPopGone: document.querySelector("#categoryPop") === null' +
      '};' +
    '})()');
    assert.deepStrictEqual(nativeControls, {
      modalsNative: true,
      innerRoles: true,
      popoversNative: true,
      customSelect: true,
      oldTriggerGone: true,
      oldCategoryPopGone: true
    });
    await evaluate('document.querySelector("#modal [data-close]").click()');
    await delay(60);

    await evaluate('document.querySelector("#btnTheme").click()');
    await delay(40);
    assert.strictEqual(await evaluate(
      'document.querySelector("#themePop").matches(":popover-open")'), true);
    await send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown', key: 'Escape', code: 'Escape',
      windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'Escape', code: 'Escape',
      windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27
    });
    await delay(50);
    assert.strictEqual(await evaluate('document.querySelector("#themePop").hidden'), true);

    await evaluate('document.querySelector(".row[data-id=native-entry] [data-row-edit]").click()');
    await delay(80);
    var nativeDialogState = await evaluate('(function () {' +
      'var dialog = document.querySelector("#modal");' +
      'return {' +
        'open: dialog.open,' +
        'popoverOpen: dialog.matches(":popover-open"),' +
        'hidden: dialog.hidden,' +
        'focusInside: dialog.contains(document.activeElement),' +
        'selectTag: document.querySelector("#mCategory").tagName,' +
        'selected: document.querySelector("#mCategory").value' +
      '};' +
    '})()');
    assert.deepStrictEqual(nativeDialogState, {
      open: true,
      popoverOpen: false,
      hidden: false,
      focusInside: true,
      selectTag: 'SELECT',
      selected: 'food'
    });
    var categoryChangeCount = await evaluate('(function () {' +
      'var select = document.querySelector("#mCategory");' +
      'var count = 0;' +
      'function onChange() { count++; }' +
      'select.addEventListener("change", onChange);' +
      'select.value = "transport";' +
      'select.dispatchEvent(new Event("change", { bubbles: true }));' +
      'select.removeEventListener("change", onChange);' +
      'return { count: count, value: select.value };' +
    '})()');
    assert.deepStrictEqual(categoryChangeCount, { count: 1, value: 'transport' });
    await evaluate('document.querySelector(".modal [data-close]").click()');
    await delay(50);
    var datePopoverState = await evaluate('(function () {' +
      'document.querySelector(".row[data-id=native-entry] [data-row-edit]").click();' +
      'var input = document.querySelector("#mDate");' +
      'input.closest(".date-wrap").querySelector(".date-trigger").click();' +
      'var pop = document.querySelector("#datePop");' +
      'return { open: pop.matches(":popover-open"), hidden: pop.hidden };' +
    '})()');
    assert.deepStrictEqual(datePopoverState, { open: true, hidden: false });
    await evaluate('document.querySelector("#datePop .date-cell, #datePop button").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
    await delay(50);
    assert.strictEqual(await evaluate('document.querySelector("#datePop").hidden'), true);
    await evaluate('document.querySelector(".modal [data-close]").click()');
    await delay(50);
    await send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown', key: 'Escape', code: 'Escape',
      windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'Escape', code: 'Escape',
      windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27
    });
    await delay(80);
    assert.strictEqual(await evaluate('document.querySelector("#modal").open'), false);
    assert.strictEqual(await evaluate('document.querySelector("#modal").hidden'), true);
    await navigate();
    console.log('✓ Open UI 原生层：dialog、popover 与可定制 select 语义、Esc 和焦点保持正确');

    await setViewport(1440, 900, false);
    await evaluate('document.querySelector(".chip[data-range=all]").click()');
    await delay(80);
    var visualAudit = await evaluate('(function () {' +
      'var numbers = ["#heroAmount", "#heroCount", "#heroAvg", "#heroMax", "#statsTotal", ' +
        '"#statsCount", "#checkinStreak", "#ckTotal", ".plan-group-count"];' +
      'var numericCovered = numbers.every(function (selector) {' +
        'var node = document.querySelector(selector);' +
        'if (!node) return false;' +
        'return getComputedStyle(node).fontVariantNumeric === "tabular-nums";' +
      '});' +
      'var balanceSelectors = [".plans-title", ".plan-progress-title", ".card-head h2", ' +
        '".modal-head h2", ".settings-section-head h3"];' +
      'var balanceCovered = balanceSelectors.every(function (selector) {' +
        'var node = document.querySelector(selector);' +
        'return !node || getComputedStyle(node).textWrap === "balance";' +
      '});' +
      'var prettySelectors = [".plans-sub", ".card-sub", ".import-note", ".share-intro", ' +
        '".settings-hint"];' +
      'var prettyCovered = prettySelectors.every(function (selector) {' +
        'var node = document.querySelector(selector);' +
        'return !node || getComputedStyle(node).textWrap === "pretty";' +
      '});' +
      'var card = document.querySelector(".card");' +
      'var cardStyle = card && getComputedStyle(card);' +
      'return {' +
        'numericCovered: numericCovered,' +
        'balanceCovered: balanceCovered,' +
        'prettyCovered: prettyCovered,' +
        'cardBorder: cardStyle ? cardStyle.borderTopWidth : "none",' +
        'cardShadow: cardStyle ? cardStyle.boxShadow : "none"' +
      '};' +
    '})()');
    assert.strictEqual(visualAudit.numericCovered, true, JSON.stringify(visualAudit));
    assert.strictEqual(visualAudit.balanceCovered, true);
    assert.strictEqual(visualAudit.prettyCovered, true);
    assert.strictEqual(visualAudit.cardBorder, '0px');
    assert.ok(visualAudit.cardShadow !== 'none' && visualAudit.cardShadow.indexOf('rgb') >= 0);
    await assertNoOverflow('桌面视觉细节');
    await setViewport(390, 844, true);
    await assertNoOverflow('手机视觉细节');
    assert.strictEqual(await evaluate(
      'document.querySelector(".plans-title").scrollWidth <= ' +
      'document.querySelector(".plans-title").clientWidth + 1'), true);
    await navigate();
    console.log('✓ 视觉细节：等宽数字、标题换行、同心阴影与窄屏布局保持正确');

    await send('Emulation.setEmulatedMedia', {
      media: 'screen',
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    await navigate();
    await delay(400);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 200, y: 200 });
    var runningBeforeIdle = await evaluate(
      'document.getAnimations().filter(function (a) { return a.playState === "running"; }).length');
    assert.ok(runningBeforeIdle > 0, '空闲前应有常驻动画在跑：' + runningBeforeIdle);
    await delay(8600);
    var idleFx = await evaluate('(function () {' +
      'var running = document.getAnimations().filter(function (a) { return a.playState === "running"; });' +
      'return {' +
        'cls: document.documentElement.classList.contains("fx-idle"),' +
        'running: running.length' +
      '};' +
    '})()');
    assert.strictEqual(idleFx.cls, true, '空闲 8 秒后应进入降级模式');
    assert.strictEqual(idleFx.running, 0, '空闲时不应有动画继续跑：' + idleFx.running);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 260, y: 260 });
    await delay(150);
    assert.strictEqual(await evaluate('document.documentElement.classList.contains("fx-idle")'), false,
      '有输入后应立即恢复动画');
    console.log('✓ 空闲降级：8 秒无操作后动画全部暂停，再动一下立即恢复');

    // ---- 390px 账户卡顺序与收支切换键盘/触控 ----
    var today = new Date();
    var todayIso = today.getFullYear() + '-' +
      String(today.getMonth() + 1).padStart(2, '0') + '-' +
      String(today.getDate()).padStart(2, '0');
    await seed(JSON.stringify({
      v: 5,
      entries: [{
        id: 'layout-entry', amount: 12, type: 'expense', accountId: 'account-default',
        merchant: '', date: todayIso, time: '', category: 'food', note: '午饭',
        source: 'manual', edited: false, createdAt: 1
      }],
      checkins: [todayIso],
      plans: [],
      accounts: [
        { id: 'account-default', name: '默认账户', initialBalance: 0, createdAt: 1 },
        { id: 'layout-cash', name: '现金', initialBalance: 50, createdAt: 2 }
      ]
    }));
    await setViewport(390, 844, true);
    var mobileOrder = await evaluate('(function () {' +
      'var entry = document.querySelector("#entryForm").closest(".card");' +
      'var accounts = document.querySelector("#accountsCard");' +
      'var cards = Array.prototype.slice.call(' +
        'document.querySelectorAll("#ledgerView .layout .card, #ledgerView .records"));' +
      'var focusSelector = "button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex=\\"-1\\"])";' +
      'var entryFocus = entry.querySelector(focusSelector);' +
      'var accountsFocus = accounts.querySelector(focusSelector);' +
      'var tops = cards.map(function (card) { return Math.round(card.getBoundingClientRect().top); });' +
      'return {' +
        'accountsAfterEntry: accounts.getBoundingClientRect().top > entry.getBoundingClientRect().bottom,' +
        'accountsFollowsEntryInDom: (entry.compareDocumentPosition(accounts) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,' +
        'entryFocusFirstInDom: (entryFocus.compareDocumentPosition(accountsFocus) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,' +
        'tops: tops,' +
        'topsAscending: tops.every(function (top, index) { return index === 0 || top >= tops[index - 1]; }),' +
        'typeOptionHeight: document.querySelector("#entryTypeSwitch .type-option").getBoundingClientRect().height,' +
        'typeTabindexes: Array.prototype.map.call(' +
          'document.querySelectorAll("#entryTypeSwitch .type-option"),' +
          'function (button) { return button.tabIndex; })' +
      '};' +
    '})()');
    assert.strictEqual(mobileOrder.accountsAfterEntry, true,
      '窄屏账户卡不应跑到记一笔前面：' + JSON.stringify(mobileOrder.tops));
    assert.strictEqual(mobileOrder.accountsFollowsEntryInDom, true, '账户卡在 DOM 里应排在记一笔之后');
    assert.strictEqual(mobileOrder.entryFocusFirstInDom, true, '记账卡的可聚焦元素应先于账户卡');
    assert.strictEqual(mobileOrder.topsAscending, true, '单列卡片的视觉顺序应与 DOM 顺序一致：' +
      JSON.stringify(mobileOrder.tops));
    assert.ok(mobileOrder.typeOptionHeight >= 44,
      '手机收支切换触控高度不足 44：' + mobileOrder.typeOptionHeight);
    assert.deepStrictEqual(mobileOrder.typeTabindexes, [0, 0], '两个收支选项都应保留在 Tab 顺序里');
    await assertNoOverflow('390px 账户卡顺序');
    console.log('✓ 390px 账户卡排在记一笔之后，视觉顺序与 Tab 顺序一致');

    async function entryTypeChecked() {
      return await evaluate('(function () {' +
        'var options = document.querySelectorAll("#entryTypeSwitch .type-option");' +
        'return {' +
          'expense: options[0].getAttribute("aria-checked"),' +
          'income: options[1].getAttribute("aria-checked"),' +
          'incomeActive: options[1].classList.contains("is-active"),' +
          'focused: document.activeElement.getAttribute && document.activeElement.getAttribute("data-entry-type")' +
        '};' +
      '})()');
    }
    await evaluate('document.querySelector("#entryTypeSwitch .type-option[data-entry-type=expense]").focus()');
    await pressKey('ArrowRight', 'ArrowRight', 39);
    var afterArrowRight = await entryTypeChecked();
    assert.strictEqual(afterArrowRight.income, 'true', 'ArrowRight 应切到收入');
    assert.strictEqual(afterArrowRight.expense, 'false');
    assert.strictEqual(afterArrowRight.incomeActive, true, '选中态应同时落到 is-active 类名');
    assert.strictEqual(afterArrowRight.focused, 'income', '方向键切换后焦点应跟随选项');
    await pressKey('ArrowLeft', 'ArrowLeft', 37);
    assert.strictEqual((await entryTypeChecked()).expense, 'true', 'ArrowLeft 应切回支出');
    await pressKey('End', 'End', 35);
    assert.strictEqual((await entryTypeChecked()).income, 'true', 'End 应切到最后一个选项');
    await pressKey('Home', 'Home', 36);
    assert.strictEqual((await entryTypeChecked()).expense, 'true', 'Home 应切到第一个选项');
    await evaluate('document.querySelector("#entryTypeSwitch .type-option[data-entry-type=income]").focus()');
    await pressKey('Enter', 'Enter', 13);
    assert.strictEqual((await entryTypeChecked()).income, 'true', 'Enter 应选中当前项');
    await evaluate('document.querySelector("#entryTypeSwitch .type-option[data-entry-type=expense]").focus()');
    await pressKey(' ', 'Space', 32);
    assert.strictEqual((await entryTypeChecked()).expense, 'true', 'Space 应选中当前项');
    console.log('✓ 收支切换支持方向键 / Home / End / Enter / Space，未选中项仍在 Tab 顺序');

    await evaluate('document.querySelector(".row[data-id=layout-entry] [data-row-edit]").click()');
    await waitFor('!document.querySelector("#modal").hidden');
    await evaluate('document.querySelector("#mTypeSwitch .type-option[data-entry-type=expense]").focus()');
    await pressKey('ArrowRight', 'ArrowRight', 39);
    var modalSwitch = await evaluate('(function () {' +
      'var options = document.querySelectorAll("#mTypeSwitch .type-option");' +
      'return {' +
        'income: options[1].getAttribute("aria-checked"),' +
        'incomeActive: options[1].classList.contains("is-active"),' +
        'focused: document.activeElement.getAttribute("data-entry-type"),' +
        'tabindexes: Array.prototype.map.call(options, function (button) { return button.tabIndex; })' +
      '};' +
    '})()');
    assert.strictEqual(modalSwitch.income, 'true', '编辑弹窗的收支切换也要支持方向键');
    assert.strictEqual(modalSwitch.incomeActive, true);
    assert.strictEqual(modalSwitch.focused, 'income');
    assert.deepStrictEqual(modalSwitch.tabindexes, [0, 0]);
    await evaluate('document.querySelector("#modal [data-close]").click()');
    await delay(200);
    console.log('✓ 编辑弹窗收支切换同样支持方向键且不把选项踢出 Tab 顺序');

    await setViewport(1440, 900, false);
    var wideAccounts = await evaluate('(function () {' +
      'var accounts = document.querySelector("#accountsCard");' +
      'return {' +
        'width: Math.round(accounts.getBoundingClientRect().width),' +
        'layoutWidth: Math.round(document.querySelector(".layout").getBoundingClientRect().width)' +
      '};' +
    '})()');
    assert.ok(wideAccounts.width > 300, '宽屏账户卡不应被挤成 1/12 宽：' + wideAccounts.width);
    assert.ok(wideAccounts.width <= wideAccounts.layoutWidth + 1);
    await assertNoOverflow('1440px 账户卡');
    console.log('✓ 1440px 账户卡横向收尾，不再被压缩成窄条');

    console.log('\n浏览器回归测试通过：29/29 组');
  } finally {
    socket.close();
  }
}

main().catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
