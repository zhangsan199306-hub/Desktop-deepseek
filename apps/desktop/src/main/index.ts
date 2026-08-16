/**
 * Electron main process: official Web UI window, tray, and harness lifecycle.
 * @module
 */

import { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage } from 'electron'
import { join } from 'node:path'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import {
  resolveHarnessLaunchPaths,
  startHarness,
  type HarnessProcess,
  type HarnessTermination,
} from './harness-process.ts'
import { createTrayBitmap, TRAY_ICON_SIZE } from './tray-bitmap.ts'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let harness: HarnessProcess | null = null
let quitting = false
let quitCleanup: Promise<void> | null = null
let logPath = ''

/** Append one timestamped line to the current Desktop launch log. */
function log(message: string): void {
  const line = `${new Date().toISOString()} ${message}\n`
  try {
    appendFileSync(logPath, line, 'utf8')
  } catch (error) {
    console.error(`Failed to write Desktop log ${logPath}:`, error)
  }
}

/** Describe a child termination for logs and user diagnostics. */
function describeTermination(termination: HarnessTermination): string {
  if (termination.kind === 'error') return termination.error.message
  return `code=${termination.code}, signal=${termination.signal}`
}

/**
 * Stop the harness and exit, same path as the tray Quit item.
 */
function requestQuit(): void {
  quitting = true
  app.quit()
}

/**
 * Create the primary BrowserWindow (hidden until harness is ready).
 * @returns The created window.
 */
function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    win.hide()
  })
  return win
}

/**
 * Build the tray context menu.
 * @returns Tray menu.
 */
function buildTrayMenu(): Menu {
  return Menu.buildFromTemplate([
    {
      label: 'Show window',
      click: () => {
        mainWindow?.show()
        mainWindow?.focus()
      },
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        requestQuit()
      },
    },
  ])
}

/**
 * Create an opaque 16×16 BGRA tray bitmap that remains visible on Windows.
 * @returns Native image for the tray.
 */
function trayIcon(): Electron.NativeImage {
  const image = nativeImage.createFromBitmap(createTrayBitmap(), {
    width: TRAY_ICON_SIZE,
    height: TRAY_ICON_SIZE,
    scaleFactor: 1,
  })
  if (image.isEmpty()) throw new Error('Failed to create Windows tray icon')
  return image
}

/**
 * Register the quit bridge used by the packaged lifecycle smoke.
 */
function registerIpc(): void {
  ipcMain.handle('desktop:quit', (_event, delayMs: unknown) => {
    if (!Number.isSafeInteger(delayMs) || Number(delayMs) < 0 || Number(delayMs) > 10_000) {
      throw new Error('desktop:quit delay must be an integer from 0 through 10000')
    }
    setTimeout(requestQuit, Number(delayMs))
  })
}

/**
 * Boot harness, window, and tray after Electron is ready.
 */
async function boot(): Promise<void> {
  const userData = app.getPath('userData')
  const dshHome = join(userData, 'dsh-home')
  const logs = join(userData, 'logs')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(logs, { recursive: true })
  logPath = join(logs, 'desktop.log')
  writeFileSync(logPath, '', 'utf8')
  log(`Desktop starting; DSH_HOME=${dshHome}`)

  const paths = resolveHarnessLaunchPaths(
    app.getAppPath(),
    process.resourcesPath,
    app.isPackaged,
  )

  // Prefer a real Node binary when the launcher is Electron itself.
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (paths.nodePath === process.execPath && !app.isPackaged) {
    env.ELECTRON_RUN_AS_NODE = '1'
  } else {
    delete env.ELECTRON_RUN_AS_NODE
  }

  harness = await startHarness({
    paths,
    dshHome,
    cwd: app.getPath('home'),
    env,
    onOutput: (stream, line) => {
      log(`[harness:${stream}] ${line}`)
    },
  })
  const activeHarness = harness
  log(`Harness ready at ${activeHarness.url}`)
  void activeHarness.done.then((termination) => {
    if (quitting || harness !== activeHarness) return
    harness = null
    const detail = describeTermination(termination)
    log(`Harness stopped unexpectedly: ${detail}`)
    dialog.showErrorBox(
      'DeepSeek Harness stopped',
      `The local harness stopped unexpectedly (${detail}). See ${logPath}`,
    )
    requestQuit()
  })

  registerIpc()
  mainWindow = createWindow()
  await mainWindow.loadURL(harness.url)
  mainWindow.show()

  tray = new Tray(trayIcon())
  tray.setToolTip('DeepSeek Harness Desktop')
  tray.setContextMenu(buildTrayMenu())
  tray.on('click', () => {
    mainWindow?.show()
    mainWindow?.focus()
  })
}

if (!app.requestSingleInstanceLock()) {
  quitting = true
  app.quit()
} else {
  app.on('second-instance', () => {
    mainWindow?.show()
    mainWindow?.focus()
  })
  void app.whenReady().then(boot).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    log(`Desktop failed to start: ${message}`)
    dialog.showErrorBox('DeepSeek Harness Desktop failed to start', `${message}\n\nLog: ${logPath}`)
    requestQuit()
  })
}

app.on('window-all-closed', () => {
  // Keep the tray-resident process alive on all platforms until Quit.
})

app.on('before-quit', () => {
  quitting = true
})

app.on('will-quit', (event) => {
  if (quitCleanup === null && harness === null) return
  event.preventDefault()
  if (quitCleanup !== null) return
  const active = harness
  harness = null
  quitCleanup = active?.stop() ?? Promise.resolve()
  void quitCleanup.finally(() => {
    log('Desktop stopped')
    app.exit(0)
  })
})
