import { lstat } from 'node:fs/promises'
import type { FilePreview } from '../../src/shared/types'
import type { Files } from '../files'
import type { HQChat } from './chat'
import type { HQHostService } from './service'

export type HQFileRequest = { profile: string; sid: string; path: string; action: 'preview' | 'reveal' }
type Deps = {
  bots: Pick<HQHostService, 'file' | 'botFolder'>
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
  if (!q || [q.profile, q.sid, q.path].some((value) => typeof value !== 'string' || !value) || q.path.length > 4096 ||
      (q.action !== 'preview' && q.action !== 'reveal')) throw Error(unnamed)
  if (!(await chat.mentions(q.profile, q.sid, q.path, bots.botFolder(q.profile)))) throw Error(unnamed)
  const { path, folder } = bots.file(q.profile, q.path)
  const before = await same(path)
  if (q.action === 'reveal') return reveal(path) as undefined
  const preview = await files.inspectTile(path, true, folder)
  // The Bot can swap a file for a link while it is read.
  if (bots.file(q.profile, q.path).path !== path || (await same(path)) !== before) throw Error(moved)
  return { ...preview, path: q.path }
}
