/* 主题功能回归：跟随系统 / 浅色 / 深色 / 自定义 + 持久化 + 对比度兜底 */
'use strict';

const { chromium } = require('playwright-core');
const { pathToFileURL } = require('url');
const path = require('path');
const fs = require('fs');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const APP = pathToFileURL('D:/Github_Warehouse/tally-book/小账本-增加签到版本.html').href;
const SHOT_DIR = 'D:/Github_Warehouse/tally-book/.workbuddy/build/shots';
const KEY = 'xiaozhangben.theme.v1';

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → 实际：' + JSON.stringify(extra))); }
}
function eq(name, actual, expect) { check(name, JSON.stringify(actual) === JSON.stringify(expect), actual); }

const pad2 = n => (n < 10 ? '0' + n : '' + n);
const iso = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
const dayAdd = n => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };

const readTheme = page => page.evaluate(k => {
  const raw = localStorage.getItem(k);
  return raw ? JSON.parse(raw) : null;
}, KEY);
const htmlState = page => page.evaluate(() => ({
  cls: document.documentElement.className,
  mode: document.documentElement.getAttribute('data-theme'),
  bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
  brand: getComputedStyle(document.documentElement).getPropertyValue('--brand').trim(),
  scheme: getComputedStyle(document.documentElement).colorScheme
}));

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ executablePath: EDGE });
  const errors = [];

  /* ---------- 1. 默认跟随系统 ---------- */
  console.log('\n[1] 默认跟随系统');
  let ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  let page = await ctx.newPage();
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(APP);
  let st = await htmlState(page);
  eq('浅色系统下不是 is-dark', st.cls.indexOf('is-dark'), -1);
  eq('mode = auto', st.mode, 'auto');
  eq('API 默认 auto', await page.evaluate(() => window.TallyTheme.get().mode), 'auto');

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => document.documentElement.classList.contains('is-dark'), null, { timeout: 3000 })
    .catch(() => {});
  st = await htmlState(page);
  check('系统切深色后自动变深', st.cls.indexOf('is-dark') >= 0, st.cls);
  eq('colorScheme = dark', st.scheme, 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => !document.documentElement.classList.contains('is-dark'), null, { timeout: 3000 })
    .catch(() => {});
  st = await htmlState(page);
  check('系统切浅色后跟着变回', st.cls.indexOf('is-dark') < 0, st.cls);

  /* ---------- 2. 手动切换 + 持久化 ---------- */
  console.log('\n[2] 手动切深色 / 浅色');
  await page.click('#btnTheme');
  eq('面板打开', await page.isVisible('#themePop'), true);
  eq('aria-expanded = true', await page.getAttribute('#btnTheme', 'aria-expanded'), 'true');

  await page.click('.theme-mode[data-mode="dark"]');
  st = await htmlState(page);
  check('深色生效', st.cls.indexOf('is-dark') >= 0, st.cls);
  eq('data-theme = dark', st.mode, 'dark');
  eq('已保存 mode=dark', (await readTheme(page)).mode, 'dark');

  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await page.waitForTimeout(120);
  st = await htmlState(page);
  check('刷新后仍是深色（不受系统影响）', st.cls.indexOf('is-dark') >= 0, st.cls);

  await page.click('#btnTheme');
  await page.click('.theme-mode[data-mode="light"]');
  st = await htmlState(page);
  check('切回浅色', st.cls.indexOf('is-dark') < 0, st.cls);
  await page.reload();
  await page.waitForTimeout(120);
  eq('刷新后仍是浅色', (await htmlState(page)).mode, 'light');

  /* ---------- 3. 自定义主题 ---------- */
  console.log('\n[3] 自定义主题');
  await page.click('#btnTheme');
  await page.click('.theme-mode[data-mode="custom"]');
  eq('自定义区块出现', await page.isVisible('#themeCustom'), true);

  await page.evaluate(() => {
    const set = (id, v) => {
      const el = document.getElementById(id);
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set('tcBg', '#16202b');
    set('tcPanel', '#1f2b38');
    set('tcBrand', '#e08a3c');
    set('tcAccent', '#7fb0d8');
  });
  await page.waitForTimeout(400);   // 写本地是节流的（200ms）

  st = await htmlState(page);
  eq('背景变量生效', st.bg, '#16202b');
  eq('主色变量生效', st.brand, '#e08a3c');
  eq('body 背景跟随', await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(22, 32, 43)');
  eq('页面按深色基底处理', st.cls.indexOf('is-dark') >= 0, true);

  const saved = await readTheme(page);
  eq('保存 mode=custom', saved.mode, 'custom');
  eq('保存了 4 个选色', Object.keys(saved.custom).sort(), ['accent', 'bg', 'brand', 'panel']);
  check('保存了推导后的变量', saved.vars && saved.vars['--panel'] === '#1f2b38', saved.vars && saved.vars['--panel']);
  eq('meta theme-color 跟随背景', await page.getAttribute('meta[name="theme-color"]', 'content'), '#16202b');

  const c1 = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const g = n => cs.getPropertyValue(n).trim();
    return {
      text: window.TallyTheme.contrast(g('--text'), g('--panel')),
      muted: window.TallyTheme.contrast(g('--muted'), g('--panel')),
      onBrand: window.TallyTheme.contrast(g('--on-brand'), g('--brand')),
      brandInk: window.TallyTheme.contrast(g('--brand-ink'), g('--panel')),
      body: window.TallyTheme.contrast(g('--text'), g('--bg'))
    };
  });
  check('正文/卡片 ≥ 7', c1.text >= 7, c1.text);
  check('次要文字/卡片 ≥ 4.5', c1.muted >= 4.5, c1.muted);
  check('品牌按钮文字 ≥ 4.5', c1.onBrand >= 4.5, c1.onBrand);
  check('品牌小字/卡片 ≥ 4.5', c1.brandInk >= 4.5, c1.brandInk);
  check('正文/页面底 ≥ 7', c1.body >= 7, c1.body);

  await page.locator('body').click({ position: { x: 6, y: 700 } });
  await page.screenshot({ path: path.join(SHOT_DIR, 'theme-custom-desktop.png') });

  await page.reload();
  await page.waitForTimeout(150);
  st = await htmlState(page);
  eq('刷新后自定义仍在', st.bg, '#16202b');
  eq('刷新后仍是 custom', st.mode, 'custom');
  await page.screenshot({ path: path.join(SHOT_DIR, 'theme-custom-reload.png') });

  // 恢复默认
  await page.click('#btnTheme');
  await page.click('#tcReset');
  await page.waitForTimeout(120);
  st = await htmlState(page);
  eq('恢复默认背景', st.bg, '#f4efe6');
  eq('恢复默认主色', st.brand, '#17695f');
  await page.keyboard.press('Escape');   // 收起面板，后面的用例从"关闭"状态开始

  /* ---------- 4. 对比度兜底 ---------- */
  console.log('\n[4] 配色兜底');
  const cases = [
    { name: '纯黑底', brand: '#48bfa4', bg: '#000000', panel: '#0d0d0d', accent: '#e0915f', minText: 7 },
    { name: '纯白底', brand: '#17695f', bg: '#ffffff', panel: '#ffffff', accent: '#a1491f', minText: 7 },
    { name: '中灰底', brand: '#888888', bg: '#7a7a7a', panel: '#808080', accent: '#999999', minText: 4.5 },
    { name: '浅黄底+亮品牌', brand: '#ffe066', bg: '#fffbe6', panel: '#fffdf2', accent: '#ffd43b', minText: 7 },
    { name: '深紫底+亮品牌', brand: '#c084fc', bg: '#1b1030', panel: '#241640', accent: '#f0abfc', minText: 7 }
  ];
  for (const c of cases) {
    const r = await page.evaluate(input => {
      const v = window.TallyTheme.derive(input);
      return {
        text: window.TallyTheme.contrast(v['--text'], v['--panel']),
        muted: window.TallyTheme.contrast(v['--muted'], v['--panel']),
        onBrand: window.TallyTheme.contrast(v['--on-brand'], v['--brand']),
        brandInk: window.TallyTheme.contrast(v['--brand-ink'], v['--panel']),
        textOnBg: window.TallyTheme.contrast(v['--text'], v['--bg'])
      };
    }, c);
    check(c.name + ' 正文 ≥ ' + c.minText, r.text >= c.minText, r);
    check(c.name + ' 次要文字 ≥ 4.5', r.muted >= 4.5, r.muted);
    check(c.name + ' 按钮文字 ≥ 4.5', r.onBrand >= 4.5, r.onBrand);
    check(c.name + ' 品牌小字 ≥ 4.5', r.brandInk >= 4.5, r.brandInk);
    check(c.name + ' 正文/底 ≥ 4.5', r.textOnBg >= 4.5, r.textOnBg);
  }

  // 随机配色兜底：任意底色/主色下，正文、次要文字、按钮文字都要 ≥ 4.5
  const fuzz = await page.evaluate(() => {
    const rnd = () => '#' + Math.floor(Math.random() * 16777216).toString(16).padStart(6, '0');
    let worst = 99, worstCase = null;
    for (let i = 0; i < 80; i++) {
      const input = { brand: rnd(), bg: rnd(), panel: rnd(), accent: rnd() };
      const v = window.TallyTheme.derive(input);
      const m = Math.min(
        window.TallyTheme.contrast(v['--text'], v['--panel']),
        window.TallyTheme.contrast(v['--muted'], v['--panel']),
        window.TallyTheme.contrast(v['--on-brand'], v['--brand'])
      );
      if (m < worst) { worst = m; worstCase = input; }
    }
    return { worst, worstCase };
  });
  check('80 组随机配色最差对比度 ≥ 4.5', fuzz.worst >= 4.5, fuzz);

  /* ---------- 5. 面板交互 ---------- */
  console.log('\n[5] 面板交互');
  await page.click('#btnTheme');
  eq('再次打开', await page.isVisible('#themePop'), true);
  await page.keyboard.press('Escape');
  eq('Esc 关闭', await page.isVisible('#themePop'), false);
  eq('关闭后 aria-expanded=false', await page.getAttribute('#btnTheme', 'aria-expanded'), 'false');
  await page.click('#btnTheme');
  await page.locator('body').click({ position: { x: 10, y: 600 } });
  eq('点外面关闭', await page.isVisible('#themePop'), false);
  await page.click('#btnTheme');
  await page.click('#btnTheme');
  eq('再点一次收起', await page.isVisible('#themePop'), false);

  // 键盘：打开时聚焦当前模式，方向键切换
  await page.evaluate(() => window.TallyTheme.set('light'));
  await page.waitForTimeout(80);
  await page.click('#btnTheme');
  await page.waitForTimeout(80);
  eq('打开时聚焦当前模式', await page.evaluate(() => document.activeElement.getAttribute('data-mode')), 'light');
  await page.keyboard.press('ArrowDown');
  eq('方向键切到下一个', await page.evaluate(() => window.TallyTheme.get().mode), 'dark');
  await page.keyboard.press('ArrowUp');
  eq('方向键切回上一个', await page.evaluate(() => window.TallyTheme.get().mode), 'light');
  await page.keyboard.press('Escape');

  /* ---------- 6. 主题独立于账本数据 ---------- */
  console.log('\n[6] 清空账本不影响主题');
  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)),
    { v: 3, entries: [{ id: 't1', amount: 10, date: dayAdd(0), category: 'food', createdAt: 1 }], checkins: [dayAdd(0)] });
  await page.reload();
  await page.click('#btnTheme');
  await page.click('.theme-mode[data-mode="dark"]');
  page.once('dialog', d => d.accept());
  await page.click('#btnClear');
  await page.waitForTimeout(250);
  const afterClear = await page.evaluate(() => ({
    ledger: JSON.parse(localStorage.getItem('xiaozhangben.v1')),
    theme: localStorage.getItem('xiaozhangben.theme.v1'),
    dark: document.documentElement.className.indexOf('is-dark') >= 0
  }));
  eq('账本已清空', afterClear.ledger.entries.length, 0);
  check('主题仍在', !!afterClear.theme && afterClear.dark, afterClear.theme);
  await ctx.close();

  /* ---------- 7. 深色与移动端截图 ---------- */
  console.log('\n[7] 截图');
  ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  page = await ctx.newPage();
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  await page.goto(APP);
  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)), {
    v: 3,
    entries: [
      { id: 'a', amount: 38, date: dayAdd(0), category: 'food', note: '午饭 · 公司楼下', time: '12:30', createdAt: 1 },
      { id: 'b', amount: 12, date: dayAdd(0), category: 'transport', note: '地铁', time: '08:40', createdAt: 2 },
      { id: 'c', amount: 268, date: dayAdd(-1), category: 'shopping', note: '超市采购', createdAt: 3 }
    ],
    checkins: [dayAdd(0), dayAdd(-1)]
  });
  await page.reload();
  await page.click('#btnTheme');
  await page.waitForTimeout(300);
  const popBox = await page.locator('#themePop').boundingBox();
  check('移动端面板在视口内', popBox.x >= 0 && popBox.x + popBox.width <= 390, popBox);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  eq('打开面板无横向溢出', overflow, 0);
  await page.screenshot({ path: path.join(SHOT_DIR, 'theme-mobile-dark.png') });
  await ctx.close();

  console.log('\n[8] 控制台错误');
  eq('零 JS 报错', errors, []);

  await browser.close();
  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
