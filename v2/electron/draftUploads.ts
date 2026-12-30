import type { SealedFile } from './continuity'
import { GatewayHttpError } from './gatewayHttp'
import type { SentBytes, StageFile } from './stagedUpload'

/** One attached file that travels to the gateway's upload folder before the message is sent. */
export type DraftFile = { id: string; profile: string; name: string; fingerprint: string; bytes: number }
export type DraftUploadState = { state: 'waiting' | 'uploading' | 'uploaded' | 'failed'; percent?: number }
type Saved = Omit<DraftFile, 'bytes'> & {
  home: string
  folder: string
  /** Set once the gateway has the whole file. A folder without it holds nothing useful. */
  path?: string
}
type Entry = DraftFile & {
  home: string
  folder?: string
  path?: string
  state: DraftUploadState['state'] | 'skipped'
  percent?: number
  error?: unknown
  retried?: boolean
  /** A message is being sent with it. */
  held?: number
  controller?: AbortController
  waiters: Set<() => void>
  listeners: Set<SentBytes>
}
type Options = {
  stage: StageFile
  release: (profile: string, folder: string) => Promise<unknown>
  read: (file: DraftFile) => Promise<Buffer>
  changed: (id: string, state?: DraftUploadState) => void
  home: (profile: string) => string | undefined
  /** Remembers the copies on the gateway across a restart, so none is left behind there. */
  file?: Pick<SealedFile<Saved[]>, 'read' | 'save' | 'clear'>
  retryDelay?: number
  sweepDelay?: number
}
/** The gateway has no upload folder for this. The file travels with the message instead, as before. */
const unsupported = (error: unknown) =>
  !error || (error instanceof GatewayHttpError && [400, 403, 404, 405, 413, 501].includes(error.status ?? 0))

// Files upload one at a time, as soon as they are attached. The list of files that anything still refers to comes from
// the caller. Whatever is not on it is stopped, and its copy on the gateway is deleted.
export class DraftUploads {
  private entries = new Map<string, Entry>()
  /** Copies nothing refers to that the gateway has not confirmed deleting. */
  private orphans: Saved[] = []
  private current?: Entry
  private loaded = false
  private closed = false
  private offline = false
  constructor(private options: Options) {}

  private load() {
    if (this.loaded) return
    const saved = this.options.file?.read() ?? []
    this.loaded = true
    for (const row of Array.isArray(saved) ? saved : []) {
      if (typeof row?.id !== 'string' || typeof row.folder !== 'string') continue
      if (row.path && !this.entries.has(row.id))
        this.entries.set(row.id, {
          ...row,
          bytes: 0,
          state: 'uploaded',
          waiters: new Set(),
          listeners: new Set(),
        })
      else this.orphans.push(row)
    }
  }
  private save() {
    const { file } = this.options
    if (!file || !this.loaded) return
    const rows = [...this.entries.values()].flatMap(
      ({ id, profile, name, fingerprint, home, folder, path }): Saved[] =>
        folder ? [{ id, profile, name, fingerprint, home, folder, ...(path && { path }) }] : [],
    )
    try {
      if (rows.length || this.orphans.length) file.save([...rows, ...this.orphans])
      else file.clear()
    } catch {
      /* Secure storage is locked. The copies are still tracked while the app is open. */
    }
  }
  private report(entry: Entry) {
    if (this.closed) return
    const { state, percent } = entry
    this.options.changed(
      entry.id,
      state === 'skipped' ? undefined : { state, ...(percent !== undefined && { percent }) },
    )
  }
  private settled(entry: Entry) {
    for (const done of entry.waiters) done()
    entry.waiters.clear()
  }

  /** `wanted` is every file of a draft that can travel ahead. `kept` also names files of messages not yet delivered. */
  sync(wanted: DraftFile[], kept: Iterable<string>) {
    if (this.closed) return
    this.load()
    const keep = new Set([...kept, ...wanted.map((file) => file.id)])
    for (const entry of this.entries.values()) if (!keep.has(entry.id) && !entry.held) this.drop(entry)
    for (const file of wanted) {
      const home = this.options.home(file.profile)
      if (!home) continue
      const old = this.entries.get(file.id)
      if (old && old.profile === file.profile && old.home === home && old.fingerprint === file.fingerprint) {
        if (old.state === 'uploaded') this.report(old)
        continue
      }
      if (old?.held) continue
      if (old) this.drop(old)
      const entry: Entry = { ...file, home, state: 'waiting', waiters: new Set(), listeners: new Set() }
      this.entries.set(file.id, entry)
      this.report(entry)
    }
    this.sweep()
    this.pump()
  }

  private drop(entry: Entry) {
    if (this.entries.get(entry.id) === entry) this.entries.delete(entry.id)
    entry.controller?.abort(Error('This file was removed.'))
    if (!this.closed) this.options.changed(entry.id)
    this.settled(entry)
    if (!entry.folder) return
    const { id, profile, name, fingerprint, home, folder } = entry
    this.orphans.push({ id, profile, name, fingerprint, home, folder })
    // An upload that is still stopping could put its file back. It is deleted when it ends.
    if (this.current !== entry) this.sweep()
    this.save()
  }
  private abandon(entry: Entry) {
    const { id, profile, name, fingerprint, home, folder } = entry
    if (folder) this.orphans.push({ id, profile, name, fingerprint, home, folder })
    entry.folder = undefined
  }
  private sweeping = false
  private tries = 0
  private sweep() {
    if (this.sweeping || this.offline || !this.orphans.length) return
    this.sweeping = true
    const batch = this.orphans.filter(
      (row) => row.folder !== this.current?.folder && this.options.home(row.profile) === row.home,
    )
    let next = 0
    const worker = async () => {
      while (next < batch.length) {
        const row = batch[next++]
        try {
          await this.options.release(row.profile, row.folder)
        } catch (error) {
          // Already gone, or not ours to delete any more. Anything else is tried again later.
          if (!(error instanceof GatewayHttpError && [400, 403, 404].includes(error.status ?? 0))) continue
        }
        this.orphans = this.orphans.filter((item) => item !== row)
      }
    }
    void Promise.all(Array.from({ length: Math.min(4, batch.length) }, worker)).finally(() => {
      this.sweeping = false
      this.save()
      // A closed chat has nothing to remember its copies in, so it asks again for a while.
      if (this.closed && !this.options.file && this.orphans.length && this.tries++ < 20)
        setTimeout(() => this.sweep(), this.options.sweepDelay ?? 30_000).unref()
    })
  }

  private pump() {
    if (this.closed || this.offline || this.current) return
    const waiting = [...this.entries.values()].filter((entry) => entry.state === 'waiting')
    // A message that is being sent goes first.
    const next = waiting.find((entry) => entry.waiters.size) ?? waiting[0]
    if (!next) return
    this.current = next
    void this.run(next).finally(() => {
      if (this.current === next) this.current = undefined
      this.sweep()
      this.pump()
    })
  }
  private async run(entry: Entry) {
    const controller = (entry.controller = new AbortController())
    entry.state = 'uploading'
    entry.percent = 0
    entry.error = undefined
    this.report(entry)
    const live = () => !this.closed && this.entries.get(entry.id) === entry && !controller.signal.aborted
    let staged: Awaited<ReturnType<StageFile>>
    let problem: unknown
    try {
      const bytes = await this.options.read(entry)
      controller.signal.throwIfAborted()
      staged = await this.options.stage({
        profile: entry.profile,
        name: entry.name,
        bytes,
        signal: controller.signal,
        began: (folder) => {
          entry.folder = folder
          this.save()
        },
        failed: (error) => {
          problem = error
        },
        progress: (sent, total) => {
          for (const listen of entry.listeners) listen(sent, total)
          const percent = Math.min(99, Math.floor((sent / total) * 100))
          if (!live() || percent === entry.percent) return
          entry.percent = percent
          this.report(entry)
        },
      })
    } catch (error) {
      problem = error
    }
    entry.controller = undefined
    entry.percent = undefined
    if (controller.signal.aborted && !this.closed && this.entries.get(entry.id) === entry) {
      // Stopped by `lock`, not removed. It starts over later, in a new folder.
      this.abandon(entry)
      entry.state = 'waiting'
      this.save()
      this.report(entry)
      return
    }
    // Dropped meanwhile. `drop` already listed its folder for deletion.
    if (!live()) return
    if (staged) {
      entry.path = staged.path
      entry.state = 'uploaded'
    } else {
      this.abandon(entry)
      if (unsupported(problem)) entry.state = 'skipped'
      else if (!entry.retried) {
        // One more try by itself, as on the iPhone.
        entry.retried = true
        entry.state = 'waiting'
        this.report(entry)
        await new Promise((done) => setTimeout(done, this.options.retryDelay ?? 2000))
        this.save()
        return
      } else {
        entry.state = 'failed'
        entry.error = problem
      }
    }
    this.save()
    this.report(entry)
    this.settled(entry)
  }

  retry(id: string) {
    const entry = this.entries.get(id)
    if (entry?.state !== 'failed') return
    entry.retried = false
    entry.state = 'waiting'
    this.report(entry)
    this.pump()
  }
  /** Uploads stop while the gateway is away and start again by themselves. */
  online(on: boolean) {
    if (this.offline === !on) return
    this.offline = !on
    // A message that waits for its file is told now, so it can fail and stay in the chat to be sent again.
    if (!on) for (const entry of this.entries.values()) this.settled(entry)
    if (!on) return
    for (const entry of this.entries.values()) if (entry.state === 'failed') this.retry(entry.id)
    this.sweep()
    this.pump()
  }
  /** The gateway became read-only. Even a file on its way stops, and `online(true)` starts it over. */
  lock() {
    this.online(false)
    this.current?.controller?.abort(Error('This gateway is read-only.'))
  }

  /** The copy on the gateway, once it has all arrived. Undefined means the file has to travel with the message. */
  async take(id: string, profile: string, fingerprint: string, signal?: AbortSignal, progress?: SentBytes) {
    const entry = this.entries.get(id)
    if (
      !entry ||
      entry.profile !== profile ||
      entry.fingerprint !== fingerprint ||
      entry.home !== this.options.home(profile)
    )
      return
    entry.held = (entry.held ?? 0) + 1
    if (progress) entry.listeners.add(progress)
    try {
      while (!this.closed && !this.offline && (entry.state === 'waiting' || entry.state === 'uploading')) {
        signal?.throwIfAborted()
        if (this.entries.get(id) !== entry) return
        // Cancelling the send stops this wait at once. The upload itself goes on, for the draft it returns to.
        await new Promise<void>((resolve, reject) => {
          const abort = () => {
            entry.waiters.delete(done)
            reject(signal!.reason)
          }
          const done = () => {
            signal?.removeEventListener('abort', abort)
            resolve()
          }
          entry.waiters.add(done)
          signal?.addEventListener('abort', abort, { once: true })
          this.pump()
        })
      }
      return entry.state === 'uploaded' ? entry.path : undefined
    } finally {
      entry.held!--
      if (progress) entry.listeners.delete(progress)
    }
  }
  /** The Bot has the file. `copied` means it keeps its own copy, so the one in the upload folder can go. */
  delivered(id: string, copied: boolean) {
    const entry = this.entries.get(id)
    if (!entry) return
    if (copied || !entry.path) return this.drop(entry)
    this.entries.delete(id)
    this.options.changed(id)
    this.save()
  }
  /** The gateway no longer finds its copy. */
  lost(id: string) {
    const entry = this.entries.get(id)
    if (entry) this.drop(entry)
  }
  /** Forgets everything. Without a file to remember them in, the copies on the gateway are deleted now. */
  close() {
    if (this.closed) return
    if (!this.options.file) for (const entry of [...this.entries.values()]) this.drop(entry)
    else for (const entry of this.entries.values()) entry.controller?.abort(Error('This window closed.'))
    this.closed = true
    for (const entry of this.entries.values()) this.settled(entry)
  }
}
