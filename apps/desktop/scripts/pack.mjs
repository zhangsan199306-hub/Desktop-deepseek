/**
 * Pack the Electron app from an isolated staging directory so electron-builder
 * does not run `pnpm install --production` against the monorepo workspace.
 *
 * Expects `electron-vite build` and `stage-runtime` to have already produced
 * `out/` and `resources/runtime/`.
 */

import { cpSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'

const __dirname = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(__dirname, '..')
// Must sit outside the pnpm workspace so electron-builder does not run
// `pnpm install --production` against the monorepo root.
const stageRoot = join(tmpdir(), 'dsh-desktop-pack-stage')
const target = process.argv[2] ?? '--win'
if (target !== '--win') {
  throw new Error(`Desktop packaging is Windows NSIS only; got ${target}`)
}

if (!existsSync(join(desktopRoot, 'out', 'main', 'index.js'))) {
  throw new Error('Missing out/main/index.js — run `pnpm run build` first')
}
if (!existsSync(join(desktopRoot, 'resources', 'runtime', 'node'))) {
  throw new Error('Missing resources/runtime/node — run `pnpm run stage-runtime` first')
}
const desktopManifest = JSON.parse(readFileSync(join(desktopRoot, 'package.json'), 'utf8'))
const electronManifest = JSON.parse(
  readFileSync(join(desktopRoot, 'node_modules', 'electron', 'package.json'), 'utf8'),
)
const appVersion = desktopManifest.version
const electronVersion = electronManifest.version
if (typeof appVersion !== 'string' || typeof electronVersion !== 'string') {
  throw new Error('Desktop and installed Electron manifests must declare versions')
}

rmSync(stageRoot, { recursive: true, force: true })
mkdirSync(stageRoot, { recursive: true })
cpSync(join(desktopRoot, 'out'), join(stageRoot, 'out'), { recursive: true })
cpSync(join(desktopRoot, 'resources'), join(stageRoot, 'resources'), { recursive: true })
cpSync(join(desktopRoot, 'electron-builder.yml'), join(stageRoot, 'electron-builder.yml'))

writeFileSync(join(stageRoot, 'package.json'), `${JSON.stringify({
  name: '@deepseek-ai/dsh-desktop',
  version: appVersion,
  private: true,
  type: 'module',
  main: './out/main/index.js',
  author: 'DeepSeek AI',
  description: 'DeepSeek Harness Desktop',
  devDependencies: {
    electron: electronVersion,
  },
}, null, 2)}\n`)

// Satisfy electron-builder's version probe without installing into the stage.
mkdirSync(join(stageRoot, 'node_modules', 'electron'), { recursive: true })
writeFileSync(join(stageRoot, 'node_modules', 'electron', 'package.json'), `${JSON.stringify({
  name: 'electron',
  version: electronVersion,
}, null, 2)}\n`)

const electronDist = join(desktopRoot, 'node_modules', 'electron', 'dist')
const electronBuilderCli = join(desktopRoot, 'node_modules', 'electron-builder', 'cli.js')
if (!existsSync(electronBuilderCli)) {
  throw new Error(`electron-builder missing at ${electronBuilderCli}`)
}
if (!existsSync(electronDist)) {
  throw new Error(`Electron dist missing at ${electronDist}`)
}
const args = [
  electronBuilderCli,
  '--config',
  'electron-builder.yml',
  target,
  `--config.electronDist=${electronDist}`,
  `--config.electronVersion=${electronVersion}`,
]
console.log(`Packing from ${stageRoot}`)
execFileSync(process.execPath, args, {
  cwd: stageRoot,
  stdio: 'inherit',
  env: {
    ...process.env,
    CI: 'true',
  },
})

const releaseSrc = join(stageRoot, 'release')
const releaseDst = join(desktopRoot, 'release')
if (existsSync(releaseSrc)) {
  rmSync(releaseDst, { recursive: true, force: true })
  cpSync(releaseSrc, releaseDst, { recursive: true })
  console.log(`Artifacts copied to ${releaseDst}`)
}
