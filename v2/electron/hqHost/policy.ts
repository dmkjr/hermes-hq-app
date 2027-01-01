import { lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import type { ApprovalAsk, HQAccess, SkillPlaces } from './types'

// What a Bot on this computer may do. `locate` finds the real place behind a path. `decide` is pure: it turns that
// place and the Bot's access into allow, ask or refuse, exactly as the Access table in docs/hq-host.md says.

export type Rules = { home: string; dataDir: string; folder: string; platform: NodeJS.Platform; skills?: SkillPlaces }
export type Place = {
  /** The real path. Links, `..` and letter case are already resolved. */
  path: string
  /** In the Bot's own folder. */
  inside: boolean
  /** HQ's own data. Never opened, whatever the access. */
  own: boolean
  /** Sign-ins, keys and other apps' data. */
  private: boolean
  /** A Windows network path that nothing has touched yet: only looking at one sends the person's sign-in there. */
  network: boolean
  /** Where HQ keeps skills: `open` in one this Bot has. */
  skill?: 'open' | 'other'
}
export type Action =
  | { type: 'read' | 'list' | 'search'; place: Place }
  /** `change` is the whole new text, or both sides of an edit. */
  | { type: 'write'; place: Place; exists: boolean; change: string }
  /** `sandbox` is true when this computer can hold the command in the Bot's folder. */
  | { type: 'command'; command: string; cwd: Place; sandbox: boolean; outside?: boolean; reason?: string }
  /** `apps`: the chat holds text from a connected app, and an address can carry some of it out. */
  | { type: 'page'; url: URL; apps?: boolean }
export type Decision = { do: 'allow'; sandbox?: boolean } | { do: 'ask'; ask: ApprovalAsk } | { do: 'refuse'; reason: string }

/** A sentence the model reads instead of a result. */
export class Refusal extends Error {}

/** A person can read this much before they decide. Longer changes must come in parts. */
export const askLimit = 100_000

const ownData = 'This belongs to HQ itself and is never available. Do not try another way to reach it.'

// ------------------------------------------------------------------ Showing text

const unseen =
  /[\x00-\x08\x0b-\x1f\x7f-\x9f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb\ud800-\udfff\u{e0000}-\u{e0fff}]/gu
/** Characters that hide or reorder text are written out, so a person reads exactly what will happen. */
export const visible = (text: string) =>
  text.replace(/\r\n/g, '\n').replace(unseen, (char, at: number, all: string) => {
    // Emoji are built with these two.
    if (/[\u200d\ufe0f]/.test(char) && /[\p{Extended_Pictographic}\u{1f3fb}-\u{1f3ff}\ufe0f]$/u.test(all.slice(Math.max(0, at - 2), at)))
      return char
    return '[U+' + char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0') + ']'
  })
    // Empty space could push what follows out of sight.
    .replace(/\n(?:(?:[^\S\n]|\u2800)*\n){3,}/g, (gap) => `\n[${gap.split('\n').length - 2} empty lines]\n`)
    .replace(/(?:[^\S\n]|\u2800){80,}/g, (gap) => `[${gap.length} spaces]`)

// ------------------------------------------------------------------------- Paths

const lib = (platform: NodeJS.Platform) => (platform === 'win32' ? path.win32 : path.posix)
/** Exact. Both sides must be real paths, so this may be used to allow. */
export function within(root: string, target: string, platform: NodeJS.Platform) {
  const rest = lib(platform).relative(root, target)
  return rest === '' || (rest !== '..' && !/^\.\.[\\/]/.test(rest) && !lib(platform).isAbsolute(rest))
}
// Disks that ignore case also fold letters such as the long s. Upper case first catches those. Only used to refuse.
const fold = (value: string) => value.normalize('NFC').toUpperCase().toLowerCase()
const near = (root: string, target: string, platform: NodeJS.Platform) => within(fold(root), fold(target), platform)

const networkPath = (value: string, platform: NodeJS.Platform) => platform === 'win32' && /^[\\/]{2}/.test(value)

/** The absolute path a model meant, before links are followed. Throws a `Refusal` for names no file should have. */
export function lexical(raw: string, rules: Rules) {
  const { platform, home, folder } = rules
  if (!raw || raw.length > 4096) throw new Refusal('Give a path of 1 to 4,096 characters.')
  if (/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(raw)) throw new Refusal('This path has hidden characters in it.')
  const p = lib(platform)
  const named = /^~(?=$|[\\/])/.test(raw) ? home + raw.slice(1) : raw
  // Other spellings of any path on the disk, by number or by rule.
  if (platform === 'darwin' && /^\/+\.(?:vol|nofollow|resolve|file)(?:\/|$)/i.test(path.posix.normalize(named)))
    throw new Refusal('Give the ordinary path of this file.')
  if (platform === 'win32') {
    if (/^[\\/]{2}[?.](?:[\\/]|$)/.test(named) || /^[\\/]\?\?[\\/]/.test(named)) throw new Refusal('Device paths are not available.')
    // `C:file` depends on that drive's own current folder.
    if (/^[a-z]:(?![\\/])/i.test(named)) throw new Refusal('Give the full path, such as C:\\Users\\me\\notes.txt.')
    for (const part of named.replace(/^[a-z]:/i, '').split(/[\\/]/)) {
      if (part.includes(':')) throw new Refusal('A file name cannot have a colon in it.')
      if (/^(?:con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³])(?:\..*)?$/i.test(part.trimEnd()))
        throw new Refusal('Windows keeps this name for a device.')
      if (/[. ]$/.test(part) && part !== '.' && part !== '..') throw new Refusal('A name cannot end with a dot or a space on Windows.')
    }
  }
  return p.resolve(folder, named)
}

const code = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code
// macOS shows every file twice, and the second name looks real too.
const secondName = '/System/Volumes/Data/'
function oneName(real: string) {
  if (process.platform !== 'darwin' || !real.startsWith(secondName)) return real
  const usual = real.slice(secondName.length - 1)
  return sameFile(real, usual) ? usual : real
}
function sameFile(a: string, b: string) {
  try {
    const one = statSync(a, { bigint: true }), two = statSync(b, { bigint: true })
    return one.ino !== 0n && one.ino === two.ino && one.dev === two.dev
  } catch {
    return false
  }
}
/** Is HQ's data here under some other name, such as a second mount of the same disk? */
function holds(root: string, target: string) {
  for (let at = target; ; at = path.dirname(at)) {
    if (sameFile(root, at)) return true
    if (at === path.dirname(at)) return false
  }
}

/** The real path, also for something that does not exist yet and for links that lead nowhere. */
export function realPlace(target: string, hops = 0): string {
  if (hops > 40) throw new Refusal('This path has too many links in it.')
  try {
    return oneName(realpathSync.native(target))
  } catch (error) {
    if (code(error) !== 'ENOENT') throw error
  }
  const up = path.dirname(target)
  if (up === target) throw new Refusal('This disk or folder does not exist.')
  let link: string | undefined
  try {
    if (lstatSync(target).isSymbolicLink()) link = readlinkSync(target)
  } catch (error) {
    if (code(error) !== 'ENOENT') throw error
  }
  const parent = realPlace(up, hops + 1)
  // Creating this file would create the one the link points at.
  return link === undefined ? path.join(parent, path.basename(target)) : realPlace(path.resolve(parent, link), hops + 1)
}

// Anywhere: names that only ever hold keys and sign-ins.
const secretName =
  /^(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.password-store|\.netrc|_netrc|\.git-credentials|\.pgpass|\.pypirc|\.vault-token|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|.*\.keychain(?:-db)?|.*\.kdbx)$/
/** In the home folder: other apps' sign-ins, histories and private data. */
export const privateHome = {
  common: [
    '.codex', '.claude', '.claude.json', '.openclaw', '.hermes', '.gemini', '.cursor', '.copilot', '.config', '.npmrc', '.yarnrc.yml',
    '.cargo/credentials', '.cargo/credentials.toml', '.gem/credentials', '.m2/settings.xml', '.gradle/gradle.properties', '.terraform.d',
    '.bash_history', '.zsh_history', '.zsh_sessions', '.sh_history', '.python_history', '.node_repl_history', '.psql_history',
    '.mysql_history', '.local/share/fish',
  ],
  darwin: ['Library'],
  win32: ['AppData'],
  linux: ['.local/share', '.mozilla', '.thunderbird', '.pki', '.var', 'snap'],
} as const
// Cloud drives live in Library, but hold the person's own documents. Program files under .local/share hold none.
const openHome: Record<string, readonly string[]> = {
  darwin: ['Library/Mobile Documents', 'Library/CloudStorage'],
  linux: ['.local/share/pnpm', '.local/share/mise', '.local/share/uv'],
}
const privateSystem: Record<string, readonly string[]> = {
  darwin: ['/Library/Keychains', '/private/var/db', '/private/var/root', '/private/etc/sudoers', '/private/etc/master.passwd'],
  linux: ['/root', '/etc/shadow', '/etc/gshadow', '/etc/sudoers', '/etc/ssl/private', '/proc', '/run/secrets', '/var/lib'],
}
const homeList = (platform: NodeJS.Platform): readonly string[] =>
  platform === 'darwin' || platform === 'win32' ? privateHome[platform] : privateHome.linux

/** Private places as folders and files, without any the Bot's own folder is in: a person chose that folder. */
export function privateRoots(rules: Rules) {
  const { platform, home, folder } = rules
  const p = lib(platform)
  return [
    ...[...privateHome.common, ...homeList(platform)].map((name) => p.join(home, ...name.split('/'))),
    ...(privateSystem[platform] ?? []),
  ].filter((root) => !near(root, folder, platform))
}
export function isPrivate(target: string, rules: Rules) {
  const { platform, home, folder } = rules
  const p = lib(platform)
  // A folder kept inside `.docker`, say, was a person's choice. Its own path is not held against it.
  const rest = within(folder, target, platform) ? p.relative(folder, target) : target
  if (fold(rest).split(/[\\/]/).some((part) => secretName.test(part))) return true
  if ((openHome[platform] ?? []).some((name) => near(p.join(home, name), target, platform))) return false
  return privateRoots(rules).some((root) => near(root, target, platform))
}

// Names other programs look for and run by themselves: Git hooks, editor tasks, start-up files, other agents' settings.
export const laterNames = [
  '.vscode', '.idea', '.zed', '.cursor', '.devcontainer', '.husky', '.githooks', '.envrc', '.claude', '.codex', '.gemini', '.mcp.json',
  '.zshrc', '.zshenv', '.zprofile', '.zlogin', '.bashrc', '.bash_profile', '.bash_login', '.profile',
]
/** Could writing here make something run later, outside every limit HQ has? */
export function runsLater(target: string, { folder, platform }: Pick<Rules, 'folder' | 'platform'>) {
  // The Bot's own folder may lie in such a place. A person chose it.
  const rest = within(folder, target, platform) ? lib(platform).relative(folder, target) : target
  return fold(rest).split(/[\\/]/).some((part) => part === '.git' || laterNames.includes(part))
}
const laterNote = 'Other programs can run what this file says later, without asking.'
export const skillNote = 'Every Bot that has this skill follows what it says from now on.'
/** Does this path reach into the skills folder, or hold it? */
export const nearSkills = (target: string, root: string, platform: NodeJS.Platform) => near(root, target, platform) || near(target, root, platform)

export function place(real: string, rules: Rules, network = false): Place {
  const { platform, folder, dataDir } = rules
  const own = near(dataDir, real, platform) ||
    // HQ's own memory and environment.
    (platform === 'linux' && new RegExp('^/proc/(?:self|thread-self|' + process.pid + ')(?:/|$)').test(real))
  const skill = !rules.skills || !near(rules.skills.root, real, platform) ? undefined
    : rules.skills.folders.some((one) => within(one, real, platform)) ? 'open' : 'other'
  return { path: real, inside: within(folder, real, platform), own, private: isPrivate(real, rules), network, ...(skill ? { skill } : {}) }
}

/** `rules` with every link resolved, so later comparisons are between real paths. */
export function realRules(rules: Rules): Rules {
  let folder: string
  try {
    folder = realPlace(rules.folder)
    if (!statSync(folder).isDirectory()) throw new Error()
  } catch {
    throw new Refusal('This Bot’s folder is missing. Ask the person to choose it again.')
  }
  const settle = (value: string) => {
    try { return realPlace(value) } catch { return value }
  }
  const { skills } = rules
  return {
    ...rules, folder, home: settle(rules.home), dataDir: settle(rules.dataDir),
    ...(skills ? { skills: { root: settle(skills.root), folders: skills.folders.map(settle) } } : {}),
  }
}
/** `rules` must come from `realRules`. `touch` follows a network path, once a person or Full access allowed it. */
export function locate(raw: string, rules: Rules, touch = false): Place {
  const target = lexical(raw, rules)
  if (networkPath(target, rules.platform) && !touch && !within(rules.folder, target, rules.platform)) return place(target, rules, true)
  const found = place(realPlace(target), rules)
  return found.own || !holds(rules.dataDir, found.path) ? found : { ...found, own: true }
}

// --------------------------------------------------------------------- Decisions

/** `www.example.com` and `example.com` are one site to a person. */
export const siteOf = (url: URL) => url.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '')

const where = (target: Place) => (target.private ? 'This is a private place.\n' : '') + visible(target.path)
const allow: Decision = { do: 'allow' }
function ask(value: ApprovalAsk): Decision {
  return value.detail.length > askLimit
    ? { do: 'refuse', reason: 'This is too long for a person to check. Do it in smaller parts.' }
    : { do: 'ask', ask: value }
}

/** Does a command name HQ's own data? A spelling check only: what stops a sandboxed command is the sandbox. */
export function namesOwnData(command: string, rules: Rules) {
  const plain = (value: string) => fold(value).replace(/["'`\\^]/g, '').replaceAll('/', '')
  const text = plain(command)
  const p = lib(rules.platform)
  const rest = p.relative(rules.home, rules.dataDir)
  // `hq-host/host.db`, from the folder that holds it.
  if (fold(command).replace(/["'`^]/g, '').replaceAll('\\', '/').includes(fold(p.basename(rules.dataDir)) + '/')) return true
  return text.includes(plain(rules.dataDir)) || (!rest.startsWith('..') && !p.isAbsolute(rest) && text.includes(plain(rest)))
}

/** The tools whose answers come from a connected app. A chat that used one holds text a stranger may have written. */
export const appTools = ['find_app_tools', 'read_app_tool', 'use_app_tool', 'read_mac_calendar', 'read_mac_reminders', 'read_mac_gmail', 'read_mac_google_drive', 'direct_notion', 'direct_linear', 'find_mcp_tools', 'use_mcp_tool', 'browser_control', 'computer_control', 'delegate_task', 'ask_installed_agent']
export const appsNote = 'This chat holds text from a connected app. Opening a page can send some of it to that site.'
const folderNote = 'The Bot can change files in its folder at any time. This runs whatever they hold at that moment.'

export function decide(access: HQAccess, action: Action, rules: Rules): Decision {
  if (action.type === 'page') {
    return access === 'full' || (access === 'folder' && !action.apps) ? allow : ask({
      kind: 'access', title: 'Open a web page', detail: visible(action.url.href), 
      // A yes from before the chat held such text was given without knowing it.
      remember: (action.apps ? 'site+apps:' : 'site:') + siteOf(action.url),
      ...(action.apps ? { note: appsNote } : {}),
    })
  }
  if (action.type === 'command') {
    const { command, cwd } = action
    if (cwd.own || namesOwnData(command, rules)) return { do: 'refuse', reason: ownData }
    if (access === 'full') return allow
    if (access === 'folder' && action.sandbox && !action.outside && cwd.inside && !cwd.private) return { do: 'allow', sandbox: true }
    const reason = action.reason ? '\n\nThe Bot says: ' + visible(action.reason) : ''
    return ask({
      kind: 'command',
      title: access === 'folder' && action.sandbox ? 'Run a command outside its folder limits' : 'Run a command',
      detail: visible(command) + '\n\nIn ' + where(cwd) + reason,
      command: visible(command),
      cwd: visible(cwd.path),
      // With access to its folder, the Bot can change what the same command runs, so each time is a new question.
      ...(access === 'folder' ? { note: folderNote } :
        // The exact text, not the shown one, or two commands could share an answer.
        { remember: 'command:' + cwd.path + '\n' + command }),
    })
  }
  const { place: target } = action
  if (target.own) return { do: 'refuse', reason: ownData }
  // What a skill says, every Bot that has it follows later. So nobody but the person changes one, whatever the access.
  if (action.type === 'write' && target.skill) return ask({
    kind: 'files', title: action.exists ? 'Change a file of a skill' : 'Add a file to a skill',
    detail: where(target) + '\n\n' + visible(action.change), note: skillNote, always: true,
  })
  if (access === 'full' || (target.skill === 'open' && action.type !== 'write' && !target.private)) return allow
  const free = target.inside && !target.private
  if (action.type === 'write') {
    const later = runsLater(target.path, rules)
    if (free && !later && access === 'folder') return allow
    return ask({
      kind: 'files',
      title: target.inside && later ? (action.exists ? 'Change a file that can run programs' : 'Create a file that can run programs') :
        target.inside ? (action.exists ? 'Change a file' : 'Create a file') :
        action.exists ? 'Change a file outside its folder' : 'Create a file outside its folder',
      detail: where(target) + '\n\n' + visible(action.change),
      ...(later ? { note: laterNote } : {}),
      // An unopened network path can turn out to be another file. The rest is too much to allow unseen.
      ...(target.network || target.private || later ? {} : { remember: 'file:' + target.path }),
    })
  }
  if (free) return allow
  // Reading once must not become writing later, so these answers are kept apart from `file:<path>`.
  const [title, key] = action.type === 'read' ? ['Read a file outside its folder', 'read'] :
    action.type === 'list' ? ['List a folder outside its own', 'list'] : ['Search a folder outside its own', 'search']
  return ask({
    kind: 'files',
    title: target.inside ? (action.type === 'read' ? 'Read a private file' : 'Look in a private folder') : title,
    detail: where(target) + (action.type === 'search' ? '\n\nEvery file in this folder may be read.' : ''),
    ...(target.network ? {} : { remember: 'file:' + key + ' ' + target.path }),
  })
}
