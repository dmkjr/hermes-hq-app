import { execFile, spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { localCommand } from '../connection'

/** Finds, starts and stops the apps on this computer that can answer for a Bot. */

export type AppName = 'codex' | 'claude'
export type FoundApp = { file: string; args: string[]; env: NodeJS.ProcessEnv }
export type FindDeps = {
  env: NodeJS.ProcessEnv
  home: string
  platform: NodeJS.Platform
  /** A program the person picked. */
  override?: string
  /** HQ as people install it, which cannot stand in for Node: it would open a second HQ. */
  packaged?: boolean
  /** Look again at what the person's shell sets. */
  again?: boolean
}
export type Spawn = typeof nodeSpawn

// ------------------------------------------------------------- Environment

// Marks that an outer Claude Code or Codex session leaves on what it starts. With them an app thinks it is a helper of
// that session. HQ has them only when it was itself started from one, as developers do.
const parentMark =
  /^(?:CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_ENV_FILE|CLAUDE_PROJECT_DIR|CLAUDE_AGENT_SDK_VERSION|CLAUDE_CODE_(?:ENTRYPOINT|EXECPATH|BRIEF|SSE_PORT|SESSION_\w+|CHILD_\w+|PARENT_\w+|MESSAGING_\w+|TASK_LIST_ID|STARTER_\w+)|CODEX_(?:CI|SHELL|THREAD_ID|SANDBOX\w*|INTERNAL_\w+|MANAGED_\w+))$/

/**
 * The environment an app starts with: the person's own, whole. Their keys, cloud accounts and proxies are how they
 * signed in to that app, so HQ must not drop any (docs/hq-host.md, “Codex and Claude Code”). Out goes only what HQ, Electron
 * or an outer session added.
 */
export function appEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const fromScript = base.npm_lifecycle_event !== undefined
  return Object.fromEntries(
    Object.entries(base).filter(([key, value]) => {
      if (value === undefined || /^(?:HQ|ELECTRON)_/i.test(key) || key === 'VITE_DEV_SERVER_URL' || parentMark.test(key)) return false
      if (fromScript && /^p?npm_/.test(key)) return false
      // A developer's loader or debugger belongs to HQ. A person's own setting, such as --use-system-ca, stays.
      return key !== 'NODE_OPTIONS' || !/(?:^|\s)(?:-r|--(?:require|import|loader|experimental-loader|inspect)\b)/.test(value)
    }),
  )
}

// ----------------------------------------------------------------- Finding

function runnable(file: string, platform: NodeJS.Platform) {
  try {
    if (!statSync(file).isFile()) return false
    // Windows has no executable bit; the ending decides.
    if (platform !== 'win32') accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

const newestFirst = (a: string, b: string) => b.localeCompare(a, 'en', { numeric: true })
function versionDirs(base: string, tail: string[]) {
  try {
    return readdirSync(base).sort(newestFirst).map((name) => join(base, name, ...tail))
  } catch {
    return []
  }
}

/** Where installers put programs that a Finder or Start menu launch does not have on its PATH. */
function usualFolders({ env, home, platform }: FindDeps) {
  if (platform === 'win32') {
    const roaming = env.APPDATA || join(home, 'AppData', 'Roaming')
    const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    return [
      join(home, '.local', 'bin'),
      join(roaming, 'npm'),
      join(local, 'pnpm'),
      join(local, 'Volta', 'bin'),
      join(home, '.bun', 'bin'),
      join(home, 'scoop', 'shims'),
      join(local, 'Microsoft', 'WinGet', 'Links'),
      ...(env.ProgramFiles ? [join(env.ProgramFiles, 'nodejs')] : []),
    ]
  }
  return [
    join(home, '.local', 'bin'),
    join(home, '.claude', 'local'),
    join(home, '.bun', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, 'Library', 'pnpm'),
    join(home, '.local', 'share', 'pnpm'),
    join(home, '.asdf', 'shims'),
    join(home, '.local', 'share', 'mise', 'shims'),
    ...versionDirs(join(home, '.nvm', 'versions', 'node'), ['bin']),
    ...versionDirs(join(home, '.local', 'share', 'fnm', 'node-versions'), ['installation', 'bin']),
    ...versionDirs(join(home, 'Library', 'Application Support', 'fnm', 'node-versions'), ['installation', 'bin']),
    ...(platform === 'darwin' ? ['/opt/homebrew/bin'] : ['/home/linuxbrew/.linuxbrew/bin', '/snap/bin']),
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ]
}

const pathOf = (env: NodeJS.ProcessEnv) => env.PATH ?? env.Path ?? ''
// Another home folder means a test or a guest. The real one's programs must not leak into it.
const own = (deps: FindDeps) =>
  deps.home === homedir() && deps.platform === process.platform && !deps.env.HQ_BOT_TEST_HOME

function searchPath(deps: FindDeps) {
  const split = deps.platform === 'win32' ? ';' : ':'
  const folders = [
    ...pathOf(deps.env).split(split),
    ...(own(deps) ? localCommand().env.PATH.split(split) : []),
    ...usualFolders(deps),
  ]
  return [...new Set(folders.map((s) => s.trim().replace(/^"(.*)"$/, '$1')).filter((dir) => dir && isAbsolute(dir)))]
}

const script = /\.(?:c|m)?js$/i
/** Node refuses to start a `.cmd` file, and a shell would read the arguments. So read what the file would start. */
export function readShim(file: string): string | undefined {
  let text: string
  try {
    if (statSync(file).size > 64 * 1024) return
    text = readFileSync(file, 'utf8')
  } catch {
    return
  }
  const names = [...text.matchAll(/%(?:~dp0|dp0%)[\\/]?([^"%\r\n]+?\.(?:exe|cjs|mjs|js))/gi)]
    .map((match) => match[1])
    .filter((name) => !/(?:^|[\\/])node\.exe$/i.test(name))
  for (const name of names) {
    const target = resolve(dirname(file), ...name.split(/[\\/]+/))
    if (existsSync(target)) return target
  }
  return
}

function launch(file: string, folders: string[], env: NodeJS.ProcessEnv, { platform, packaged }: FindDeps): FoundApp | undefined {
  let target = file
  if (platform === 'win32' && /\.(?:cmd|bat|ps1)$/i.test(file)) {
    const real = readShim(file)
    if (!real) return
    target = real
  }
  if (!script.test(target)) return { file: target, args: [], env }
  // npm's shim prefers the Node beside it.
  const node = [dirname(file), ...folders]
    .map((dir) => join(dir, platform === 'win32' ? 'node.exe' : 'node'))
    .find((path) => runnable(path, platform))
  if (node) return { file: node, args: [target], env }
  if (packaged) return
  return {
    file: process.execPath,
    args: [target],
    env: process.versions.electron ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env,
  }
}

// What a shell keeps for itself. Everything else may be part of how a person signed in: a tool's own provider names its
// key itself, and a key helper can need any variable.
const shellOwn = /^(?:_|PWD|OLDPWD|SHLVL|TERM|LOGNAME|ZSH_DISABLE_COMPFIX|BASH_FUNC_.*)$/
type ShellAnswer = { found: Partial<Record<AppName, string>>; env: NodeJS.ProcessEnv }
const mark = '\0hq-shell\0'
/** Reads the answer of a shell, which may print anything before the mark. Undefined when it never got that far. */
export function readShell(output: string): ShellAnswer | undefined {
  const at = output.lastIndexOf(mark)
  if (at < 0) return
  const [codex, claude, ...entries] = output.slice(at + mark.length).split('\0')
  const env: NodeJS.ProcessEnv = {}
  for (const entry of entries) {
    const cut = entry.indexOf('=')
    if (cut > 0 && !shellOwn.test(entry.slice(0, cut))) env[entry.slice(0, cut)] = entry.slice(cut + 1)
  }
  const path = (value = '') => (isAbsolute(value.trim()) ? value.trim() : undefined)
  return { found: { codex: path(codex), claude: path(claude) }, env: appEnv(env) }
}
function personShell() {
  try {
    return userInfo().shell || '/bin/zsh'
  } catch {
    return '/bin/zsh'
  }
}
// The shell reads the person's files, and `sh` asks the questions, so fish needs no words of its own.
const shellScript = `printf "\\0hq-shell\\0%s\\0%s\\0" "$(command -v codex)" "$(command -v claude)"; /usr/bin/env -0`
/**
 * An app opened from the Dock or a menu misses what a person set up in their shell. The answer is kept until someone asks
 * for a new look. A shell that failed or was too slow is asked again after a minute.
 */
export function shellReader({ shell = personShell(), timeoutMs = 10_000 }: { shell?: string; timeoutMs?: number } = {}) {
  let last: { at: number; answer?: ShellAnswer } | undefined
  let asking: Promise<ShellAnswer> | undefined
  const none: ShellAnswer = { found: {}, env: {} }
  return (home: string, again = false): Promise<ShellAnswer> => {
    if (!isAbsolute(shell) || !/\/(?:zsh|bash|fish)$/.test(shell)) return Promise.resolve(none)
    // Both apps are looked for in one go, so the second look finds the first one's answer.
    const age = last ? Date.now() - last.at : Infinity
    if (last && (again ? age < 3000 : last.answer || age < 60_000)) return Promise.resolve(last.answer ?? none)
    return (asking ??= new Promise<ShellAnswer | undefined>((done) => {
      const child = execFile(
        shell,
        ['-ilc', `/bin/sh -c '${shellScript}'`],
        {
          cwd: home,
          timeout: timeoutMs,
          killSignal: 'SIGKILL',
          maxBuffer: 1024 * 1024,
          encoding: 'utf8',
          env: { HOME: home, SHELL: shell, TERM: 'dumb', ZSH_DISABLE_COMPFIX: 'true', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
        },
        (_error, stdout) => done(readShell(String(stdout))),
      )
      child.on('error', () => done(undefined))
      child.stdin?.on('error', () => undefined)
      child.stdin?.end()
    }).then((answer) => {
      last = { at: Date.now(), answer }
      return answer ?? none
    }).finally(() => {
      asking = undefined
    }))
  }
}
const askShell = shellReader()

/** The program behind `codex` or `claude`, ready to start without a shell. Undefined when it is not installed. */
export async function findApp(name: AppName, deps: FindDeps): Promise<FoundApp | undefined> {
  const { platform } = deps
  const chosen = deps.env[name === 'codex' ? 'HQ_BOT_CODEX' : 'HQ_BOT_CLAUDE'] || deps.override
  if (chosen === 'none') return
  const folders = searchPath(deps)
  // Started from a terminal, HQ already has what the shell set.
  const shell = platform !== 'win32' && own(deps) && !deps.env.SHLVL ? await askShell(deps.home, deps.again) : undefined
  const env = { ...shell?.env, ...appEnv(deps.env) }
  // Windows calls it Path. Two spellings in one environment would leave the child to pick.
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key]
  const from = (file: string) => {
    // An npm shim starts `node` from PATH, so the app's own folder goes first.
    const paths = [...new Set([dirname(file), ...folders, ...pathOf(shell?.env ?? {}).split(':').filter(isAbsolute)])]
    return launch(file, folders, { ...env, PATH: paths.join(platform === 'win32' ? ';' : ':') }, deps)
  }
  if (chosen) {
    const file = isAbsolute(chosen) ? chosen : resolve(deps.home, chosen)
    return script.test(file) ? (existsSync(file) ? from(file) : undefined) : runnable(file, platform) ? from(file) : undefined
  }
  const names = platform === 'win32' ? [`${name}.exe`, `${name}.cmd`] : [name]
  for (const dir of folders) {
    for (const each of names) {
      const file = join(dir, each)
      const found = runnable(file, platform) ? from(file) : undefined
      if (found) return found
    }
  }
  if (platform !== 'win32' && own(deps)) {
    const file = (shell ?? (await askShell(deps.home, deps.again))).found[name]
    if (file && runnable(file, platform)) return from(file)
  }
  return
}

// ----------------------------------------------------------------- Running

export type LineOptions = FoundApp & {
  cwd: string
  onLine(line: string): void
  /** Called once, after the last line. `error` is set when the app could not start or broke its own rules. */
  onExit(end: LineExit): void
  /** For an app that would work on alone after a crash of HQ. */
  watched?: boolean
  /** Asks the app to finish by itself before HQ signals it. Its input is closed right after. */
  farewell?: () => void
  /** The longest line HQ will hold. A longer one ends the app, because an answer would be lost. */
  maxLine?: number
  /** How long each step of a stop may take. */
  graceMs?: number
  spawn?: Spawn
  platform?: NodeJS.Platform
}
export type LineExit = { code: number | null; signal: NodeJS.Signals | null; error?: 'start' | 'tooLong'; tail: string }

const running = new Set<LineProcess>()

/** Waits for its input to close, which happens only when HQ is gone, and then ends one app's group. */
function watch(pid: number): ChildProcess {
  const watcher = nodeSpawn('/bin/sh', ['-c', 'read -r _; kill -TERM -- "-$1"', 'sh', String(pid)], {
    stdio: ['pipe', 'ignore', 'ignore'], detached: true, cwd: '/', env: {},
  })
  watcher.on('error', () => undefined)
  watcher.stdin?.on('error', () => undefined)
  watcher.unref()
  return watcher
}
const tailSize = 4000

/** Takes keys and tokens out of an app's own error text. */
export const withoutSecrets = (text: string) =>
  text
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/\b(?:sk|rk|pk|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{8,}/g, '[removed]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)*/g, '[removed]')
    .replace(/\b(bearer|authorization|api[-_ ]?key|token|password|secret)(["']?\s*[:=]?\s*["']?)(?!\[removed\])[^\s"',;]{6,}/gi, '$1$2[removed]')

/** One app that talks in lines of JSON. It has its own process group, and HQ only ever signals that. */
export class LineProcess {
  readonly pid?: number
  readonly exited: Promise<LineExit>
  private readonly child?: ChildProcess
  private readonly platform: NodeJS.Platform
  private readonly grace: number
  private tail = ''
  private ended = false
  private left = false
  private error?: LineExit['error']
  private stopping?: Promise<void>
  private watcher?: ChildProcess
  private settle!: (end: LineExit) => void

  constructor(private readonly options: LineOptions) {
    this.platform = options.platform ?? process.platform
    this.grace = options.graceMs ?? 2000
    this.exited = new Promise((done) => {
      this.settle = done
    })
    let child: ChildProcess
    try {
      child = (options.spawn ?? nodeSpawn)(options.file, options.args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: this.platform !== 'win32',
        windowsHide: true,
        shell: false,
      })
    } catch {
      // A bad folder or program name throws here on some systems and reports later on others.
      queueMicrotask(() => this.finish(null, null, 'start'))
      return
    }
    this.child = child
    this.pid = child.pid
    running.add(this)
    if (options.watched && child.pid && this.platform !== 'win32') this.watcher = watch(child.pid)
    this.read(child)
    // An app that quits early closes its input. That is an exit, not a second error.
    child.stdin?.on('error', () => undefined)
    child.stderr?.on('data', (chunk: Buffer) => {
      this.tail = (this.tail + chunk.toString('utf8')).slice(-tailSize * 2)
    })
    child.stderr?.on('error', () => undefined)
    child.once('error', () => {
      if (child.pid === undefined) this.finish(null, null, 'start')
    })
    child.once('exit', (code, signal) => {
      this.left = true
      // Its helpers have nobody to answer to now.
      if (this.platform !== 'win32') this.signal('SIGTERM')
      // Something the app started can hold its output open for hours. Take what is there and move on.
      const wait = setTimeout(() => {
        child.stdout?.destroy()
        child.stderr?.destroy()
        this.finish(code, signal)
      }, 250)
      child.once('close', () => {
        clearTimeout(wait)
        this.finish(code, signal)
      })
    })
  }

  get alive() {
    return !this.ended && !this.left && !this.stopping
  }

  private read(child: ChildProcess) {
    const decoder = new StringDecoder('utf8')
    const max = this.options.maxLine ?? 64 * 1024 * 1024
    let parts: string[] = []
    let size = 0
    child.stdout?.on('error', () => undefined)
    child.stdout?.on('data', (chunk: Buffer) => {
      if (this.error) return
      let text = decoder.write(chunk)
      for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n')) {
        const line = parts.join('') + text.slice(0, at)
        parts = []
        size = 0
        text = text.slice(at + 1)
        if (line.trim()) this.options.onLine(line.endsWith('\r') ? line.slice(0, -1) : line)
      }
      if (!text) return
      parts.push(text)
      size += text.length
      if (size > max) {
        parts = []
        this.error = 'tooLong'
        void this.stop()
      }
    })
  }

  private finish(code: number | null, signal: NodeJS.Signals | null, error?: LineExit['error']) {
    if (this.ended) return
    if (this.left && this.platform !== 'win32') this.signal('SIGKILL')
    this.ended = true
    running.delete(this)
    this.watcher?.kill('SIGKILL')
    const end: LineExit = { code, signal, tail: withoutSecrets(this.tail).slice(-tailSize) }
    if (error ?? this.error) end.error = error ?? this.error
    this.options.onExit(end)
    this.settle(end)
  }

  /** False when the app is gone and will not read it. */
  send(message: unknown): boolean {
    const input = this.child?.stdin
    if (!input || this.ended || this.left || input.destroyed || input.writableEnded) return false
    try {
      input.write(JSON.stringify(message) + '\n')
      return true
    } catch {
      return false
    }
  }

  /** Signals this app's own group and nothing else. */
  signal(signal: NodeJS.Signals): boolean {
    const pid = this.child?.pid
    if (!pid || this.ended) return false
    if (this.platform === 'win32') {
      // Windows has no groups. This ends the app and everything it started.
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => undefined)
      return true
    }
    try {
      return process.kill(-pid, signal)
    } catch {
      return false
    }
  }

  /** Lets the app finish by itself, then makes it. Settles once it is gone. */
  stop(): Promise<void> {
    return (this.stopping ??= this.end())
  }

  private async end() {
    if (this.ended) return
    const gone = async () => {
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<boolean>((done) => {
        timer = setTimeout(() => done(false), this.grace)
      })
      const result = await Promise.race([this.exited.then(() => true), late])
      clearTimeout(timer)
      return result
    }
    if (!this.error) this.options.farewell?.()
    try {
      this.child?.stdin?.end()
    } catch {
      // Already closed.
    }
    if (await gone()) return
    this.signal('SIGTERM')
    if (await gone()) return
    this.signal('SIGKILL')
    if (await gone()) return
    // The system still holds it. HQ has done what it may.
    this.finish(null, 'SIGKILL')
  }
}

/** Stops every app HQ started. For when HQ quits. */
export async function stopAllApps(): Promise<void> {
  await Promise.all([...running].map((app) => app.stop()))
}

// A quit that skips the orderly path must not leave an app working on its own. Both apps run commands in groups of their
// own, which only they can end, so they get to do that: a kill would leave the commands behind.
process.once('exit', () => {
  for (const app of running) app.signal('SIGTERM')
})
