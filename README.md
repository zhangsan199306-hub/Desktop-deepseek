# DeepSeek Harness Desktop

[English](README.md) | 中文

基于 [DeepSeek Harness](../../README.md) 的 Windows 桌面端。它封装与 CLI 相同的本地 `dsh web` 服务与官方 Web UI，最终用户无需安装 Node.js、打开终端，也无需输入 `pnpm` / `dsh` 等任何命令。

## 面向最终用户（Windows）

1. 下载 `DeepSeek Harness Desktop-*-win-x64-setup.exe`（由本包打包产出；见下文「打包」，或在发布后使用发布产物）。
2. 运行安装程序（可按提示选择安装目录）。
3. 从开始菜单或桌面快捷方式启动 **DeepSeek Harness Desktop**。

启动时，壳会取得单实例锁，在 Electron `userData` 下拉起内嵌的 Node 22 + `dsh web`，在窗口中打开官方 Web UI，并在托盘退出前保持服务运行。再次启动会聚焦已有窗口。关闭窗口只会隐藏到托盘。

日常使用**不需要**：

- 安装 Node.js 或 pnpm
- 克隆本仓库
- 执行 `pnpm install`、`pnpm run build` 或 `dsh web`
- 为日常使用配置端口、profile 或 shell 脚本

API 密钥等 harness 设置在应用运行后仍走与 DeepSeek Harness 相同的路径（在 Web UI / harness 设置中按惯例配置即可）。

## 壳做什么

| 项 | 行为 |
| --- | --- |
| 界面 | 加载本地 harness 地址上的官方 Web UI（无独立桌面渲染层） |
| 运行时 | 安装包内嵌 Node 22 + 生产态 `@deepseek-ai/dsh` 树 |
| 数据 | `DSH_HOME` 位于 Electron `userData/dsh-home` |
| 工作区 | harness 从用户主目录启动；在 Web UI 中选择目标工作区 |
| 诊断 | 当前启动的输出写入 Electron `userData/logs/desktop.log`；harness 意外退出时显示错误并关闭壳 |
| 托盘 | 关闭即隐藏；**显示窗口** / **退出**（退出时对 harness `SIGTERM`，五秒后强制结束） |

本预览仅提供 Windows NSIS（x64）位于apps\desktop\release
无 macOS 安装包。

## 开发（贡献者）

在仓库根目录：

```sh
pnpm install
pnpm run build
pnpm --filter @deepseek-ai/dsh-desktop run dev
```

若根脚本已接入，也可使用 `pnpm run desktop:dev`。

开发态下壳会启动工作区 `apps/cli/lib/bin.js`，把 `DSH_HOME` 指到 Electron `userData/dsh-home`，以用户主目录作为初始工作目录，并等待 `dsh web: http://127.0.0.1:<port>`。

## 打包（贡献者）

```sh
pnpm run build
pnpm --filter @deepseek-ai/dsh-desktop run pack:win   # Windows NSIS .exe → apps/desktop/release/
```

`stage-runtime` 会为当前平台下载 Node 22.x，按照官方 `SHASUMS256.txt` 校验归档（若已有二进制则复用，除非传入 `--refresh-node`），并用与 Python SDK 运行时相同的 `--legacy` 提升式生产部署将 `@deepseek-ai/dsh` 布署到 `resources/runtime/`。随后它会覆盖该 CLI 闭包中的每个工作区包，以便 Cordis 按包名解析 web profile，提升不存在版本冲突的嵌套依赖，并移除 TypeScript 声明与 source map，确保 Windows 未启用长路径支持时 NSIS 仍能解压运行时。暂存结束前会启动 `node` + `lib/bin.js web --port 0`，必须打印 `dsh web: http://127.0.0.1:<port>`，否则失败。代码签名为可选项。

## 已知限制

- 运行时按宿主机 OS/架构暂存；默认 CI 不构建桌面产物。
- 本预览不提供 macOS 安装包。
