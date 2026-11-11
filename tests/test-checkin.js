/* 签到功能端到端测试：真实 Edge + 单文件版
   运行：node test-checkin.js（需 NODE_PATH 指向装有 playwright-core 的 node_modules） */
'use strict';

const { chromium } = require('playwright-core');
const { pathToFileURL } = require('url');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const APP = pathToFileURL(path.join(__dirname, '..', 'dist', '小账本-增加签到版本.html')).href;
const SHOT_DIR = path.join(__dirname, '..', 'shots');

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
  const cellContrast = await p3.evaluate(() => {
    const c = document.querySelector('#checkinGrid .ck-cell.is-on');
    if (!c) return null;
    const lum = rgb => {
      const [r, g, b] = rgb.match(/\d+/g).slice(0, 3).map(v => {
        const x = Number(v) / 255;
        return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const cs = getComputedStyle(c);
    const a = lum(cs.color), b2 = lum(cs.backgroundColor);
    return Math.round(((Math.max(a, b2) + 0.05) / (Math.min(a, b2) + 0.05)) * 100) / 100;
  });
  check('深色主题签到格文字对比度 ≥ 4.5', cellContrast >= 4.5, cellContrast);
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
  // 日期一律相对"今天"生成，测试不会因为换一天就失效
  const N = n => dayAdd(-n);
  const slash = d => d.replace(/-/g, '/');
  const cn = d => { const p = d.split('-'); return p[0] + '年' + Number(p[1]) + '月' + Number(p[2]) + '日'; };
  const eight = d => d.replace(/-/g, '');
  const ms = d => { const p = d.split('-'); return new Date(+p[0], +p[1] - 1, +p[2], 12, 0, 0).getTime(); };

  const entries = [
    { id: 'b1', amount: 11, date: N(3), category: 'food', note: '标准格式', createdAt: 1 },
    { id: 'b2', amount: 12, date: N(1), category: 'food', note: '昨天', createdAt: 2 },
    { id: 'b3', amount: 13, date: slash(N(2)), category: 'transport', note: '斜杠', createdAt: 3 },
    { id: 'b4', amount: 14, date: cn(N(4)), category: 'shopping', note: '中文', createdAt: 4 },
    { id: 'b5', amount: 15, date: N(5) + ' 08:30', category: 'daily', note: '带时间', createdAt: 5 },
    { id: 'b6', amount: 16, date: eight(N(6)), category: 'fun', note: '8 位数字', createdAt: 6 },
    { id: 'b7', amount: 17, date: String(ms(N(7))), category: 'medical', note: '时间戳', createdAt: 7 },
    { id: 'b8', amount: 18, date: N(8) + ' 12:00', category: 'other', note: '带时间', createdAt: 8 },
    { id: 'b9', amount: 19, date: slash(N(9)), category: 'other', note: '斜杠', createdAt: 9 },
    { id: 'b10', amount: 20, date: '', category: 'other', note: '空日期', createdAt: 10 },
    { id: 'b11', amount: 21, date: 'abc', category: 'other', note: '乱码日期', createdAt: 11 },
    { id: 'b12', amount: 22, date: '2026-02-31', category: 'other', note: '不存在的日期', createdAt: 12 },
    { id: 'b13', amount: 23, date: '2099-01-01', category: 'other', note: '未来日期', createdAt: 13 },
    { id: 'b14', amount: 24, date: N(3), category: 'food', note: '同日重复', createdAt: 14 }
  ];
  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)),
    { v: 3, entries: entries, checkins: [N(3)] });
  await page.reload();

  const dry = await page.evaluate(() => window.TallyCheckin.backfill({ dryRun: true }));
  eq('处理记录数 14', dry.totalEntries, 14);
  eq('有效日期数 10', dry.totalDates, 10);
  eq('待补签 8 天', dry.addedDays, 8);
  eq('已签到跳过 2 条', dry.existedDays, 2);
  eq('未来日期跳过 1 条', dry.futureDays, 1);
  eq('失败 3 条', dry.failed.length, 3);
  eq('成功列表含前天', dry.success.some(x => x.date === N(2)), true);
  eq('失败原因：日期缺失', dry.failed.some(x => x.reason === '日期缺失'), true);
  eq('失败原因：无法识别', dry.failed.some(x => x.reason === '无法识别的日期格式'), true);
  eq('失败原因：日期不存在', dry.failed.some(x => x.reason === '日期不存在（如 2 月 31 日）'), true);
  eq('跳过原因：未来日期', dry.skipped.some(x => x.reason === '未来日期，不能提前签到'), true);
  eq('跳过原因：已签到', dry.skipped.some(x => x.reason === '该日期已签到'), true);
  eq('预演后连续 9 天', dry.after.streak, 9);
  const stillOne = await page.evaluate(() => JSON.parse(localStorage.getItem('xiaozhangben.v1')).checkins);
  eq('预演没有写数据', stillOne, [N(3)]);

  const expectDates = [];
  for (let i = 9; i >= 1; i--) expectDates.push(N(i));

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
  eq('已写入 9 天签到', afterRun, expectDates);
  eq('卡片累计 9 天', await page.textContent('#ckTotal'), '9');
  eq('卡片连续 9 天', await page.textContent('#checkinStreak'), '9');

  console.log('\n[19] 明细标注已签到');
  await page.locator('[data-ck-close]').first().click();   // 先关掉报告弹窗
  await page.waitForTimeout(120);
  await page.click('.chip[data-range="all"]');   // 跨月时也能看全所有日期分组
  await page.waitForTimeout(120);
  if (await page.locator('[data-toggle-list]').count()) {   // 明细默认折叠，先展开
    await page.click('[data-toggle-list]');
    await page.waitForTimeout(120);
  }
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
  const m1 = N(30), m2 = N(31), m3 = N(32);
  await page.evaluate((list) => localStorage.setItem('xiaozhangben.v1', JSON.stringify({ v: 2, entries: list })), [
    { id: 'm1', amount: 10, date: m1, category: 'food', createdAt: 1 },
    { id: 'm2', amount: 20, date: slash(m2), category: 'food', createdAt: 2 },
    { id: 'm3', amount: 30, date: cn(m3), category: 'food', createdAt: 3 },
    { id: 'm4', amount: 40, date: 'oops', category: 'food', createdAt: 4 }
  ]);
  await page.reload();
  await page.waitForTimeout(900);
  const migrated2 = await page.evaluate(() => JSON.parse(localStorage.getItem('xiaozhangben.v1')));
  eq('自动补签 3 天', migrated2.checkins, [m3, m2, m1]);
  eq('自动补签写回 v3', migrated2.v, 3);
  eq('提示 toast 出现', await page.locator('.toast', { hasText: '已按历史记录自动补签 3 天' }).count(), 1);
  await page.click('#btnBackfill');
  eq('升级后打开直接看结果', await page.textContent('#ckModalTitle'), '签到结果汇总');
  await page.locator('[data-ck-close]').first().click();

  console.log('\n[22] 日均 = 本月支出 ÷ 本月签到天数');
  const monthDay = (offset, day) => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - offset);
    d.setDate(day);
    return iso(d);
  };
  const moneyStr = n => '¥' + (Math.round(n * 100) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const todayDay = new Date().getDate();
  const signedDays = Math.min(3, todayDay);          // 本月只用到不晚于今天的日期
  const thisMonthCheckins = [];
  for (let i = 1; i <= signedDays; i++) thisMonthCheckins.push(monthDay(0, i));

  const entriesMonth = [
    { id: 'n1', amount: 100, date: iso(new Date()), category: 'food', createdAt: 1 },
    { id: 'n2', amount: 50, date: monthDay(0, 1), category: 'food', createdAt: 2 },
    { id: 'n3', amount: 3.5, date: monthDay(0, 1), category: 'food', createdAt: 3 }
  ];
  const totalMonth = 153.5;

  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)),
    { v: 3, entries: entriesMonth, checkins: thisMonthCheckins });
  await page.reload();
  eq('笔数 3 笔', await page.textContent('#heroCount'), '3');
  eq('日均 = 支出 ÷ 本月签到天数', await page.textContent('#heroAvg'), moneyStr(totalMonth / signedDays));
  const avgTip = await page.getAttribute('#heroAvgCell', 'title');
  check('提示给出算式与天数', avgTip.indexOf('÷ 本月签到 ' + signedDays + ' 天') >= 0, avgTip);

  // 上个月的签到不参与本月分母
  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)),
    { v: 3, entries: entriesMonth, checkins: thisMonthCheckins.concat([monthDay(1, 5), monthDay(1, 15)]) });
  await page.reload();
  eq('上月签到不影响本月日均', await page.textContent('#heroAvg'), moneyStr(totalMonth / signedDays));

  // 本月一天没签：不能除以 0，显示 —
  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)),
    { v: 3, entries: entriesMonth, checkins: [monthDay(1, 5), monthDay(1, 15)] });
  await page.reload();
  eq('本月无签到显示 —', await page.textContent('#heroAvg'), '—');
  eq('无签到提示文案', await page.getAttribute('#heroAvgCell', 'title'), '本月还没有签到，暂时算不出日均');

  // 只有签到没有支出：¥0.00
  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)),
    { v: 3, entries: [], checkins: thisMonthCheckins });
  await page.reload();
  eq('有签到无支出 → ¥0.00', await page.textContent('#heroAvg'), '¥0.00');

  console.log('\n[23] 消费明细默认折叠 / 展开收起');
  const many = [];
  for (let d = 0; d < 10; d++) {
    for (let i = 0; i < 3; i++) {
      many.push({ id: 'm' + d + i, amount: 10 + d + i, date: dayAdd(-d), time: '1' + i + ':00', category: 'food', note: '记录 ' + d + '-' + i, createdAt: 100 - d * 10 - i });
    }
  }
  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)), { v: 3, entries: many, checkins: [] });
  await page.reload();
  await page.click('.chip[data-range="all"]');
  await page.waitForTimeout(150);

  const previewRows = await page.locator('#recordList .row').count();
  check('默认折叠：只渲染一部分记录', previewRows >= 10 && previewRows < 30, previewRows);
  eq('折叠状态下有切换按钮', await page.locator('[data-toggle-list]').count(), 1);
  eq('初始 aria-expanded=false', await page.getAttribute('[data-toggle-list]', 'aria-expanded'), 'false');
  const foldLabel = await page.textContent('[data-toggle-list]');
  check('按钮写明剩余天数与笔数', /展开其余 \d+ 天 · \d+ 笔/.test(foldLabel), foldLabel);
  const hiddenText = await page.evaluate(() => {
    const total = 30;
    return total - document.querySelectorAll('#recordList .row').length;
  });
  check('隐藏条数与按钮文案一致', foldLabel.indexOf(hiddenText + ' 笔') >= 0, { foldLabel, hiddenText });

  await page.click('[data-toggle-list]');
  await page.waitForTimeout(150);
  eq('展开后 30 条全部渲染', await page.locator('#recordList .row').count(), 30);
  eq('展开后 aria-expanded=true', await page.getAttribute('[data-toggle-list]', 'aria-expanded'), 'true');
  check('展开后按钮变为收起', /收起/.test(await page.textContent('[data-toggle-list]')), await page.textContent('[data-toggle-list]'));
  eq('展开后焦点仍在按钮上', await page.evaluate(() => document.activeElement.hasAttribute('data-toggle-list')), true);

  await page.click('[data-toggle-list]');
  await page.waitForTimeout(150);
  eq('收起后回到预览条数', await page.locator('#recordList .row').count(), previewRows);

  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)), { v: 3, entries: many.slice(0, 3), checkins: [] });
  await page.reload();
  await page.click('.chip[data-range="all"]');
  await page.waitForTimeout(120);
  eq('记录很少时不出现折叠按钮', await page.locator('[data-toggle-list]').count(), 0);

  console.log('\n[24] 按月查看历史账单');
  const ymLabel = off => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - off);
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月';
  };
  const daysInMonthOf = off => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - off + 1);
    d.setDate(0);
    return d.getDate();
  };
  const monthEntries = [
    { id: 'p1', amount: 22.1, date: monthDay(0, 1), category: 'food', note: '本月', createdAt: 4 },
    { id: 'p2', amount: 30, date: monthDay(1, 15), category: 'food', note: '上月火锅', createdAt: 3 },
    { id: 'p3', amount: 268, date: monthDay(1, 20), category: 'shopping', note: '上月超市', createdAt: 2 },
    { id: 'p4', amount: 45, date: monthDay(2, 10), category: 'daily', note: '上上月', createdAt: 1 }
  ];
  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)),
    { v: 3, entries: monthEntries, checkins: [monthDay(0, 1), monthDay(1, 15), monthDay(1, 20)] });
  await page.reload();
  await page.waitForTimeout(150);

  eq('默认停在当前月', await page.textContent('#monthCurrent'), ymLabel(0));
  eq('默认标题为「本月支出」', await page.textContent('#heroLabel'), '本月支出');
  eq('当前月不能再往后翻', await page.evaluate(() => document.getElementById('monthNext').disabled), true);
  eq('有更早记录时可以往前翻', await page.evaluate(() => document.getElementById('monthPrev').disabled), false);
  eq('当前月不显示「回到本月」', await page.isVisible('#monthNow'), false);

  await page.click('#monthPrev');
  await page.waitForTimeout(150);
  eq('翻到上个月', await page.textContent('#monthCurrent'), ymLabel(1));
  eq('顶部标题跟随月份', await page.textContent('#heroLabel'), ymLabel(1) + '支出');
  eq('上月支出合计', await page.textContent('#heroAmount'), '¥298.00');
  eq('日均用该月签到天数', await page.textContent('#heroAvg'), '¥149.00');
  eq('统计卡范围标签跟随', await page.textContent('#statsScope'), ymLabel(1));
  eq('上月记录可见', await page.locator('#recordList .row').count(), 2);
  eq('柱状图按月聚合（4–5 根）', await page.locator('#bars .bar').count(), Math.ceil(daysInMonthOf(1) / 7));
  eq('柱状图标题跟随', await page.textContent('#barsTitle'), ymLabel(1) + '按周支出');
  eq('出现「回到本月」', await page.isVisible('#monthNow'), true);

  await page.click('#monthPrev');
  await page.waitForTimeout(150);
  eq('再往前翻一个月', await page.textContent('#monthCurrent'), ymLabel(2));
  eq('该月支出', await page.textContent('#heroAmount'), '¥45.00');
  eq('该月没签到 → 日均 —', await page.textContent('#heroAvg'), '—');
  eq('翻到最早记录月后左箭头禁用', await page.evaluate(() => document.getElementById('monthPrev').disabled), true);

  await page.click('#monthNow');
  await page.waitForTimeout(150);
  eq('点「回到本月」跳回当前月', await page.textContent('#monthCurrent'), ymLabel(0));
  eq('回到本月后按钮隐藏', await page.isVisible('#monthNow'), false);

  await page.click('#monthPrev');
  await page.waitForTimeout(150);
  await page.click('.chip[data-range="all"]');
  await page.waitForTimeout(150);
  eq('切到全部时范围标签为全部', await page.textContent('#statsScope'), '全部');
  eq('切到全部时月份控件变次要', await page.evaluate(() => document.getElementById('monthNav').classList.contains('is-idle')), true);
  eq('全部范围下 4 条记录', await page.locator('#recordList .row').count(), 4);

  await page.click('#monthPrev');
  await page.waitForTimeout(150);
  eq('在全部里点月份会切回按月', await page.evaluate(() => document.getElementById('monthNav').classList.contains('is-idle')), false);

  console.log('\n[25] P2 打磨：示例入口 / 新记录高亮 / 键盘 / 图表语义');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForTimeout(150);
  eq('空状态有 3 个示例入口', await page.locator('[data-quick]').count(), 3);
  await page.click('[data-quick="3|transport|地铁"]');
  eq('示例填入金额', await page.inputValue('#entryAmount'), '3');
  eq('示例填入备注', await page.inputValue('#entryNote'), '地铁');
  eq('示例选中分类', await page.getAttribute('.cat-pick[data-cat="transport"]', 'aria-checked'), 'true');
  eq('示例给出提示', await page.textContent('#entryTip'), '已填好，点「保存」入账');

  await page.click('#btnSaveEntry');
  await page.waitForTimeout(200);
  eq('新记录只有一条带高亮', await page.locator('#recordList .row.just-added').count(), 1);
  eq('高亮落在最新一条', await page.evaluate(() => {
    const row = document.querySelector('#recordList .row.just-added');
    return row ? row.querySelector('.row-title').textContent : '';
  }), '地铁');

  await page.evaluate(() => document.activeElement.blur());   // 保存后焦点在金额框，先移开
  await page.keyboard.press('/');
  eq('斜杠聚焦搜索框', await page.evaluate(() => document.activeElement.id), 'searchInput');
  await page.keyboard.type('地铁');
  await page.waitForTimeout(320);
  eq('搜索命中 1 条', await page.locator('#recordList .row').count(), 1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  eq('Esc 清空搜索', await page.inputValue('#searchInput'), '');

  const barsA11y = await page.evaluate(() => ({
    role: document.getElementById('bars').getAttribute('role'),
    label: document.getElementById('bars').getAttribute('aria-label')
  }));
  eq('柱状图 role=img', barsA11y.role, 'img');
  check('柱状图有文字摘要', /最高|按周支出/.test(barsA11y.label || ''), barsA11y.label);

  await page.waitForTimeout(1200);
  await page.click('.chip[data-range="all"]');
  await page.waitForTimeout(150);
  eq('1.2 秒后重渲染不再高亮', await page.locator('#recordList .row.just-added').count(), 0);

  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)),
    { v: 3, entries: [], checkins: seed });
  await page.reload();
  await page.locator('#checkinCard').screenshot({ path: path.join(SHOT_DIR, 'checkin-desktop-light.png') });
  await page.screenshot({ path: path.join(SHOT_DIR, 'page-light.png'), fullPage: true });

  console.log('\n[26] 日期与时间排序（最新在前）');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.evaluate((list) => localStorage.setItem('xiaozhangben.v1', JSON.stringify({ v: 3, entries: list, checkins: [] })), [
    { id: 'so1', amount: 10, date: dayAdd(-1), time: '09:00', category: 'food', note: '', createdAt: 1 },
    { id: 'so2', amount: 20, date: dayAdd(-1), time: '21:00', category: 'food', note: '', createdAt: 2 },
    { id: 'so3', amount: 30, date: dayAdd(0), time: '08:00', category: 'food', note: '', createdAt: 3 },
    { id: 'so4', amount: 40, date: dayAdd(0), time: '22:00', category: 'food', note: '', createdAt: 4 }
  ]);
  await page.reload();
  await page.click('.chip[data-range="all"]');
  await page.waitForTimeout(200);

  const dayGroups = await page.evaluate(() => Array.from(document.querySelectorAll('.day-group')).map((g) => ({
    total: g.querySelector('.d-total').textContent.trim(),
    times: Array.from(g.querySelectorAll('.row-sub')).map((x) => x.textContent.trim())
  })));
  eq('两天各成一组', dayGroups.length, 2);
  eq('今天排在前面（30+40）', dayGroups[0] && dayGroups[0].total, '¥70.00');
  eq('昨天排在后面（10+20）', dayGroups[1] && dayGroups[1].total, '¥30.00');
  eq('同一天内时间倒序', dayGroups[0] && dayGroups[0].times, ['22:00', '08:00']);
  eq('前一天时间也倒序', dayGroups[1] && dayGroups[1].times, ['21:00', '09:00']);

  console.log('\n[27] 控制台错误');
  eq('零 JS 报错', errors, []);

  await browser.close();
  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
