import { absoluteFolder, climbs, joinFolder } from '../src/shared/folderPath'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { homedir } from 'node:os'
import type { Upload } from './uploads'
import { countSend, measuredFrom } from './measuredSocket'
import { JsonRpcGatewayError } from '../vendor/hermes/json-rpc-channel'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, stat, writeFile, realpath, open, rmdir, unlink } from 'node:fs/promises'
import { memoReference, type Memo } from '../src/shared/voiceMemo'
import { attachmentOf, fileLinks } from '../src/shared/messages'
import { record, safeName } from '../src/shared/identity'
import { isClip, maxNativeFiles } from '../src/shared/clips'
import {
  attachmentLimitError,
  chatFileLimitMessage,
  defaultAttachmentMB,
  maxChatFiles,
} from '../src/shared/attachmentLimit'
import { groupFileError } from '../src/shared/room-files'
import { generatedSource } from '../src/shared/generatedVideo'
import { safeArtifactPath } from '../src/shared/artifacts'
import type { Attachment, FilePreview, Message, Outgoing, RoomFile } from '../src/shared/types'
import type { GatewayClient } from '../vendor/hermes/node/gateway-client'
import type {
  AttachedMediaResult,
  CanonicalAttachment,
  CanonicalAttachedImageResult,
  FileAttachResult,
  GroupsSendResult,
  RoomAttachment,
  RoomAttachmentBytes,
} from '../vendor/hermes/gateway-contract.generated'

import { HistoryThumbnails } from './historyThumbnails'
import { madePages } from '../src/shared/previewSuggestions'
import { pictureURL, viewablePicture } from './convertPicture'
import { cleanCopy } from './cleanMedia'
import { convertedPicture, vectorPicture } from '../src/shared/pictures'
import { labelOnly } from '../src/shared/continuity'
import { readableText } from '../src/shared/codeFiles'
import type { Stats } from 'node:fs'

const stamp = (s: Stats) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs, s.isDirectory()].join(':')
const changedFile = (file: Attachment) => Error(file.name + ' changed or is missing. Choose it again.')
/** Only a gateway that lacks native clips, or refuses this one, falls back to a file. */
function clipRefused(error: unknown) {
  const rpc = error instanceof JsonRpcGatewayError ? error : undefined
  const data = record(rpc?.data)
  return (
    [-32601, -32602, 4015, 4016].includes(rpc?.code ?? 0) ||
    data.reason === 'invalid_params' ||
    data.error_code === 'invalid_params' ||
    /invalid_params|unknown method|method not found|no such method/i.test(
      error instanceof Error ? error.message : '',
    )
  )
}
const MAX_PICKS = 512
const MAX_GROUP_DOWNLOADS = 128

function attachMethodRefused(error: unknown) {
  return (
    clipRefused(error) ||
    (!lostConnection(error) && /unknown.*method/i.test(error instanceof Error ? error.message : ''))
  )
}
export type FileGrant = {
  file: Attachment
  fingerprint: string
  reference?: import('./composerReferences').ReferenceSource
}
const MiB = 1024 * 1024
// A picture in a reply loads without a click, so keep it well below the viewer's limit.
export const replyImageBytes = 12 * MiB
// Chromium draws these directly. SVG stays a file, as on iPhone and iPad.
export const replyImageType = (path: string) =>
  /^image\/(?:png|jpeg|gif|webp|avif|bmp)$/.test(attachmentOf(path).mime)
// A longer document still opens in Quick Look.
export const pdfBytes = 48 * MiB
const inside = (root: string, path: string) => {
  const part = relative(root, path)
  return !!part && part !== '..' && !/^\.\.[\\/]/.test(part) && !isAbsolute(part)
}
// The gateway's own refusal can quote a file name, so only an error without its answer is read for words.
const lostConnection = (error: unknown) =>
  !(error instanceof JsonRpcGatewayError && error.code !== undefined) &&
  /time.*out|connection|closed|network|socket|disconnected|transport/i.test(String(error))
export class Files {
  references?: import('./composerReferences').ComposerReferences
  opened?: import('./openedFiles').OpenedFiles
  trackRemote?: (profile: string, sid: string, rows: Message[], cwd?: string) => void
  stream?: (path: string, mime: string) => Promise<FilePreview>
  readonly thumbnails?: HistoryThumbnails
  /** Set for a remote gateway that takes streamed uploads. */
  stageFile?: import('./stagedUpload').StageFile
  /** Files of a draft that already travel while the message is written. */
  drafts?: import('./draftUploads').DraftUploads
  private picks = new Map<string, Attachment>()
  private rememberPick(id: string, file: Attachment, fingerprint?: string) {
    this.picks.delete(id)
    this.picks.set(id, file)
    if (fingerprint !== undefined) {
      this.stamps.delete(id)
      this.stamps.set(id, fingerprint)
    }
    while (this.picks.size > MAX_PICKS) {
      const oldest = this.picks.keys().next().value!
      this.picks.delete(oldest)
      this.stamps.delete(oldest)
    }
    while (this.stamps.size > MAX_PICKS) {
      const oldest = this.stamps.keys().next().value!
      this.stamps.delete(oldest)
      this.picks.delete(oldest)
    }
  }
  async videoThumbnail({ id, path }: { id: string; path: string }) {
    // A model naming a video never causes disk access. Only trusted picker
    // grants can produce a thumbnail without an explicit click to view.
    const pick = this.picks.get(id) ?? [...this.picks.values()].find((f) => f.path === path)
    if (!pick || pick.path !== path || !pick.mime.startsWith('video/') || !this.stream) return
    this.checkSize(pick.bytes)
    return this.stream(await this.checked(this.grant(pick.id)), pick.mime)
  }
  // Keep the original fingerprint for a missing draft item. It can be saved
  // again, but never picked or uploaded until a subsequent validation succeeds.
  private unavailable = new Map<string, FileGrant>()
  private known = new Map<string, { profile: string; sid: string; path: string }>()
  private knownPaths = new Map<string, number>()
  private stamps = new Map<string, string>()
  private remember(profile: string, sid: string, path: string) {
    const key = JSON.stringify([profile, sid, path])
    const existing = this.known.get(key)
    if (existing) {
      this.known.delete(key)
      this.known.set(key, existing)
      return
    }
    this.known.set(key, { profile, sid, path })
    this.knownPaths.set(path, (this.knownPaths.get(path) ?? 0) + 1)
    while (this.known.size > 5000) {
      const oldestKey = this.known.keys().next().value!
      const oldest = this.known.get(oldestKey)!
      this.known.delete(oldestKey)
      const count = (this.knownPaths.get(oldest.path) ?? 1) - 1
      if (count <= 0) this.knownPaths.delete(oldest.path)
      else this.knownPaths.set(oldest.path, count)
    }
  }
  private hasKnown(path: string, profile?: string, sid?: string) {
    if (profile !== undefined && sid !== undefined) {
      return this.known.has(JSON.stringify([profile, sid, path]))
    }
    if (profile !== undefined) {
      for (const entry of this.known.values()) {
        if (entry.profile === profile && entry.path === path) return true
      }
      return false
    }
    return (this.knownPaths.get(path) ?? 0) > 0
  }
  forget(profile?: string) {
    if (profile === undefined) {
      this.known.clear()
      this.knownPaths.clear()
      this.picks.clear()
      this.stamps.clear()
      this.unavailable.clear()
      this.groupDownloads.clear()
      return
    }
    if (profile.startsWith('room:')) {
      const roomId = profile.slice(5)
      for (const key of this.groupDownloads.keys()) {
        try {
          if (JSON.parse(key)[0] === roomId) this.groupDownloads.delete(key)
        } catch {
          this.groupDownloads.delete(key)
        }
      }
    }
    for (const [key, entry] of this.known) {
      if (entry.profile !== profile) continue
      this.known.delete(key)
      const count = (this.knownPaths.get(entry.path) ?? 1) - 1
      if (count <= 0) this.knownPaths.delete(entry.path)
      else this.knownPaths.set(entry.path, count)
    }
  }
  private completed = new WeakMap<GatewayClient, Map<string, unknown>>()
  draftGrant(id: string): FileGrant {
    return this.unavailable.get(id) ?? this.grant(id)
  }
  grant(id: string): FileGrant {
    const reference = this.references?.grant(id)
    if (reference) return reference
    const file = this.picks.get(id),
      fingerprint = this.stamps.get(id)
    if (!file?.path || !fingerprint) throw Error('Choose this attachment again.')
    return {
      file: { ...labelOnly(file), path: file.path, ...(file.memo ? { memo: file.memo } : {}) },
      fingerprint,
    }
  }
  private async checked(grant: FileGrant) {
    const { file, fingerprint } = grant
    try {
      const path = file.path!
      if (!isAbsolute(path) || (await realpath(path)) !== path || stamp(await stat(path)) !== fingerprint)
        throw Error()
      if (this.remote && file.mime === 'inode/directory') throw Error()
      return path
    } catch {
      throw changedFile(file)
    }
  }
  async recover(grant: FileGrant): Promise<Attachment> {
    const publish = await this.prepareRecovery(grant)
    return publish()
  }
  // Drafts can be replaced or revoked while another file is being checked.
  // Only install grants once the caller has rechecked the entire draft.
  async prepareRecovery(grant: FileGrant): Promise<() => Attachment> {
    const file = grant.file
    const path = grant.reference ? undefined : await this.checked(grant).catch(() => undefined)
    return () => {
      try {
        if (grant.reference) {
          if (!this.references) throw Error('Choose this reference again.')
          const restored = this.references.restore(grant)
          this.unavailable.delete(file.id)
          return restored
        }
        if (!path) throw Error()
        this.unavailable.delete(file.id)
        this.rememberPick(file.id, { ...file, path }, grant.fingerprint)
        return { ...file, path }
      } catch {
        // A renderer reload can reuse the same window's original pick.
        this.picks.delete(file.id)
        this.stamps.delete(file.id)
        this.unavailable.set(file.id, grant)
        if (this.unavailable.size > 256) this.unavailable.delete(this.unavailable.keys().next().value!)
        return { ...labelOnly(file), missing: true }
      }
    }
  }
  /** An ordinary file can travel ahead of its message. A photo is part of the send itself, as on the iPhone. */
  canTravelAhead(id: string) {
    const file = this.picks.get(id)
    return (
      !!file?.path &&
      !file.memo &&
      file.bytes > 0 &&
      !file.mime.startsWith('image/') &&
      file.mime !== 'inode/directory' &&
      !this.references?.grant(id)
    )
  }
  async bytesFor(file: Attachment) {
    const grant = this.grant(file.id)
    const handle = await open(await this.checked(grant), 'r')
    try {
      if (stamp(await handle.stat()) !== grant.fingerprint) throw Error('Choose ' + file.name + ' again.')
      const bytes = await handle.readFile()
      if (bytes.length !== file.bytes || stamp(await handle.stat()) !== grant.fingerprint)
        throw Error(file.name + ' changed. Choose it again.')
      return bytes
    } finally {
      await handle.close()
    }
  }
  private plainFiles = new WeakSet<GatewayClient>()
  private inlineImages = new WeakSet<GatewayClient>()
  private inlineMedia = new WeakSet<GatewayClient>()
  private async upload<T>(
    client: GatewayClient,
    scope: string,
    message: string,
    file: Attachment,
    signal: AbortSignal | undefined,
    work: () => Promise<T>,
  ): Promise<T> {
    // Retry only the failed part of this exact send. A new session, connection,
    // request ID, or repaired file has its own server-side attachment scope.
    const key = JSON.stringify([scope, message, file.id])
    const done = this.completed.get(client) ?? new Map<string, unknown>()
    this.completed.set(client, done)
    try {
      this.checkSize(file.bytes)
      await this.checked(this.grant(file.id))
      signal?.throwIfAborted()
      if (message && done.has(key)) {
        this.progress(message, file.id, 'uploaded')
        return done.get(key) as T
      }
      this.progress(message, file.id, 'uploading')
      const result = await work()
      signal?.throwIfAborted()
      if (message) {
        done.set(key, result)
        if (done.size > 128) done.delete(done.keys().next().value!)
      }
      this.progress(message, file.id, 'uploaded')
      return result
    } catch (e) {
      if (!signal?.aborted) this.progress(message, file.id, 'failed')
      throw e
    }
  }
  constructor(
    private dataRoot: string,
    private remote = false,
    private progress: (
      message: string,
      file: string,
      state: NonNullable<Attachment['upload']>,
      percent?: number,
    ) => void = () => {},
    private limitMB: () => number = () => defaultAttachmentMB,
  ) {
    if (!remote) this.thumbnails = new HistoryThumbnails(() => this.maxBytes())
  }
  hasCustomLimit() {
    return this.limitMB() < defaultAttachmentMB
  }
  maxBytes() {
    return this.limitMB() * MiB
  }
  checkSize(bytes: number) {
    const message = attachmentLimitError(bytes, this.limitMB())
    if (message) throw Error(message)
  }
  async pick(path: string) {
    const file = await realpath(path)
    const info = await stat(file)
    if (!info.isFile() && !info.isDirectory()) throw new Error('Choose a regular file or folder.')
    if (info.isFile()) this.checkSize(info.size)
    const pick = { ...attachmentOf(file), id: randomUUID(), bytes: info.isDirectory() ? 0 : info.size }
    if (info.isDirectory()) pick.mime = 'inode/directory'
    if (/^image\//.test(pick.mime) && info.size <= 3 * MiB)
      pick.url = 'data:' + pick.mime + ';base64,' + (await readFile(file)).toString('base64')
    this.rememberPick(pick.id, { ...pick, url: undefined }, stamp(info))
    return pick
  }
  /** A photo or video chosen to send. Its clean copy leaves instead of the original. */
  async choose(path: string) {
    return this.pick((await cleanCopy(path, this.dataRoot)) ?? path)
  }
  async stagePicked(name: string, data: ArrayBuffer) {
    return this.cleaned(await this.stage(name, data))
  }
  /** Swap our own staged file for its clean copy, when it needs one. */
  async cleaned(file: Attachment) {
    const path = file.path!
    try {
      const clean = await cleanCopy(path, this.dataRoot)
      if (!clean) return file
      const next = await this.pick(clean)
      this.forgetStaged(file)
      return next
    } catch (error) {
      this.forgetStaged(file)
      throw error
    }
  }
  private forgetStaged(file: Attachment) {
    this.picks.delete(file.id)
    this.stamps.delete(file.id)
    void unlink(file.path!)
      .then(() => rmdir(dirname(file.path!)))
      .catch(() => {})
  }
  /** Where a file picked or shared earlier in this window is. */
  picked(id: unknown) {
    return typeof id === 'string' ? this.picks.get(id)?.path : undefined
  }
  // Folders picked on a remote gateway's own computer.
  gatewayDirectory?: (path: unknown) => boolean
  chosenDirectory(path: unknown) {
    if (this.gatewayDirectory?.(path)) return path as string
    const chosen = [...this.picks.values()].find((p) => p.path === path && p.mime === 'inode/directory')
    if (!chosen?.path) throw new Error('Choose a folder from the file picker.')
    return chosen.path
  }
  async memo(data: ArrayBuffer, memo: Memo) {
    const file = await this.stage('voice-memo.wav', data)
    file.memo = memo
    this.rememberPick(file.id, file)
    return file
  }
  // Linked drafts have no recovery journal. Revoke the grant immediately
  // and remove only the unchanged recording from its private staging folder.
  async temporaryMemo(data: ArrayBuffer, memo: Memo) {
    const file = await this.memo(data, memo)
    const grant = this.grant(file.id)
    const release = async () => {
      if (!this.picks.delete(file.id)) return
      this.stamps.delete(file.id)
      try {
        const path = await this.checked(grant)
        await unlink(path)
        await rmdir(dirname(path))
      } catch {
        /* Leave replaced files and nonempty folders alone. */
      }
    }
    return { file, release }
  }
  async stage(name: string, data: ArrayBuffer) {
    if (!(data instanceof ArrayBuffer) || data.byteLength > 25 * MiB)
      throw new Error('Paste a file up to 25 MB.')
    this.checkSize(data.byteLength)
    const dir = join(this.dataRoot, 'Attachments', randomUUID())
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const file = join(dir, safeName(basename(name)).replace(/^\.+/, '') || 'Pasted file')
    await writeFile(file, new Uint8Array(data), { mode: 0o600, flag: 'wx' })
    return this.pick(file)
  }
  track(rows: Message[], cwd?: string, profile = '', sid = '') {
    if (this.remote) {
      if (profile && sid) this.trackRemote?.(profile, sid, rows, cwd)
      return
    }
    for (const row of rows) {
      if (row.toolFailed || row.commentary || row.delivery) continue
      const generated = generatedSource(row) ?? (!row.name ? row.imagePath : undefined)
      if (
        generated &&
        (isAbsolute(generated) || generated.startsWith('~/')) &&
        !generated.split(/[\\/]/).includes('..') &&
        safeArtifactPath(generated)
      ) {
        this.remember(profile, sid, generated)
      }
      // A page the Bot just wrote can be offered above the message box.
      if (row.role === 'tool')
        for (const path of madePages(row, cwd)) if (safeArtifactPath(path)) this.remember(profile, sid, path)
      if (row.role !== 'assistant' && row.role !== 'user') continue
      for (const file of [...(row.files ?? []), ...fileLinks(row.text)]) {
        if (!file.path || !safeArtifactPath(file.path)) continue
        if (!isAbsolute(file.path) && !file.path.startsWith('~/')) {
          if (
            !cwd ||
            !isAbsolute(cwd) ||
            !safeArtifactPath(cwd) ||
            /^[~\\/]|:/.test(file.path) ||
            file.path.includes('\\') ||
            file.path.split('/').includes('..')
          )
            continue
          const resolved = resolve(cwd, file.path)
          if (!inside(cwd, resolved) || !safeArtifactPath(resolved)) continue
          file.path = resolved
          file.id = 'path:' + resolved
        } else if (file.path.split(/[\\/]/).includes('..') || !safeArtifactPath(file.path)) {
          continue
        }
        this.remember(profile, sid, file.path)
      }
    }
  }
  // Show a picture the Bot delivered from its own folder or this chat's
  // workspace. A path to anywhere else on this Mac still needs a click, so a
  // reply can't surface a private photo or trigger a folder permission prompt.
  async replyImage(
    path: string,
    roots: (string | undefined)[],
    profile?: string,
    sid?: string,
  ): Promise<FilePreview | undefined> {
    if (!replyImageType(path)) return
    try {
      const file = await this.delivered(path, roots, profile, sid)
      if (!file) return
      const info = await stat(file)
      if (!info.isFile() || info.size > Math.min(replyImageBytes, this.maxBytes())) return
      const data = await readFile(file)
      return {
        name: basename(file),
        size: data.length,
        type: 'image',
        data: 'data:' + attachmentOf(file).mime + ';base64,' + data.toString('base64'),
      }
    } catch {
      // The file chip stays and explains the problem when opened.
    }
  }
  /** The real path of a file this window may read before anyone clicks it. */
  async delivered(path: string, roots: (string | undefined)[], profile?: string, sid?: string) {
    if (this.remote || !safeArtifactPath(path) || !this.hasKnown(path, profile, sid)) return
    const file = await this.validate(path, profile, sid)
    const home = await realpath(homedir())
    for (const root of roots) {
      if (!root || !isAbsolute(root)) continue
      const folder = await realpath(root).catch(() => '')
      // A chat started in the home folder would otherwise cover everything.
      if (!folder || folder === home || inside(folder, home)) continue
      if (inside(folder, file)) return file
    }
  }
  async validate(path: string, profile?: string, sid?: string) {
    // A draft pick grants the selected version only. A chat may also
    // independently reference this path, even after a draft is repaired.
    if (!this.hasKnown(path, profile, sid)) {
      const pick = [...this.picks.values()].findLast((file) => file.path === path)
      if (!pick) throw new Error('Select the file from a conversation or the file picker first.')
      return this.checked(this.grant(pick.id))
    }
    if (!safeArtifactPath(path) || path.split(/[\\/]/).includes('..'))
      throw new Error('Select the file from a conversation or the file picker first.')
    if (!isAbsolute(path) && !path.startsWith('~/'))
      throw new Error('Hermes didn’t provide a workspace for this file.')
    const file = await realpath(path.startsWith('~/') ? join(homedir(), path.slice(2)) : resolve(path))
    if (!safeArtifactPath(file))
      throw new Error('Select the file from a conversation or the file picker first.')
    return file
  }
  async inspect(path: string, stream = true, profile?: string, sid?: string): Promise<FilePreview> {
    const file = await this.validate(path, profile, sid)
    if (this.hasCustomLimit()) this.checkSize((await stat(file)).size)
    return this.inspectTile(file, stream)
  }
  // Only internal callers may supply a validated local path. Normal previews
  // require a picked/chat file, and a tile must belong to the saved dashboard.
  async inspectTile(file: string, stream = true, root?: string): Promise<FilePreview> {
    if (!safeArtifactPath(file)) throw new Error('This file cannot be previewed here.')
    const real = await realpath(file)
    if (!safeArtifactPath(real)) throw new Error('This file cannot be previewed here.')
    const preview = await this.readPreview(real, stream)
    return stream && this.opened ? this.opened.local(preview, real, root) : preview
  }
  private async readPreview(file: string, stream = true): Promise<FilePreview> {
    const info = await stat(file)
    const base = { name: basename(file), size: info.size }
    const mime = attachmentOf(file).mime
    if (info.isFile() && /\.xlsx$/i.test(file) && info.size <= 24 * MiB)
      return {
        ...base,
        type: 'workbook',
        data: 'data:' + mime + ';base64,' + (await readFile(file)).toString('base64'),
      }
    if (stream && info.isFile() && mime === 'application/pdf' && info.size <= pdfBytes)
      return { ...base, type: 'pdf', data: (await readFile(file)).toString('base64') }
    if (info.isFile() && info.size < 24 * MiB && (convertedPicture(file) || vectorPicture(file))) {
      const picture = await viewablePicture(base.name, await readFile(file))
      if (picture) return { ...base, type: 'image', data: pictureURL(picture) }
    }
    if (stream && info.isFile() && this.stream && /^(audio|video)\//.test(mime))
      return this.stream(file, mime)
    if (info.isFile() && info.size < 24 * MiB && /^(image|video|audio)\//.test(mime))
      return {
        ...base,
        type: mime.split('/')[0] as 'image' | 'audio' | 'video',
        data: 'data:' + mime + ';base64,' + (await readFile(file)).toString('base64'),
      }
    if (info.isFile() && info.size < 2 * MiB && readableText(file))
      return { ...base, type: 'text', data: await readFile(file, 'utf8') }
    return { ...base, type: 'other' }
  }
  // App-driven rooms store a MEDIA reference in the shared log. The recording
  // belongs to the default gateway's files, never a member's private session.
  async roomMemo(
    client: GatewayClient,
    payload: Outgoing,
    http: import('./gatewayHttp').GatewayHttp,
    transfer: import('./gatewayHttp').GatewayUpload,
    current: () => boolean,
    upload?: Upload,
  ) {
    const pick = this.picks.get(payload.files[0]?.id)
    if (
      payload.files.length !== 1 ||
      !pick?.memo ||
      !pick.path ||
      !payload.sid ||
      payload.profile !== 'room:' + payload.sid
    )
      throw Error('Record one voice memo for this group.')
    const transcript = pick.memo.transcript
    return this.upload(client, payload.profile, payload.id, pick, upload?.signal, async () => {
      const { path } = await http({ profile: 'default', path: '/api/files', current })
      if (typeof path !== 'string' || !absoluteFolder(path) || /[\x00-\x1f"]/.test(path) || climbs(path))
        throw Error('The gateway didn’t provide a folder for this memo.')
      const destination = joinFolder(path, '.dispatch-attachments', randomUUID(), 'voice-memo.wav')
      const reference = memoReference(destination, transcript)
      if (reference.length + payload.text.trim().length + 2 > 8000)
        throw Error('Shorten the transcript or message before sending to this group.')
      const bytes = await this.bytesFor(pick)
      upload?.signal.throwIfAborted()
      const boundary = 'hermes-' + randomUUID()
      const body = Buffer.concat([
        Buffer.from(
          '--' +
            boundary +
            '\r\nContent-Disposition: form-data; name="path"\r\n\r\n' +
            destination +
            '\r\n--' +
            boundary +
            '\r\nContent-Disposition: form-data; name="overwrite"\r\n\r\nfalse' +
            '\r\n--' +
            boundary +
            '\r\nContent-Disposition: form-data; name="file"; filename="voice-memo.wav"\r\nContent-Type: application/octet-stream\r\n\r\n',
        ),
        bytes,
        Buffer.from('\r\n--' + boundary + '--\r\n'),
      ])
      const result = await transfer({
        profile: 'default',
        method: 'POST',
        path: '/api/files/upload-stream',
        rawBody: body,
        contentType: 'multipart/form-data; boundary=' + boundary,
        timeout: 120_000,
        current,
      })
      if (result.path !== destination || !current())
        throw Error('The gateway couldn’t confirm the group memo.')
      return reference
    })
  }
  // A retry must refer to the same staged bytes and event, even after a
  // dropped receipt. The gateway deduplicates both the upload and the send.
  async sendGroup(client: GatewayClient, payload: Outgoing, upload?: Upload, memo?: () => Promise<string>) {
    const { profile, id, text, roomThread, files } = payload
    const room_id = profile.slice(5)
    if (!profile.startsWith('room:') || !room_id || room_id !== payload.sid)
      throw new Error('Select the group again before sending.')
    const picks = files.map((file) => {
      const pick = this.picks.get(file.id)
      if (!pick?.path) throw new Error('Attach ' + file.name + ' again before sending.')
      return pick
    })
    for (const pick of picks) this.checkSize(pick.bytes)
    // As on iPhone, a memo goes to the gateway's files and into the room as a MEDIA line with its words.
    if (picks.some((pick) => pick.memo)) {
      if (picks.length !== 1 || !memo) throw Error('Send the voice memo on its own in a group.')
      const said = [await memo(), text.trim()].filter(Boolean).join('\n\n')
      upload?.commit()
      return client.request<GroupsSendResult>('groups.send', {
        room_id,
        event_id: id,
        payload: { text: said, thread_id: roomThread ?? id },
      })
    }
    const error = groupFileError(picks)
    if (error) throw new Error(error)
    const attachments = []
    for (const [i, file] of picks.entries()) {
      attachments.push(
        await this.upload(client, 'room:' + room_id, id, file, upload?.signal, async () => {
          const bytes = await this.bytesFor(file)
          if (bytes.length !== file.bytes) throw new Error(file.name + ' has changed. Attach it again.')
          upload?.signal.throwIfAborted()
          const result = await client.request<RoomAttachment>('groups.attachment.upload', {
            room_id,
            upload_id: id + '-' + i,
            name: file.name,
            mime: file.mime,
            kind: file.mime.startsWith('image/') ? 'image' : file.mime === 'application/pdf' ? 'pdf' : 'file',
            data_base64: bytes.toString('base64'),
          })
          const { attachment_id, kind, name, mime, size } = result
          if (
            !attachment_id ||
            size !== bytes.length ||
            createHash('sha256').update(bytes).digest('hex') !== result.sha256
          )
            throw new Error('Hermes could not confirm the upload of ' + file.name + '.')
          return { attachment_id, kind, name, mime, size }
        }),
      )
    }
    upload?.commit()
    return client.request<GroupsSendResult>('groups.send', {
      room_id,
      event_id: id,
      payload: { text, thread_id: roomThread ?? id, ...(attachments.length ? { attachments } : {}) },
    })
  }
  private groupDownloads = new Map<string, Promise<Attachment>>()
  async getGroupFile(client: GatewayClient, ref: RoomFile) {
    const { room_id, event_id, attachment_id } = ref
    const key = JSON.stringify([room_id, event_id, attachment_id])
    if (!room_id || !event_id || !attachment_id)
      throw new Error('This file is missing a group message reference.')
    const cached = this.groupDownloads.get(key)
    if (cached) {
      this.groupDownloads.delete(key)
      this.groupDownloads.set(key, cached)
      return cached
    }
    const download = async () => {
      const data = await client.request<RoomAttachmentBytes>('groups.attachment.download', {
        room_id,
        event_id,
        attachment_id,
      })
      if (data.attachment_id !== attachment_id || data.data_base64.length > 20_000_000)
        throw new Error('Invalid group attachment.')
      const bytes = Buffer.from(data.data_base64, 'base64')
      if (bytes.length !== data.size || createHash('sha256').update(bytes).digest('hex') !== data.sha256)
        throw new Error('This file is incomplete. Try downloading it again.')
      const pick = await this.stage(data.name, Uint8Array.from(bytes).buffer)
      return { ...pick, url: undefined }
    }
    const result = download().catch((err) => {
      this.groupDownloads.delete(key)
      throw err
    })
    this.groupDownloads.set(key, result)
    while (this.groupDownloads.size > MAX_GROUP_DOWNLOADS) {
      this.groupDownloads.delete(this.groupDownloads.keys().next().value!)
    }
    return result
  }
  async attach(
    client: GatewayClient,
    sid: string,
    files: Attachment[],
    message = '',
    profile = '',
    signal?: AbortSignal,
  ) {
    if (files.length > maxChatFiles) throw new Error(chatFileLimitMessage)
    // A draft may predate a lower device limit. Check the actual grants
    // for the whole batch before the first upload, including retries.
    const references = new Map<string, { ref: string; context?: string }>()
    const context: string[] = []
    for (const file of files) {
      signal?.throwIfAborted()
      const grant = this.references?.grant(file.id)
      if (grant) {
        this.checkSize(grant.file.bytes)
        const checked = await this.references!.verify(file.id, profile, sid)
        references.set(file.id, checked)
        if (checked.context) context.push(checked.context)
        continue
      }
      const unavailable = this.unavailable.get(file.id)
      if (unavailable) throw changedFile(unavailable.file)
      const pick = this.picks.get(file.id)
      if (!pick) throw Error('Attach ' + file.name + ' again before sending.')
      this.checkSize(pick.bytes)
    }
    if (Buffer.byteLength(context.join('\n\n')) > 512 * 1024)
      throw Error('Choose a smaller set of changes to send.')
    let memo: string | undefined
    let room =
      maxNativeFiles - files.filter((file) => this.picks.get(file.id)?.mime.startsWith('image/')).length
    const images: CanonicalAttachment[] = [],
      refs: string[] = []
    for (const file of files) {
      signal?.throwIfAborted()
      const ref = references.get(file.id)
      if (ref) {
        refs.push(ref.ref)
        continue
      }
      const pick = this.picks.get(file.id)
      if (!pick?.path) throw new Error('Attach ' + file.name + ' again before sending.')
      if (pick.mime === 'inode/directory') {
        if (this.remote) throw new Error('Attach individual files to a remote chat.')
        await this.checked(this.grant(pick.id))
        refs.push('@folder:' + JSON.stringify(pick.path))
        continue
      }
      if (pick.mime.startsWith('image/')) {
        if (pick.bytes > 20 * MiB) throw new Error('Choose an image smaller than 20 MB.')
        images.push(
          await this.upload(client, sid, message, pick, signal, async () => {
            const bytes = await this.bytesFor(pick)
            signal?.throwIfAborted()
            let shown = -1
            const reportPercent = (sent: number, total: number) => {
              const percent = Math.min(99, Math.floor((sent / total) * 100))
              if (percent !== shown && !signal?.aborted)
                this.progress(message, pick.id, 'uploading', (shown = percent))
            }
            if (this.remote && this.stageFile && profile && bytes.length >= measuredFrom && !this.inlineImages.has(client)) {
              const staged = await this.stageFile({
                profile,
                name: pick.name,
                bytes,
                signal,
                progress: reportPercent,
              })
              if (staged) {
                if (signal?.aborted) {
                  staged.release()
                  signal.throwIfAborted()
                }
                let adopted = false
                try {
                  const attached = await client.request<CanonicalAttachedImageResult>('image.attach', {
                    session_id: sid,
                    path: staged.path,
                  })
                  if (attached.path && attached.attached) {
                    adopted = true
                    if (attached.path !== staged.path) staged.release()
                    return { path: attached.path, mime: attached.mime }
                  }
                } catch (e) {
                  if (!attachMethodRefused(e)) throw e
                  this.inlineImages.add(client)
                  if (shown >= 0) {
                    shown = -1
                    this.progress(message, pick.id, 'uploading')
                  }
                } finally {
                  if (!adopted) staged.release()
                }
                signal?.throwIfAborted()
              }
            }
            const content = bytes.toString('base64')
            const counted = this.remote ? countSend(content, reportPercent) : undefined
            const result = await client
              .request<CanonicalAttachedImageResult>('image.attach_bytes', {
                session_id: sid,
                filename: pick.name,
                content_base64: content,
              })
              .finally(counted)
            if (!result.path || !result.attached) throw new Error('Hermes could not attach ' + pick.name)
            return { path: result.path, mime: result.mime }
          }),
        )
      } else {
        if (pick.memo && memo) throw Error('Send one voice memo at a time.')
        const native = room > 0 && isClip(pick)
        const ref = await this.upload<string | CanonicalAttachment>(
          client,
          sid,
          message,
          pick,
          signal,
          async () => {
            let shown = -1
            const progress = (sent: number, total: number) => {
              const percent = Math.min(99, Math.floor((sent / total) * 100))
              if (percent !== shown) this.progress(message, pick.id, 'uploading', (shown = percent))
            }
            let ahead: string | undefined
            let stagedClip: import('./stagedUpload').Staged | undefined
            let clipBytes: Buffer | undefined
            try {
              if (native && !this.plainFiles.has(client)) {
                if (
                  this.remote &&
                  profile &&
                  !pick.memo &&
                  (this.drafts || (this.stageFile && pick.bytes >= measuredFrom)) &&
                  !this.inlineMedia.has(client)
                ) {
                  ahead = await this.drafts?.take(pick.id, profile, this.stamps.get(pick.id)!, signal, progress)
                  signal?.throwIfAborted()
                  if (!ahead && this.stageFile && pick.bytes >= measuredFrom) {
                    clipBytes = await this.bytesFor(pick)
                    signal?.throwIfAborted()
                    stagedClip = await this.stageFile({ profile, name: pick.name, bytes: clipBytes, signal, progress })
                    signal?.throwIfAborted()
                  }
                  const stagedPath = ahead ?? stagedClip?.path
                  if (stagedPath) {
                    try {
                      const { attached, path, mime } = await client.request<AttachedMediaResult>('media.attach', {
                        session_id: sid,
                        path: stagedPath,
                      })
                      if (attached && path && mime) {
                        if (stagedClip) {
                          const own = stagedClip
                          stagedClip = undefined
                          if (path !== own.path) own.release()
                        } else {
                          this.drafts?.delivered(pick.id, path !== stagedPath)
                        }
                        return { path, mime }
                      }
                    } catch (e) {
                      if (!attachMethodRefused(e)) throw e
                      this.inlineMedia.add(client)
                    }
                    signal?.throwIfAborted()
                  }
                }
                const bytes = clipBytes ?? (await this.bytesFor(pick))
                const content_base64 = bytes.toString('base64')
                signal?.throwIfAborted()
                try {
                  const { attached, path, mime } = await client.request<AttachedMediaResult>(
                    'media.attach_bytes',
                    { session_id: sid, filename: pick.name, content_base64 },
                  )
                  if (attached && path && mime) {
                    const own = stagedClip
                    stagedClip = undefined
                    own?.release()
                    // The Bot has its own copy, so one sent ahead is not needed.
                    this.drafts?.delivered(pick.id, false)
                    return { path, mime }
                  }
                } catch (e) {
                  if (!clipRefused(e)) throw e
                  if (e instanceof JsonRpcGatewayError && e.code === -32601) this.plainFiles.add(client)
                }
                signal?.throwIfAborted()
              }
              // It may be on the gateway already, or on its way since it was attached.
              if (ahead === undefined && !stagedClip) {
                ahead =
                  this.remote && profile && !pick.memo
                    ? await this.drafts?.take(pick.id, profile, this.stamps.get(pick.id)!, signal, progress)
                    : undefined
              }
              const send = async (path?: string) => {
                const bytes = !path && !stagedClip && (this.remote || pick.memo)
                  ? (clipBytes ?? (await this.bytesFor(pick)))
                  : undefined
                signal?.throwIfAborted()
                // A larger file goes to the gateway's upload folder first, which can say how far along it is.
                let owned: import('./stagedUpload').Staged | undefined
                if (stagedClip) {
                  owned = stagedClip
                  stagedClip = undefined
                } else if (!path && bytes && this.remote && !pick.memo && bytes.length >= measuredFrom && profile) {
                  owned = await this.stageFile?.({ profile, name: pick.name, bytes, signal, progress })
                }
                const staged = owned ?? (path ? { path, release: () => this.drafts?.delivered(pick.id, true) } : undefined)
                let handedOff = false
                try {
                  signal?.throwIfAborted()
                  if (!staged && shown >= 0) this.progress(message, pick.id, 'uploading')
                  const result = await client.request<FileAttachResult>('file.attach', {
                    session_id: sid,
                    name: pick.name,
                    // A local gateway can keep paths inside its workspace in place.
                    // A memo lives in an expendable draft folder. Always stage its bytes
                    // with the Bot so another client can play it after that folder goes.
                    ...(staged
                      ? { path: staged.path }
                      : bytes
                        ? {
                            data_url:
                              'data:' +
                              (pick.mime || 'application/octet-stream') +
                              ';base64,' +
                              bytes.toString('base64'),
                          }
                        : { path: pick.path }),
                  })
                  handedOff = true
                  return { result, staged, owned }
                } finally {
                  if (!handedOff) owned?.release()
                }
              }
              const { result, staged, owned } = await send(ahead).catch((error) => {
                // The gateway may have cleared its upload folder since. A lost connection says nothing about the copy.
                if (!ahead || signal?.aborted || lostConnection(error)) throw error
                this.drafts?.lost(pick.id)
                return send()
              })
              if (!result.attached || !result.ref_text) {
                owned?.release()
                throw new Error('Hermes could not attach ' + pick.name)
              }
              // The Bot has its own copy now.
              if (staged && result.uploaded === true) staged.release()
              else if (!owned && !pick.memo) this.drafts?.delivered(pick.id, false)
              return pick.memo ? memoReference(result.path, pick.memo.transcript) : result.ref_text
            } finally {
              if (stagedClip) {
                const leak = stagedClip
                stagedClip = undefined
                leak.release()
              }
            }
          },
        )
        if (typeof ref !== 'string') {
          images.push(ref)
          room--
        } else if (pick.memo) memo = ref
        else refs.push(ref)
      }
    }
    // Uploading other files can take minutes. Confirm a mixed batch again
    // just before submission so a stale review cannot ride along.
    if (references.size && (references.size > 1 || references.size < files.length)) {
      for (const id of references.keys()) await this.references!.verify(id, profile, sid)
    }
    return { images, refs, memo, ...(context.length ? { context: context.join('\n\n') } : {}) }
  }
}
