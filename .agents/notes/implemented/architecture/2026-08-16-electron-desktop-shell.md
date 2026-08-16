# Agent Note: Electron shell for the official Web UI

Status: implemented

English | [中文](2026-08-16-electron-desktop-shell.zh.md)

## Problem

End users need a native desktop entry for local DeepSeek Harness without installing Node.js or running `dsh` on the command line. The desktop presentation must stay aligned with the official Web UI.

## Decision

`apps/desktop` (`@deepseek-ai/dsh-desktop`) is an Electron shell that:

- Spawns a child `dsh web --port 0` using a bundled Node 22 binary in packaged builds, or the workspace-built `apps/cli/lib/bin.js` in development.
- Holds Electron's single-instance lock so one `DSH_HOME` has one Desktop-owned harness process.
- Isolates harness state with `DSH_HOME` under Electron `userData/dsh-home` and starts the harness in the user's home directory.
- Treats stdout ready line `dsh web: http://127.0.0.1:<port>` as the only bind contract (same as CLI smoke tests).
- Loads that URL in `BrowserWindow`, preserving the official SPA and `/api` behavior without a separate desktop renderer.
- Writes current-launch harness output to `userData/logs/desktop.log`; an unexpected post-ready exit reports the termination and closes the shell.
- Keeps a Windows tray icon: hide-on-close, Show restores the window, and Quit stops the child with `SIGTERM` then force-kill after five seconds. The icon uses an opaque BGRA bitmap so Windows notification-area scaling cannot produce a transparent result.
- Packages with electron-builder as **Windows NSIS only** (no portable exe, no macOS DMG in this preview). Runtime staging is an explicit `stage-runtime` step, not part of the default repository `pnpm run build`: it verifies the downloaded Node archive against the official SHA-256 manifest, deploys `@deepseek-ai/dsh` (legacy hoisted production deploy plus a workspace-package overlay) into `resources/runtime/dsh`, hoists non-conflicting nested packages, removes compile-time metadata to stay within legacy Windows path limits, and refuses to finish unless that tree's `dsh web --port 0` prints the ready line.

Harness product packages under `packages/` and the official SPA are not modified for this shell.

## Alternatives considered

### Why not Tauri?

Tauri is lighter, but this product must ship and spawn a Node-based `dsh web` without asking the user to install Node. Electron already provides a Node-capable main process and a straightforward child-process story; Tauri would still require a sidecar Node runtime and extra packaging. The first desktop cut optimizes for spawn/embed reliability over installer size.

### Why not embed Chromium only and require a system `dsh`?

That reintroduces CLI/Node setup for the operator and breaks the “double-click install” requirement.

### Why not maintain a separate desktop renderer?

A second renderer duplicates official client behavior, presents a partial feature set, and requires a separate navigation path. Loading the official SPA gives desktop users the same controls and updates as `dsh web`.

### Why not deploy `dsh-jsonrpc-agent-pkg` as the desktop Node closure?

That package is the Python SDK / single-exe plugin set, not the `dsh web` CLI. Copying `apps/cli/lib` into it still omits web-app, host, and client packages the web profile loads by name. The desktop runtime deploys `@deepseek-ai/dsh` and overlays that CLI's workspace closure instead.

### Why not reuse `file://` + IPC fetch as the long-term Electron plan in the GUI layering note?

The layering note reserves a future Electron client that loads built files over `file://` and impersonates fetch over IPC without `dsh-host-webserver`. This shell keeps spawning `dsh web` so its presentation is the official UI. A later migration to the IPC carrier can replace the child HTTP server while preserving that presentation.

## Consequences

- Desktop gains a private shell and packaging scripts; default CI remains unchanged unless a future lane opts in.
- UI behavior and available controls come from the official web profile rather than desktop-owned React code.
- Operators still configure API keys through the same harness credential/settings paths once the service is up.
- This preview does not produce a Windows portable exe or a macOS installer.
