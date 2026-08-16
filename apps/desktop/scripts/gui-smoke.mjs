/**
 * Smoke the packaged Windows app: official UI, hide-to-tray, and Quit.
 * Expects `apps/desktop/release/win-unpacked` from `pack.mjs --win`.
 */

import { spawn, execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktopRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const unpackedDir = process.argv[2] ?? join(desktopRoot, 'release', 'win-unpacked')
const exeName = 'DeepSeek Harness Desktop.exe'
const cdpPort = 9333
const userData = join(tmpdir(), 'dsh-desktop-gui-smoke')
const desktopLog = join(userData, 'logs', 'desktop.log')

function log(message) {
  console.log(`[gui-smoke] ${message}`)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function cimJson(command) {
  const raw = execFileSync('powershell.exe', ['-NoProfile', '-Command', command], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim()
  if (raw === '' || raw === 'null') return []
  const parsed = JSON.parse(raw)
  return Array.isArray(parsed) ? parsed.filter(Boolean) : [parsed]
}

function desktopProcesses() {
  return cimJson(
    "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'DeepSeek Harness Desktop.exe' } | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress",
  )
}

function harnessProcesses() {
  // Packaged harness is runtime\node\node.exe ...\bin.js web --port 0.
  // Do not match the unpacked directory itself: this smoke script's argv
  // contains that path and would otherwise taskkill itself.
  const runtimeNode = join(unpackedDir, 'resources', 'runtime', 'node', 'node.exe').replace(/'/g, "''")
  return cimJson(
    `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -and $_.CommandLine.Contains('${runtimeNode}') } | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress`,
  ).filter((row) => Number(row.ProcessId) !== process.pid)
}

function killPids(pids) {
  for (const pid of pids) {
    if (pid === process.pid) continue
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    } catch {
      // Process already gone.
    }
  }
}

async function waitFor(label, fn, timeoutMs) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const value = await fn()
    if (value) return value
    await sleep(500)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function fetchJson(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} HTTP ${response.status}`)
  return response.json()
}

async function openCdp(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', () => reject(new Error(`WebSocket error ${wsUrl}`)), { once: true })
  })
  let nextId = 1
  const pending = new Map()
  ws.addEventListener('message', (event) => {
    const payload = JSON.parse(String(event.data))
    const waiter = pending.get(payload.id)
    if (waiter === undefined) return
    pending.delete(payload.id)
    if (payload.error !== undefined) waiter.reject(new Error(JSON.stringify(payload.error)))
    else waiter.resolve(payload.result)
  })
  return {
    async send(method, params) {
      const id = nextId
      nextId += 1
      const result = new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
      })
      ws.send(JSON.stringify({ id, method, params }))
      return result
    },
    post(method, params) {
      const id = nextId
      nextId += 1
      ws.send(JSON.stringify({ id, method, params }))
    },
    close() {
      ws.close()
    },
  }
}

async function pageTarget() {
  const list = await fetchJson(`http://127.0.0.1:${cdpPort}/json/list`)
  return list.find((item) => item.type === 'page' && typeof item.webSocketDebuggerUrl === 'string')
}

const exe = join(unpackedDir, exeName)
if (!existsSync(exe)) throw new Error(`Missing unpacked app at ${exe}`)

log('Stopping any previous Desktop / harness processes')
killPids([...desktopProcesses(), ...harnessProcesses()].map((row) => row.ProcessId).filter((pid) => typeof pid === 'number'))
await sleep(1000)
rmSync(userData, { recursive: true, force: true })

log(`Launching ${exe}`)
const child = spawn(exe, [
  `--remote-debugging-port=${cdpPort}`,
  `--user-data-dir=${userData}`,
], {
  cwd: unpackedDir,
  detached: true,
  stdio: 'ignore',
  windowsHide: false,
})
child.unref()

async function connectPage() {
  const pageInfo = await waitFor('renderer CDP', async () => {
    try {
      return await pageTarget()
    } catch {
      return undefined
    }
  }, 120_000)
  const page = await openCdp(pageInfo.webSocketDebuggerUrl)
  await page.send('Runtime.enable')
  return page
}

async function hrefOf(page) {
  const result = await page.send('Runtime.evaluate', { expression: 'location.href', returnByValue: true })
  return result.result?.value
}

const page = await connectPage()
const initialUrl = await waitFor('official UI URL', async () => {
  const href = await hrefOf(page)
  return typeof href === 'string' && href.startsWith('http://127.0.0.1:') ? href : undefined
}, 120_000)
log(`Official UI loaded ${initialUrl}`)

const harnessAtStart = harnessProcesses()
if (harnessAtStart.length === 0) throw new Error('No harness node.exe after official UI ready')
log(`Harness pids: ${harnessAtStart.map((row) => row.ProcessId).join(', ')}`)

const desktopAtStart = desktopProcesses()
const second = spawn(exe, [`--user-data-dir=${userData}`], {
  cwd: unpackedDir,
  stdio: 'ignore',
  windowsHide: true,
})
await Promise.race([
  new Promise((resolve, reject) => {
    second.once('exit', resolve)
    second.once('error', reject)
  }),
  sleep(20_000).then(() => {
    throw new Error('Second Desktop instance did not exit')
  }),
])
if (desktopProcesses().length !== desktopAtStart.length) {
  throw new Error('Second launch created another Desktop process')
}
if (harnessProcesses().length !== harnessAtStart.length) {
  throw new Error('Second launch created another harness process')
}
log('Second launch reused the running Desktop instance')

const quitType = await page.send('Runtime.evaluate', {
  expression: 'typeof window.dshDesktop?.quit',
  returnByValue: true,
})
if (quitType.result?.value !== 'function') {
  throw new Error(`sandbox preload quit bridge missing (typeof=${String(quitType.result?.value)})`)
}

page.post('Runtime.evaluate', {
  expression: 'void window.dshDesktop.quit(5000); window.close()',
  returnByValue: true,
})
await sleep(2000)
if (desktopProcesses().length === 0) throw new Error('App exited on window close; expected hide-to-tray')
if (harnessProcesses().length === 0) throw new Error('Harness died on window close; expected tray-resident')
log('Sandbox preload loaded; window close hid to tray with harness still running')
page.close()

await waitFor('app exit', async () => desktopProcesses().length === 0, 20_000)
await waitFor('harness exit', async () => harnessProcesses().length === 0, 15_000)
log('Quit left no Desktop or harness processes')

if (!existsSync(desktopLog)) throw new Error(`Desktop log missing at ${desktopLog}`)
const logText = readFileSync(desktopLog, 'utf8')
for (const expected of [
  'Desktop starting; DSH_HOME=',
  '[harness:stdout] dsh web: http://127.0.0.1:',
  'Harness ready at http://127.0.0.1:',
  'Desktop stopped',
]) {
  if (!logText.includes(expected)) {
    throw new Error(`Desktop log missing ${JSON.stringify(expected)}\n${logText}`)
  }
}
log(`Desktop lifecycle log verified at ${desktopLog}`)
console.log('GUI SMOKE OK')
