# 仓库指南

## 项目结构与模块组织
`小账本` 是 Windows Electron 应用。`桌面端/` 包含主进程、预加载桥、更新器、数据目录解析器和渲染页面。可编辑界面源码位于 `桌面端/页面源码/`：`页面.html`、`资源/样式.css` 和 `资源/脚本.js`。Electron 加载由构建生成且已跟踪的 `桌面端/页面/小账本.html`。`桌面工具/` 存放构建、回归、打包与发布校验脚本。根目录 Markdown 文件包括中文使用说明和版本发布说明。

## 构建、测试与开发命令
需要 Node.js >= 22.12.0。
- `npm install` 安装依赖。
- `npm run build:ui` 将 CSS/JS 内联进单文件页面。
- `npm start` 重新构建 UI 并启动 Electron。
- `npm test` 运行 Node 回归、更新器和数据目录测试。
- `npm run test:desktop-close` 测试关闭确认和托盘行为。
- `npm run test:desktop` 运行 Electron 冒烟测试。
- `npm run test:all` 运行主要测试套件；先构建 UI。
- `npm run test:browser` 对隔离 Edge 的 `9223` 端口运行 CDP 浏览器测试；可用 `TALLY_DEBUG_PORT` 覆盖。
- `npm run package:win` 生成并校验 `发布包/` 中的 NSIS 安装包。
- `npm run publish:win` 发布到 GitHub；必须获得明确批准。

## 代码风格与命名约定
使用两空格缩进、分号、单引号和 `'use strict';`。沿用现有 `var` 与函数声明风格。函数、变量和 DOM ID 使用 `camelCase`；常量使用 `UPPER_SNAKE_CASE`。产品文件、注释和界面文案使用清晰的中文名称。复用 `:root` 中的 CSS 自定义属性，避免硬编码颜色和间距。项目未配置格式化器或 linter。

## 测试指南
测试使用 Node 的 `assert` 和自定义运行器，不依赖外部框架。用例名使用行为导向的中文句子，例如 `损坏账本禁止覆盖并保留原始数据`。每个行为变更都要补回归覆盖，尤其是数据结构迁移、保存冲突、导入回滚和 XSS 转义。UI 变更需检查桌面和 390px 手机布局。先运行最相关的测试，再运行 `npm run test:all`。

## 提交与拉取请求指南
使用 Conventional Commit 前缀，中文摘要保持简洁：`feat:`、`feat(ui):`、`fix:`、`refactor:`、`docs:`、`chore:`。提交应聚焦单一改动。仓库没有 PR 模板；PR 需说明行为和数据影响，列出执行的测试命令与结果，关联 issue，UI 改动附前后截图。发布时更新 `package.json` 并新增 `发布说明-v<version>.md`。不要提交 `node_modules/`、`发布包/` 或 `.npm-cache/`。

## 生成文件与数据安全
不要直接编辑 `桌面端/页面/小账本.html`。修改 `桌面端/页面源码/`，重新构建，并将生成文件与源码一起提交。保持备份结构 `v: 4`、v3 迁移、重复 ID 处理和账本损坏锁定逻辑。保持 `nodeIntegration: false`、`contextIsolation: true` 和 `sandbox: true`。
