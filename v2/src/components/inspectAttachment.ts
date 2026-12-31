import type { Attachment, ChatRef, FilePreview, FolderRef } from '../shared/types'
import { isHQ, isOpenClaw, isRemote } from '../shared/availability'
import { learnTitle } from '../pageTitles'
import { get } from '../store'

type Input = Attachment & { folderRef?: FolderRef }
type Pin = NonNullable<ReturnType<typeof get>['fileSource']>['pin']

// Both viewers are user-initiated. Bind remote paths to the source chat
// before the first await, even when a second viewer opens in another pane.
export async function inspectAttachment(
  file: Input,
  pin?: Pin,
  chat?: ChatRef,
  transfer?: string,
): Promise<FilePreview & { path?: string }> {
  const { viewer } = get()
  const profile = pin?.profile ?? file.indexed?.profile ?? chat?.profile ?? viewer?.profile
  const value = await read(file, pin, chat, transfer && { transfer })
  if (profile && value.type === 'text') learnTitle(profile, file.path, value.data)
  return value
}

async function read(
  file: Input,
  pin?: Pin,
  chat?: ChatRef,
  follow?: '' | { transfer: string },
): Promise<FilePreview & { path?: string }> {
  const { viewer, host, fileSource } = get()
  const owner = chat ?? (viewer && { profile: viewer.profile, sid: fileSource?.sid || viewer.sid })
  if (file.mime === 'text/uri-list') return { name: file.name, type: 'other', path: file.path, size: 0 }
  if (file.taskFile) {
    const result = await window.hq.call('taskDocument', { ...file.taskFile, action: 'preview' })
    if (!result.preview) throw Error('Reopen the attachment in Tasks.')
    return result.preview
  }
  if (file.hqFile) return (await window.hq.call('hqFile', { ...file.hqFile, action: 'preview' }))!
  if (file.indexed) return window.hq.call('artifactPreview', { ...file.indexed, ...(follow || {}) })
  if (file.folderRef) return window.hq.call('folderPreview', file.folderRef)
  if (pin)
    return window.hq.call('tilePreview', { profile: pin.profile, id: pin.id, media: true, ...(follow || {}) })
  const path = file.roomFile ? (await window.hq.call('getGroupFile', file.roomFile)).path : file.path
  if (path && isRemote(host) && !file.roomFile && file.id.startsWith('path:')) {
    if (isHQ(host)) {
      if (!owner?.sid) throw Error('Reopen the file in its original chat.')
      return (await window.hq.call('hqFile', { profile: owner.profile, sid: owner.sid, path, action: 'preview' }))!
    }
    if (isOpenClaw(host)) throw Error('Ask the Bot to attach this file to the chat.')
    if (!owner?.sid) throw Error('Reopen the file in its original chat.')
    return window.hq.call('remotePreview', {
      profile: owner.profile,
      sid: owner.sid,
      path,
      ...(follow || {}),
    })
  }
  if (path) return { ...(await window.hq.call('inspect', { path })), path }
  return {
    type: file.mime.startsWith('image/') ? 'image' : 'text',
    data: file.url,
    name: file.name,
    size: file.bytes,
  }
}
