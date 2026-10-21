# 项目长期记忆 · 小账本

## 交付形态
- 项目根目录**只保留** `小账本-增加签到版本.html`（用户 2026-10-20 从 `小账本-单文件版.html` 重命名），双击即用、零外链、数据存 localStorage（key `xiaozhangben.v1`）。
- 该文件由构建生成，**不要直接编辑根目录那份**。
- `README.md` 是版本记录，写法保持极简：每版一两行说清主要功能，不要长列表/不要指标数字（用户明确要求「不要说这么多」）。

## 源码与构建（重要）
- 可编辑源码在 **`.workbuddy/build/`**：`index.html` + `assets/style.css` + `assets/app.js` + `tools/build-standalone.js`。
- 改动流程：
  1. 改 `.workbuddy/build/` 下的源码
  2. `cd .workbuddy/build && node tools/build-standalone.js`
  3. `cp 小账本-单文件版.html "D:/Github_Warehouse/tally-book/小账本-增加签到版本.html"`（构建脚本只输出到自己目录）
- 历史备份快照：`.workbuddy/backup/source-{ocr,manual}-20261017/`（勿删）。

## 设计系统（v2.3.0 起，2026-10-21）
- 风格：**暖纸 paper & ink**。底 `#f4efe6`、面 `#fffcf6`、墨 `#241f19`；品牌松石绿 `#17695f`；点缀陶土橙 `#a1491f`。
- 深色：底 `#14110d`、面 `#1c1814`、品牌 `#48bfa4`，`--on-brand: #0b211c`。
- 令牌：字号 `--fs-3xs..xl` + `--fs-display`；圆角 `--r-xs/sm/md/lg/xl/pill`；间距 `--sp-1..6`；动效 `--ease`(cubic-bezier(.22,1,.36,1)) + `--dur`。
- **品牌色上的文字一律用 `var(--on-brand)`**，不要写 `#fff`（深色下对比度只有 2:1）。
- `:root` 保留 `color-scheme: light dark`；实际生效的 color-scheme 由 JS 按主题写行内样式。

## 主题系统（v2.4.0 起）
- `<html class="is-dark">` 切换深浅令牌（**不要再用 `@media (prefers-color-scheme: dark)`**）；`data-theme` 只是状态标记。
- 模式：`auto` / `light` / `dark` / `custom`；存储 key **`xiaozhangben.theme.v1`**（独立于账本 `xiaozhangben.v1`）。
- 自定义：只让用户选 4 个颜色，`deriveCustom()` 推导其余变量，并对 `--text/--muted/--on-brand` 做对比度兜底（必要时退回纯黑/纯白）。
- 首屏防闪：`<head>` 内联脚本先套 `is-dark` + 已保存的 `vars`；颜色推导只在 app.js 跑一次并回写。
- 入口：顶栏 `#btnTheme` + 弹层 `#themePop`（点外部/Esc 关闭，方向键切换）。


## 响应式约定
- 断点：980（双栏→单列）/ 720（手机）/ 420（窄屏）。
- 单列时用 `display:contents` 拍平 `.col-main/.col-side`，靠 `order` 排序：记一笔→签到→明细→统计→数据→帮助。
- `.layout` 单列时必须 `align-items: stretch`；`.card` 必须 `min-width: 0`，否则内部横滑筛选条会把整页撑宽。
- 721–980 区间签到卡内部两栏（`grid-template-columns: 360px 1fr`）。

## 代码约定
- 原生 ES5（`var` / `function`）+ IIFE，无框架无构建依赖；中文注释。
- 分块渲染走 `safeRender(label, fn)`，单块异常不拖垮整页。
- 日期比较用字符串 `YYYY-MM-DD`；跨天加减用 `Date.UTC` 运算的 `dayAdd/dayDiff`（避开夏令时偏移）。

## 日期处理约定
- 记录里的 `date` 字段**可能不是**标准 ISO（历史导入/手工数据），统一用 `parseEntryDate()` 解析：
  支持 `YYYY-MM-DD` / `YYYY/M/D` / `YYYY年M月D日` / 带时间 / 8 位数字 / 10-13 位时间戳 / 仅月日（按最近一次归年）。
- 列表筛选、排序、分组、统计一律用 `entryDate()` 的解析结果比较，不要直接比较 `e.date` 字符串。
- 签到、补签只认解析后的 `YYYY-MM-DD`；未来日期跳过，早于 2000 年判为异常。

## 测试
- `.workbuddy/build/test-checkin.js`：108 项功能回归（签到 + 补签），**用例全部用相对日期**，不要写死某一天。
- `.workbuddy/build/test-theme.js`：71 项主题回归（跟随系统 / 手动切换 / 持久化 / 自定义 / 对比度 fuzz / 弹层交互）。
- `.workbuddy/build/audit-ui.js`：10 档宽度横向溢出 + 浅深对比度体检 + 空状态截图。
- 运行：`NODE_PATH=C:/Users/lenovo/.workbuddy/binaries/node/workspace/node_modules node .workbuddy/build/test-checkin.js`
- 截图输出到 `.workbuddy/build/shots/`。

## 版本
- v2.0.0 纯手动记账；v2.1.0 每日签到（存储 `v: 3`）；v2.2.0 历史补签；v2.3.0（2026-10-21）UI 重构；v2.4.0（2026-10-21）主题切换。
