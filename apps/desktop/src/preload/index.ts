/**
 * Preload bridge used by packaged lifecycle verification.
 * @module
 */

import { contextBridge, ipcRenderer } from 'electron'

/** Desktop shell API available on `window.dshDesktop`. */
export interface DshDesktopApi {
  /** Quit the shell and stop the harness child, same as the tray Quit item. */
  quit: (delayMs?: number) => Promise<void>
}

const api: DshDesktopApi = {
  quit: (delayMs = 0) => ipcRenderer.invoke('desktop:quit', delayMs),
}

contextBridge.exposeInMainWorld('dshDesktop', api)
