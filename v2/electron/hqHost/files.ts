import { lstat } from 'node:fs/promises'
import { hqTile } from '../../src/shared/hqTile'
import type { FilePreview } from '../../src/shared/types'
import type { Files } from '../files'
import type { HQChat } from './chat'
import type { HQHostService } from './service'

export type HQFileRequest = { profile: string; sid: string; /** As the chat writes it, or `id` from the chat's list of files. */ path?: string; id?: string; action: 'preview' | 'reveal' }
type Deps = {
  bots: Pick<HQHostService, 'file' | 'botFolder' | 'chatFile' | 'tiles'>
  chat: Pick<HQChat, 'mentions'>
  files: Pick<Files, 'inspectTile'>
  reveal(path: string): void
}
const unnamed = 'Open this file from the chat that names it.'
const moved = 'This file changed or is missing. Open it again.'
const same = async (path: string) => {
  // Already the real path, so a link here appeared since.
  const info = await lstat(path).catch(() => undefined)
  if (!info || !(info.isFile() || info.isDirectory())) throw Error(moved)
  return [info.dev, info.ino, info.isFile()].join(':')
}

/** Shows a file that a Bot's chat names, or its place in the system's file manager. Never starts it. */
export async function hqFile(q: HQFileRequest, { bots, chat, files, reveal }: Deps): Promise<(FilePreview & { path: string }) | undefined> {
  if (!q || (q.path === undefined) === (q.id === undefined)) throw Error(unnamed)
  const named = q.id ?? q.path
  if ([q.profile, q.sid, named].some((value) => typeof value !== 'string' || !value) || named!.length > 4096 ||
      (q.action !== 'preview' && q.action !== 'reveal')) throw Error(unnamed)
  const tile = q.id === undefined && !!hqTile(named)
  if (q.id === undefined && !(await chat.mentions(q.profile, q.sid, named!, tile ? '' : bots.botFolder(q.profile)))) throw Error(unnamed)
  const find = () => (tile ? bots.tiles.file(q.profile, named!) : q.id === undefined ? bots.file(q.profile, named!) : bots.chatFile(q.profile, q.sid, q.id))
  const { path, folder } = find()
  const before = await same(path)
  if (q.action === 'reveal') return reveal(path) as undefined
  const preview = await files.inspectTile(path, true, folder)
  // The Bot can swap a file for a link while it is read.
  if (find().path !== path || (await same(path)) !== before) throw Error(moved)
  return { ...preview, path: q.path ?? path }
}
