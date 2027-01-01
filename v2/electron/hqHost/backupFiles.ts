import { constants, type BigIntStats } from 'node:fs'
import { lstat, mkdir, open, opendir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import {
  type BackupReader,
  type BackupWriter,
  blockBytes,
  check,
  readExactly,
  writeAll,
} from './backupArchive'

export type HostLocations = {
  /** join(deps.root, 'hq-host'), the directory holding host.db */
  dir: string
  /** deps.folders, normally ~/HQ/Bots */
  folders: string
}

const fold = (s: string) => s.normalize('NFC').toUpperCase().toLowerCase()
const device = /^(?:con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³]) *(?:\.|$)/i

export function safePart(name: string) {
  return (
    !!name &&
    Buffer.byteLength(name) <= 255 &&
    !device.test(name) &&
    !/[<>:"/\\|?*\p{Cc}\ud800-\udfff\ufffd\u202a-\u202e\u2066-\u2069]|[. ]$/u.test(name)
  )
}

export function botId(value: unknown): string {
  check(
    typeof value === 'string' &&
      /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value) &&
      value !== 'default' &&
      !(value in Object.prototype) &&
      safePart(value),
    'UNSAFE_PATH',
  )
  return value
}

// Only local, absolute main-process paths. Even a parent of the selected root
// must not redirect staging, cleanup or publication into another tree.
export function localPath(path: string) {
  check(
    typeof path === 'string' &&
      isAbsolute(path) &&
      !path.includes('\0') &&
      !path.split(sep).includes('..') &&
      path !== parse(path).root,
    'UNSAFE_PATH',
  )
  if (process.platform === 'win32') {
    check(/^[a-z]:\\/i.test(path) && path.slice(3).split('\\').every(safePart), 'UNSAFE_PATH')
  }
  const absolute = resolve(path)
  check(absolute !== parse(absolute).root, 'UNSAFE_PATH')
  // These two system aliases commonly occur in paths returned by macOS.
  return process.platform === 'darwin' && /^\/(?:tmp|var)\//.test(absolute) ? '/private' + absolute : absolute
}

export function distinctRoots({ dir, folders, file }: HostLocations & { file: string }) {
  const paths = [dir, folders, file].map((path) => fold(localPath(path)))
  for (const a of paths) {
    for (const b of paths) {
      if (a === b) continue
      const rest = relative(a, b)
      check(isAbsolute(rest) || rest === '..' || rest.startsWith('..' + sep), 'UNSAFE_PATH')
    }
  }
  check(new Set(paths).size === paths.length, 'UNSAFE_PATH')
}

export async function statIfPresent(path: string) {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export async function directories(path: string, create?: string[]) {
  let current = parse(path).root
  for (const part of relative(current, path).split(sep).filter(Boolean)) {
    current = join(current, part)
    const stat = await statIfPresent(current)
    if (!stat && create) {
      await mkdir(current, { mode: 0o700 })
      create.push(current)
    } else check(stat?.isDirectory(), 'UNSAFE_PATH')
  }
}

function sameFile(a: BigIntStats, b: BigIntStats) {
  check(
    a.dev === b.dev &&
      a.ino === b.ino &&
      a.size === b.size &&
      a.ctimeNs === b.ctimeNs &&
      a.mtimeNs === b.mtimeNs,
    'CHANGED',
  )
}

async function confined(path: string) {
  const actual = await realpath(path)
  check(actual.normalize('NFC') === path.normalize('NFC'), 'UNSAFE_PATH')
}

export async function openRegular(path: string, before: BigIntStats, singleLink = true) {
  check(before.isFile() && (!singleLink || before.nlink === 1n), 'UNSAFE_PATH')
  await confined(path)
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  )
  try {
    sameFile(before, await file.stat({ bigint: true }))
    await confined(path)
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}

// Keep local sign-ins, key stores, project secrets and Git's private state out
// of a managed workspace transfer. Ordinary chat text and documents are opaque.
function privateName(name: string) {
  const key = fold(name)
  return /^(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.password-store|\.git|\.git-credentials|\.netrc|_netrc|\.pgpass|\.pypirc|\.vault-token|\.npmrc|\.yarnrc\.yml|\.config|\.codex|\.claude|\.claude\.json|\.hermes|\.openclaw|\.gemini|\.envrc|\.env(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|.*\.(?:keychain(?:-db)?|kdbx|pem|key|p12|pfx|ppk)|keys\.bin|mac-certificate|phones|credentials(?:\.json)?|secrets?\.json|\.ds_store)$/.test(
    key,
  )
}

const maxEntries = 100_000
const maxBytes = 64 * 1024 ** 3
const hash = /^[0-9a-f]{24}$/

// Each archive path starts at an approved root. Each parent must have been
// explicitly created. No recursive mkdir on a name taken from the archive.
class Contents {
  readonly attachments = new Set<string>()
  private readonly paths = new Set<string>()
  private readonly dirs = new Set<string>()
  files = 0
  bytes = 0
  skipped = 0

  constructor(ids: string[]) {
    for (const id of ids) this.dirs.add('bots/' + id)
    this.dirs.add('unread-files')
    this.dirs.add('task-files')
  }
  add(path: string, size: number) {
    check(path.length <= 2048 && this.paths.size < maxEntries, 'LIMIT')
    const parts = path.split('/')
    check(parts.length <= 48 && path === path.normalize('NFC') && parts.every(safePart), 'UNSAFE_PATH')
    check(!privateName(parts[parts.length - 1]), 'UNSAFE_PATH')
    const parent = parts.slice(0, -1).join('/')
    const key = fold(path)
    check(this.dirs.has(parent) && !this.paths.has(key), 'UNSAFE_PATH')
    this.paths.add(key)
    check(Number.isSafeInteger(size) && size >= -1)
    if (parts[0] === 'task-files')
      check(parts.length === 2 && /^[a-f0-9]{32}(?:\.[a-z0-9]{1,10})?$/.test(parts[1]) && size >= 0, 'UNSAFE_PATH')
    if (parts[0] === 'unread-files') {
      check(
        hash.test(parts[1]) &&
          (parts.length < 3 || hash.test(parts[2])) &&
          (size === -1 ? parts.length <= 3 : parts.length === 4),
        'UNSAFE_PATH',
      )
    }
    if (size === -1) this.dirs.add(path)
    else {
      this.bytes += size
      this.files++
      check(this.bytes <= maxBytes, 'LIMIT')
      this.attachments.add(path)
    }
  }
  summary() {
    return { files: this.files, bytes: this.bytes, skipped: this.skipped }
  }
}

export async function writeFiles(
  writer: BackupWriter,
  roots: HostLocations,
  ids: string[],
  managed: Set<string>,
  single = false,
) {
  const contents = new Contents(ids)
  async function visit(dir: string, prefix: string, before: BigIntStats) {
    check(before.isDirectory(), 'UNSAFE_PATH')
    await confined(dir)
    for await (const entry of await opendir(dir)) {
      if (privateName(entry.name)) {
        contents.skipped++
        continue
      }
      check(safePart(entry.name), 'UNSAFE_PATH')
      const name = prefix + '/' + entry.name.normalize('NFC')
      const path = join(dir, entry.name)
      const info = await lstat(path, { bigint: true })
      check(info.dev === before.dev && (info.isFile() || info.isDirectory()), 'UNSAFE_PATH')
      const size = info.isDirectory() ? -1 : Number(info.size)
      contents.add(name, size)
      await writer.json([name, size])
      if (info.isDirectory()) {
        await visit(path, name, info)
        continue
      }
      const file = await openRegular(path, info)
      try {
        for (let left = size; left > 0; left -= blockBytes) {
          await writer.frame(await readExactly(file, Math.min(left, blockBytes)))
        }
        sameFile(info, await file.stat({ bigint: true }))
        sameFile(info, await lstat(path, { bigint: true }))
        await confined(path)
      } finally {
        await file.close()
      }
    }
    sameFile(before, await lstat(dir, { bigint: true }))
    await confined(dir)
  }
  if (managed.size) {
    await directories(roots.folders)
    const parent = await lstat(roots.folders, { bigint: true })
    for (const id of managed) {
      const dir = join(roots.folders, id)
      const info = await statIfPresent(dir)
      check(info && info.dev === parent.dev, 'CHANGED')
      await visit(dir, 'bots/' + id, info)
    }
  }
  // These directories are shared by the whole installation, outside a Bot's managed folder.
  for (const name of single ? [] : ['unread-files', 'task-files']) {
    const dir = join(roots.dir, name)
    const info = await statIfPresent(dir)
    if (info) {
      check(info.dev === (await lstat(roots.dir, { bigint: true })).dev, 'UNSAFE_PATH')
      await visit(dir, name, info)
    }
  }
  await writer.json([contents.skipped])
  return contents
}

export async function readFiles(reader: BackupReader, stage: HostLocations, ids: string[]) {
  const contents = new Contents(ids)
  for (const id of ids) await mkdir(join(stage.folders, id), { mode: 0o700 })
  const created = new Set<string>()
  for (;;) {
    const item = await reader.json()
    check(Array.isArray(item))
    if (item.length === 1) {
      check(Number.isSafeInteger(item[0]) && item[0] >= 0)
      contents.skipped = item[0]
      return contents
    }
    const [path, size] = item
    check(item.length === 2 && typeof path === 'string' && typeof size === 'number')
    contents.add(path, size)
    const [root, ...parts] = path.split('/')
    const base = root === 'bots' ? stage.folders : join(stage.dir, root)
    if (root !== 'bots' && !created.has(root)) {
      await mkdir(base, { mode: 0o700 })
      created.add(root)
    }
    const destination = join(base, ...parts)
    await confined(dirname(destination))
    if (size === -1) {
      await mkdir(destination, { mode: 0o700 })
      continue
    }
    const file = await open(destination, 'wx', 0o600)
    try {
      for (let left = size; left > 0; left -= blockBytes) {
        await writeAll(file, await reader.frame(Math.min(left, blockBytes)))
      }
      await file.sync()
    } finally {
      await file.close()
    }
  }
}
