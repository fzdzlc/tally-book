/* UI 质量检查：多宽度溢出、关键对比度、空状态截图 */
'use strict';
const { chromium } = require('playwright-core');
const { pathToFileURL } = require('url');
const path = require('path');

const APP = pathToFileURL(path.join(__dirname, '..', 'dist', '小账本-增加签到版本.html')).href;
const OUT = path.join(__dirname, '..', 'shots') + path.sep;

const pad2 = n => (n < 10 ? '0' + n : '' + n);
const iso = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
const dayAdd = n => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
const NOTES = [['food', 38, '午饭 · 公司楼下'], ['transport', 12, '地铁'], ['shopping', 268, '超市采购'],
  ['daily', 45.5, '纸巾洗衣液'], ['fun', 89, '电影票'], ['comm', 39, '话费充值'], ['food', 22, '早餐'],
  ['transport', 28, '打车回家'], ['study', 129, '技术书'], ['food', 66, '晚饭 · 火锅'],
  ['medical', 88, '感冒药'], ['home', 1800, '房租'], ['gift', 200, '同事婚礼'], ['other', 15, '快递费'],
  ['food', 31, '外卖']];
function makeEntries() {
  const list = []; let k = 0;
  for (let day = 0; day < 21; day++) {
    const count = day % 4 === 0 ? 3 : (day % 3 === 0 ? 2 : 1);
    for (let i = 0; i < count; i++) {
      const [category, amount, note] = NOTES[k % NOTES.length];
      list.push({ id: 'x' + k, amount: amount + (k % 5), date: dayAdd(-day), time: '10:00', category, note, createdAt: Date.now() - day * 86400000 - k });
      k++;
    }
  }
  return list;
}

const CONTRAST_HELPERS = `
  window.__lum = rgb => {
    const [r, g, b] = rgb.match(/\\d+/g).slice(0, 3).map(v => {
      const x = Number(v) / 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  window.__contrast = (fg, bg) => {
    const a = window.__lum(fg), b = window.__lum(bg);
    return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100;
  };
  window.__pairs = () => {
    const pick = (sel, prop) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      let bg = cs.backgroundColor, node = el;
      while (bg === 'rgba(0, 0, 0, 0)' && node.parentElement) { node = node.parentElement; bg = getComputedStyle(node).backgroundColor; }
      return { label: sel, fg: cs[prop || 'color'], bg };
    };
    const map = {
      '正文': pick('.row-title'),
      '次要文字': pick('.row-sub'),
      '说明文字': pick('.card-sub'),
      '主按钮': pick('#btnSaveEntry'),
      '选中筛选': pick('.chip[aria-pressed="true"]'),
      '签到格': pick('#checkinGrid .ck-cell.is-on'),
      '头部标签': pick('.hero-label'),
      'hero 徽标': pick('.hero-chip'),
      '图例数值': pick('.legend .l-val')
    };
    const out = {};
    Object.keys(map).forEach(k => {
      const v = map[k];
      if (!v) { out[k] = null; return; }
      out[k] = { ratio: window.__contrast(v.fg, v.bg), fg: v.fg, bg: v.bg };
    });
    return out;
  };
`;

(async () => {
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  const entries = makeEntries();
  const checkins = []; for (let i = 0; i < 9; i++) checkins.push(dayAdd(-i));

  console.log('\n[宽度 320-1440 横向溢出]');
  for (const w of [320, 360, 390, 414, 560, 768, 900, 1024, 1280, 1440]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(APP);
    await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)), { v: 3, entries, checkins });
    await page.reload();
    await page.waitForTimeout(120);
    const m = await page.evaluate(() => ({
      sw: document.documentElement.scrollWidth,
      cw: document.documentElement.clientWidth
    }));
    console.log('  ' + (m.sw <= m.cw + 1 ? '✓' : '✗') + ' ' + w + 'px → scrollWidth ' + m.sw);
    if (w === 768) await page.screenshot({ path: OUT + 'audit-768.png', fullPage: false });
    await ctx.close();
  }

  console.log('\n[浅色对比度]');
  let ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  let page = await ctx.newPage();
  await page.goto(APP);
  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)), { v: 3, entries, checkins });
  await page.reload();
  await page.addScriptTag({ content: CONTRAST_HELPERS });
  const light = await page.evaluate(() => window.__pairs());
  for (const k of Object.keys(light)) {
    const v = light[k];
    console.log('  ' + (v && v.ratio >= 4.5 ? '✓' : '·') + ' ' + k + ' ' + (v ? v.ratio + ':1' : 'n/a'));
  }
  await page.locator('#checkinCard').screenshot({ path: OUT + 'final-checkin-light.png' });
  await ctx.close();

  console.log('\n[深色对比度]');
  ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  page = await ctx.newPage();
  await page.goto(APP);
  await page.evaluate(d => localStorage.setItem('xiaozhangben.v1', JSON.stringify(d)), { v: 3, entries, checkins });
  await page.reload();
  await page.addScriptTag({ content: CONTRAST_HELPERS });
  const dark = await page.evaluate(() => window.__pairs());
  for (const k of Object.keys(dark)) {
    const v = dark[k];
    console.log('  ' + (v && v.ratio >= 4.5 ? '✓' : '·') + ' ' + k + ' ' + (v ? v.ratio + ':1' : 'n/a'));
  }
  await page.screenshot({ path: OUT + 'final-desktop-dark.png' });
  await ctx.close();

  console.log('\n[空状态]');
  ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  page = await ctx.newPage();
  await page.goto(APP);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForTimeout(200);
  await page.screenshot({ path: OUT + 'final-empty.png', fullPage: true });
  await ctx.close();

  await browser.close();
})();
