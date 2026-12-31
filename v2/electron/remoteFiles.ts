import { madePages } from '../src/shared/previewSuggestions'
import { posix, win32 } from 'node:path'
import { artifactKey, safeArtifactPath, type ArtifactRef } from '../src/shared/artifacts'
import { attachmentOf, fileLinks } from '../src/shared/messages'
import type { FilePreview, Message } from '../src/shared/types'
import { string } from '../src/shared/identity'
import { readableText } from '../src/shared/codeFiles'
import { GatewayHttpError, responseBytes, type GatewayHttp } from './gatewayHttp'
import { generatedSource } from '../src/shared/generatedVideo'
import type { AuthenticatedFetch } from './remoteTransport'
import type { MediaStreams } from './mediaStreams'
import { validProfile } from './connection'
import { currentTransfer } from './transfers'
import { pictureURL, viewablePicture } from './convertPicture'
import { convertedPicture, vectorPicture } from '../src/shared/pictures'

const stale = 'Choose this file from the original Bot again.'
const changed = 'The file changed on the gateway. Refresh the preview.'
const MB = 1024 * 1024
const pdfBytes = 48 * MB

export function gatewayFilePath(path: string) {
  return (
    safeArtifactPath(path) &&
    !/^\w+:\/\//.test(path) &&
    (posix.isAbsolute(path) || win32.isAbsolute(path) || path.startsWith('~/'))
  )
}
// Hermes stores user @file references inside the workspace relative to that
// chat's cwd. Only resolve those structured references, using the host OS's
// path syntax. Never fall back to the desktop process's own working folder.
function attachmentPath(cwd: string, path: string) {
  if (!gatewayFilePath(cwd) || !safeArtifactPath(path) || gatewayFilePath(path)) return
  const windows = /^[a-z]:[\\/]/i.test(cwd)
  if (!windows && (!posix.isAbsolute(cwd) || path.includes('\\'))) return
  if (/^[~\\/]|:/.test(path) || path.split(/[\\/]/).includes('..')) return
  const joined = (windows ? win32 : posix).join(cwd, path)
  if (gatewayFilePath(joined)) return joined
}

export function fileParams(ref: ArtifactRef) {
  return { path: ref.path, ...(ref.sid ? { session_id: ref.sid } : {}) }
}

/** The files a row of a chat names, which a person can open from there. */
export function mentionedFiles(row: Message, cwd?: string) {
  const image = generatedSource(row) ?? (!row.name ? row.imagePath : undefined)
  const paths =
    row.role === 'assistant' || row.role === 'user'
      ? [...(row.files ?? []), ...fileLinks(row.text)].map((f) => f.path)
      : [image]
  if (row.role === 'tool') paths.push(...madePages(row, cwd))
  return paths.filter((path): path is string => !!path && gatewayFilePath(path))
}

// All calls originate in a single gateway window. The renderer never selects
// the origin, headers, backend, query, or download route.
export class RemoteFiles {
  opened?: import('./openedFiles').OpenedFiles
  private known = new Map<string, string>()
  constructor(
    readonly http: GatewayHttp,
    private fetch: AuthenticatedFetch,
    private media: MediaStreams,
    private owner: (p: string) => string | undefined,
  ) {}
  identity(ref: ArtifactRef) {
    const owner = this.owner(ref.profile)
    if (!owner || !validProfile(ref.profile) || ref.sid.length > 512 || !gatewayFilePath(ref.path))
      throw Error(stale)
    return owner
  }
  allow(ref: ArtifactRef) {
    const owner = this.identity(ref)
    this.known.set(artifactKey(ref), owner)
    while (this.known.size > 5000) this.known.delete(this.known.keys().next().value!)
  }
  track(profile: string, sid: string, rows: Message[], cwd?: string) {
    if (!sid || !this.owner(profile)) return
    for (const row of rows) {
      if (row.toolFailed || row.commentary || row.delivery) continue
      if (cwd && row.role === 'user') {
        for (const file of row.files ?? []) {
          const path = file.path && attachmentPath(cwd, file.path)
          if (!path) continue
          file.path = path
          file.id = 'path:' + path
        }
      }
      for (const path of mentionedFiles(row, cwd)) this.allow({ profile, sid, path })
    }
  }
  check(ref: ArtifactRef) {
    if (!ref.sid || this.known.get(artifactKey(ref)) !== this.identity(ref)) throw Error(stale)
    return ref
  }
  async stat(ref: ArtifactRef) {
    const owner = this.identity(ref)
    const data = await this.http({
      profile: ref.profile,
      path: '/api/fs/stat',
      query: fileParams(ref),
      includeDefaultProfile: true,
    })
    if (this.identity(ref) !== owner || !Number.isSafeInteger(data.size) || Number(data.size) < 0)
      throw Error(stale)
    return {
      size: Number(data.size),
      stamp: string(data.stamp),
      path: string(data.path) || ref.path,
      hostFile: typeof data.mtimeMs === 'number' && Number.isFinite(data.mtimeMs),
    }
  }
  private download(ref: ArtifactRef, init: RequestInit) {
    this.identity(ref)
    const qs = new URLSearchParams({ profile: ref.profile, ...fileParams(ref) })
    return this.fetch('/api/fs/download?' + qs, {
      ...init,
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
    })
  }
  async bytes(ref: ArtifactRef, limit = 24 * MB) {
    const owner = this.identity(ref)
    const transfer = currentTransfer()
    transfer?.progress(0)
    const content = await responseBytes(
      await this.download(ref, { signal: transfer?.signal ?? AbortSignal.timeout(90000) }),
      limit,
      transfer?.progress,
    )
    if (this.identity(ref) !== owner) throw Error(stale)
    return content
  }
  async preview(ref: ArtifactRef, player = true, root?: string) {
    const preview = await this.readPreview(ref, player)
    return player && this.opened ? this.opened.gateway(preview, ref, root) : preview
  }
  // The gateway decides what this account may read. Nothing on this Mac is opened.
  async replyImage(ref: ArtifactRef, limit: number): Promise<FilePreview | undefined> {
    const { name, mime } = attachmentOf(ref.path)
    if ((await this.stat(ref)).size > limit) return
    const data = await this.bytes(ref, limit)
    return {
      name,
      type: 'image',
      data: 'data:' + mime + ';base64,' + data.toString('base64'),
      size: data.length,
    }
  }
  private async readPreview(ref: ArtifactRef, player = true): Promise<FilePreview & { path: string }> {
    const owner = this.identity(ref)
    const { path } = ref
    const { name, mime } = attachmentOf(path)
    if (/^(video|audio)\//.test(mime) && player) {
      const { size, stamp } = await this.stat(ref)
      const source = async (start: number, end: number, signal: AbortSignal) => {
        if (this.identity(ref) !== owner) throw Error(stale)
        if (stamp && (await this.stat(ref)).stamp !== stamp) throw Error(changed)
        // Playback can take as long as it needs, but the gateway has to start answering.
        const late = new AbortController()
        const timer = setTimeout(() => late.abort(), 20000)
        const response = await this.download(ref, {
          signal: AbortSignal.any([signal, late.signal]),
          headers: { Range: `bytes=${start}-${end}` },
        }).finally(() => clearTimeout(timer))
        if (
          response.redirected ||
          this.identity(ref) !== owner ||
          response.status !== 206 ||
          response.headers.get('content-range') !== `bytes ${start}-${end}/${size}` ||
          Number(response.headers.get('content-length')) !== end - start + 1 ||
          !response.body
        ) {
          await response.body?.cancel().catch(() => {})
          throw Error(changed)
        }
        return response.body
      }
      return { ...this.media.remote(name, mime, size, source), path }
    }
    if (/^image\//.test(mime) || /\.xlsx$/i.test(name)) {
      const data = await this.bytes(ref)
      return {
        path,
        name,
        type: mime.startsWith('image/') ? 'image' : 'workbook',
        data: 'data:' + mime + ';base64,' + data.toString('base64'),
        size: data.length,
      }
    }
    if (convertedPicture(name) || vectorPicture(name)) {
      const data = await this.bytes(ref),
        picture = await viewablePicture(name, data)
      if (this.identity(ref) !== owner) throw Error(stale)
      return {
        path,
        name,
        size: data.length,
        ...(picture ? { type: 'image', data: pictureURL(picture) } : { type: 'other' }),
      }
    }
    if (mime === 'application/pdf' && player) {
      const { size } = await this.stat(ref)
      if (size > pdfBytes) return { path, name, size, type: 'other' }
      const data = await this.bytes(ref, pdfBytes)
      return { path, name, type: 'pdf', data: data.toString('base64'), size: data.length }
    }
    if (readableText(path)) {
      const page = /\.html?$/i.test(path)
      const data = await this.http({
        profile: ref.profile,
        path: '/api/fs/read-text',
        includeDefaultProfile: true,
        // Hermes sends up to 64 MB of a page. JSON escapes make the answer larger than the file.
        ...(page
          ? { query: { ...fileParams(ref), full_html: 'true' }, limit: 160 * MB, timeout: 120000 }
          : { query: fileParams(ref) }),
      }).catch((error) => {
        if (page && error instanceof GatewayHttpError && error.status === 413) return undefined
        throw error
      })
      // Over 64 MB. The viewer offers Save a copy for a file it cannot show.
      if (!data) return { path, name, size: (await this.stat(ref)).size, type: 'other' }
      if (this.identity(ref) !== owner || typeof data.text !== 'string' || data.binary)
        throw Error('This file is not readable as text.')
      if (data.truncated && page)
        throw Error('This page is too large for a complete preview. Save a copy to view it.')
      return {
        path,
        name,
        type: 'text',
        data: data.text,
        size: Number(data.byteSize) || Buffer.byteLength(data.text),
        truncated: data.truncated === true,
      }
    }
    return { path, name, size: (await this.stat(ref)).size, type: 'other' }
  }
}
