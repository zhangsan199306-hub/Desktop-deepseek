/**
 * Ready-line parsing and harness child-process lifecycle for the desktop shell.
 * @module
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Matches the official web-app ready announcement. */
export const READY_URL_PATTERN = /dsh web: (http:\/\/127\.0\.0\.1:\d+)\b/u

/** How the desktop shell locates Node + the dsh bin. */
export interface HarnessLaunchPaths {
  /** Absolute path to the Node executable. */
  nodePath: string
  /** Absolute path to `apps/cli/lib/bin.js` (or the staged runtime copy). */
  dshBinPath: string
}

/** Options for starting a local `dsh web` child. */
export interface StartHarnessOptions {
  /** Launch paths for Node and the dsh CLI entry. */
  paths: HarnessLaunchPaths
  /** Value for `DSH_HOME` (isolated from the user's CLI home when set). */
  dshHome: string
  /** Working directory for the child (default workspace root). */
  cwd: string
  /** Extra environment layered over `process.env`. */
  env?: NodeJS.ProcessEnv
  /** Receive each complete stdout/stderr line for persistent diagnostics. */
  onOutput?: (stream: 'stdout' | 'stderr', line: string) => void
  /** Ready-wait timeout in milliseconds. */
  readyTimeoutMs?: number
}

/** Terminal outcome of the harness child. */
export type HarnessTermination =
  | { kind: 'exit'; code: number | null; signal: NodeJS.Signals | null }
  | { kind: 'error'; error: Error }

/** A live harness child and its announced loopback URL. */
export interface HarnessProcess {
  /** Child process handle. */
  child: ChildProcess
  /** Loopback URL printed by `dsh web`. */
  url: string
  /** Resolves when the child exits or fails at the process boundary. */
  done: Promise<HarnessTermination>
  /** Stop the child with SIGTERM and wait for exit. */
  stop: () => Promise<void>
}

/**
 * Parse a ready URL from a chunk of harness stdout/stderr text.
 * @param text - Accumulated or single-line process output.
 * @returns The loopback URL, or `undefined` when the ready line is absent.
 */
export function parseReadyUrl(text: string): string | undefined {
  const match = READY_URL_PATTERN.exec(text)
  return match?.[1]
}

/**
 * Resolve Node + dsh bin for development (workspace) or packaged runtime.
 * @param appPath - Electron `app.getAppPath()` (dev) or resources-aware base.
 * @param resourcesPath - `process.resourcesPath` when packaged; ignored in dev.
 * @param isPackaged - Whether the Electron app is packaged.
 * @returns Absolute paths used to spawn `dsh web`.
 */
export function resolveHarnessLaunchPaths(
  appPath: string,
  resourcesPath: string,
  isPackaged: boolean,
): HarnessLaunchPaths {
  if (isPackaged) {
    const runtimeRoot = join(resourcesPath, 'runtime')
    const nodeName = process.platform === 'win32' ? 'node.exe' : 'node'
    const nodePath = join(runtimeRoot, 'node', nodeName)
    const dshCandidates = [
      join(runtimeRoot, 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
      join(runtimeRoot, 'dsh', 'lib', 'bin.js'),
    ]
    const dshBinPath = dshCandidates.find(candidate => existsSync(candidate))
    if (!existsSync(nodePath)) {
      throw new Error(`Packaged Node runtime missing at ${nodePath}`)
    }
    if (dshBinPath === undefined) {
      throw new Error(`Packaged dsh bin missing under ${join(runtimeRoot, 'dsh')}`)
    }
    return { nodePath, dshBinPath }
  }

  const repoRoot = findRepoRoot(appPath)
  const dshBinPath = join(repoRoot, 'apps', 'cli', 'lib', 'bin.js')
  if (!existsSync(dshBinPath)) {
    throw new Error(
      `dsh bin not found at ${dshBinPath}. Run \`pnpm run build\` from the repository root first.`,
    )
  }
  return { nodePath: process.execPath, dshBinPath }
}

/**
 * Walk parents from `start` until `pnpm-workspace.yaml` is found.
 * @param start - Absolute path inside the Electron app or repo.
 * @returns Repository root absolute path.
 */
export function findRepoRoot(start: string): string {
  let current = start
  for (let i = 0; i < 12; i += 1) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) {
      return current
    }
    const parent = join(current, '..')
    if (parent === current) break
    current = parent
  }
  throw new Error(`Could not locate repository root from ${start}`)
}

/**
 * Spawn `dsh web --port 0`, wait for the ready URL, and return a stoppable handle.
 * @param options - Launch paths, home, cwd, and timeout.
 * @returns Live harness process with its announced URL.
 */
export async function startHarness(options: StartHarnessOptions): Promise<HarnessProcess> {
  const readyTimeoutMs = options.readyTimeoutMs ?? 120_000
  const child = spawn(
    options.paths.nodePath,
    [options.paths.dshBinPath, 'web', '--port', '0'],
    {
      cwd: options.cwd,
      env: {
        ...process.env,
        ...options.env,
        DSH_HOME: options.dshHome,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  )

  let terminated = false
  let resolveDone: ((termination: HarnessTermination) => void) | undefined
  const done = new Promise<HarnessTermination>((resolve) => {
    resolveDone = resolve
  })
  const settleDone = (termination: HarnessTermination): void => {
    if (terminated) return
    terminated = true
    resolveDone?.(termination)
  }
  child.once('error', (error) => {
    settleDone({ kind: 'error', error })
  })
  child.once('exit', (code, signal) => {
    settleDone({ kind: 'exit', code, signal })
  })

  let stopPromise: Promise<void> | undefined
  const stop = (): Promise<void> => {
    stopPromise ??= (async () => {
      if (terminated) return
      child.kill('SIGTERM')
      const force = setTimeout(() => {
        if (!terminated) child.kill('SIGKILL')
      }, 5_000)
      await done
      clearTimeout(force)
    })()
    return stopPromise
  }

  let readySettled = false
  const ready = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (readySettled) return
      readySettled = true
      reject(new Error(`Timed out waiting for dsh web ready URL after ${readyTimeoutMs}ms`))
    }, readyTimeoutMs)

    const onLine = (stream: 'stdout' | 'stderr', line: string): void => {
      try {
        options.onOutput?.(stream, line)
      } catch (error) {
        console.error('Desktop harness output listener failed:', error)
      }
      const found = parseReadyUrl(line)
      if (found === undefined || readySettled) return
      readySettled = true
      clearTimeout(timer)
      resolve(found)
    }

    createInterface({ input: child.stdout }).on('line', (line) => {
      onLine('stdout', line)
    })
    createInterface({ input: child.stderr }).on('line', (line) => {
      onLine('stderr', line)
    })

    void done.then((termination) => {
      if (readySettled) return
      readySettled = true
      clearTimeout(timer)
      if (termination.kind === 'error') {
        reject(termination.error)
      } else {
        reject(new Error(
          `dsh web exited before ready (code=${termination.code}, signal=${termination.signal})`,
        ))
      }
    })
  })

  let url: string
  try {
    url = await ready
  } catch (error) {
    await stop()
    throw error instanceof Error ? error : new Error(String(error))
  }

  return { child, url, done, stop }
}

/**
 * Module path helper for tests that need the directory of this file.
 * @returns Absolute directory containing this module.
 */
export function harnessProcessDir(): string {
  return fileURLToPath(new URL('.', import.meta.url))
}
