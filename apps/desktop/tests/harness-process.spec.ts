import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  parseReadyUrl,
  READY_URL_PATTERN,
  startHarness,
} from '../src/main/harness-process.ts'
import { createTrayBitmap, TRAY_ICON_SIZE } from '../src/main/tray-bitmap.ts'

const fixtures: string[] = []

afterEach(() => {
  for (const fixture of fixtures.splice(0)) {
    rmSync(fixture, { recursive: true, force: true })
  }
})

function fixtureScript(source: string): { cwd: string; path: string } {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-desktop-harness-'))
  fixtures.push(cwd)
  const path = join(cwd, 'fixture.mjs')
  writeFileSync(path, source, 'utf8')
  return { cwd, path }
}

describe('parseReadyUrl', () => {
  it('extracts the loopback URL from the official ready line', () => {
    expect(parseReadyUrl('dsh web: http://127.0.0.1:41234\n')).toBe('http://127.0.0.1:41234')
    expect(READY_URL_PATTERN.test('noise dsh web: http://127.0.0.1:9 more')).toBe(true)
  })

  it('rejects non-ready lines', () => {
    expect(parseReadyUrl('listening on something else')).toBeUndefined()
  })
})

describe('createTrayBitmap', () => {
  it('creates an opaque icon with distinct mark and background colors', () => {
    const bitmap = createTrayBitmap()
    expect(bitmap).toHaveLength(TRAY_ICON_SIZE * TRAY_ICON_SIZE * 4)
    const pixels = Array.from({ length: TRAY_ICON_SIZE * TRAY_ICON_SIZE }, (_, index) => (
      bitmap.subarray(index * 4, index * 4 + 4).toString('hex')
    ))
    expect(new Set(pixels)).toEqual(new Set(['d97219ff', 'ffffffff']))
  })
})

describe('startHarness', () => {
  it('captures output, reaches ready, and waits for termination', async () => {
    const fixture = fixtureScript(`
console.log('starting')
console.error('dsh web: http://127.0.0.1:41234')
setInterval(() => {}, 1_000)
`)
    const output: string[] = []
    const harness = await startHarness({
      paths: { nodePath: process.execPath, dshBinPath: fixture.path },
      dshHome: join(fixture.cwd, 'home'),
      cwd: fixture.cwd,
      onOutput: (stream, line) => output.push(`${stream}:${line}`),
    })

    expect(harness.url).toBe('http://127.0.0.1:41234')
    expect(output).toEqual([
      'stdout:starting',
      'stderr:dsh web: http://127.0.0.1:41234',
    ])
    await harness.stop()
    expect((await harness.done).kind).toBe('exit')
  })

  it('reports an unexpected exit after ready', async () => {
    const fixture = fixtureScript(`
console.log('dsh web: http://127.0.0.1:41235')
setTimeout(() => process.exit(7), 20)
`)
    const harness = await startHarness({
      paths: { nodePath: process.execPath, dshBinPath: fixture.path },
      dshHome: join(fixture.cwd, 'home'),
      cwd: fixture.cwd,
    })

    await expect(harness.done).resolves.toEqual({ kind: 'exit', code: 7, signal: null })
  })

  it('terminates a child that times out before ready', async () => {
    const fixture = fixtureScript(`
import { writeFileSync } from 'node:fs'
writeFileSync(new URL('./pid', import.meta.url), String(process.pid))
setInterval(() => {}, 1_000)
`)
    await expect(startHarness({
      paths: { nodePath: process.execPath, dshBinPath: fixture.path },
      dshHome: join(fixture.cwd, 'home'),
      cwd: fixture.cwd,
      readyTimeoutMs: 100,
    })).rejects.toThrow('Timed out waiting for dsh web ready URL')

    const pidPath = join(fixture.cwd, 'pid')
    expect(existsSync(pidPath)).toBe(true)
    const pid = Number(readFileSync(pidPath, 'utf8'))
    expect(() => process.kill(pid, 0)).toThrow()
  })
})
