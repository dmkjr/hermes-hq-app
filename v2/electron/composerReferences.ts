import { createHash, randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type { CompletionItemsResult } from '../vendor/hermes/gateway-contract.generated'
import {
  inertContext,
  pathOptions,
  pathToken,
  referenceMime,
  safeMentionPath,
  type ReferenceChoice,
  type ReferencePath,
  type ReferencePreview,
} from '../src/shared/composerReferences'
import type { Attachment, ChatRef, FolderRef } from '../src/shared/types'
import type { Files, FileGrant } from './files'
import { Folders } from './folders'
import { RemoteFolders } from './remoteFolders'
import type { RemoteFiles } from './remoteFiles'

type Scope = ChatRef & { owner: string; cwd?: string }
export type ReferenceSource = Scope & { choice: ReferenceChoice; root: string; listed: boolean }
type Selection = ChatRef & { choice: ReferenceChoice; grant?: string }
type Snapshot = {
  root: string
  name: string
  text: string
  fingerprint: string
  bytes: number
  ref: string
  context?: string
}
const expired = 'The chat or its folder changed. Choose the reference again.'
const changed = 'This reference changed. Remove it and review it again before sending.'
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const leaf = (path: string) => basename(path.replaceAll('\\', '/'))

const MAX_GRANTS = 256

// Renderer input names a live chat or a folder picker ticket, never a root.
// A saved draft holds the sealed ticket and fingerprint, not a copy of a patch.
export class ComposerReferences {
  private grants = new Map<string, FileGrant>()
  private storeGrant(id: string, grant: FileGrant) {
    this.grants.delete(id)
    this.grants.set(id, grant)
    while (this.grants.size > MAX_GRANTS) this.grants.delete(this.grants.keys().next().value!)
  }
  constructor(
    private files: Files,
    private picked: Folders | RemoteFolders,
    private owner: (profile: string) => string | undefined,
    private directory: (profile: string, sid: string) => string | undefined,
    private complete: (profile: string, sid: string, word: string) => Promise<CompletionItemsResult>,
    private remote?: RemoteFiles,
  ) {}
  private scope({ profile, sid }: ChatRef): Scope {
    const owner = this.owner(profile)
    if (!owner || profile.startsWith('room:') || (sid !== undefined && (typeof sid !== 'string' || !sid)))
      throw Error(expired)
    return {
      profile,
      sid,
      owner: hash([profile, owner, !!this.remote]),
      cwd: sid ? this.directory(profile, sid) : undefined,
    }
  }
  private check(s: Scope) {
    const current = this.scope(s)
    if (s.owner !== current.owner || s.cwd !== current.cwd) throw Error(expired)
  }
  async list(q: ChatRef & { kind: 'file' | 'folder'; value: string }) {
    const scope = this.scope(q)
    if (!scope.sid || !scope.cwd) throw Error('Choose a working folder to browse this draft.')
    if ((q.kind !== 'file' && q.kind !== 'folder') || !safeMentionPath(q.value, true))
      throw Error('Stay within this chat’s folder.')
    const reply = await this.complete(scope.profile, scope.sid, '@' + q.kind + ':' + q.value)
    this.check(scope)
    return pathOptions(reply, q.kind, q.value)
  }
  private async listed(s: Scope, choice: ReferencePath) {
    if (
      !(await this.list({ ...s, kind: choice.kind, value: choice.path })).some(
        (item) => item.kind === choice.kind && item.path === choice.path,
      )
    )
      throw Error(expired)
    this.check(s)
  }
  async pick(q: Selection): Promise<Attachment> {
    const s = this.scope(q)
    const { choice } = q
    if (!choice || !['file', 'folder', 'diff', 'staged'].includes(choice.kind)) throw Error(expired)
    let root: string
    if (q.grant) {
      const ref: FolderRef = { profile: s.profile, grant: q.grant, path: '' }
      if (this.picked instanceof RemoteFolders) {
        const selected = this.picked.resolve(ref)
        if ((s.sid ?? '') !== selected.sid) throw Error(expired)
        root = selected.path
      } else {
        root = await this.picked.directory(ref)
        // A user-chosen local file has all the semantics of the Attach button,
        // including uploads outside the session folder and image previews.
        if ('path' in choice && (choice.kind === 'file' || choice.kind === 'folder')) {
          if (!safeMentionPath(choice.path)) throw Error(expired)
          const row = { ...ref, path: choice.path }
          const path =
            choice.kind === 'folder' ? await this.picked.directory(row) : await this.picked.file(row)
          this.check(s)
          const file = await this.files.pick(path)
          this.check(s)
          if (file.path !== path || root !== (await this.picked.directory(ref))) throw Error(expired)
          // Like the Attach button, a photo or video leaves as its clean copy.
          return choice.kind === 'file' ? this.files.choose(path) : file
        }
      }
    } else {
      if (!s.cwd || !s.sid || !('path' in choice)) throw Error('Choose a folder before reviewing changes.')
      root = s.cwd
    }
    const selected: ReferenceChoice =
      choice.kind === 'file' || choice.kind === 'folder'
        ? { kind: choice.kind, path: choice.path }
        : { kind: choice.kind }
    const source: ReferenceSource = { ...s, root, choice: selected, listed: !q.grant }
    const value = await this.read(source)
    this.files.checkSize(value.bytes)
    const file = { id: randomUUID(), mime: referenceMime, name: value.name, bytes: value.bytes }
    this.storeGrant(file.id, { file, fingerprint: value.fingerprint, reference: source })
    return { ...file }
  }
  grant(id: string) {
    const found = this.grants.get(id)
    if (found) {
      this.grants.delete(id)
      this.grants.set(id, found)
    }
    return found
  }
  restore(grant: FileGrant) {
    const s = grant.reference
    // A draft can be restored before session.resume. Defer all I/O until
    // review/send, but never restore a ticket to a different account.
    if (!s || this.scope({ profile: s.profile }).owner !== s.owner) throw Error(expired)
    this.storeGrant(grant.file.id, grant)
    return { ...grant.file }
  }
  private async read(s: ReferenceSource): Promise<Snapshot> {
    this.check(s)
    const { choice, root, profile, sid } = s
    if (s.listed) {
      if (!('path' in choice) || root !== s.cwd) throw Error(expired)
      await this.listed(s, choice)
    }
    const local = this.remote ? undefined : new Folders(this.owner)
    const remote = this.remote ? new RemoteFolders(this.remote) : undefined
    const selected = local ? await local.open(profile, root) : await remote!.open(profile, sid, root)
    if (selected.root !== root) throw Error(expired)
    const ref = { grant: selected.grant, profile, path: '' }
    if ('path' in choice) {
      const { kind, path } = choice
      if (!safeMentionPath(path)) throw Error(expired)
      const row = { ...ref, path }
      let bytes = 0,
        identity: unknown
      const name = leaf(path)
      let target: string
      let text: string
      if (local) {
        target = kind === 'file' ? await local.file(row) : await local.directory(row)
        const info = await stat(target)
        bytes = info.isFile() ? info.size : 0
        identity = [info.dev, info.ino, info.mtimeMs, info.ctimeMs, bytes]
      } else {
        let parent = ''
        const names = path.split('/')
        for (const [i, part] of names.entries()) {
          const items = await remote!.list({ ...ref, path: parent, hidden: part.startsWith('.') })
          if (
            !items.some(
              (entry) => entry.name === part && entry.kind === (i === names.length - 1 ? kind : 'folder'),
            )
          )
            throw Error(expired)
          parent = parent ? parent + '/' + part : part
        }
        const entry = kind === 'file' ? await remote!.file(row) : remote!.resolve(row)
        target = entry.path
        if (kind === 'file') {
          const info = await this.remote!.stat(entry)
          bytes = info.size
          identity = [info.path, info.stamp, bytes]
        }
      }
      if (kind === 'folder') {
        const items = await (local ?? remote!).list({ ...row, hidden: false })
        const names = items
          .filter((item) => item.kind !== 'link')
          .map((item) => item.name + (item.kind === 'folder' ? '/' : ''))
        identity = [identity, names]
        text =
          path +
          '\n\n' +
          (names.slice(0, 200).join('\n') || 'Empty folder') +
          (names.length > 200 ? '\n…' : '')
      } else text = path + '\n\nHermes will read this file from the selected folder when you send.'
      this.check(s)
      if (/["\r\n\x00]/.test(target)) throw Error(expired)
      return {
        name,
        root,
        text,
        bytes,
        fingerprint: hash([s, identity]),
        ref: s.listed ? pathToken(choice) : '@' + kind + ':"' + target + '"',
      }
    }
    const staged = choice.kind === 'staged'
    const { text, repository } = await (local ?? remote!).patch(ref, staged)
    this.check(s)
    if (!text.trim())
      throw Error(
        staged ? 'No staged changes in this folder.' : 'No unstaged changes to tracked files in this folder.',
      )
    const bytes = Buffer.byteLength(text)
    if (bytes > 256 * 1024 || text.includes('\0'))
      throw Error('Choose a smaller set of text changes to review.')
    const name = (staged ? 'Staged changes' : 'Unstaged changes') + ' · ' + (leaf(root) || 'Repository')
    return {
      name,
      root,
      text,
      bytes,
      fingerprint: hash([s, repository, text]),
      ref: '[' + inertContext(name) + ']',
      context: inertContext(name + '\n' + text),
    }
  }
  async verify(id: string, profile: string, sid?: string) {
    const grant = this.grants.get(id)
    const source = grant?.reference
    if (!source || source.profile !== profile || (source.sid && source.sid !== sid)) throw Error(expired)
    const value = await this.read(source)
    if (grant !== this.grants.get(id) || value.fingerprint !== grant.fingerprint) throw Error(changed)
    return value
  }
  async review({ id, profile, sid }: ChatRef & { id: string }): Promise<ReferencePreview> {
    const { root, name, text } = await this.verify(id, profile, sid)
    return { root, name, text, remote: !!this.remote }
  }
  forget(profile?: string) {
    if (profile === undefined) {
      this.grants.clear()
      return
    }
    for (const [id, grant] of this.grants) if (grant.reference?.profile === profile) this.grants.delete(id)
  }
}
