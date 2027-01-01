import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { HQHostRequest } from '../../src/shared/hqHost'
import { PrivateRecord } from '../privateRecord'
import { realPlace, within } from './policy'
import { nameProblem } from './skills'
import { HostError } from './types'

type Request = Extract<HQHostRequest, { action: 'erase' }>
type Places = { root: string; home: string; folders: string; trash(folder: string): Promise<void> }
type Folder = { path: string; dev: bigint; ino: bigint }
export type ConfirmErase = (counts: { folders: number; skills: number }) => Promise<boolean>

const changed = () => new HostError('CONFLICT', 'A folder changed. Check your Bot folders and try again.')
const unavailable = () => new HostError('UNAVAILABLE', 'HQ couldn’t verify your Bot folders. Keep the folders to delete only the saved data.')
const info = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false })

export function hasBotData(dir: string) {
  const saved = info(dir)
  if (saved && !saved.isDirectory()) throw changed()
  return !!saved && readdirSync(dir).length > 0
}

/** A real directory at the intended place. Check every parent below the trusted root, including HQ itself. */
function verified(root: string, ...children: string[]): Folder | undefined {
  const path = join(root, ...children)
  const folder = info(path)
  if (!folder?.isDirectory() || realpathSync.native(path) !== join(realpathSync.native(root), ...children)) return
  return { path, dev: folder.dev, ino: folder.ino }
}
function same(root: string, original: Folder, ...children: string[]) {
  const current = verified(root, ...children)
  if (!current || current.dev !== original.dev || current.ino !== original.ino) throw changed()
}
const overlap = (a: string, b: string) => {
  const one = a.normalize('NFC').toUpperCase(), two = b.normalize('NFC').toUpperCase()
  return within(one, two, process.platform) || within(two, one, process.platform)
}

/** Never enumerate and remove everything under HQ/Bots. Only a saved Bot's own, unshared default is eligible. */
function botFolders({ home, folders }: Places, dir: string) {
  const file = join(dir, 'host.db')
  if (folders !== join(home, 'HQ', 'Bots') || !info(file)?.isFile()) throw unavailable()
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const bots = db.prepare('SELECT id, folder FROM bots').all().map(({ id, folder }) => {
      if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) ||
        typeof folder !== 'string' || !isAbsolute(folder) || /^[\\/]{2}/.test(folder)) throw unavailable()
      return { id, folder, real: realPlace(folder) }
    })
    return bots.flatMap((bot) => {
      if (bot.folder !== join(folders, bot.id) || bots.some(other => other !== bot && (
        overlap(bot.folder, other.folder) || overlap(bot.real, other.real)
      ))) return []
      const item = verified(home, 'HQ', 'Bots', bot.id)
      return item ? [{ item, parts: ['HQ', 'Bots', bot.id] }] : []
    })
  } finally {
    db.close()
  }
}

/** A skill is an individual folder containing SKILL.md. Do not touch the parent, loose files or linked sources. */
function skillFolders({ home }: Places) {
  const root = verified(home, 'HQ', 'Skills')
  if (!root) return []
  return readdirSync(root.path).flatMap(name => {
    if (nameProblem(name)) return []
    const item = verified(home, 'HQ', 'Skills', name)
    return item && info(join(item.path, 'SKILL.md'))?.isFile() ? [{ item, parts: ['HQ', 'Skills', name] }] : []
  })
}

/** Runs under the service's maintenance lock with the account removed and the database, drivers and phone door closed. */
export async function eraseBots(places: Places, request: Request, confirm: ConfirmErase, check: () => void, forget: () => void) {
  check()
  if (typeof request.folders !== 'boolean' || typeof request.skills !== 'boolean')
    throw new HostError('INVALID_REQUEST', 'Choose which folders to keep.')
  const data = verified(places.root, 'hq-host')
  if (!data || !hasBotData(data.path)) throw changed()
  let folders, skills
  try {
    folders = request.folders ? botFolders(places, data.path) : []
    skills = request.skills ? skillFolders(places) : []
  } catch {
    throw unavailable()
  }
  if (!(await confirm({ folders: folders.length, skills: skills.length }))) return false
  const ready = () => {
    check()
    same(places.root, data, 'hq-host')
  }
  const all = [...folders, ...skills]
  ready()
  for (const { item, parts } of all) same(places.home, item, ...parts)
  for (const { item, parts } of all) {
    ready()
    same(places.home, item, ...parts)
    try {
      await places.trash(item.path)
    } catch {
      // The private database is still here for a retry. A previous successful move is recoverable from the Trash.
      throw new HostError('UNAVAILABLE', 'HQ couldn’t move every folder to the Trash. Check the Trash and try again. Your saved Bots are still here.')
    }
  }
  ready()
  try {
    // Includes provider keys, connected app credentials, phones, push registrations, the relay, certificates,
    // WAL files and the pre-upgrade database copies. Never accept a renderer-supplied path for this operation.
    await rm(data.path, { recursive: true, force: true, maxRetries: 2 })
  } catch {
    throw new HostError('UNAVAILABLE', 'Some Bot data couldn’t be deleted. Close other apps using it and try again.')
  } finally {
    PrivateRecord.forgetDirectory(data.path)
    forget()
  }
  return true
}
