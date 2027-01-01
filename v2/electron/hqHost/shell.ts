import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DEVICE_EXEC_CANCEL_EXIT, DEVICE_EXEC_DRAIN_MS, DEVICE_EXEC_TIMEOUT_EXIT, runDeviceExec } from '../userDevice/executor'
import { deviceExecEnv } from '../userDevice/service'
import { laterNames, privateRoots, type Rules } from './policy'

export type ShellInput = {
  command: string
  cwd: string
  timeoutMs: number
  signal: AbortSignal
  env: NodeJS.ProcessEnv
  /** Hold the command in this folder. macOS only; the caller checks `sandboxReady` first. */
  sandbox: boolean
  rules: Rules
}
export type ShellResult = {
  output: string
  code: number
  /** Earlier output was dropped. */
  truncated: boolean
  ended: 'exit' | 'timeout' | 'stopped'
  /** Something it started kept running and was stopped. */
  leftovers: boolean
}

const sandboxExec = '/usr/bin/sandbox-exec'
const outputCap = 1024 * 1024
const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

// ------------------------------------------------------------------- Environment

/** An app opened from Finder or a launcher gets almost no PATH. Add the usual places programs are installed. */
export function programPath(base: string | undefined, home: string, platform: NodeJS.Platform) {
  if (platform === 'win32') return base ?? ''
  const usual = [
    ...(platform === 'darwin' ? ['/opt/homebrew/bin', '/opt/homebrew/sbin'] : []), '/usr/local/bin',
    ...['.local/bin', '.cargo/bin', '.bun/bin', '.deno/bin', '.volta/bin', '.pyenv/shims', '.rbenv/shims', '.asdf/shims', 'go/bin'].map((dir) => path.posix.join(home, dir)),
    '/usr/bin', '/bin', '/usr/sbin', '/sbin',
  ]
  // A relative entry would run programs from whatever folder the command is in.
  return [...new Set([...(base ?? '').split(':').filter((dir) => dir.startsWith('/')), ...usual])].join(':')
}
const alsoStripped = [/API_?KEY/i, /COOKIE/i, /_PAT$/i, /^DATABASE_URL$/i, /(?<!^OLD)(?<!^)PWD$/i, /_DSN$/i, /^NODE_(?:OPTIONS|CHANNEL_FD|PATH)$/i, /^BASH_ENV$/i, /^ENV$/i]
export function commandEnv(base: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(deviceExecEnv(base, null)).filter(([name, value]) =>
    // An address with a sign-in in it, such as a database's or a proxy's.
    !alsoStripped.some((rule) => rule.test(name)) && !/:\/\/[^/\s?#]+@/.test(value ?? '')))
  if (platform === 'win32') return env
  return { ...env, HOME: home, PATH: programPath(env.PATH, home, platform), TERM: 'dumb', PAGER: 'cat', GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' }
}

/** The person's shell when it reads ordinary shell scripts. Others, such as fish, get the system's. */
export function personShell(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, exists: (file: string) => boolean = existsSync) {
  const own = env.SHELL
  if (own && path.posix.isAbsolute(own) && /^(?:zsh|bash|ksh|dash|sh)$/.test(path.posix.basename(own)) && exists(own)) return own
  return (platform === 'darwin' ? ['/bin/zsh', '/bin/bash'] : ['/bin/bash', '/usr/bin/bash']).find(exists) ?? '/bin/sh'
}

// ----------------------------------------------------------------- macOS sandbox

// Programs kept in the home folder that commands need. Everything else there stays unreadable.
export const homePrograms = [
  '.nvm', '.volta', '.fnm', '.cargo/bin', '.cargo/registry', '.cargo/git', '.cargo/env', '.rustup', '.pyenv', '.rbenv', '.asdf', '.sdkman', '.bun',
  '.deno', '.local/bin', '.local/lib', '.local/pipx', '.local/share/mise', '.local/share/uv', '.local/share/pnpm', '.local/share/fnm', 'go',
  '.local/node', '.local/opt', '.nodenv', '.n', '.linuxbrew', 'Library/Python', 'Library/pnpm', '.gitconfig', '.config/git/config', '.config/git/ignore',
]
// The disk treats some other letters as these too. A folder's own name is only matched loosely, so it cannot add a rule.
const spelled = (name: string) => [...name].map((char) =>
  char === '.' ? '[.]' : char === 'k' ? '(k|K|\u212a)' : char === 's' ? '(s|S|\u017f)' : /[a-z]/.test(char) ? `[${char}${char.toUpperCase()}]` : char).join('')
function laterRule(folders: string[]) {
  const git = ['hooks', 'commondir', 'gitdir', 'modules', 'worktrees'].map((name) => spelled(name) + '(/.*)?').join('|')
  const own = '(' + folders.map((folder) => (folder === '/' ? '' : folder.replace(/[^A-Za-z0-9/_-]+/g, '[^/]+'))).join('|') + ')'
  // Without `.git` itself, no prepared folder can be moved into its place.
  return `(deny file-write* (regex #"^${own}/(.*/)?${spelled('.git')}(/(${git}|${spelled('config')}[^/]*))?$")` +
    ` (regex #"^${own}/(.*/)?(${laterNames.map(spelled).join('|')})(/|$)"))`
}
/**
 * The rules for a command that runs without asking: write in the folder and a temporary folder of its own, no network, and
 * read only the system, installed programs and the folder. Everything not named is refused, and the last matching rule wins.
 * Paths travel as parameters, so no path can add a rule. Names that other programs run by themselves cannot be written.
 */
export function sandboxProfile(rules: Rules, temp: string) {
  const values: string[] = []
  const at = (value: string) => {
    if (!values.includes(value)) values.push(value)
    return `(param "P${values.indexOf(value)}")`
  }
  const trees = (list: string[]) => list.map((value) => `(subpath ${at(value)})`).join(' ')
  const work = trees([rules.folder, temp])
  const kept = privateRoots(rules)
  const profile = [
    '(version 1)',
    '(deny default)',
    '(allow process-exec* process-fork)',
    '(allow process-info-codesignature sysctl-read system-fsctl)',
    // How the person's other programs were started can hold keys. macOS hides it only when both of these are refused.
    '(deny process-info*) (deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
    '(allow signal process-info* (target same-sandbox))',
    '(allow ipc-posix-sem ipc-posix-shm*)',
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.opendirectoryd.membership")' +
      ' (global-name "com.apple.system.notification_center") (global-name "com.apple.system.logger") (global-name "com.apple.logd"))',
    '(allow file-read*)',
    `(deny file-read* ${trees(['/Users', '/Volumes', '/private/var/folders', '/private/tmp', '/private/var/db', '/private/var/root', '/Library/Keychains', '/Library/Application Support', rules.home])})`,
    // Time zones, and the note that says which developer tools are in use.
    '(allow file-read* (subpath "/private/var/db/timezone") (subpath "/private/var/db/xcode_select_link"))',
    // Names and sizes, or no program could find its way to the folder.
    '(allow file-read-metadata)',
    `(allow file-read* ${trees(homePrograms.map((name) => path.join(rules.home, name)))})`,
    ...(rules.skills?.folders.length ? [`(allow file-read* ${trees(rules.skills.folders)})`] : []),
    `(allow file-read* file-write* ${work})`,
    '(allow file-write-data file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper"))',
    '(allow file-write* (subpath "/dev/fd"))',
    // Private places in the folder, when the folder is as wide as the home folder.
    ...kept.filter((root) => root.startsWith(rules.folder + '/') || rules.folder === '/').map((root) => `(deny file-read-data file-read-xattr file-write* (subpath ${at(root)}))`),
    ...(rules.folder === rules.home ? [`(allow file-read* ${trees(homePrograms.map((name) => path.join(rules.home, name)))})`] : []),
    `(deny file-read-data file-read-xattr file-write* (regex #"/(\\.ssh|\\.gnupg|\\.aws|\\.azure|\\.kube|\\.docker|\\.password-store|\\.netrc|\\.git-credentials|\\.pgpass|\\.pypirc|\\.vault-token|id_rsa|id_dsa|id_ecdsa|id_ed25519)(/|$)") (regex #"\\.(keychain|keychain-db|kdbx)$"))`,
    // The temporary folder too, or a whole prepared project could be moved from there.
    laterRule([rules.folder, temp]),
    // A skill's own programs may run. Changing one is for the person to decide.
    ...(rules.skills ? [`(deny file-write* (subpath ${at(rules.skills.root)}))`] : []),
    `(deny file-read* file-write* (subpath ${at(rules.dataDir)}))`,
  ].join('\n')
  return { profile, args: values.flatMap((value, index) => ['-D', `P${index}=${value}`]) }
}

let ready: Promise<boolean> | undefined
/** Whether macOS will hold a command. False elsewhere, and where the tool is missing or refuses to start. */
export function sandboxReady(platform: NodeJS.Platform): Promise<boolean> {
  if (platform !== 'darwin' || process.platform !== 'darwin' || !existsSync(sandboxExec)) return Promise.resolve(false)
  return (ready ??= new Promise<boolean>((resolve) => {
    const child = spawn(sandboxExec, ['-p', '(version 1)(deny default)(allow process-exec* file-read*)', '/usr/bin/true'], { stdio: 'ignore', timeout: 5000 })
    // Only a yes is kept. A busy computer can be too slow once and fine the next time.
    const no = () => { ready = undefined; resolve(false) }
    child.once('error', no)
    child.once('exit', (code) => (code === 0 ? resolve(true) : no()))
  }))
}

// ----------------------------------------------------------------------- Windows

/** Longest command that still fits on a Windows command line once it is encoded. */
export const windowsCommandLimit = 11_000
/** Encoded, so quotes in the command cannot change how it is read. */
export function windowsShell(command: string, env: NodeJS.ProcessEnv, exists: (file: string) => boolean = existsSync) {
  const get = (name: string) => Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1]
  const system = path.win32.join(get('SystemRoot') || 'C:\\Windows', 'System32')
  const power = [
    path.win32.join(get('ProgramFiles') || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'),
    path.win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  ].find(exists)
  if (!power) return { file: path.win32.join(system, 'cmd.exe'), args: ['/d', '/s', '/c', `"chcp 65001>nul & ${command}"`], verbatim: true }
  const script = "$ProgressPreference='SilentlyContinue'\n[Console]::OutputEncoding=[Text.Encoding]::UTF8\n" + command +
    '\n$hqOk=$?\nif($LASTEXITCODE){exit $LASTEXITCODE}\nif(-not $hqOk){exit 1}\nexit 0'
  return {
    file: power,
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    verbatim: false,
  }
}
/** Ends one process and what it started, by its number. */
export function windowsStop(pid: number, env: NodeJS.ProcessEnv) {
  const root = Object.entries(env).find(([key]) => key.toLowerCase() === 'systemroot')?.[1] || 'C:\\Windows'
  return { file: path.win32.join(root, 'System32', 'taskkill.exe'), args: ['/PID', String(pid), '/T', '/F'] }
}
export function runWindows(input: ShellInput, start: typeof spawn = spawn): Promise<ShellResult> {
  const env = commandEnv(input.env, input.rules.home, 'win32')
  const { file, args, verbatim } = windowsShell(input.command, input.env)
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0, truncated = false, ended: ShellResult['ended'] = 'exit', settled = false, exited = false
    let last: NodeJS.Timeout | undefined
    const child = start(file, args, { cwd: input.cwd, env, windowsHide: true, windowsVerbatimArguments: verbatim, stdio: ['ignore', 'pipe', 'pipe'] })
    const finish = (code: number, extra = '') => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(last)
      input.signal.removeEventListener('abort', stopped)
      resolve({ output: Buffer.concat(chunks).toString('utf8') + extra, code, truncated, ended, leftovers: false })
    }
    const stop = (why: 'timeout' | 'stopped') => {
      // Once it has exited, its number may belong to another program.
      if (settled || exited || ended !== 'exit') return
      ended = why
      // Windows can refuse to end a program. Stop must still answer.
      last = setTimeout(() => { child.kill(); finish(why === 'timeout' ? DEVICE_EXEC_TIMEOUT_EXIT : DEVICE_EXEC_CANCEL_EXIT) }, 5000)
      if (child.pid) {
        const kill = windowsStop(child.pid, input.env)
        start(kill.file, kill.args, { stdio: 'ignore', windowsHide: true }).once('error', () => { child.kill() })
      } else child.kill()
    }
    const stopped = () => stop('stopped')
    const timer = setTimeout(() => stop('timeout'), input.timeoutMs)
    const collect = (chunk: Buffer) => {
      if (settled) return
      chunks.push(chunk)
      size += chunk.length
      while (size > outputCap && chunks.length > 1) {
        size -= chunks.shift()!.length
        truncated = true
      }
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    child.once('error', (error) => finish(127, error.message))
    child.once('exit', (code) => {
      exited = true
      const end = () => finish(ended === 'timeout' ? DEVICE_EXEC_TIMEOUT_EXIT : ended === 'stopped' ? DEVICE_EXEC_CANCEL_EXIT : code ?? 1)
      const drain = setTimeout(end, DEVICE_EXEC_DRAIN_MS)
      child.once('close', () => { clearTimeout(drain); end() })
    })
    input.signal.addEventListener('abort', stopped, { once: true })
    if (input.signal.aborted) stopped()
  })
}

// --------------------------------------------------------------------------- Run

/**
 * Ends what a sandboxed command left in a session of its own, which its process group no longer reaches. Each is known by
 * the temporary folder in its environment, a name no other program has. macOS hides that for its own programs.
 */
async function endStrays(temp: string, started: number) {
  const list = (args: string[]) => new Promise<string[]>((done) => {
    execFile('/bin/ps', args, { timeout: 5000, maxBuffer: 64 * 1024 * 1024 }, (_error, out) => done((out ?? '').split('\n')))
  })
  let found = false
  for (let round = 0; round < 3; round++) {
    // Reading every program's environment is slow, so only those no older than the command are looked at.
    const age = (performance.now() - started) / 1000 + 2
    const young = (await list(['-xo', 'pid=,etime='])).flatMap((line) => {
      const [, pid, days, hours, minutes, seconds] = /^\s*(\d+)\s+(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s*$/.exec(line) ?? []
      return pid && Number(days ?? 0) * 86400 + Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds) <= age ? [pid] : []
    })
    if (!young.length) break
    const strays = (await list(['-Eww', '-o', 'pid=,command=', '-p', young.join(',')]))
      .filter((line) => line.includes('TMPDIR=' + temp + '/')).map((line) => parseInt(line, 10))
    if (!strays.length) break
    found = true
    for (const pid of strays) if (pid > 1 && pid !== process.pid) try { process.kill(pid, 'SIGKILL') } catch { /* Already gone. */ }
  }
  return found
}

/** Runs one command to its end. Nothing it started in its own process group outlives it. */
export async function runShell(input: ShellInput): Promise<ShellResult> {
  input.signal.throwIfAborted()
  const { rules } = input
  if (rules.platform === 'win32') return runWindows(input)
  let env = commandEnv(input.env, rules.home, rules.platform)
  const shell = personShell(input.env, rules.platform)
  let command = input.command
  let temp: string | undefined
  let runner = shell
  const started = performance.now()
  try {
    if (input.sandbox) {
      temp = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'hq-bot-')))
      const { SSH_AUTH_SOCK: _agent, ...rest } = env
      // Start-up files can hold keys, and this command's output goes to a model. ZDOTDIR points zsh at an empty folder.
      env = { ...rest, TMPDIR: temp + '/', TMP: temp, TEMP: temp, TMPPREFIX: path.join(temp, 'zsh'), ZDOTDIR: temp, XDG_CACHE_HOME: path.join(temp, 'cache'), npm_config_cache: path.join(temp, 'npm'), PYTHONDONTWRITEBYTECODE: '1' }
      // The /usr/bin developer shims ask Xcode to write a global lookup cache outside
      // the sandbox. Use the selected toolchain directly, preserving PATH precedence.
      if (process.platform === 'darwin') {
        try {
          const bin = realpathSync.native('/var/db/xcode_select_link/usr/bin')
          if (/^\/(Applications\/[^/]+\.app\/Contents\/Developer|Library\/Developer\/CommandLineTools)\/usr\/bin$/.test(bin))
            env.PATH = env.PATH?.split(':').flatMap(dir => dir === '/usr/bin' ? [bin, dir] : [dir]).join(':')
        } catch { /* No selected developer tools. */ }
      }
      const { profile, args } = sandboxProfile(rules, temp)
      command = 'exec ' + [sandboxExec, '-p', profile, ...args, shell, ...(path.basename(shell) === 'zsh' ? ['-o', 'nobgnice'] : []), '-c', input.command].map(quote).join(' ')
      runner = '/bin/sh'
    }
    const running = runDeviceExec({
      shell: runner, command, login: !input.sandbox, cwd: input.cwd, timeoutMs: input.timeoutMs, env, spawnCwd: '/', outputCap,
    })
    let stopped = false
    const stop = () => { stopped = true; running.cancel(); running.killGroup() }
    input.signal.addEventListener('abort', stop, { once: true })
    if (input.signal.aborted) stop()
    try {
      const result = await running.done
      const group = running.groupAlive()
      if (group) running.killGroup()
      const leftovers = (temp ? await endStrays(temp, started) : false) || group
      return {
        output: result.output, code: result.exit_code, truncated: result.truncated, leftovers: leftovers && !stopped,
        ended: stopped ? 'stopped' : result.exit_code === DEVICE_EXEC_TIMEOUT_EXIT && result.output.includes('[Command timed out after ') ? 'timeout' : 'exit',
      }
    } finally {
      input.signal.removeEventListener('abort', stop)
    }
  } finally {
    if (temp) {
      try { rmSync(temp, { recursive: true, force: true, maxRetries: 2 }) } catch { /* The system clears its temporary folder. */ }
    }
  }
}
