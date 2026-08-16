# DeepSeek Harness Desktop

English | [中文](README.zh.md)

Windows desktop app for [DeepSeek Harness](../../README.md). It wraps the same local `dsh web` service and official Web UI that the CLI starts, so end users never install Node.js, open a terminal, or type `pnpm` / `dsh` commands.

## For end users (Windows)

1. Download `DeepSeek Harness Desktop-*-win-x64-setup.exe` (built from this package; see Packaging below, or take a release artifact when published).
2. Run the installer (choose an install folder if prompted).
3. Launch **DeepSeek Harness Desktop** from the Start menu or desktop shortcut.

On launch the shell acquires a single-instance lock, starts a bundled Node 22 + `dsh web` under Electron `userData`, opens the official Web UI in the app window, and keeps the service running until you Quit from the tray. A second launch focuses the existing window. Closing the window only hides to the tray.

You do **not** need to:

- install Node.js or pnpm
- clone this repository
- run `pnpm install`, `pnpm run build`, or `dsh web`
- configure ports, profiles, or shell scripts for day-to-day use

API keys and other harness settings still use the same paths as DeepSeek Harness once the app is running (configure inside the Web UI / harness settings as usual).

## What the shell does

| Concern | Behavior |
| --- | --- |
| UI | Official Web UI at the local harness URL (no separate desktop renderer) |
| Runtime | Bundled Node 22 + production `@deepseek-ai/dsh` tree in the installer |
| Data | `DSH_HOME` under Electron `userData/dsh-home` |
| Workspace | The harness starts in the user's home directory; select the intended workspace in the Web UI |
| Diagnostics | Current-launch output at Electron `userData/logs/desktop.log`; an unexpected harness exit shows an error and closes the shell |
| Tray | Hide on close; **Show window** / **Quit** (Quit stops harness with `SIGTERM`, force-kill after five seconds) |

This preview ships **Windows NSIS (x64) only** — no portable exe and no macOS installer.

## Development (contributors)

From the repository root:

```sh
pnpm install
pnpm run build
pnpm --filter @deepseek-ai/dsh-desktop run dev
```

Or `pnpm run desktop:dev` when the root script is present.

In development the shell spawns workspace `apps/cli/lib/bin.js`, sets `DSH_HOME` under Electron `userData/dsh-home`, uses the user's home directory as the initial working directory, and waits for `dsh web: http://127.0.0.1:<port>`.

## Packaging (contributors)

```sh
pnpm run build
pnpm --filter @deepseek-ai/dsh-desktop run pack:win   # Windows NSIS .exe → apps/desktop/release/
```

`stage-runtime` downloads Node 22.x for the current platform, verifies the archive against the official `SHASUMS256.txt` (and reuses an already-staged binary unless `--refresh-node`), and deploys `@deepseek-ai/dsh` with the same `--legacy` hoisted production flags as the Python SDK runtime. It then overlays every workspace package in that CLI closure so Cordis can resolve the web profile by package name, hoists non-conflicting nested dependencies, and removes TypeScript declarations and source maps so NSIS can extract the runtime when Windows long-path support is disabled. Staging fails unless the staged `node` + `lib/bin.js web --port 0` prints `dsh web: http://127.0.0.1:<port>`. Code signing is optional.

## Known limitations

- Packaged runtimes are staged per host OS/arch; CI does not build desktop artifacts by default.
- This preview does not ship a Windows portable exe or a macOS installer.
