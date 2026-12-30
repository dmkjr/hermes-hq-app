import { countedConnection } from './measuredSocket'
import pkg from '../package.json' with { type: 'json' }
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { homedir, userInfo } from 'node:os'
import { accessSync, constants, existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join, resolve, sep } from 'node:path'
import { hermesProgram, startOutsideStore, untilAnswered } from './storeStart'
import { GatewayClient, type GatewayClientOptions, type GatewayConnection } from '../vendor/hermes/node/gateway-client'

const exec = promisify(execFile)
export const validProfile = (value: string) => /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value)

const ALLOWLISTED_LOGIN_SHELLS = new Set(['/bin/zsh', '/bin/bash', '/bin/sh'])
const HYDRATE_TIMEOUT_MS = 2500
const MIN_FALLBACK_BUDGET_MS = 3000

let hydratedHome: string | undefined
let hydratedPathDirs: string[] = []

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function isExistingDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function userPythonBinDirs(home: string): string[] {
  const base = join(home, 'Library/Python')
  if (!existsSync(base)) return []
  try {
    return readdirSync(base)
      .filter((name) => /^3\.\d+$/.test(name))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      .map((name) => join(base, name, 'bin'))
  } catch {
    return []
  }
}

function candidateBinDirs(home: string): string[] {
  const dirs = [
    join(home, '.local/bin'),
    join(home, '.hermes/bin'),
    join(home, '.hermes/hermes-agent/.hermes/bin'),
    join(home, '.hermes/hermes-agent/.venv/bin'),
    join(home, '.hermes/.venv/bin'),
    join(home, '.hermes/venv/bin'),
  ]
  if (process.env.HERMES_HOME) {
    const hermesHome = resolve(home, process.env.HERMES_HOME)
    dirs.push(
      join(hermesHome, 'bin'),
      join(hermesHome, '.venv/bin'),
      join(hermesHome, 'hermes-agent/.hermes/bin'),
      join(hermesHome, 'hermes-agent/.venv/bin'),
    )
  }
  dirs.push(
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.pyenv/shims'),
    join(home, '.asdf/shims'),
    join(home, '.local/share/mise/shims'),
    join(home, '.cargo/bin'),
    ...userPythonBinDirs(home),
  )
  return dirs
}

function uniqueNonEmpty(entries: (string | undefined)[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of entries) {
    if (!raw) continue
    const trimmed = raw.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

const LOCAL_COMMAND_TTL_MS = 30_000
type LocalCommandCacheEntry = {
  key: string
  expiresAt: number
  bin: string
  pathString: string
  cwd: string
  shadowedBeforeMatch: string[]
}
let localCommandCache: LocalCommandCacheEntry | undefined

export function clearLocalCommandCache(): void {
  localCommandCache = undefined
}

function isRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function resolveLocalCommand(fresh = false) {
  const home = homedir()
  const loginDirs = hydratedHome === home ? hydratedPathDirs : []
  const envPath = process.env.PATH ?? ''
  const override = process.env.HQ_BOT_HERMES ?? ''
  const hermesHomeEnv = process.env.HERMES_HOME ?? ''
  const localAppData = process.platform === 'win32' ? (process.env.LOCALAPPDATA ?? '') : ''
  const key = JSON.stringify([home, envPath, override, hermesHomeEnv, localAppData, loginDirs])
  const now = Date.now()
  if (
    !fresh &&
    localCommandCache &&
    localCommandCache.key === key &&
    localCommandCache.expiresAt > now &&
    !localCommandCache.shadowedBeforeMatch.some((candidate) => isExecutableFile(candidate))
  ) {
    return {
      bin: localCommandCache.bin,
      env: { ...process.env, PATH: localCommandCache.pathString },
      cwd: localCommandCache.cwd,
    }
  }
  const envPathEntries = envPath ? envPath.split(delimiter) : []
  const pathEntries = uniqueNonEmpty([
    ...candidateBinDirs(home),
    ...loginDirs,
    ...envPathEntries,
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
    // A new install reaches PATH only in programs opened after it.
    process.platform === 'win32' ? join(hermesHomeDir(), 'bin') : undefined,
  ])
  const program = process.platform === 'win32' ? 'hermes.exe' : 'hermes'
  const shadowedBeforeMatch: string[] = []
  let bin = override
  if (!bin) {
    for (const dir of pathEntries) {
      const candidate = resolve(home, dir, program)
      if (isExecutableFile(candidate)) {
        bin = candidate
        break
      }
      // Track rare non-executable shadowing files ahead of the match so chmod +x invalidates cleanly.
      if (isRegularFile(candidate)) shadowedBeforeMatch.push(candidate)
    }
    if (!bin) bin = 'hermes'
  }
  const pathString = pathEntries.join(delimiter)
  localCommandCache = {
    key,
    expiresAt: now + LOCAL_COMMAND_TTL_MS,
    bin,
    pathString,
    cwd: home,
    shadowedBeforeMatch,
  }
  const env = {
    ...process.env,
    PATH: pathString,
  }
  return { bin, env, cwd: home }
}

export function localCommand() {
  return resolveLocalCommand(false)
}

function parseAllowlistedShellEnv(stdout: string): { pathDirs: string[]; hermesHome?: string } {
  let rawPath = ''
  let rawHermesHome = ''
  for (const entry of stdout.split('\0')) {
    const eq = entry.indexOf('=')
    if (eq <= 0) continue
    const key = entry.slice(0, eq)
    const value = entry.slice(eq + 1)
    if (key === 'PATH') rawPath = value
    else if (key === 'HERMES_HOME') rawHermesHome = value
  }
  const pathDirs = uniqueNonEmpty(rawPath.split(delimiter)).filter(
    (dir) => isAbsolute(dir) && !/[\x00-\x1f\x7f]/.test(dir) && isExistingDirectory(dir),
  )
  let hermesHome: string | undefined
  if (rawHermesHome && isAbsolute(rawHermesHome) && !/[\x00-\x1f\x7f]/.test(rawHermesHome) && isExistingDirectory(rawHermesHome)) {
    try {
      hermesHome = realpathSync(rawHermesHome)
    } catch {
      hermesHome = undefined
    }
  }
  return { pathDirs, hermesHome }
}

function runShellEnvProbe(shell: string, args: string[], home: string, timeoutMs: number): Promise<string> {
  return new Promise((resolveProbe, rejectProbe) => {
    const child = execFile(
      shell,
      args,
      {
        cwd: home,
        timeout: timeoutMs,
        maxBuffer: 512 * 1024,
        encoding: 'utf8',
        env: {
          HOME: home,
          USER: process.env.USER ?? '',
          LOGNAME: process.env.LOGNAME ?? '',
          SHELL: shell,
          TERM: 'dumb',
          ZSH_DISABLE_COMPFIX: 'true',
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        },
      },
      (err, stdout) => {
        if (err) rejectProbe(err)
        else resolveProbe(stdout)
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end()
  })
}

export async function hydrateMacLoginEnv(options?: {
  isPackaged?: boolean
  platform?: NodeJS.Platform
  probe?: (shell: string, args: string[], home: string, timeoutMs: number) => Promise<string>
}): Promise<void> {
  const platform = options?.platform ?? process.platform
  if (
    platform !== 'darwin' ||
    !options?.isPackaged ||
    process.env.HQ_BOT_TEST_HOME ||
    process.env.HQ_BOT_HERMES
  ) {
    return
  }

  const home = homedir()
  let candidateShell = '/bin/zsh'
  try {
    const loginShell = userInfo().shell
    if (loginShell && ALLOWLISTED_LOGIN_SHELLS.has(loginShell)) candidateShell = loginShell
  } catch {
    // Fall back to /bin/zsh.
  }
  const probe = options?.probe ?? runShellEnvProbe
  const apply = (stdout: string) => {
    const { pathDirs, hermesHome } = parseAllowlistedShellEnv(stdout)
    if (pathDirs.length) {
      hydratedHome = home
      hydratedPathDirs = uniqueNonEmpty([...hydratedPathDirs, ...pathDirs])
      clearLocalCommandCache()
    }
    if (hermesHome && !process.env.HERMES_HOME) {
      process.env.HERMES_HOME = hermesHome
      clearLocalCommandCache()
    }
  }

  try {
    apply(await probe(candidateShell, ['-lc', 'env -0'], home, HYDRATE_TIMEOUT_MS))
  } catch {
    // Best-effort startup hydration; never fail app boot.
  }

  // Some Mac users export conda/uv/pipx PATH or HERMES_HOME only in ~/.zshrc or ~/.bashrc.
  if (
    !isAbsolute(localCommand().bin) &&
    !localSource() &&
    (candidateShell === '/bin/zsh' || candidateShell === '/bin/bash')
  ) {
    try {
      apply(await probe(candidateShell, ['-ilc', 'env -0'], home, HYDRATE_TIMEOUT_MS))
    } catch {
      // Ignore interactive shell errors or timeouts.
    }
  }
}

export function resetHydratedMacLoginEnv(): void {
  hydratedHome = undefined
  hydratedPathDirs = []
  clearLocalCommandCache()
}

// Recheck the same locations as attach after installation. The renderer only
// needs to know which instructions to show, never the user's path or environment.
export function localInstallation() {
  const { bin, env, cwd } = resolveLocalCommand(true)
  const paths = isAbsolute(bin)
    ? [bin]
    : env.PATH.split(delimiter)
        .filter(Boolean)
        .map((dir) => resolve(cwd, dir, bin))
  for (const path of paths) {
    if (isExecutableFile(path)) return 'installed'
  }
  if (process.env.HQ_BOT_HERMES) return 'override'
  // Hermes from its own Store package has a command that can't be read as a file.
  if (process.platform === 'win32' && localSource()) return 'installed'
  return bootstrap('default') ? 'installed' : 'missing'
}

// Windows keeps Hermes data in Local AppData. The code is installed beside it
// by the script installer, or inside a package only the CLI can point to.
let installedRoot: string | undefined

export function hermesHomeDir() {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const local = join(process.env.LOCALAPPDATA, 'hermes')
    if (existsSync(local)) return local
  }
  return join(homedir(), '.hermes')
}

export async function hydrateWindowsInstall() {
  if (process.platform !== 'win32' || process.env.HQ_BOT_HERMES || process.env.HQ_BOT_TEST_HOME) return
  const { bin, env, cwd } = localCommand()
  try {
    const { stdout } = await exec(bin, ['--version'], { cwd, env, timeout: 15000, windowsHide: true })
    installedRoot = /^Install directory: (.+?)\r?$/m.exec(stdout)?.[1]
  } catch {
    // Without a CLI there is no packaged install to find.
  }
}

function findWindowsSource(base: string) {
  for (const root of [join(base, 'hermes-agent'), installedRoot]) {
    if (!root || !existsSync(join(root, 'hermes_constants.py'))) continue
    // The data folder's copy comes first: Windows blocks running one inside a Store package.
    const bundled = [join(base, 'tools'), join(root, '..', 'tools')].flatMap((tools) => {
      try {
        return readdirSync(tools)
          .filter((name) => /^python-3\.\d+\.\d+/.test(name))
          .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
          .map((name) => join(tools, name, 'python.exe'))
      } catch {
        return []
      }
    })
    const python = [
      join(root, 'venv/Scripts/python.exe'),
      join(root, '.venv/Scripts/python.exe'),
      ...bundled,
    ].find((candidate) => isExecutableFile(candidate))
    // The faster attach script isn't shipped here, so attaching uses the CLI.
    if (python) return { python, script: undefined, base, root }
  }
}

function findSourceAt(base: string) {
  let realBase: string
  try {
    realBase = realpathSync(base)
  } catch {
    return
  }
  if (process.platform === 'win32') return findWindowsSource(realBase)
  const script = join(realBase, 'hermes-agent/ui-tui/scripts/gateway_bootstrap.py')
  if (!existsSync(script)) return
  let realScript: string
  try {
    realScript = realpathSync(script)
  } catch {
    return
  }
  if (realScript !== realBase && !realScript.startsWith(realBase + sep)) return

  const pythonCandidates: string[] = []
  const toolsDir = join(realBase, 'tools')
  if (existsSync(toolsDir)) {
    try {
      const toolPythons = readdirSync(toolsDir)
        .filter((s) => /^python-3\.\d+\.\d+/.test(s))
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
        .map((name) => join(toolsDir, name, 'bin/python3'))
      pythonCandidates.push(...toolPythons)
    } catch {
      // Ignore unreadable tools directory and try venv locations.
    }
  }
  pythonCandidates.push(
    join(realBase, 'hermes-agent/.venv/bin/python3'),
    join(realBase, '.venv/bin/python3'),
    join(realBase, 'venv/bin/python3'),
  )
  const python = pythonCandidates.find((candidate) => isExecutableFile(candidate))
  if (python) return { python, script, base: realBase, root: resolve(script, '../../..') }
}

// Hermes ships this faster equivalent of 'gateway attach' with source installs.
// Only run a helper under the local Hermes installation, never in a bot workspace.
export function bootstrap(profile: string) {
  if (process.env.HQ_BOT_HERMES) return
  const targetBase = resolve(process.env.HERMES_HOME || hermesHomeDir())
  const source = findSourceAt(targetBase)
  if (!source?.script) return
  const { base, python, script, root } = source
  const home = profile === 'default' ? base : join(base, 'profiles', profile)
  if (!existsSync(home)) return
  return { python, script, home, base, root }
}

export function localSource() {
  if (process.env.HQ_BOT_HERMES && !process.env.HERMES_HOME) return
  const defaultBase = hermesHomeDir()
  if (process.env.HERMES_HOME) {
    const fromEnv = findSourceAt(resolve(process.env.HERMES_HOME))
    if (fromEnv) return fromEnv
  }
  return findSourceAt(defaultBase)
}

// Group membership spans local profiles. Hermes Desktop uses the interactive
// host scope for this operation. Reuse the official owner discovery and
// ticket APIs and keep this grant off the ordinary conversation sockets.
const roomDiscovery = `
import contextlib, json, sys
from pathlib import Path
root = Path(sys.argv[1])
sys.path.insert(0, str(root))
with contextlib.redirect_stdout(sys.stderr):
    from pm.environments import activate_dependencies
    activate_dependencies(root)
    from hermes_constants import get_hermes_home
    from hermes_cli.gateway_runtime import attachable, discover_gateway_endpoint
    from hermes_cli.gateway_runtime_attach import mint_ticket, scrub_client_launch_env
    from hermes_cli.gateway_client import gateway_ws_target
    scrub_client_launch_env()
    home = get_hermes_home()
    target = discover_gateway_endpoint(home, timeout=5)
    if not attachable(target) or target.endpoint.profile_id != str(home.resolve()):
        raise RuntimeError("The primary Hermes gateway is unavailable")
    endpoint = target.endpoint
    url, protocols = gateway_ws_target(endpoint, mint_ticket(home, endpoint, scope="host"))
print(json.dumps(dict(url=url, protocols=protocols, profile_id=endpoint.profile_id, instance_id=endpoint.instance_id)))
`

const MAX_LOCAL_GRANTS = 4
let activeGrants = 0
const grantWaiters: (() => void)[] = []

function acquireGrant(signal?: AbortSignal) {
  if (signal?.aborted) return Promise.reject(signal.reason ?? Error('Aborted'))
  if (activeGrants < MAX_LOCAL_GRANTS) {
    activeGrants++
    return Promise.resolve()
  }
  return new Promise<void>((resolveWait, rejectWait) => {
    const wake = () => {
      signal?.removeEventListener('abort', onAbort)
      resolveWait()
    }
    const onAbort = () => {
      const idx = grantWaiters.indexOf(wake)
      if (idx >= 0) grantWaiters.splice(idx, 1)
      rejectWait(signal?.reason ?? Error('Aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    grantWaiters.push(wake)
  })
}

function releaseGrant() {
  const next = grantWaiters.shift()
  if (next) next()
  else activeGrants = Math.max(0, activeGrants - 1)
}

/** Shared bounded concurrency slot (<= 4) for local Hermes attach & ticket subprocesses. */
export async function withLocalGrantSlot<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  await acquireGrant(signal)
  try {
    signal?.throwIfAborted()
    return await work()
  } finally {
    releaseGrant()
  }
}

class InvalidLocalConnectionError extends Error {}

function parseGrantOutput(output: string, expected?: string): GatewayConnection {
  try {
    const raw = JSON.parse(output)
    const { url, protocols } = raw
    const endpoint = raw.endpoint ?? raw
    if (expected && endpoint.profile_id !== expected) throw new InvalidLocalConnectionError()
    const target = new URL(url)
    if (
      !['ws:', 'wss:'].includes(target.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
      !Array.isArray(protocols) ||
      !protocols.length ||
      !endpoint.instance_id ||
      !endpoint.profile_id
    ) {
      throw new InvalidLocalConnectionError()
    }
    return { url, protocols, profile_id: endpoint.profile_id, instance_id: endpoint.instance_id }
  } catch {
    throw new InvalidLocalConnectionError(
      'Hermes returned an invalid local connection. Check the installed gateway version.',
    )
  }
}

function hasCliExecutable(bin: string, env: NodeJS.ProcessEnv, cwd: string): boolean {
  if (isAbsolute(bin)) return isExecutableFile(bin)
  const paths = (env.PATH ?? '').split(delimiter).filter(Boolean)
  return paths.some((dir) => isExecutableFile(resolve(cwd, dir, bin)))
}

async function grant(profile: string, start: boolean, rooms: boolean, signal?: AbortSignal): Promise<GatewayConnection> {
  await acquireGrant(signal)
  try {
    signal?.throwIfAborted()
    const { bin, env, cwd } = localCommand()
    const deadline = Date.now() + (start ? 75_000 : 18_000)
    const outside = start && process.windowsStore ? hermesProgram(bin, env.PATH) : undefined
    if (outside) {
      await startOutsideStore(outside, profile, cwd)
      return await untilAnswered(async () => {
        const { stdout } = await exec(outside, ['--profile', profile, 'gateway', 'attach', '--json'], {
          cwd, env, timeout: Math.max(1, Math.min(18_000, deadline - Date.now())), windowsHide: true, signal,
        })
        return parseGrantOutput(stdout)
      }, deadline, signal)
    }
    const flags = start ? ['--start'] : []
    const remaining = () => Math.max(1, deadline - Date.now())
    const fast = bootstrap(profile)
    if (fast) {
      let fastError: unknown
      try {
        const args =
          rooms && profile === 'default'
            ? ['-I', '-c', roomDiscovery, fast.root]
            : ['-I', fast.script, ...flags]
        const { stdout } = await exec(fast.python, args, {
          cwd,
          env: { ...env, HERMES_HOME: fast.home },
          timeout: remaining(),
          windowsHide: true,
          signal,
        })
        return parseGrantOutput(stdout, realpathSync(fast.home))
      } catch (error) {
        signal?.throwIfAborted()
        fastError = error
      }
      if (deadline - Date.now() < MIN_FALLBACK_BUDGET_MS || !hasCliExecutable(bin, env, cwd)) {
        throw fastError
      }
    }
    const { stdout } = await exec(bin, ['--profile', profile, 'gateway', 'attach', '--json', ...flags], {
      cwd,
      env,
      timeout: remaining(),
      windowsHide: true,
      signal,
    })
    return parseGrantOutput(stdout)
  } finally {
    releaseGrant()
  }
}

function classifyAttachError(err: unknown, profile: string, start: boolean): Error {
  if (err instanceof InvalidLocalConnectionError) {
    return new Error('Hermes returned an invalid local connection. Check the installed gateway version.')
  }
  const info = err as { code?: unknown; killed?: unknown; signal?: unknown; name?: unknown }
  const code = typeof info?.code === 'string' ? info.code : undefined
  if (code === 'ENOENT') {
    return new Error('Install Hermes Agent or set HQ_BOT_HERMES to the path of the Hermes CLI.')
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return new Error('The Hermes CLI isn’t executable. Check file permissions or HQ_BOT_HERMES.')
  }
  if (
    info?.killed === true ||
    info?.signal === 'SIGTERM' ||
    info?.signal === 'SIGKILL' ||
    code === 'ETIMEDOUT' ||
    info?.name === 'TimeoutError'
  ) {
    return new Error(
      start
        ? 'Hermes didn’t start in time. Run "hermes doctor" in Terminal, then try again.'
        : 'Hermes took too long to respond for ' + profile + '. Check that Hermes Agent is running.',
    )
  }
  if (start) {
    return new Error('Hermes didn’t start for ' + profile + '. Run "hermes doctor" in Terminal and try again.')
  }
  return new Error('Hermes isn’t running for ' + profile + '. Click Start Hermes to launch it.')
}

// A one-use grant is read from stdout and passed straight to the WebSocket.
// Never forward the subprocess error object (it contains stdout) to the UI.
export async function attach(
  profile = 'default',
  start = false,
  rooms = false,
  signal?: AbortSignal,
): Promise<GatewayConnection> {
  if (!validProfile(profile)) throw new Error('Invalid Hermes profile name.')
  try {
    return await grant(profile, start, rooms, signal)
  } catch (err) {
    if (signal?.aborted) throw err
    throw classifyAttachError(err, profile, start)
  }
}

// Keep only the local origin, without the one-time grant, for sibling services.
export const gatewayBinding = new WeakMap<GatewayClient, import('./gatewayHttp').BoundGateway>()
export const gatewayOrigin = new WeakMap<GatewayClient, string>()
export function clientFor(
  profile = 'default',
  start = false,
  rooms = false,
  remote?: () => Promise<GatewayConnection>,
  userDevice?: GatewayClientOptions['userDevice'],
) {
  const client: GatewayClient = new GatewayClient({
    source: 'gui',
    replySurface: 'desktop',
    client: { name: 'hq-bot', version: pkg.version },
    connect:
      (remote && (async () => countedConnection(await remote()))) ??
      (async (initial, recover, signal) => {
        const grant = await attach(profile, start && (initial || recover), rooms, signal)
        signal?.throwIfAborted()
        const origin = new URL(grant.url).origin
        gatewayOrigin.set(client, origin)
        gatewayBinding.set(client, {
          origin: origin.replace(/^ws/, 'http'),
          instance_id: grant.instance_id,
          profile_id: grant.profile_id,
        })
        return grant
      }),
    // This Mac is only ever offered over a remote connection.
    ...(remote && userDevice ? { userDevice } : {}),
    requestTimeoutMs: 45000,
    startupTimeoutMs: start ? 80000 : 22000,
  })
  return client
}
