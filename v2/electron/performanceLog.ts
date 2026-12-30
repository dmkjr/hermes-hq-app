import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { GatewayHttpError } from './gatewayHttp'

/** The route in HQ's own add-on. It keeps short fields only, in a folder on the computer that runs Hermes. */
export const performanceRoute = '/api/plugins/hermes-hq-push/logs'
const maxOutbox = 16 * 1024 * 1024
// A gateway that isn't connected keeps a day or so of use, no more.
const maxWaiting = 1024 * 1024
const batchLines = 800
const batchBytes = 256 * 1024
const flushBytes = 16 * 1024
const every = 300_000
const refused = [400, 413, 422]

type Send = (body: Record<string, unknown>) => Promise<unknown>
type Gateway = {
  send?: Send
  /** False while the gateway is read-only: nothing is written to it, this log included. */
  ready?: () => boolean
  quietUntil: number
  buffer: string
  flying: boolean
  failures: number
  batchFailures: number
  notBefore: number
  lastKick: number
  lost: boolean
  /** Asked for while another send was under way. */
  again?: boolean
  flushScheduled: boolean
  io: Promise<void>
  gen: number
}

/** One event the add-on accepts: text in parts of 120 characters, at most 16 fields. */
export function performanceEvent(
  kind: string,
  at: number,
  fields: Record<string, string | number | boolean>,
) {
  const out: Record<string, string | number | boolean> = { t: Math.round(at), k: kind, s: 'n' }
  const full = () => Object.keys(out).length - 3 >= 16
  for (const [key, value] of Object.entries(fields)) {
    if (full()) break
    if (typeof value !== 'string') {
      out[key] = value
      continue
    }
    const chars = Array.from(value.replace(/\s*\n\s*/g, ' ⏎ '))
    for (let part = 0; (part === 0 || part * 120 < chars.length) && !full(); part++)
      out[part ? key + (part + 1) : key] = chars.slice(part * 120, part * 120 + 120).join('')
  }
  const line = JSON.stringify(Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1))))
  return Buffer.byteLength(line) <= 2000 ? line : undefined
}

async function fileSize(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).size
  } catch {
    return undefined
  }
}

/**
 * Timings and connection events for the owner's own Hermes, in the format of HQ for iPhone. Each gateway has its
 * own outbox, so nothing recorded while using one ever reaches another. Never message text, names or addresses.
 */
export class PerformanceLog {
  private gateways = new Map<string, Gateway>()
  private excluded = new Set<string>()
  private timer?: NodeJS.Timeout
  private device?: string
  private devicePending?: Promise<string>
  constructor(
    private dir: string,
    private app: string,
    public enabled: boolean,
    private now = Date.now,
  ) {}

  private file(kind: 'outbox' | 'sending', gateway: string) {
    return join(
      this.dir,
      kind +
        '-' +
        createHash('sha256')
          .update('gateway:' + gateway)
          .digest('hex')
          .slice(0, 16) +
        '.jsonl',
    )
  }
  private state(gateway: string) {
    let state = this.gateways.get(gateway)
    if (!state) {
      state = {
        buffer: '',
        quietUntil: 0,
        flying: false,
        failures: 0,
        batchFailures: 0,
        notBefore: 0,
        lastKick: this.now(),
        lost: false,
        flushScheduled: false,
        io: Promise.resolve(),
        gen: 0,
      }
      this.gateways.set(gateway, state)
    }
    return state
  }
  /** A random name for this Mac. Its real one stays here. */
  private async deviceNameAsync(): Promise<string> {
    if (this.device) return this.device
    if (this.devicePending) return this.devicePending
    this.devicePending = (async () => {
      const path = join(this.dir, 'performance-device')
      let id = ''
      try {
        id = (await readFile(path, 'utf8')).trim()
      } catch {
        /* The first send. */
      }
      if (!/^[0-9a-f]{8}$/.test(id)) {
        id = randomBytes(4).toString('hex')
        try {
          await mkdir(this.dir, { recursive: true, mode: 0o700 })
          await writeFile(path, id, { mode: 0o600 })
        } catch {
          /* A new name next launch. */
        }
      }
      return (this.device = 'HQN_' + ('Mac_' + process.arch).replace(/\W/g, '_').slice(0, 24) + '-' + id)
    })().finally(() => {
      this.devicePending = undefined
    })
    return this.devicePending
  }

  /** How this gateway takes its log, or undefined while it is offline. Its own lists have the new connection first. */
  connect(gateway: string, send?: Send, ready?: () => boolean) {
    const state = this.state(gateway)
    if (send && !state.send) state.quietUntil = this.now() + 15_000
    state.send = send
    state.ready = ready
  }
  /** OpenClaw has nowhere to keep this log, so nothing is recorded for it. */
  exclude(gateway: string) {
    this.excluded.add(gateway)
    this.forget(gateway)
  }
  record(gateway: string, kind: string, fields: Record<string, string | number | boolean>, at = this.now()) {
    if (!this.enabled || this.excluded.has(gateway)) return
    const line = performanceEvent(kind, at, fields)
    if (!line) return
    const state = this.state(gateway)
    state.buffer += line + '\n'
    if (state.buffer.length >= flushBytes) this.scheduleFlush(gateway, state)
    else
      this.timer ??= setTimeout(() => {
        this.timer = undefined
        for (const [gw, st] of this.gateways) {
          if (st.buffer) void this.flushAsync(gw, st)
        }
      }, 10_000).unref()
    if (this.now() - state.lastKick > every) void this.kick(gateway, 'periodic')
  }
  note(gateway: string, category: string, message: string) {
    this.record(
      gateway,
      'note.' +
        category
          .toLowerCase()
          .replace(/[^a-z0-9-]/g, '')
          .slice(0, 30),
      { m: message },
    )
  }
  /** Flags this moment and sends it now, so a slow spell can be found in the log. */
  mark(gateway: string) {
    const id = randomUUID().replaceAll('-', '').slice(0, 12)
    this.record(gateway, 'mark', { by: 'user', id })
    this.state(gateway).notBefore = 0
    void this.kick(gateway, 'mark')
  }

  private scheduleFlush(gateway: string, state: Gateway) {
    if (state.flushScheduled) return
    state.flushScheduled = true
    queueMicrotask(() => {
      state.flushScheduled = false
      void this.flushAsync(gateway, state)
    })
  }

  private flushAsync(gateway: string, state: Gateway): Promise<void> {
    const text = state.buffer
    state.buffer = ''
    if (!text) return state.io
    const gen = state.gen
    const path = this.file('outbox', gateway)
    const cap = state.send ? maxOutbox : maxWaiting
    state.io = state.io.then(async () => {
      if (!this.enabled || this.gateways.get(gateway) !== state || state.gen !== gen) return
      try {
        await mkdir(this.dir, { recursive: true, mode: 0o700 })
        const size = await fileSize(path)
        if (size !== undefined && size >= cap) state.lost = true
        else await appendFile(path, text, { mode: 0o600 })
      } catch {
        state.lost = true // A full disk must never interrupt a chat.
      }
    })
    return state.io
  }

  private flushSync(gateway: string) {
    const state = this.state(gateway)
    const text = state.buffer
    state.buffer = ''
    if (!text) return
    const path = this.file('outbox', gateway)
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      if (existsSync(path) && statSync(path).size >= (state.send ? maxOutbox : maxWaiting)) state.lost = true
      else appendFileSync(path, text, { mode: 0o600 })
    } catch {
      state.lost = true // A full disk must never interrupt a chat.
    }
  }
  /** Synchronous quit-path flush for buffered lines across all gateways. */
  flushAll() {
    clearTimeout(this.timer)
    this.timer = undefined
    for (const gateway of this.gateways.keys()) this.flushSync(gateway)
  }

  /** Sends what is waiting for one gateway, unless a send is under way or a failed one is being left alone. */
  async kick(gateway: string, reason: string) {
    const state = this.state(gateway)
    state.lastKick = this.now()
    const { send } = state
    if (state.flying && reason === 'mark') state.again = true
    if (!this.enabled || !send || state.flying || state.ready?.() === false || this.now() < state.notBefore)
      return
    if (this.now() < state.quietUntil && reason !== 'mark') return
    state.flying = true
    try {
      const gen = state.gen
      const outbox = this.file('outbox', gateway)
      const batch = this.file('sending', gateway)
      let lines: string[]
      try {
        await state.io
        if (!this.enabled || this.gateways.get(gateway) !== state || state.gen !== gen) return
        const batchExists = (await fileSize(batch)) !== undefined
        if (batchExists) {
          if (state.buffer) void this.flushAsync(gateway, state)
          lines = (await readFile(batch, 'utf8')).split('\n').filter(Boolean)
        } else {
          const buffered = state.buffer
          state.buffer = ''
          const outboxSize = await fileSize(outbox)
          if (outboxSize !== undefined) {
            if (buffered) {
              if (outboxSize >= maxOutbox) state.lost = true
              else await appendFile(outbox, buffered, { mode: 0o600 })
            }
            await rename(outbox, batch)
            lines = (await readFile(batch, 'utf8')).split('\n').filter(Boolean)
          } else if (buffered) {
            await mkdir(this.dir, { recursive: true, mode: 0o700 })
            await writeFile(batch, buffered, { mode: 0o600 })
            lines = buffered.split('\n').filter(Boolean)
          } else {
            return
          }
        }
      } catch {
        return
      }
      const lost = state.lost
      state.lost = false
      let start = 0
      let status = 0
      try {
        const device = await this.deviceNameAsync()
        while (start < lines.length) {
          let end = start
          let bytes = 0
          while (
            end < lines.length &&
            end - start < batchLines &&
            (end === start || bytes + Buffer.byteLength(lines[end]) <= batchBytes)
          )
            bytes += Buffer.byteLength(lines[end++])
          await send({
            device,
            lines: lines.slice(start, end),
            app: this.app,
            reason,
            lost: lost && start === 0,
          })
          start = end
        }
      } catch (error) {
        status = error instanceof GatewayHttpError ? error.status || -1 : -1
      }
      await this.finishAsync(gateway, state, gen, batch, status, start ? lines.slice(start) : undefined)
    } finally {
      state.flying = false
    }
    if (!state.again) return
    state.again = false
    if (this.gateways.get(gateway) === state) await this.kick(gateway, 'again')
  }
  private async finishAsync(
    gateway: string,
    state: Gateway,
    gen: number,
    batch: string,
    status: number,
    rest?: string[],
  ) {
    const drop = () => rm(batch, { force: true }).catch(() => {})
    // Turned off, or the gateway was removed, while it was on its way.
    if (!this.enabled || this.gateways.get(gateway) !== state || state.gen !== gen) return await drop()
    if (!status) {
      state.failures = state.batchFailures = state.notBefore = 0
      return await drop()
    }
    if (refused.includes(status)) {
      // Refused for good. Sending it again would hold every later line back.
      state.failures = state.batchFailures = 0
      state.lost = true
      return await drop()
    }
    if (rest)
      try {
        await writeFile(batch, rest.map((line) => line + '\n').join(''), { mode: 0o600 })
      } catch {
        /* It goes again whole. */
      }
    state.failures++
    state.batchFailures = rest ? 1 : state.batchFailures + 1
    // A gateway without the route is asked again after six hours.
    state.notBefore =
      this.now() + (status === 404 ? 6 * 3600_000 : Math.min(1_800_000, 30_000 * 2 ** (state.failures - 1)))
    if (state.batchFailures < 8) return
    state.batchFailures = 0
    state.lost = true
    await drop()
  }

  /** Off deletes everything that was waiting. */
  setEnabled(on: boolean) {
    this.enabled = on
    if (on) return
    clearTimeout(this.timer)
    this.timer = undefined
    for (const state of this.gateways.values()) {
      state.gen++
      state.buffer = ''
      state.lost = false
    }
    try {
      for (const name of readdirSync(this.dir))
        if (/^(?:outbox|sending)-[0-9a-f]{16}\.jsonl$/.test(name))
          rmSync(join(this.dir, name), { force: true })
    } catch {
      /* Nothing was written yet. */
    }
  }
  /** A removed gateway's log is never sent anywhere else. */
  forget(gateway: string) {
    const state = this.gateways.get(gateway)
    if (state) state.gen++
    this.gateways.delete(gateway)
    for (const kind of ['outbox', 'sending'] as const) rmSync(this.file(kind, gateway), { force: true })
  }
}
