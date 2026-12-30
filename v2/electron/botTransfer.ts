import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { GatewayHttpError, responseJSON } from './gatewayHttp'
import { reasonText, refusal } from './gatewayReason'
import type { AuthenticatedFetch } from './remoteTransport'
import { nameProblem, transferRunning, type TransferChoice, type TransferJob, type TransferOffer } from '../src/shared/botTransfer'
import { record, string } from '../src/shared/identity'

type Call = {
  path: string
  method?: 'GET' | 'POST'
  query?: Record<string, string>
  body?: unknown
  timeout?: number
}
/** One gateway. Refusals reject with GatewayHttpError and carry the gateway's own sentence. */
export type TransferEnd = (call: Call) => Promise<Record<string, unknown>>
export type TransferTiming = { sleep: (ms: number) => Promise<void>; now?: () => number }

const pack = '/api/ops/transfer/pack'
const profiles = '/api/ops/transfer/profiles'
const followDeadlineMs = 30 * 60_000
// In base64 this stays under the largest reply the app reads from a gateway.
const chunk = 4 * 1024 * 1024
const damaged = 'The copy did not arrive complete. Nothing was added. Try again.'
const wait: TransferTiming = { sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }
const status = (error: unknown) => (error instanceof GatewayHttpError ? error.status : 0)
const rows = (value: unknown) => (Array.isArray(value) ? value.slice(0, 500) : [])
const words = (value: unknown) => reasonText(value, 200) ?? ''
/** Ends the wait at once when the copy is stopped. A request already sent finishes by itself. */
const stopped = <T,>(work: Promise<T>, signal: AbortSignal) => {
  let stop = () => {}
  const end = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason)
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
  return Promise.race([work, end]).finally(() => signal.removeEventListener('abort', stop))
}
const explained = (error: unknown) => (error instanceof Error && reasonText(error.message)) || 'The bots could not be copied.'

/** A saved gateway that is not the one this window shows. */
export function savedGateway(fetch: AuthenticatedFetch): TransferEnd {
  return async ({ path, method = 'GET', query, body, timeout = 30000 }) => {
    const params = new URLSearchParams({ ...query, profile: 'default' })
    const response = await fetch(path + '?' + params, {
      method,
      redirect: 'error',
      credentials: 'omit',
      headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeout),
    })
    if (!response.ok) throw new GatewayHttpError(response.status, (await refusal(response)).message)
    return responseJSON(response)
  }
}

/** Refuses every change while the gateway is locked, also when the lock is turned on during a copy. */
export function unlessLocked(end: TransferEnd, locked: () => boolean): TransferEnd {
  return async (call) => {
    if ((call.method ?? 'GET') !== 'GET' && locked())
      throw new GatewayHttpError(403, targetLocked)
    return end(call)
  }
}
export const targetLocked = 'HQ has read-only access to this hosted agent. Allow changes in its window first.'

/** Archives on the source gateway that still have to be deleted. Only their paths are kept. */
export type ArchiveList = { read(): string[]; save(paths: string[]): void }
export function archiveList(path: string): ArchiveList {
  return {
    read: () => {
      try {
        const saved: unknown = JSON.parse(readFileSync(path, 'utf8'))
        return rows(saved).filter((row): row is string => typeof row === 'string' && !!row)
      } catch {
        return []
      }
    },
    save: (paths) => {
      if (!paths.length) return rmSync(path, { force: true })
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      const temp = path + '.' + randomUUID()
      writeFileSync(temp, JSON.stringify(paths.slice(-20)), { flag: 'wx', mode: 0o600 })
      renameSync(temp, path)
    },
  }
}

/** The run a request key starts, so a lost reply does not lose the run or its undo. */
export const runId = (key: string) => createHash('sha256').update('default\0' + key).digest('hex').slice(0, 32)

export async function transferOffer(source: TransferEnd, target: TransferEnd): Promise<TransferOffer> {
  const none = (problem: string): TransferOffer => ({ problem, bots: [], taken: [], host: '' })
  const there = await target({ path: '/api/status' })
  if (!there.profile_import) return none('Update Hermes on this hosted agent first. Its version cannot receive bots.')
  if (there.config_file_tooling === false)
    return none('This hosted agent keeps its settings in remote configuration, so it cannot receive bots.')
  let here: Record<string, unknown>
  try {
    here = await source({ path: profiles })
  } catch (error) {
    if ([404, 405].includes(status(error))) return none('Update Hermes on this window’s gateway first. Its version cannot copy bots.')
    throw error
  }
  const [listed, names] = await Promise.all([source({ path: '/api/profiles' }), target({ path: profiles })])
  const bots = rows(listed.profiles).flatMap((value) => {
    const { name, display_name } = record(value)
    return typeof name === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)
      ? [{ id: name, name: words(display_name) || name }] : []
  })
  if (!Array.isArray(names.names)) throw Error('This hosted agent did not list its bots. Try again.')
  return {
    bots,
    taken: names.names.filter((name): name is string => typeof name === 'string'),
    host: string(here.host).slice(0, 64),
    ...(bots.length ? {} : { problem: 'This window’s gateway has no bots to copy.' }),
  }
}

/**
 * One copy at a time for each window. The archive holds API keys, so it is deleted however the copy ends.
 * Its path is saved until then, so one left by a lost connection or a quit is deleted at the next connection.
 */
export class BotTransfer {
  job?: TransferJob
  private stop?: AbortController
  private closed?: AbortController
  private run?: { target: TransferEnd; id: string }
  private copied?: Promise<void>
  private swept = -Infinity
  constructor(private source: TransferEnd, private timing: TransferTiming = wait, private left?: ArchiveList) {}

  /** Checks everything that can be checked first, then copies in the background. */
  async start(address: string, target: TransferEnd, choices: TransferChoice[]) {
    if (transferRunning(this.job)) throw Error('Wait for the current copy to finish.')
    if (!Array.isArray(choices) || !choices.length || choices.length > 200) throw Error('Choose at least one bot.')
    const job: TransferJob = {
      address, phase: 'packing', created: [], failed: [], messagingOff: [], routinesPaused: 0, signIns: [],
    }
    const stop = new AbortController()
    const closed = new AbortController()
    const before = { job: this.job, run: this.run, closed: this.closed }
    this.job = job
    this.stop = stop
    this.closed = closed
    this.run = undefined
    let copied: Promise<void>
    try {
      const offer = await transferOffer(this.source, target)
      if (offer.problem) throw Error(offer.problem)
      const names = choices.map((choice) => choice.name)
      if (new Set(choices.map((choice) => choice.id)).size !== choices.length ||
          choices.some((choice) => !offer.bots.some((bot) => bot.id === choice.id)))
        throw Error('The bots on this gateway changed. Open this page again.')
      if (names.some((name) => nameProblem(name, names, offer.taken)))
        throw Error('One of the new names is already used there. Choose another name.')
      copied = this.copy(job, target, choices, stop.signal, closed.signal)
    } catch (error) {
      Object.assign(this, before)
      throw error
    }
    this.copied = copied.catch((error) => {
      if (closed.signal.aborted && job.phase === 'adding') return
      job.phase = stop.signal.aborted ? 'cancelled' : 'failed'
      if (!stop.signal.aborted) job.error = explained(error)
    })
  }
  /** Until the hosted agent starts adding bots, stopping leaves it unchanged. After that only Undo can. */
  cancel() {
    if (this.job && ['packing', 'copying'].includes(this.job.phase)) this.stop?.abort()
  }
  /** Stops a copy that is closing with its window, and gives it a moment to delete its archive. */
  async close(limit = 5000) {
    this.cancel()
    this.closed?.abort()
    let timer: NodeJS.Timeout | undefined
    if (this.job && ['packing', 'copying', 'adding'].includes(this.job.phase))
      await Promise.race([
        this.copied,
        new Promise((resolve) => {
          timer = setTimeout(resolve, limit)
          timer.unref?.()
        }),
      ])
    clearTimeout(timer)
  }
  /** Deletes archives an earlier copy left behind. Called when the gateway connects. */
  async sweep(now = Date.now()) {
    if (transferRunning(this.job) || now - this.swept < 60000) return
    this.swept = now
    for (const archive of this.left?.read() ?? []) if (!(await this.drop(archive))) return
  }
  clear() {
    if (!transferRunning(this.job)) this.job = this.run = undefined
  }
  async undo() {
    const { job, run } = this
    if (!job || !run || job.undo !== 'ready') throw Error('There is nothing to undo.')
    job.undo = 'working'
    job.error = undefined
    try {
      const reply = await run.target({ path: profiles + '/undo', method: 'POST', body: { action_id: run.id }, timeout: 300000 })
      const removed = rows(reply.removed).filter((name): name is string => typeof name === 'string')
      job.created = job.created.filter((name) => !removed.includes(name))
      job.failed = rows(reply.failed).map((value) => ({ name: words(record(value).name), error: words(record(value).error) }))
      // After a lost connection the created list is empty, so only the gateway knows what is left.
      const left = reply.ok === false || !!job.failed.length || !!job.created.length
      job.undo = left ? 'ready' : 'done'
      if (left) job.error = 'Some copied bots could not be removed. Try again.'
    } catch (error) {
      job.undo = 'ready'
      job.error = explained(error)
    }
  }

  private async copy(
    job: TransferJob,
    target: TransferEnd,
    choices: TransferChoice[],
    signal: AbortSignal,
    closeSignal: AbortSignal,
  ) {
    let archive = ''
    let sent: { size: number; upload: string }
    const packed: { name: string; signIns: string[] }[] = []
    try {
      const made = await this.source({
        path: pack, method: 'POST', body: { profiles: choices.map((choice) => choice.id) }, timeout: 600000,
      })
      archive = string(made.archive)
      if (!archive) throw Error(damaged)
      this.keep(archive, true)
      for (const value of rows(made.profiles)) {
        const row = record(value)
        packed.push({ name: string(row.name), signIns: rows(row.sign_ins).map(words).filter(Boolean) })
      }
      signal.throwIfAborted()
      job.phase = 'copying'
      job.progress = 0
      sent = await stopped(this.send(job, archive, target, signal), signal)
    } finally {
      if (archive) await this.discard(archive)
    }
    signal.throwIfAborted()
    job.phase = 'adding'
    const key = randomUUID()
    const id = runId(key)
    await this.begin(target, {
      profiles: choices.map((choice) => ({ archive_root: choice.id, name: choice.name })),
      request_key: key, size: sent.size, upload_id: sent.upload,
    })
    const done = await this.follow(target, id, closeSignal)
    if (!done) return
    const result = record(done.result)
    this.run = { target, id }
    job.created = rows(result.created).map(record).filter((row) => row.pending !== true).map((row) => string(row.name)).filter(Boolean)
    job.failed = rows(result.failed).map((value) => ({ name: words(record(value).name), error: words(record(value).error) }))
    job.messagingOff = Object.entries(record(result.messaging_off)).filter(([, off]) => rows(off).length).map(([name]) => words(name))
    job.routinesPaused = Object.values(record(result.routines_paused))
      .reduce<number>((sum, count) => sum + (Number.isSafeInteger(count) ? Number(count) : 0), 0)
    job.signIns = choices.flatMap(({ id: root, name }) => {
      const providers = packed.find((row) => row.name === root)?.signIns ?? []
      return providers.length && job.created.includes(name) ? [{ name, providers }] : []
    })
    // Even a failed run may have left a bot half added.
    if (rows(result.created).length) job.undo = 'ready'
    const whole = done.exit_code === 0 && done.interrupted !== true
    job.phase = whole ? 'done' : 'failed'
    if (!whole)
      job.error = done.interrupted === true
        ? 'The hosted agent stopped before it added every bot.'
        : words(rows(done.lines).at(-1)) || 'The hosted agent could not add the bots.'
  }
  private keep(archive: string, pending: boolean) {
    const rest = (this.left?.read() ?? []).filter((path) => path !== archive)
    try {
      this.left?.save(pending ? [...rest, archive] : rest)
    } catch {
      console.warn('Could not save the bot copy cleanup list.')
    }
  }
  /** True once the archive is gone. */
  private async drop(archive: string) {
    try {
      await this.source({ path: pack + '/discard', method: 'POST', body: { archive } })
    } catch (error) {
      if (status(error) !== 404) return false
    }
    this.keep(archive, false)
    return true
  }
  private async discard(archive: string) {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await this.drop(archive)) return
      await this.timing.sleep(1000 * (attempt + 1))
    }
  }
  /** Tries again after a dropped connection, never after a refusal. */
  private async again<T>(work: () => Promise<T>, signal?: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted()
      try {
        return await work()
      } catch (error) {
        const code = status(error)
        if (attempt >= 4 || (code >= 400 && code < 500 && code !== 408 && code !== 429)) throw error
        await this.timing.sleep(Math.min(8000, 500 * 2 ** attempt))
      }
    }
  }
  private async send(job: TransferJob, archive: string, target: TransferEnd, signal: AbortSignal) {
    let upload = ''
    let offset = 0
    let size = -1
    let gaps = 0
    for (;;) {
      const at = offset
      const part = await this.again(() => this.source({
        path: '/api/ops/backup/chunk', query: { archive, offset: String(at), length: String(chunk) }, timeout: 300000,
      }), signal)
      const data = string(part.data)
      const total = Number(part.size)
      if (!Number.isSafeInteger(total) || total <= 0 || (size >= 0 && total !== size)) throw Error(damaged)
      size = total
      const length = Buffer.byteLength(data, 'base64')
      if (!length || at + length > size) throw Error(damaged)
      try {
        const reply = await this.again(() => target({
          path: '/api/ops/transfer/chunk', method: 'POST', body: { data, offset: at, upload_id: upload }, timeout: 300000,
        }), signal)
        const id = string(reply.upload_id)
        if (!/^[0-9a-f]{24}$/.test(id) || (upload && id !== upload)) throw Error(damaged)
        upload = id
      } catch (error) {
        const held = status(error) === 409 && /offset_gap(?:\D+(\d+))?/.exec(error instanceof Error ? error.message : '')
        if (!held || ++gaps > 5) throw error
        // Carry on from what arrived, or start over when it does not say.
        const received = held[1] === undefined ? -1 : Number(held[1])
        const resume = !!upload && received >= 0 && received <= at
        offset = resume ? received : 0
        if (!resume) upload = ''
        continue
      }
      offset = at + length
      job.progress = offset / size
      if (offset === size) return { size, upload }
    }
  }
  private async begin(target: TransferEnd, body: Record<string, unknown>) {
    try {
      // The same key again answers with the run it already started.
      await this.again(() => target({ path: profiles, method: 'POST', body }))
    } catch (error) {
      const code = status(error)
      if (code >= 400 && code < 500) throw error
      // No answer. Follow the run by its id to learn whether it began.
    }
  }
  private async follow(target: TransferEnd, id: string, closeSignal: AbortSignal) {
    const now = () => this.timing.now?.() ?? Date.now()
    const began = now()
    const deadline = began + followDeadlineMs
    for (let misses = 0; ; ) {
      if (closeSignal.aborted) return undefined
      const elapsed = now() - began
      const delay = elapsed < 30_000 ? 1000 : elapsed < 5 * 60_000 ? 2000 : 5000
      try {
        await stopped(this.timing.sleep(delay), closeSignal)
      } catch {
        if (closeSignal.aborted) return undefined
        throw Error('The hosted agent stopped before it added every bot.')
      }
      if (closeSignal.aborted) return undefined
      if (now() >= deadline) {
        this.run = { target, id }
        if (this.job) this.job.undo = 'ready'
        throw Error('The hosted agent took too long to finish adding the bots. Check the hosted agent, or undo the copy.')
      }
      try {
        const reply = await target({ path: profiles + '/status', query: { action_id: id } })
        if (closeSignal.aborted) return undefined
        misses = 0
        if (reply.interrupted === true || reply.running !== true) return reply
      } catch (error) {
        if (closeSignal.aborted) return undefined
        if (status(error) === 404) throw Error('The hosted agent did not start adding the bots. Nothing was added.')
        if (++misses > 30) {
          this.run = { target, id }
          if (this.job) this.job.undo = 'ready'
          throw Error('The connection was lost while the bots were being added. Check the hosted agent, or undo the copy.')
        }
      }
    }
  }
}
