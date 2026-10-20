/* 签到功能端到端测试：真实 Edge + 单文件版
   运行：node test-checkin.js（需 NODE_PATH 指向装有 playwright-core 的 node_modules） */
'use strict';

const { chromium } = require('playwright-core');
const { pathToFileURL } = require('url');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const APP = pathToFileURL('D:/Github_Warehouse/tally-book/小账本-单文件版.html').href;
const SHOT_DIR = 'D:/Github_Warehouse/tally-book/.workbuddy/build/shots';

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → 实际：' + JSON.stringify(extra))); }
}
function eq(name, actual, expect) { check(name, JSON.stringify(actual) === JSON.stringify(expect), actual); }

const pad2 = n => (n < 10 ? '0' + n : '' + n);
const iso = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
const dayAdd = n => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
const TODAY = iso(new Date());

async function addEntry(page, amount, cat, date) {
  await page.fill('#entryAmount', String(amount));
  await page.click('.cat-pick[data-cat="' + cat + '"]');
  if (date) await page.fill('#entryDate', date);
  await page.click('#btnSaveEntry');
  await page.waitForTimeout(150);
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ executablePath: EDGE });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 980 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  console.log('\n[1] 初始状态');
  await page.goto(APP);
  eq('徽标为未签到', await page.textContent('#checkinBadge'), '今日未签到');
  eq('连续天数 0', await page.textContent('#checkinStreak'), '0');
  eq('累计 0', await page.textContent('#ckTotal'), '0');
  eq('热力图 35 格', await page.locator('#checkinGrid .ck-cell').count(), 35);
  eq('已签到格 0 个', await page.locator('#checkinGrid .ck-cell.is-on').count(), 0);
  eq('今日格有 is-today', await page.locator('#checkinGrid .ck-cell.is-today').count(), 1);

  console.log('\n[2] 记一笔即签到');
  await addEntry(page, 12.5, 'food');
  eq('徽标变为已签到', await page.textContent('#checkinBadge'), '今日已签到');
  eq('连续 1 天', await page.textContent('#checkinStreak'), '1');
  eq('累计 1', await page.textContent('#ckTotal'), '1');
  eq('本月 1', await page.textContent('#ckMonth'), '1');
  eq('热力图 1 个已签到', await page.locator('#checkinGrid .ck-cell.is-on').count(), 1);
  eq('出现签到 toast', await page.locator('.toast', { hasText: '今日签到成功' }).count(), 1);

  console.log('\n[3] 同一天重复上传（多次入账）不重复计数');
  await addEntry(page, 30, 'transport');
  await addEntry(page, 8, 'daily');
  const afterThree = await page.evaluate(() => JSON.parse(localStorage.getItem('xiaozhangben.v1')));
  eq('账目 3 条', afterThree.entries.length, 3);
  eq('checkins 仍只有 1 条', afterThree.checkins.length, 1);
  eq('checkins[0] 为今天', afterThree.checkins[0], TODAY);
  eq('累计仍为 1', await page.textContent('#ckTotal'), '1');
  eq('热力图已签到仍 1 格', await page.locator('#checkinGrid .ck-cell.is-on').count(), 1);

  console.log('\n[4] 补记昨天的账，签到的仍是今天');
  await addEntry(page, 66, 'shopping', dayAdd(-1));
  const afterBack = await page.evaluate(() => JSON.parse(localStorage.getItem('xiaozhangben.v1')));
  eq('checkins 未被写成昨天', afterBack.checkins.indexOf(dayAdd(-1)), -1);
  eq('checkins 长度仍 1', afterBack.checkins.length, 1);

  console.log('\n[5] 刷新后状态保持');
  await page.reload();
  eq('刷新后已签到', await page.textContent('#checkinBadge'), '今日已签到');
  eq('刷新后累计 1', await page.textContent('#ckTotal'), '1');

  console.log('\n[6] 查询接口');
  const api = await page.evaluate(() => ({
    today: window.TallyCheckin.today(),
    isToday: window.TallyCheckin.isCheckedIn(),
    isYesterday: window.TallyCheckin.isCheckedIn('2020-01-01'),
    isBad: window.TallyCheckin.isCheckedIn('not-a-date'),
    history: window.TallyCheckin.history(),
    historyLimit: window.TallyCheckin.history(1),
    stats: window.TallyCheckin.stats()
  }));
  eq('today.checked = true', api.today.checked, true);
  eq('today.date = 今天', api.today.date, TODAY);
  eq('isCheckedIn(今天) = true', api.isToday, true);
  eq('isCheckedIn(任意旧日期) = false', api.isYesterday, false);
  eq('isCheckedIn(非法日期) = false', api.isBad, false);
  eq('history = [今天]', api.history, [TODAY]);
  eq('history(1) 长度 1', api.historyLimit.length, 1);
  eq('stats.streak = 1', api.stats.streak, 1);
  eq('stats.total = 1', api.stats.total, 1);

  console.log('\n[7] 连续 10 天历史 + 跨月统计');
  const seed = [];
  for (let i = 9; i >= 0; i--) seed.push(dayAdd(-i));
  const monthCount = seed.filter(d => d.slice(0, 7) === TODAY.slice(0, 7)).length;
  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)),
    { v: 3, entries: [], checkins: seed });
  await page.reload();
  eq('连续 10 天', await page.textContent('#checkinStreak'), '10');
  eq('最长连续 10 天', await page.textContent('#ckBest'), '10');
  eq('累计 10 天', await page.textContent('#ckTotal'), '10');
  eq('本月天数正确', await page.textContent('#ckMonth'), String(monthCount));
  eq('热力图 10 格已签到', await page.locator('#checkinGrid .ck-cell.is-on').count(), 10);

  console.log('\n[8] 今天未签但昨天签了：连续天数从昨天算');
  const seed2 = [dayAdd(-1), dayAdd(-2), dayAdd(-3)];
  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)),
    { v: 3, entries: [], checkins: seed2 });
  await page.reload();
  eq('徽标未签到', await page.textContent('#checkinBadge'), '今日未签到');
  eq('连续 3 天（截至昨天）', await page.textContent('#checkinStreak'), '3');
  await addEntry(page, 5, 'food');
  eq('补签后连续 4 天', await page.textContent('#checkinStreak'), '4');

  console.log('\n[9] 脏数据与重复日期归一');
  await page.evaluate(() => localStorage.setItem('xiaozhangben.v1', JSON.stringify({
    v: 3, entries: [],
    checkins: ['2026-10-18', '2026-10-18', '2026-02-31', '2026-13-01', 'abc', 123, null, '2026-10-19']
  })));
  await page.reload();
  const clean = await page.evaluate(() => JSON.parse(localStorage.getItem('xiaozhangben.v1')).checkins);
  eq('去重且剔除非法日期', clean, ['2026-10-18', '2026-10-19']);

  console.log('\n[10] 老数据（v2，无 checkins）升级补签');
  await page.evaluate((today) => localStorage.setItem('xiaozhangben.v1', JSON.stringify({
    v: 2,
    entries: [{ id: 'old1', amount: 20, date: today, time: '12:00', category: 'food', note: '', createdAt: Date.now() }]
  })), TODAY);
  await page.reload();
  eq('今天有账 → 自动已签到', await page.textContent('#checkinBadge'), '今日已签到');
  eq('累计 1', await page.textContent('#ckTotal'), '1');
  const migrated = await page.evaluate(() => JSON.parse(localStorage.getItem('xiaozhangben.v1')));
  eq('已写回 v3', migrated.v, 3);

  console.log('\n[11] 导出包含签到');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btnExport')]);
  const fp = await download.path();
  const exported = JSON.parse(fs.readFileSync(fp, 'utf8'));
  eq('导出 checkins 存在', Array.isArray(exported.checkins), true);
  eq('导出 checkins = [今天]', exported.checkins, [TODAY]);
  eq('导出 version 3', exported.version, 3);

  console.log('\n[12] 导入备份：合并签到、不重复计数');
  const tmp = path.join(os.tmpdir(), 'tally-import-' + Date.now() + '.json');
  fs.writeFileSync(tmp, JSON.stringify({
    app: '小账本', version: 3,
    entries: [
      { id: 'imp1', amount: 9.9, date: TODAY, category: 'food', note: '导入' },
      { id: 'imp2', amount: 19.9, date: dayAdd(-5), category: 'fun', note: '' }
    ],
    checkins: [TODAY, dayAdd(-5), dayAdd(-5), 'bad']
  }), 'utf8');
  await page.setInputFiles('#importInput', tmp);
  await page.waitForTimeout(400);
  const afterImport = await page.evaluate(() => JSON.parse(localStorage.getItem('xiaozhangben.v1')));
  eq('导入未产生重复签到', afterImport.checkins.slice().sort(), [TODAY, dayAdd(-5)].sort());
  eq('导入条目 2 条', afterImport.entries.length, 3);
  eq('累计仍 2 天', await page.textContent('#ckTotal'), '2');

  console.log('\n[13] 清空全部（含签到）');
  page.once('dialog', d => d.accept());
  await page.click('#btnClear');
  await page.waitForTimeout(200);
  const cleared = await page.evaluate(() => JSON.parse(localStorage.getItem('xiaozhangben.v1')));
  eq('entries 清空', cleared.entries.length, 0);
  eq('checkins 清空', cleared.checkins.length, 0);
  eq('徽标回到未签到', await page.textContent('#checkinBadge'), '今日未签到');
  eq('连续归零', await page.textContent('#checkinStreak'), '0');

  console.log('\n[14] 跨零点自动翻篇（clock 模拟 23:59:40 → 次日）');
  const ctx2 = await browser.newContext({ viewport: { width: 500, height: 900 } });
  const p2 = await ctx2.newPage();
  await p2.clock.install({ time: new Date(TODAY + 'T23:59:40') });
  await p2.goto(APP);
  await addEntry(p2, 10, 'food');
  eq('零点前已签到', await p2.textContent('#checkinBadge'), '今日已签到');
  await p2.clock.fastForward(40000);
  await p2.waitForTimeout(100);
  eq('零点后变为未签到', await p2.textContent('#checkinBadge'), '今日未签到');
  eq('跨天后连续仍为 1', await p2.textContent('#checkinStreak'), '1');
  eq('日期框跟着翻到新的一天', await p2.inputValue('#entryDate'), dayAdd(1));
  await ctx2.close();

  console.log('\n[15] 移动端与深色主题');
  const ctx3 = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', deviceScaleFactor: 2 });
  const p3 = await ctx3.newPage();
  await p3.goto(APP);
  await p3.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)),
    { v: 3, entries: [], checkins: seed });
  await p3.reload();
  const overflow = await p3.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check('移动端无横向溢出', overflow <= 0, overflow);
  const cellColor = await p3.evaluate(() => {
    const c = document.querySelector('#checkinGrid .ck-cell.is-on');
    return c ? getComputedStyle(c).color : null;
  });
  check('深色主题签到格文字为深色（对比度足够）', /rgb\(22, 28, 34\)/.test(cellColor || ''), cellColor);
  await p3.locator('#checkinCard').screenshot({ path: path.join(SHOT_DIR, 'checkin-mobile-dark.png') });
  await ctx3.close();

  console.log('\n[16] 日期识别：格式与异常');
  const parse = await page.evaluate(() => {
    const cases = ['2026-10-20', '2026/1/5', '2026年1月5日', '2026-01-05T10:00:00Z', '20260105',
      '2026-01-05 08:30', '10月13日', '12月25日', '', '   ', 'abc', '2026-02-31', '13/40', null];
    const out = {};
    cases.forEach(c => { out[String(c)] = window.TallyCheckin.parseDate(c); });
    out.__ts13 = window.TallyCheckin.parseDate(new Date(2026, 9, 12, 12, 0, 0).getTime());
    out.__ts10 = window.TallyCheckin.parseDate(String(Math.floor(new Date(2026, 9, 12, 12, 0, 0).getTime() / 1000)));
    return out;
  });
  eq('标准 YYYY-MM-DD', parse['2026-10-20'], { ok: true, date: '2026-10-20' });
  eq('斜杠补零', parse['2026/1/5'], { ok: true, date: '2026-01-05' });
  eq('中文年月日', parse['2026年1月5日'], { ok: true, date: '2026-01-05' });
  eq('ISO 带时间取日期', parse['2026-01-05T10:00:00Z'], { ok: true, date: '2026-01-05' });
  eq('8 位数字', parse['20260105'], { ok: true, date: '2026-01-05' });
  eq('日期 + 时间', parse['2026-01-05 08:30'], { ok: true, date: '2026-01-05' });
  eq('只有月日 → 今年', parse['10月13日'], { ok: true, date: '2026-10-13' });
  eq('月日晚于今天 → 归到去年', parse['12月25日'], { ok: true, date: '2025-12-25' });
  eq('空字符串 → 缺失', parse[''], { ok: false, reason: 'missing' });
  eq('纯空格 → 缺失', parse['   '], { ok: false, reason: 'missing' });
  eq('null → 缺失', parse['null'], { ok: false, reason: 'missing' });
  eq('乱码 → 无法识别', parse['abc'], { ok: false, reason: 'unparsable' });
  eq('2 月 31 日 → 日期不存在', parse['2026-02-31'], { ok: false, reason: 'invalid' });
  eq('13 月 40 日 → 日期不存在', parse['13/40'], { ok: false, reason: 'invalid' });
  eq('13 位时间戳', parse.__ts13, { ok: true, date: '2026-10-12' });
  eq('10 位时间戳', parse.__ts10, { ok: true, date: '2026-10-12' });

  console.log('\n[17] 历史记录补签：预演不写数据');
  const ts = (y, m, d) => new Date(y, m - 1, d, 12, 0, 0).getTime();
  const entries = [
    { id: 'b1', amount: 11, date: '2026-10-18', category: 'food', note: '标准格式', createdAt: ts(2026, 10, 18) },
    { id: 'b2', amount: 12, date: '2026/10/17', category: 'transport', note: '斜杠', createdAt: ts(2026, 10, 17) },
    { id: 'b3', amount: 13, date: '2026年10月16日', category: 'shopping', note: '中文', createdAt: ts(2026, 10, 16) },
    { id: 'b4', amount: 14, date: '2026-10-15 08:30', category: 'daily', note: '带时间', createdAt: ts(2026, 10, 15) },
    { id: 'b5', amount: 15, date: '20261014', category: 'fun', note: '8位数字', createdAt: ts(2026, 10, 14) },
    { id: 'b6', amount: 16, date: '10月13日', category: 'medical', note: '只有月日', createdAt: ts(2026, 10, 13) },
    { id: 'b7', amount: 17, date: '', category: 'other', note: '空日期', createdAt: ts(2026, 10, 12) },
    { id: 'b8', amount: 18, date: 'abc', category: 'other', note: '乱码日期', createdAt: ts(2026, 10, 11) },
    { id: 'b9', amount: 19, date: '2026-02-31', category: 'other', note: '不存在的日期', createdAt: ts(2026, 10, 10) },
    { id: 'b10', amount: 20, date: '2099-01-01', category: 'other', note: '未来日期', createdAt: ts(2026, 10, 9) },
    { id: 'b11', amount: 21, date: '2026-10-18', category: 'food', note: '同日重复', createdAt: ts(2026, 10, 19) },
    { id: 'b12', amount: 22, date: String(ts(2026, 10, 12)), category: 'food', note: '时间戳', createdAt: ts(2026, 10, 20) },
    { id: 'b13', amount: 23, date: '2026-10-11', category: 'food', note: '普通', createdAt: ts(2026, 10, 21) },
    { id: 'b14', amount: 24, date: '2026-10-19', category: 'food', note: '昨天', createdAt: ts(2026, 10, 22) }
  ];
  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)),
    { v: 3, entries: entries, checkins: ['2026-10-18'] });
  await page.reload();

  const dry = await page.evaluate(() => window.TallyCheckin.backfill({ dryRun: true }));
  eq('处理记录数 14', dry.totalEntries, 14);
  eq('有效日期数 10', dry.totalDates, 10);
  eq('待补签 8 天', dry.addedDays, 8);
  eq('已签到跳过 2 条', dry.existedDays, 2);
  eq('未来日期跳过 1 条', dry.futureDays, 1);
  eq('失败 3 条', dry.failed.length, 3);
  eq('成功列表含 2026-10-17', dry.success.some(x => x.date === '2026-10-17'), true);
  eq('失败原因：日期缺失', dry.failed.some(x => x.reason === '日期缺失'), true);
  eq('失败原因：无法识别', dry.failed.some(x => x.reason === '无法识别的日期格式'), true);
  eq('失败原因：日期不存在', dry.failed.some(x => x.reason === '日期不存在（如 2 月 31 日）'), true);
  eq('跳过原因：未来日期', dry.skipped.some(x => x.reason === '未来日期，不能提前签到'), true);
  eq('跳过原因：已签到', dry.skipped.some(x => x.reason === '该日期已签到'), true);
  eq('预演后连续 9 天', dry.after.streak, 9);
  const stillOne = await page.evaluate(() => JSON.parse(localStorage.getItem('xiaozhangben.v1')).checkins);
  eq('预演没有写数据', stillOne, ['2026-10-18']);

  console.log('\n[18] 弹窗：预演 → 执行 → 结果汇总');
  await page.click('#btnBackfill');
  eq('弹窗标题为预演', await page.textContent('#ckModalTitle'), '历史记录补签 · 预演');
  eq('按钮显示待补签天数', await page.textContent('#ckRun'), '执行补签 8 天');
  eq('汇总四格数字', await page.locator('#ckModalBody .ck-sum b').allTextContents(), ['8', '2', '1', '3']);
  eq('预演时成功组提示"将补签"', await page.locator('#ckModalBody .ck-list li').first().textContent().then(t => t.includes('将补签')), true);
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(SHOT_DIR, 'backfill-preview.png') });

  await page.click('#ckRun');
  await page.waitForTimeout(250);
  eq('执行后标题变为结果汇总', await page.textContent('#ckModalTitle'), '签到结果汇总');
  eq('执行后按钮变为重新扫描', await page.textContent('#ckRun'), '重新扫描');
  eq('成功组变为"已补签"', await page.locator('#ckModalBody .ck-list li').first().textContent().then(t => t.includes('已补签')), true);
  await page.screenshot({ path: path.join(SHOT_DIR, 'backfill-report.png') });
  const afterRun = await page.evaluate(() => JSON.parse(localStorage.getItem('xiaozhangben.v1')).checkins);
  eq('已写入 9 天签到', afterRun, ['2026-10-11', '2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15',
    '2026-10-16', '2026-10-17', '2026-10-18', '2026-10-19']);
  eq('卡片累计 9 天', await page.textContent('#ckTotal'), '9');
  eq('卡片连续 9 天', await page.textContent('#checkinStreak'), '9');

  console.log('\n[19] 明细标注已签到');
  const marks = await page.locator('#recordList .day-head .ck-mark').count();
  eq('明细里 9 个日期打了已签到标', marks, 9);
  eq('标记文案', await page.locator('#recordList .day-head .ck-mark').first().textContent(), '已签到');

  console.log('\n[20] 重复补签幂等');
  const again = await page.evaluate(() => window.TallyCheckin.backfill({ dryRun: false }));
  eq('第二次新增 0 天', again.addedDays, 0);
  eq('第二次已签到跳过 10 条', again.existedDays, 10);
  const stillNine = await page.evaluate(() => JSON.parse(localStorage.getItem('xiaozhangben.v1')).checkins.length);
  eq('签到天数不变', stillNine, 9);

  console.log('\n[21] 升级时自动按历史日期补签');
  await page.evaluate((list) => localStorage.setItem('xiaozhangben.v1', JSON.stringify({ v: 2, entries: list })), [
    { id: 'm1', amount: 10, date: '2026-09-30', category: 'food', createdAt: 1 },
    { id: 'm2', amount: 20, date: '2026/9/29', category: 'food', createdAt: 2 },
    { id: 'm3', amount: 30, date: '2026年9月28日', category: 'food', createdAt: 3 },
    { id: 'm4', amount: 40, date: 'oops', category: 'food', createdAt: 4 }
  ]);
  await page.reload();
  await page.waitForTimeout(900);
  const migrated2 = await page.evaluate(() => JSON.parse(localStorage.getItem('xiaozhangben.v1')));
  eq('自动补签 3 天', migrated2.checkins, ['2026-09-28', '2026-09-29', '2026-09-30']);
  eq('自动补签写回 v3', migrated2.v, 3);
  eq('提示 toast 出现', await page.locator('.toast', { hasText: '已按历史记录自动补签 3 天' }).count(), 1);
  await page.click('#btnBackfill');
  eq('升级后打开直接看结果', await page.textContent('#ckModalTitle'), '签到结果汇总');
  await page.locator('[data-ck-close]').first().click();

  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)),
    { v: 3, entries: [], checkins: seed });
  await page.reload();
  await page.locator('#checkinCard').screenshot({ path: path.join(SHOT_DIR, 'checkin-desktop-light.png') });
  await page.screenshot({ path: path.join(SHOT_DIR, 'page-light.png'), fullPage: true });

  console.log('\n[22] 控制台错误');
  eq('零 JS 报错', errors, []);

  await browser.close();
  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
