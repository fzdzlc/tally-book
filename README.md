# 小账本

本地记账与日常计划工具，提供 Windows 桌面版和 Android 手机版。不需要注册，账目只保存在你自己的电脑或手机里，不上传到任何服务器；只有检查更新、下载更新以及同一 Wi-Fi 或个人热点下的手机共用会建立网络连接。

## 下载

- Windows：从 [Releases](https://github.com/fzdzlc/tally-book/releases/latest) 下载 `tally-book-setup-<版本号>.exe`
- Android：从 [Releases](https://github.com/fzdzlc/tally-book/releases/latest) 下载 `tally-book-<版本号>.apk`

每个版本都会附上安装包的 SHA-256 校验值，写在该版本的发布说明里。

## 功能

- **记账**：金额支持加减算式（如 `12+8-3`），按时间 / 分类 / 关键词筛选，明细行尾可直接编辑或删除
- **统计**：概览与环比上月、分类占比，趋势图自动按日 / 周 / 月聚合
- **签到**：按账目日期自动签到，可看连续天数、最长连续与热力图
- **计划**：进度链、创建→完成时间轴、完成提示音，大屏下左侧输入、右侧清单
- **主题**：跟随系统 / 浅色 / 深色，整套 iOS 液态玻璃配色
- **设置**：Windows 开机自启、关闭确认、任务完成音效与音量
- **数据**：导出导入备份；手机与电脑可在同一 Wi-Fi 或个人热点下共用电脑上的唯一账本
- **更新**：Windows 应用内检查并安装更新，Android 启动检查 GitHub 最新版并下载 APK

## 文档

- [使用说明.md](使用说明.md)：安装、数据位置、备份恢复、手机共用，以及开发与打包流程
- 历史改动：每个版本都有对应的 `发布说明-v<版本号>.md`，也汇总在 [Releases](https://github.com/fzdzlc/tally-book/releases)

## 提醒

- Windows 安装包未购买商业代码签名证书，SmartScreen 可能提示「未知发布者」，请确认文件来自本项目 Releases。
- Android 版使用调试签名，未上架应用商店；安装时需允许「安装未知应用」，系统可能提示未知来源。
