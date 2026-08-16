# Agent Note: 承载官方 Web UI 的 Electron 壳

Status: implemented

[English](2026-08-16-electron-desktop-shell.md) | 中文

## Problem

最终用户需要原生桌面入口来使用本地 DeepSeek Harness，且不应安装 Node.js 或在命令行运行 `dsh`。桌面界面必须与官方 Web UI 保持一致。

## Decision

`apps/desktop`（`@deepseek-ai/dsh-desktop`）是一个 Electron 壳，它：

- 在打包构建中用内嵌的 Node 22 二进制、在开发态用工作区已构建的 `apps/cli/lib/bin.js`，拉起子进程 `dsh web --port 0`。
- 持有 Electron 单实例锁，使一个 `DSH_HOME` 只对应一个由桌面壳管理的 harness 进程。
- 用 Electron `userData/dsh-home` 作为 `DSH_HOME`，与命令行用户主目录隔离，并从用户主目录启动 harness。
- 仅以 stdout 就绪行 `dsh web: http://127.0.0.1:<port>` 作为绑定契约（与 CLI 冒烟测试相同）。
- 在 `BrowserWindow` 中加载该 URL，保留官方 SPA 与 `/api` 行为，不维护独立的桌面渲染层。
- 把当前启动的 harness 输出写入 `userData/logs/desktop.log`；就绪后的意外退出会报告结束状态并关闭壳。
- 提供 Windows 托盘图标：关闭即隐藏，Show 恢复窗口，退出时对子进程 `SIGTERM`，五秒后强制结束。图标使用不透明 BGRA 位图，避免 Windows 通知区域缩放得到全透明结果。
- 用 electron-builder 打包为 **仅 Windows NSIS**（本预览不产出便携版 exe 与 macOS DMG）。运行时暂存是显式的 `stage-runtime` 步骤，不进入仓库默认 `pnpm run build`：它根据官方 SHA-256 清单校验下载的 Node 归档，将 `@deepseek-ai/dsh`（legacy 提升式生产部署，外加工作区包覆盖）写入 `resources/runtime/dsh`，提升不存在版本冲突的嵌套包，移除编译期元数据以满足 Windows 传统路径长度限制，并且仅当该树的 `dsh web --port 0` 打出就绪行时才结束。

本壳不修改 `packages/` 下的 harness 产品包与官方 SPA。

## Alternatives considered

### 为什么不用 Tauri？

Tauri 更轻，但本产品必须在用户未安装 Node 的情况下分发并拉起基于 Node 的 `dsh web`。Electron 已提供可用的 Node 主进程与子进程模型；Tauri 仍需 sidecar Node 与额外打包。首个桌面版本优先保证拉起/嵌入可靠性，而非安装包体积。

### 为什么不只内嵌 Chromium并要求系统已有 `dsh`？

那会重新引入命令行/Node 安装步骤，破坏“双击安装即用”的要求。

### 为什么不维护独立的桌面渲染层？

第二套渲染层会重复官方客户端行为，只提供部分功能，并需要独立导航入口。直接加载官方 SPA 可让桌面用户获得与 `dsh web` 相同的控件和更新。

### 为什么不把 `dsh-jsonrpc-agent-pkg` 当作桌面 Node 闭包来部署？

该包是 Python SDK / 单文件 exe 的插件集合，不是 `dsh web` CLI。即使把 `apps/cli/lib` 拷进去，仍缺少 web profile 按包名加载的 web-app、host 与 client 包。桌面运行时改为部署 `@deepseek-ai/dsh`，并覆盖该 CLI 的工作区闭包。

### 为什么不直接采用 GUI 分层笔记中的 `file://` + IPC fetch 长期方案？

该笔记为未来 Electron 客户端预留了经 `file://` 加载构建产物、经 IPC 伪装 fetch、从而不复用 `dsh-host-webserver` 的路径。本壳继续拉起 `dsh web`，使桌面界面保持为官方 UI。日后迁到 IPC 承载时可替换子进程 HTTP 服务器，同时保留这一界面。

## Consequences

- 桌面侧新增私有壳与打包脚本；除非未来流水线显式接入，默认 CI 保持不变。
- UI 行为和可用控件来自官方 web profile，而不是桌面侧 React 代码。
- 服务起来后，操作者仍通过同一套 harness 凭据/设置路径配置 API 密钥。
- 本预览不产出 Windows 便携版 exe，也不产出 macOS 安装包。
