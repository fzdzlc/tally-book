# 项目长期记忆 · 小账本

## 交付形态
- 项目根目录**只保留** `小账本-单文件版.html`（用户明确要求「只保留单文件版」），双击即用、零外链、数据存 localStorage（key `xiaozhangben.v1`）。
- 单文件版由构建生成，**不要直接编辑根目录那份**。

## 源码与构建（重要）
- 可编辑源码在 **`.workbuddy/build/`**：`index.html` + `assets/style.css` + `assets/app.js` + `tools/build-standalone.js`。
  它由 `.workbuddy/backup/source-manual-20261017/` 还原而来，并已验证可 1:1 复现线上单文件。
- 改动流程：
  1. 改 `.workbuddy/build/` 下的源码
  2. `cd .workbuddy/build && node tools/build-standalone.js`
  3. `cp 小账本-单文件版.html ../../小账本-单文件版.html`（构建脚本只输出到自己目录）
- 历史备份快照：`.workbuddy/backup/source-{ocr,manual}-20261017/`（勿删）。

## 代码约定
- 原生 ES5（`var` / `function`）+ IIFE，无框架无构建依赖；中文注释。
- 分块渲染走 `safeRender(label, fn)`，单块异常不拖垮整页。
- 主题色走 CSS 变量，深浅色自动适配；品牌色上的文字用 `var(--panel)` 保证两套主题都有对比度。
- 日期比较用字符串 `YYYY-MM-DD`；跨天加减用 `Date.UTC` 运算的 `dayAdd/dayDiff`（避开夏令时偏移）。

## 测试
- `.workbuddy/build/test-checkin.js`：playwright-core + 本机 Edge（`C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`），跑 `file://` 真机回归。
  运行：`NODE_PATH=C:/Users/lenovo/.workbuddy/binaries/node/workspace/node_modules node .workbuddy/build/test-checkin.js`
- 截图输出到 `.workbuddy/build/shots/`。

## 版本
- v2.0.0 起为纯手动记账；v2.1.0（2026-10-20）新增每日签到，本地存储 `v: 3`；v2.2.0（2026-10-20）新增历史补签。

## 日期处理约定
- 记录里的 `date` 字段**可能不是**标准 ISO（历史导入/手工数据），统一用 `parseEntryDate()` 解析：
  支持 `YYYY-MM-DD` / `YYYY/M/D` / `YYYY年M月D日` / 带时间 / 8 位数字 / 10-13 位时间戳 / 仅月日（按最近一次归年）。
- 列表筛选、排序、分组、统计一律用 `entryDate()` 的解析结果比较，不要直接比较 `e.date` 字符串。
- 签到、补签只认解析后的 `YYYY-MM-DD`；未来日期跳过，早于 2000 年判为异常。
