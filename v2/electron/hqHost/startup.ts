import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import type { App } from 'electron'
import type { HQStartupStatus } from '../../src/shared/hqHost'
import { windowsAppId } from '../windowsDesktop'

export const loginFlag = '--hq-bots-at-login'
const failed = 'HQ couldn’t change startup. Check your system settings and try again.'
type State = 'on' | 'off' | 'blocked'
type LoginItem = {
  read(): State
  set(on: boolean): void
  atLogin(argv: readonly string[]): boolean
}
type Options = {
  packaged: boolean
  store: boolean
  platform: NodeJS.Platform
  app: Pick<App, 'getLoginItemSettings' | 'setLoginItemSettings'>
  exec: string
  config: string
}

/** Never register Electron itself, a fixture, or a versioned path inside a Store package. */
export function loginItem({ packaged, store, platform, app, exec, config }: Options): LoginItem | undefined {
  if (!packaged || store) return
  if (platform === 'darwin') return {
    read() {
      const { status, openAtLogin } = app.getLoginItemSettings()
      if (status === 'requires-approval') return 'blocked'
      return openAtLogin ? 'on' : 'off'
    },
    set: openAtLogin => app.setLoginItemSettings({ openAtLogin }),
    atLogin: () => app.getLoginItemSettings().wasOpenedAtLogin,
  }
  const atLogin = (argv: readonly string[]) => argv.includes(loginFlag)
  if (platform === 'win32') {
    const options = { path: exec, args: [loginFlag] }
    return {
      read() {
        // openAtLogin matches the command but stays true when disabled in Task Manager.
        const { openAtLogin, launchItems } = app.getLoginItemSettings(options)
        if (!openAtLogin) return 'off'
        return launchItems.some(item => item.name === windowsAppId && item.scope === 'user' && item.enabled) ? 'on' : 'blocked'
      },
      set: openAtLogin => app.setLoginItemSettings({ ...options, openAtLogin }),
      atLogin,
    }
  }
  if (platform !== 'linux' || !isAbsolute(exec) || /[\r\n\0]/.test(exec)) return
  // Desktop Entry escaping, in the same order as packaging/linux/install.sh. No shell.
  const quoted = exec.replaceAll('%', '%%').replace(/["`$\\]/g, '\\$&').replaceAll('\\', '\\\\')
  const file = join(config, 'autostart', 'com.hqbot.linux.bots.desktop')
  const entry = '[Desktop Entry]\nType=Application\nName=HQ Bot\nExec="' + quoted + '" ' + loginFlag + '\nTerminal=false\n'
  return {
    read() {
      const saved = readOptional(file)
      if (saved === undefined) return 'off'
      // A desktop may add Hidden=true or its own disable flag. Never repair it on launch.
      const active = saved.replace(/^(?:Hidden=false|X-GNOME-Autostart-enabled=true)\n/gm, '')
      return active === entry ? 'on' : 'blocked'
    },
    set(on) {
      if (on) {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
        writeFileSync(file, entry, { flag: 'wx', mode: 0o600 })
      } else rmSync(file, { force: true })
    },
    atLogin,
  }
}

function readOptional(path: string) {
  try { return readFileSync(path, 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

type Host = {
  root: string
  packaged: boolean
  /** Undefined when the offer is disabled or the saved HQ account was removed. */
  account(): string | undefined
  running(): boolean
  readOnly(): boolean
  quitting(): boolean
}

/** Local consent belongs to one saved account. An old OS entry alone can never run a new set of Bots. */
export class HQStartup {
  private readonly file: string
  constructor(private host: Host, private item?: LoginItem) {
    this.file = join(host.root, 'hq-host', 'start-at-login')
  }

  /** Keep the existing Mac and Windows window policies independent of starting at login. */
  background() {
    const host = this.host
    return host.packaged && !host.quitting() && host.running() && !!host.account()
  }

  /** An automatic launch has no default window. A stale login item has no work at all. */
  entry(argv: readonly string[]): 'open' | 'background' | 'skip' {
    if (!this.item) return 'open'
    try {
      if (!this.item.atLogin(argv)) return 'open'
    } catch { return 'open' /* An unavailable macOS query must not lock the person out. */ }
    try {
      const owner = readOptional(this.file)
      const id = this.host.account()
      // macOS also reports login items people added themselves, including gateway-only installations.
      if (!owner && !id && !argv.includes(loginFlag)) return 'open'
      if (id && !this.host.quitting() && owner === id && this.item.read() === 'on') return 'background'
    } catch { /* A locked account or uncertain consent must not start work. */ }
    return 'skip'
  }

  status(id: string): HQStartupStatus {
    if (!id || id !== this.host.account() || this.host.quitting()) throw Error('Run Bots on this Mac first.')
    const running = this.host.running()
    const background = this.background()
    if (!this.item) return { running, background, login: 'unavailable' }
    try {
      const login = readOptional(this.file) === id ? this.item.read() : 'off'
      return { running, background, login }
    } catch {
      return { running, background, login: 'unknown' }
    }
  }

  change(id: string, on: boolean, confirm: () => boolean): HQStartupStatus {
    const before = this.status(id)
    if (!this.item || typeof on !== 'boolean') throw Error(failed)
    if (on) {
      if (!before.running || this.host.readOnly() || before.login !== 'off') throw Error(failed)
      if (!confirm()) return before
      if (this.host.readOnly() || this.status(id).login !== 'off' || !this.host.running()) throw Error(failed)
    }
    try {
      if (on) {
        // An explicit choice is the only place an OS entry is ever created.
        this.item.set(true)
        try {
          if (this.item.read() === 'off') throw Error(failed)
          writeFileSync(this.file, id, { mode: 0o600 })
        } catch (error) {
          this.item.set(false)
          throw error
        }
      } else this.remove(id)
    } catch { throw Error(failed) }
    return this.status(id)
  }

  /** Account removal and turning the switch off both revoke consent, even on a read-only computer. */
  remove(id: string) {
    if (!this.item || readOptional(this.file) !== id) return
    // Either one suffices to prevent work, even if the OS refuses to remove its entry.
    try { rmSync(this.file, { force: true }) }
    finally { this.item.set(false) }
    if (this.item.read() !== 'off') throw Error(failed)
  }
}
