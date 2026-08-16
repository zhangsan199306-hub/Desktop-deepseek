/**
 * Stage a portable Node binary and a production `@deepseek-ai/dsh` deploy tree
 * under `resources/runtime/` for electron-builder `extraResources`.
 *
 * Prerequisites: repository `pnpm run build` so `apps/cli/lib/bin.js` and the
 * web frontend dist exist. Run from `apps/desktop`.
 *
 * The deploy itself runs in an isolated temp directory outside the pnpm
 * workspace so lifecycle scripts cannot strip the monorepo's devDependencies.
 *
 * Flags: `--skip-node` keeps an already-staged Node binary; `--refresh-node`
 * re-downloads it; `--skip-smoke` skips the ready-line launch check.
 */

import { createReadStream, createWriteStream, existsSync, mkdirSync, rmSync, cpSync, readdirSync, readFileSync, lstatSync, statSync, copyFileSync, realpathSync, unlinkSync } from 'node:fs'
import { chmod, copyFile, mkdir, realpath, unlink, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const __dirname = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(__dirname, '..')
const repoRoot = join(desktopRoot, '..', '..')
const runtimeRoot = join(desktopRoot, 'resources', 'runtime')
const deployScratch = join(tmpdir(), 'dsh-desktop-runtime-deploy')
const cliRoot = join(repoRoot, 'apps', 'cli')
const flags = new Set(process.argv.slice(2))

const NODE_VERSION = '22.23.2'
const READY_URL_PATTERN = /dsh web: (http:\/\/127\.0\.0\.1:\d+)\b/u
const SMOKE_TIMEOUT_MS = 120_000

/**
 * Map process.platform/arch to a Node.js official dist artifact stem.
 * @returns Dist folder name such as `node-v22.23.2-win-x64`.
 */
function nodeDistName() {
  const platform = process.platform === 'win32'
    ? 'win'
    : process.platform === 'darwin'
      ? 'darwin'
      : process.platform === 'linux'
        ? 'linux'
        : null
  if (platform === null) throw new Error(`Unsupported platform: ${process.platform}`)
  const arch = process.arch === 'x64' ? 'x64' : process.arch === 'arm64' ? 'arm64' : null
  if (arch === null) throw new Error(`Unsupported arch: ${process.arch}`)
  return `node-v${NODE_VERSION}-${platform}-${arch}`
}

/**
 * Host Node binary name inside `resources/runtime/node`.
 * @returns `node.exe` on Windows, `node` elsewhere.
 */
function nodeBinaryName() {
  return process.platform === 'win32' ? 'node.exe' : 'node'
}

/**
 * Destination path of a package inside a node_modules tree.
 * @param {string} nodeModules
 * @param {string} name
 * @returns {string}
 */
function packageDir(nodeModules, name) {
  return join(nodeModules, ...name.split('/'))
}

/**
 * Enumerate package directories directly below a node_modules directory.
 * @param {string} nodeModules
 * @returns {string[]}
 */
function packageDirectories(nodeModules) {
  if (!existsSync(nodeModules)) return []
  const result = []
  for (const name of readdirSync(nodeModules).sort()) {
    if (name === '.bin' || name === '.pnpm') continue
    const path = join(nodeModules, name)
    if (!lstatSync(path).isDirectory()) continue
    if (!name.startsWith('@')) {
      result.push(path)
      continue
    }
    for (const scopedName of readdirSync(path).sort()) {
      const scopedPath = join(path, scopedName)
      if (lstatSync(scopedPath).isDirectory()) result.push(scopedPath)
    }
  }
  return result
}

/**
 * Compute a file's SHA-256 digest.
 * @param {string} path
 * @returns {Promise<string>}
 */
async function sha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

/**
 * Download and extract the Node binary into `resources/runtime/node`.
 */
async function stageNode() {
  const stem = nodeDistName()
  const isWin = process.platform === 'win32'
  const archive = isWin ? `${stem}.zip` : `${stem}.tar.gz`
  const url = `https://nodejs.org/dist/v${NODE_VERSION}/${archive}`
  const nodeOut = join(runtimeRoot, 'node')
  rmSync(nodeOut, { recursive: true, force: true })
  mkdirSync(nodeOut, { recursive: true })

  console.log(`Downloading ${url}`)
  const response = await fetch(url)
  if (!response.ok || response.body === null) {
    throw new Error(`Failed to download Node: HTTP ${response.status}`)
  }

  const tmp = join(tmpdir(), archive)
  await pipeline(response.body, createWriteStream(tmp))
  const sumsUrl = `https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt`
  const sumsResponse = await fetch(sumsUrl)
  if (!sumsResponse.ok) {
    throw new Error(`Failed to download Node checksums: HTTP ${sumsResponse.status}`)
  }
  const checksumLine = (await sumsResponse.text())
    .split(/\r?\n/u)
    .find(line => line.endsWith(`  ${archive}`))
  const expectedChecksum = checksumLine?.split(/\s+/u)[0]
  if (!/^[a-f0-9]{64}$/u.test(expectedChecksum ?? '')) {
    throw new Error(`Node checksum for ${archive} is missing from ${sumsUrl}`)
  }
  const actualChecksum = await sha256(tmp)
  if (actualChecksum !== expectedChecksum) {
    throw new Error(
      `Node checksum mismatch for ${archive}: expected ${expectedChecksum}, got ${actualChecksum}`,
    )
  }

  const extractDir = join(tmpdir(), `dsh-node-${stem}`)
  rmSync(extractDir, { recursive: true, force: true })
  mkdirSync(extractDir, { recursive: true })

  if (isWin) {
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Expand-Archive -LiteralPath '${tmp.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
    ], { stdio: 'inherit' })
    const extractedNode = join(extractDir, stem, 'node.exe')
    if (!existsSync(extractedNode)) throw new Error(`node.exe missing after extract: ${extractedNode}`)
    await copyFile(extractedNode, join(nodeOut, 'node.exe'))
  } else {
    execFileSync('tar', ['-xzf', tmp, '-C', extractDir], { stdio: 'inherit' })
    const extractedNode = join(extractDir, stem, 'bin', 'node')
    if (!existsSync(extractedNode)) throw new Error(`node binary missing after extract: ${extractedNode}`)
    await copyFile(extractedNode, join(nodeOut, 'node'))
    await chmod(join(nodeOut, 'node'), 0o755)
  }

  console.log(`Staged Node at ${nodeOut}`)
}

/**
 * @typedef {{ dir: string, manifest: { name?: string, dependencies?: Record<string, string>, optionalDependencies?: Record<string, string>, peerDependencies?: Record<string, string>, peerDependenciesMeta?: Record<string, { optional?: boolean }> } }} WorkspacePackage
 */

/**
 * Index workspace packages that `dsh web` may resolve by name.
 * @returns {Map<string, WorkspacePackage>}
 */
function loadWorkspacePackages() {
  /** @type {Map<string, WorkspacePackage>} */
  const result = new Map()
  const add = (dir) => {
    const manifestPath = join(dir, 'package.json')
    if (!existsSync(manifestPath)) return
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (typeof manifest.name === 'string') result.set(manifest.name, { dir, manifest })
  }
  add(cliRoot)
  add(join(repoRoot, 'apps', 'web'))
  for (const vendor of readdirSync(join(repoRoot, 'vendor'))) {
    add(join(repoRoot, 'vendor', vendor))
  }
  for (const group of readdirSync(join(repoRoot, 'packages'))) {
    const groupDir = join(repoRoot, 'packages', group)
    if (!statSync(groupDir).isDirectory()) continue
    for (const pkg of readdirSync(groupDir)) {
      add(join(groupDir, pkg))
    }
  }
  return result
}

/**
 * Workspace packages reachable from `@deepseek-ai/dsh` production and peer deps.
 * @param {Map<string, WorkspacePackage>} workspace
 * @returns {string[]}
 */
function dshWorkspaceClosure(workspace) {
  const parents = new Map()
  const queue = ['@deepseek-ai/dsh']
  parents.set('@deepseek-ai/dsh', undefined)
  for (let index = 0; index < queue.length; index += 1) {
    const name = queue[index]
    const current = workspace.get(name)
    if (current === undefined) continue
    const peerMeta = current.manifest.peerDependenciesMeta ?? {}
    const next = {
      ...current.manifest.dependencies,
      ...current.manifest.optionalDependencies,
      ...current.manifest.peerDependencies,
    }
    for (const dependency of Object.keys(next).sort()) {
      if (!workspace.has(dependency) || parents.has(dependency)) continue
      if (current.manifest.peerDependencies?.[dependency] !== undefined && peerMeta[dependency]?.optional === true) {
        continue
      }
      parents.set(dependency, name)
      queue.push(dependency)
    }
  }
  return queue
}

/**
 * Copy published package files into `destination` without following links out of the source tree.
 * @param {string} source
 * @param {string} destination
 */
function copyPackageTree(source, destination) {
  const srcReal = realpathSync(source)
  if (existsSync(destination)) {
    const destStat = lstatSync(destination)
    if (destStat.isSymbolicLink()) {
      unlinkSync(destination)
    } else if (realpathSync(destination) === srcReal) {
      return
    } else {
      rmSync(destination, { recursive: true, force: true })
    }
  }
  mkdirSync(destination, { recursive: true })
  const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
  copyFileSync(join(source, 'package.json'), join(destination, 'package.json'))
  const roots = new Set()
  for (const extra of ['cordis.yml', 'cordis.patch.yml']) {
    if (existsSync(join(source, extra))) roots.add(extra)
  }
  for (const entry of manifest.files ?? ['lib', 'dist', 'config']) {
    if (entry.startsWith('!')) continue
    const root = entry.split(/[\\/]/)[0]
    if (root !== '' && root !== '*' && root !== '**') roots.add(root)
  }
  for (const fallback of ['lib', 'dist', 'config']) {
    if (existsSync(join(source, fallback))) roots.add(fallback)
  }
  for (const root of roots) {
    const from = join(source, root)
    if (!existsSync(from) || lstatSync(from).isSymbolicLink()) continue
    cpSync(from, join(destination, root), { recursive: true, dereference: false })
  }
}

/**
 * Restore direct packages that pnpm's legacy hoister leaves beside the CLI.
 * @param {string} staging
 * @param {Map<string, WorkspacePackage>} workspace
 */
function restoreLegacyHoists(staging, workspace) {
  const manifest = JSON.parse(readFileSync(join(staging, 'package.json'), 'utf8'))
  const sourceNodeModules = join(cliRoot, 'node_modules')
  const rootNodeModules = join(repoRoot, 'node_modules')
  const restored = []
  for (const dependency of Object.keys(manifest.dependencies ?? {}).sort()) {
    const destination = packageDir(join(staging, 'node_modules'), dependency)
    if (existsSync(destination)) continue
    const source = [packageDir(sourceNodeModules, dependency), packageDir(rootNodeModules, dependency)]
      .find((candidate) => existsSync(candidate))
    if (source === undefined) {
      if (workspace.has(dependency)) continue
      throw new Error(`deployed dependency ${dependency} is absent from ${destination}, ${sourceNodeModules}, and ${rootNodeModules}`)
    }
    copyPackageTree(source, destination)
    restored.push(dependency)
  }
  if (restored.length > 0) {
    console.log(`Restored legacy deploy hoists: ${restored.join(', ')}`)
  }
}

/**
 * Overlay every workspace package in the dsh closure so Cordis bare imports resolve.
 * @param {string} staging
 * @param {Map<string, WorkspacePackage>} workspace
 */
function overlayWorkspaceClosure(staging, workspace) {
  const closure = dshWorkspaceClosure(workspace)
  const nodeModules = join(staging, 'node_modules')
  let copied = 0
  for (const name of closure) {
    const current = workspace.get(name)
    if (current === undefined) continue
    if (name === '@deepseek-ai/dsh') {
      cpSync(join(current.dir, 'lib'), join(staging, 'lib'), { recursive: true })
      cpSync(join(current.dir, 'config'), join(staging, 'config'), { recursive: true })
    }
    copyPackageTree(current.dir, packageDir(nodeModules, name))
    copied += 1
  }
  console.log(`Overlaid ${copied} workspace packages into the staged dsh tree`)
}

/**
 * Hoist nested packages when the root has no conflicting version.
 * This preserves Node resolution while keeping NSIS extraction paths below
 * the Windows MAX_PATH limit on hosts without long-path policy enabled.
 * @param {string} staging
 */
function hoistNestedPackages(staging) {
  const rootNodeModules = join(staging, 'node_modules')
  let hoisted = 0
  let changed = true
  while (changed) {
    changed = false
    for (const owner of packageDirectories(rootNodeModules)) {
      for (const source of packageDirectories(join(owner, 'node_modules'))) {
        const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
        if (typeof manifest.name !== 'string') continue
        const destination = packageDir(rootNodeModules, manifest.name)
        if (existsSync(destination)) {
          const rootManifest = JSON.parse(readFileSync(join(destination, 'package.json'), 'utf8'))
          if (rootManifest.version !== manifest.version) continue
          rmSync(source, { recursive: true, force: true })
        } else {
          mkdirSync(dirname(destination), { recursive: true })
          cpSync(source, destination, { recursive: true, dereference: false })
          rmSync(source, { recursive: true, force: true })
        }
        hoisted += 1
        changed = true
      }
    }
  }
  console.log(`Hoisted ${hoisted} nested package copies for Windows-safe install paths`)
}

/**
 * Remove compile-time metadata that Node never reads at runtime.
 * @param {string} directory
 * @returns {number}
 */
function pruneRuntimeMetadata(directory) {
  let removed = 0
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    const metadata = lstatSync(path)
    if (metadata.isDirectory()) {
      removed += pruneRuntimeMetadata(path)
      continue
    }
    if (
      name.endsWith('.d.ts')
      || name.endsWith('.d.ts.map')
      || name.endsWith('.js.map')
      || name.endsWith('.cjs.map')
      || name.endsWith('.mjs.map')
    ) {
      rmSync(path, { force: true })
      removed += 1
    }
  }
  return removed
}

/**
 * Replace deploy-time package links with files and reject any remaining link.
 * @param {string} staging
 */
async function materializeStagedLinks(staging) {
  const nodeModules = join(staging, 'node_modules')
  if (!existsSync(nodeModules)) return
  let remaining = findSymlink(nodeModules)
  while (remaining !== undefined) {
    const segments = remaining.slice(nodeModules.length + 1).split(sep)
    const binIndex = segments.lastIndexOf('.bin')
    if (binIndex >= 0) {
      rmSync(join(nodeModules, ...segments.slice(0, binIndex + 1)), { recursive: true, force: true })
      remaining = findSymlink(nodeModules)
      continue
    }
    const destination = remaining
    const source = await realpath(destination)
    await unlink(destination)
    if (source === staging || source.startsWith(staging + sep)) {
      const nested = join(source, 'node_modules')
      mkdirSync(dirname(destination), { recursive: true })
      cpSync(source, destination, {
        recursive: true,
        dereference: false,
        filter: (path) => path !== nested && !path.startsWith(nested + sep),
      })
    } else {
      copyPackageTree(source, destination)
    }
    remaining = findSymlink(nodeModules)
  }
}

/**
 * Return the first symbolic link below a directory, if one exists.
 * @param {string} directory
 * @returns {string | undefined}
 */
function findSymlink(directory) {
  for (const name of readdirSync(directory)) {
    if (name === '.pnpm') continue
    const path = join(directory, name)
    const metadata = lstatSync(path)
    if (metadata.isSymbolicLink()) return path
    if (metadata.isDirectory()) {
      const nested = findSymlink(path)
      if (nested !== undefined) return nested
    }
  }
  return undefined
}

/**
 * Deploy the CLI production closure, restore hoists, overlay workspace packages.
 */
async function stageDsh() {
  const bin = join(cliRoot, 'lib', 'bin.js')
  if (!existsSync(bin)) {
    throw new Error(`Missing ${bin}. Run \`pnpm run build\` at the repository root first.`)
  }
  const pnpmScript = process.env.npm_execpath
  if (pnpmScript === undefined || !existsSync(pnpmScript)) {
    throw new Error('stage-runtime must run through the package script so pnpm can be invoked without a command shell')
  }

  rmSync(deployScratch, { recursive: true, force: true })
  mkdirSync(deployScratch, { recursive: true })
  console.log(`Deploying @deepseek-ai/dsh into isolated ${deployScratch}`)
  const deployArgs = [
    pnpmScript,
    '--filter', '@deepseek-ai/dsh',
    'deploy',
    '--legacy',
    '--prod',
    '--config.node-linker=hoisted',
    '--config.auto-install-peers=false',
    '--config.link-workspace-packages=true',
    '--config.inject-workspace-packages=true',
    '--config.ignore-scripts=true',
    deployScratch,
  ]
  try {
    execFileSync(
      process.execPath,
      deployArgs,
      { cwd: repoRoot, stdio: 'inherit' },
    )
  } finally {
    console.log('Restoring repository development dependency links after legacy deploy')
    execFileSync(
      process.execPath,
      [
        pnpmScript,
        'install',
        '--frozen-lockfile',
        '--ignore-scripts',
      ],
      {
        cwd: repoRoot,
        stdio: 'inherit',
        env: { ...process.env, CI: 'true' },
      },
    )
    execFileSync(
      process.execPath,
      [
        pnpmScript,
        '--filter',
        '@deepseek-ai/dsh-desktop',
        'rebuild',
        'electron',
      ],
      {
        cwd: repoRoot,
        stdio: 'inherit',
      },
    )
  }
  const workspace = loadWorkspacePackages()
  restoreLegacyHoists(deployScratch, workspace)
  await materializeStagedLinks(deployScratch)
  overlayWorkspaceClosure(deployScratch, workspace)
  hoistNestedPackages(deployScratch)
  console.log(`Pruned ${pruneRuntimeMetadata(deployScratch)} compile-time metadata files`)
  const virtualStore = join(deployScratch, 'node_modules', '.pnpm')
  if (existsSync(virtualStore)) {
    rmSync(virtualStore, { recursive: true, force: true })
    console.log('Removed staged pnpm virtual store so the tree can move off this machine')
  }

  const found = join(deployScratch, 'lib', 'bin.js')
  if (!existsSync(found)) {
    throw new Error(`pnpm deploy did not produce a dsh bin under ${deployScratch}`)
  }

  const dshOut = join(runtimeRoot, 'dsh')
  rmSync(dshOut, { recursive: true, force: true })
  mkdirSync(dirname(dshOut), { recursive: true })
  cpSync(deployScratch, dshOut, { recursive: true })
  console.log(`Staged dsh bin at ${join(dshOut, 'lib', 'bin.js')}`)
}

/**
 * Spawn staged `dsh web --port 0` and require the official ready line.
 * @param {string} dshOut
 */
async function smokeStagedWeb(dshOut) {
  const nodePath = join(runtimeRoot, 'node', nodeBinaryName())
  const dshBinPath = join(dshOut, 'lib', 'bin.js')
  if (!existsSync(nodePath)) throw new Error(`Staged Node missing at ${nodePath}`)
  if (!existsSync(dshBinPath)) throw new Error(`Staged dsh bin missing at ${dshBinPath}`)

  const home = join(tmpdir(), 'dsh-desktop-runtime-smoke')
  rmSync(home, { recursive: true, force: true })
  mkdirSync(home, { recursive: true })

  console.log(`Smoking staged dsh web: ${nodePath} ${dshBinPath} web --port 0`)
  const child = spawn(nodePath, [dshBinPath, 'web', '--port', '0'], {
    cwd: home,
    env: {
      ...process.env,
      DSH_HOME: home,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })

  let output = ''
  const onChunk = (chunk) => {
    const text = String(chunk)
    output += text
    process.stdout.write(text)
  }
  child.stdout?.on('data', onChunk)
  child.stderr?.on('data', onChunk)

  try {
    await new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new Error(`Timed out waiting for dsh web ready URL after ${SMOKE_TIMEOUT_MS}ms\n${output}`))
      }, SMOKE_TIMEOUT_MS)
      const onLine = (line) => {
        if (settled || !READY_URL_PATTERN.test(line)) return
        settled = true
        clearTimeout(timer)
        resolve(undefined)
      }
      if (child.stdout) createInterface({ input: child.stdout }).on('line', onLine)
      if (child.stderr) createInterface({ input: child.stderr }).on('line', onLine)
      child.once('error', (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      })
      child.once('exit', (code, signal) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(new Error(`dsh web exited before ready (code=${code}, signal=${signal})\n${output}`))
      })
    })
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM')
      await new Promise((resolve) => {
        const force = setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL')
        }, 5_000)
        child.once('exit', () => {
          clearTimeout(force)
          resolve(undefined)
        })
      })
    }
  }
  console.log('Staged dsh web printed the ready line.')
}

await mkdir(runtimeRoot, { recursive: true })
await writeFile(join(runtimeRoot, '.gitkeep'), '', 'utf8')
const nodePath = join(runtimeRoot, 'node', nodeBinaryName())
const skipNode = flags.has('--skip-node') || (existsSync(nodePath) && !flags.has('--refresh-node'))
if (skipNode) {
  if (!existsSync(nodePath)) throw new Error(`--skip-node set but Node is missing at ${nodePath}`)
  console.log(`Keeping staged Node at ${nodePath}`)
} else {
  await stageNode()
}
await stageDsh()
if (!flags.has('--skip-smoke')) {
  await smokeStagedWeb(join(runtimeRoot, 'dsh'))
}
console.log('Runtime staging complete.')
