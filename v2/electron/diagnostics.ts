import { onThisComputer } from '../src/shared/computer'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { appendFile, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { record, string } from '../src/shared/identity'
import { redactDiagnostic, redactLogLine } from '../src/shared/diagnosticRedactor'
import { tagIds } from '../src/shared/logTags'
import { fillWords } from '../src/shared/hermesUpdate'
import type {
  DiagnosticReport,
  DiagnosticRow,
  DiagnosticsView,
  DiagnosticSection,
  ErrorGroup,
} from '../src/shared/diagnostics'

type Crash = { kind: string; at: number; version: string; reason: string; code?: number }
type Entry = { message: string; at: number }
type Connection = {
  state: string
  opened: number
  since?: number
  reconnects: { at: number; seconds: string }[]
}
const rollAt = 4 * 1024 * 1024

/** Newest first, one line each, repeats folded into one row. */
export function groupErrors(entries: Entry[], limit = 20): ErrorGroup[] {
  const groups = new Map<string, ErrorGroup>()
  for (const { message, at } of entries.slice(-100).reverse()) {
    const line = redactDiagnostic(message).split(/\s+/).filter(Boolean).join(' ').slice(0, 300)
    if (!line) continue
    const group = groups.get(line)
    if (group) group.count++
    else groups.set(line, { message: line, count: 1, at })
  }
  return [...groups.values()].slice(0, limit)
}
const iso = (at: number) => new Date(at).toISOString()

/** Safe diagnostic text for an unhandled rejection without serializing arbitrary object fields. */
export function rejectionText(reason: unknown): string {
  if (reason instanceof Error) return reason.stack || reason.message || reason.name || 'Error'
  if (typeof reason === 'string') return reason
  try {
    return String(reason)
  } catch {
    return typeof reason
  }
}

/**
 * What HQ did and what went wrong, on this Mac only: a small rolling log, the errors of this launch and
 * the one before, and each crash. Never message text, addresses or credentials.
 */
export class AppDiagnostics {
  private errors: Entry[] = []
  private earlier: Entry[] = []
  private crashes: Crash[] = []
  private running = false
  private recent: number[] = []
  private hangs: number[] = []
  private marks: [string, number][] = []
  private connections = new Map<string, Connection>()
  private failedWrite = false
  readonly log: string
  /** Every request, reply step and send, so a problem can be followed afterwards. Never what was said. */
  detailed = true
  /** The same lines for the owner's own gateway. An error's own words can quote a chat, so only its place goes. */
  onLine?: (category: string, message: string, gateway?: string) => void
  private held = ''
  private timer?: NodeJS.Timeout
  private flushScheduled = false
  private logQueue: Promise<void> = Promise.resolve()
  private pendingErrors?: Entry[]
  private errorsScheduled = false
  private errorsGen = 0
  private errorsQueue: Promise<void> = Promise.resolve()
  private cachedHosts?: { at: number; fn: () => string[]; list: string[]; ttl: number }
  constructor(
    readonly dir: string,
    private version: string,
    private began = Date.now(),
    private now = Date.now,
  ) {
    this.log = join(dir, 'app.log')
  }
  /** Only the one running copy of HQ reads and marks its run. A second launch hands over and quits. */
  start() {
    const { dir, version } = this
    this.running = true
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
    } catch {
      // Without a folder the page still shows this launch.
    }
    this.earlier = this.load<Entry>('errors.json')
      .filter((row) => typeof row.message === 'string' && Number.isFinite(row.at))
      .slice(-100)
    this.crashes = this.load<Crash>('crashes.json')
      .filter((row) => typeof row.kind === 'string' && Number.isFinite(row.at))
      .slice(-20)
    this.errorsGen++
    this.storeSync('errors.json', [])
    // The mark is removed on a normal quit. One still there means the last run ended some other way.
    const mark = join(dir, 'running')
    try {
      if (existsSync(mark)) {
        // The log's last line is the closest thing to when it stopped.
        const last = [mark, this.log].filter((path) => existsSync(path)).map((path) => statSync(path).mtimeMs)
        this.crash(
          'HQ quit unexpectedly',
          'The last run did not close normally.',
          undefined,
          Math.max(...last),
          readFileSync(mark, 'utf8').trim().slice(0, 40),
        )
      }
      writeFileSync(mark, version, { mode: 0o600 })
    } catch {
      /* Counts only what it can see. */
    }
    this.note('launch', 'HQ Bot ' + version)
  }
  private load<T>(name: string): T[] {
    try {
      const rows: unknown = JSON.parse(readFileSync(join(this.dir, name), 'utf8'))
      return Array.isArray(rows) ? rows.map((row) => record(row) as T) : []
    } catch {
      return []
    }
  }
  private storeSync(name: string, rows: unknown[]) {
    try {
      writeFileSync(join(this.dir, name), JSON.stringify(rows), { mode: 0o600 })
    } catch {
      /* This launch only. */
    }
  }
  private scheduleStoreErrors() {
    this.pendingErrors = this.errors.slice()
    this.errorsGen++
    if (this.errorsScheduled) return
    this.errorsScheduled = true
    queueMicrotask(() => {
      this.errorsScheduled = false
      const snapshot = this.pendingErrors
      this.pendingErrors = undefined
      if (!snapshot) return
      const gen = this.errorsGen
      const payload = JSON.stringify(snapshot)
      const target = join(this.dir, 'errors.json')
      const temp = `${target}.${gen}.tmp`
      this.errorsQueue = this.errorsQueue.then(async () => {
        if (gen !== this.errorsGen) return
        try {
          await writeFile(temp, payload, { mode: 0o600 })
          if (gen !== this.errorsGen) {
            await rm(temp, { force: true }).catch(() => {})
            return
          }
          await rename(temp, target)
        } catch {
          await rm(temp, { force: true }).catch(() => {})
          /* This launch only. */
        }
      })
    })
  }
  private flushPendingErrorsSync() {
    this.errorsScheduled = false
    this.errorsGen++
    const snapshot = this.pendingErrors
    this.pendingErrors = undefined
    if (snapshot) this.storeSync('errors.json', snapshot)
  }
  /** Addresses of saved gateways, masked wherever an error names one. */
  hosts: () => string[] = () => []
  private sanitizedHosts(): string[] {
    const now = this.now()
    const cached = this.cachedHosts
    if (cached && cached.fn === this.hosts && now - cached.at < cached.ttl) return cached.list
    try {
      const list = this.hosts().filter((host) => host.length > 3 && host !== 'localhost' && host !== '127.0.0.1')
      this.cachedHosts = { at: now, fn: this.hosts, list, ttl: 5000 }
      return list
    } catch {
      /* The saved gateways are locked. */
      this.cachedHosts = { at: now, fn: this.hosts, list: [], ttl: 1000 }
      return []
    }
  }
  private wash(text: string) {
    const hosts = this.sanitizedHosts()
    let line = redactLogLine(text)
      // A quoted phrase in an error is what someone wrote, not the error's own words.
      .replace(/(["“‘])(?:[^"“”‘’\n]*\s){2}[^"“”‘’\n]*(["”’])/g, '$1[redacted]$2')
    for (const host of hosts) line = line.replaceAll(host, '[address]')
    return line
  }
  closed() {
    if (!this.running) return
    this.note('launch', 'quit')
    this.flushSync()
    this.flushPendingErrorsSync()
    rmSync(join(this.dir, 'running'), { force: true })
  }
  private emitNote(category: string, washedMessage: string, gateway?: string, shared?: string, flushNow = false) {
    if (!this.running) return
    this.line(category, washedMessage)
    if (flushNow) this.flushSync()
    else this.scheduleFlush()
    if (this.onLine) {
      const out = shared === undefined ? washedMessage : this.wash(shared)
      this.onLine(category, tagIds(out), gateway)
    }
  }
  note(category: string, message: string, gateway?: string, shared = message) {
    if (!this.running) return
    const washed = this.wash(message)
    this.emitNote(category, washed, gateway, shared === message ? undefined : shared)
  }
  /** A detailed line. It isn't even built while Detailed Logging is off. */
  trace(category: string, message: () => string, gateway?: string) {
    if (!this.detailed || !this.running) return
    const text = tagIds(this.wash(message()))
    this.line(category, text)
    if (this.held.length >= 16 * 1024) this.scheduleFlush()
    else this.timer ??= setTimeout(() => this.scheduleFlush(), 5000).unref()
    this.onLine?.(category, text, gateway)
  }
  private line(category: string, text: string) {
    this.held +=
      iso(this.now()) + ' [' + category + '] ' + text.replace(/\s*\n\s*/g, ' ⏎ ').slice(0, 4000) + '\n'
  }
  private scheduleFlush() {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.flushScheduled || !this.held || this.failedWrite) return
    this.flushScheduled = true
    queueMicrotask(() => this.drainAsync())
  }
  private drainAsync() {
    this.flushScheduled = false
    clearTimeout(this.timer)
    this.timer = undefined
    const lines = this.held
    this.held = ''
    if (!lines || this.failedWrite) return
    this.logQueue = this.logQueue.then(async () => {
      if (this.failedWrite) return
      try {
        try {
          const st = await stat(this.log)
          if (st.size > rollAt) await rename(this.log, join(this.dir, 'app.1.log'))
        } catch {
          /* Log file does not exist yet. */
        }
        await appendFile(this.log, lines, { mode: 0o600 })
      } catch {
        // A full disk must never interrupt a chat.
        this.failedWrite = true
      }
    })
  }
  private flushSync() {
    this.flushScheduled = false
    clearTimeout(this.timer)
    this.timer = undefined
    const lines = this.held
    this.held = ''
    if (!lines || this.failedWrite) return
    try {
      if (existsSync(this.log) && statSync(this.log).size > rollAt)
        renameSync(this.log, join(this.dir, 'app.1.log'))
      appendFileSync(this.log, lines, { mode: 0o600 })
    } catch {
      // A full disk must never interrupt a chat.
      this.failedWrite = true
    }
  }
  error(where: string, message: unknown, gateway?: string) {
    const text = string(message instanceof Error ? message.message : message)
      .slice(0, 4000)
      .trim()
    // Someone closing a sheet is not a problem to report.
    if (!text || /\bcancell?ed\b|\babort/i.test(text)) return
    // One broken screen can fail many times a second.
    const now = this.now()
    this.recent = this.recent.filter((at) => now - at < 60_000)
    if (this.recent.length >= 60) return
    this.recent.push(now)
    const washed = this.wash(where + ': ' + text)
    const entry = { message: washed, at: this.now() }
    this.errors.push(entry)
    if (this.errors.length > 100) this.errors.shift()
    this.scheduleStoreErrors()
    this.emitNote('error', washed, gateway, where.replace(/[^\w.-]/g, '') + ' failed')
  }
  crash(kind: string, reason: string, code?: number, at = this.now(), version = this.version) {
    const washedReason = this.wash(reason).slice(0, 4000)
    this.crashes = [...this.crashes, { kind, reason: washedReason, code, at, version }].slice(-20)
    this.storeSync('crashes.json', this.crashes)
    const exit = code === undefined ? '' : ' · exit ' + code
    this.emitNote('crash', this.wash(kind + ' · ' + reason + exit), undefined, kind + ' · ' + version + exit, true)
  }
  hang() {
    this.hangs.push(this.now())
    this.note('error', 'HQ stopped responding')
  }
  mark(name: string) {
    if (this.marks.some(([known]) => known === name)) return
    this.marks.push([name, this.now() - this.began])
    this.note('launch', name + ' after ' + (this.now() - this.began) + ' ms')
  }
  connection(gateway: string, state: string) {
    const now = this.now()
    const row = this.connections.get(gateway) ?? { state: '', opened: 0, reconnects: [] }
    this.connections.set(gateway, row)
    if (row.state === state) return
    const lost = row.state === 'online'
    if (state === 'online') {
      if (row.opened)
        row.reconnects.unshift({ at: now, seconds: ((now - (row.since ?? now)) / 1000).toFixed(1) })
      row.opened++
      row.since = undefined
      this.mark('Connected')
    } else if (lost) row.since = now
    row.reconnects.length = Math.min(row.reconnects.length, 12)
    row.state = state
    this.note(
      'net',
      'gateway ' + createHash('sha256').update(gateway).digest('hex').slice(0, 6) + ' ' + state,
      gateway,
    )
  }

  view(q: {
    system: string
    platform: string
    network: boolean
    memory?: number
    gateway: string
    address?: string
    reports?: DiagnosticReport[]
  }): Omit<DiagnosticsView, 'logging'> {
    this.flushSync()
    this.flushPendingErrorsSync()
    const link = this.connections.get(q.gateway)
    const mine = this.crashes.filter((row) => row.version === this.version)
    const last = this.crashes.at(-1)
    const time = (at: number) =>
      new Date(at).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    const counted = (count: number, at?: number) =>
      at === undefined
        ? { value: String(count) }
        : { value: '%1$@ · last %2$@', args: [String(count), time(at)] }
    const states: Record<string, string> = {
      online: 'Connected',
      offline: 'Offline',
      connecting: 'Connecting…',
      reconnecting: 'Connecting…',
    }
    const sections: DiagnosticSection[] = [
      {
        title: 'App',
        rows: [
          { label: 'Version', value: this.version },
          { label: q.platform === 'darwin' ? 'macOS' : 'System', value: q.system },
          { label: 'Network', value: q.network ? 'Online' : 'Offline' },
          ...(q.memory
            ? [{ label: 'Memory in use', value: Math.round(q.memory / 1024) + ' MB', raw: 'workingSetSize' }]
            : []),
        ],
      },
      {
        title: 'Gateway',
        rows: [
          { label: 'Address', value: q.address ?? onThisComputer('On this Mac', q.platform) },
          { label: 'Connection', value: states[link?.state ?? ''] ?? 'Not connected yet' },
          { label: 'Opened since launch', value: String(link?.opened ?? 0), raw: 'opened' },
          {
            label: 'Reconnects since launch',
            value: String(Math.max(0, (link?.opened ?? 0) - 1)),
            raw: 'reconnects',
          },
        ],
        list: {
          title: 'Recent reconnects',
          empty: 'None since launch',
          rows: (link?.reconnects ?? []).map(({ at, seconds }) => ({
            label: time(at),
            value: 'Connected in %@ s',
            args: [seconds],
            raw: iso(at),
          })),
        },
      },
      {
        title: 'Startup',
        rows: this.marks.length
          ? this.marks.map(([label, ms]) => ({ label, value: ms + ' ms' }))
          : [{ label: 'Startup', value: 'Not recorded' }],
      },
      {
        title: 'Stability, this version',
        rows: [
          { label: 'Crashes', ...counted(mine.length, mine.at(-1)?.at), raw: 'crashes' },
          ...(this.hangs.length
            ? [
                {
                  label: 'HQ stopped responding',
                  ...counted(this.hangs.length, this.hangs.at(-1)),
                  raw: 'hangs',
                },
              ]
            : []),
        ],
      },
    ]
    const own = this.crashes
      .slice(-3)
      .reverse()
      .map((row) => ({
        kind: row.kind,
        at: row.at,
        text: ['Version ' + row.version, row.reason, row.code === undefined ? '' : 'Exit code ' + row.code]
          .filter(Boolean)
          .join('\n'),
      }))
    const reports = [...own, ...(q.reports ?? [])].sort((a, b) => b.at - a.at).slice(0, 6)
    const view = {
      sections,
      errors: groupErrors(this.errors),
      earlier: groupErrors(this.earlier),
      reports,
      crashes: this.crashes.length,
      lastCrash: last?.at,
    }
    return { ...view, text: this.text(view) }
  }
  /** Detailed logging stays on this Mac and starts on. Sending timings to Hermes is off until someone turns it on. */
  settings() {
    const saved = record(this.load<Record<string, unknown>>('settings.json')[0])
    this.detailed = saved.detailed !== false
    return { detailed: this.detailed, performance: saved.performance === true }
  }
  saveSettings(next: { detailed: boolean; performance: boolean }) {
    this.detailed = next.detailed
    this.storeSync('settings.json', [next])
  }
  private text({ sections, errors, earlier, reports }: Omit<DiagnosticsView, 'text' | 'logging'>) {
    const lines = ['HQ diagnostics', iso(this.now()), '']
    const words = ({ value, args }: DiagnosticRow) => fillWords(value, ...(args ?? []))
    const row = (item: DiagnosticRow) =>
      '  ' +
      item.label +
      (item.raw ? ' [' + item.raw + ']' : '') +
      ': ' +
      (item.args ? words(item) : item.value)
    for (const section of sections) {
      lines.push(
        section.title,
        ...section.rows.map((item) =>
          section.title === 'Gateway' &&
          item.label === 'Address' &&
          !/^On this (Mac|computer)$/.test(item.value)
            ? row({
                ...item,
                value: '#' + createHash('sha256').update(item.value.toLowerCase()).digest('hex').slice(0, 6),
              })
            : row(item),
        ),
      )
      if (section.list)
        lines.push(
          '  ' + section.list.title + ':',
          ...(section.list.rows.length
            ? section.list.rows.map((item) => '    ' + (item.raw ?? item.label) + ': ' + words(item))
            : ['    ' + section.list.empty]),
        )
      lines.push('')
    }
    const group = ({ message, count, at }: ErrorGroup) =>
      '  ' +
      message +
      ' (' +
      [count > 1 && '×' + count, at && 'last ' + iso(at)].filter(Boolean).join(' · ') +
      ')'
    const total = (groups: ErrorGroup[]) => groups.reduce((sum, item) => sum + item.count, 0)
    lines.push(
      'Recent errors (' + total(errors) + ')',
      ...(errors.length ? errors.map(group) : ['  None since launch']),
    )
    if (earlier.length)
      lines.push('', 'Before the last launch (' + total(earlier) + ')', ...earlier.map(group))
    for (const report of reports)
      lines.push(
        '',
        'Report: ' + report.kind + ', ' + iso(report.at),
        ...report.text.split('\n').map((line) => '  ' + line),
      )
    // Line by line, so a stray quote in one error can't swallow the lines after it.
    return lines.map((line) => this.wash(line)).join('\n')
  }
  /** The files Share Logs sends, already redacted. */
  files(): string[] {
    this.flushSync()
    this.flushPendingErrorsSync()
    return ['app.log', 'app.1.log', 'crashes.json']
      .map((name) => join(this.dir, name))
      .filter((path) => existsSync(path))
  }
}

const MAX_IPS_BYTES = 8 * 1024 * 1024
const MAX_REPORT_CACHE = 32
const reportCache = new Map<string, { stamp: string; report: DiagnosticReport | null }>()

function putReportCache(path: string, stamp: string, report: DiagnosticReport | null) {
  reportCache.delete(path)
  reportCache.set(path, { stamp, report })
  if (reportCache.size > MAX_REPORT_CACHE) {
    const oldest = reportCache.keys().next().value
    if (oldest !== undefined) reportCache.delete(oldest)
  }
}

function parseSystemReport(raw: string, at: number): DiagnosticReport | null {
  try {
    const cut = raw.indexOf('\n')
    if (cut < 0) return null
    const head = record(JSON.parse(raw.slice(0, cut)))
    const body = record(JSON.parse(raw.slice(cut + 1)))
    const exception = record(body.exception)
    const images = Array.isArray(body.usedImages)
      ? body.usedImages.map((image) => string(record(image).name))
      : []
    const threads = Array.isArray(body.threads) ? body.threads.map(record) : []
    const crashed = threads.find((thread) => thread.triggered === true)
    const frames = Array.isArray(crashed?.frames) ? crashed.frames.slice(0, 30).map(record) : []
    const text = [
      'Version ' + string(head.app_version),
      [string(exception.type), string(exception.signal), string(record(body.termination).indicator)]
        .filter(Boolean)
        .join(' · '),
      ...frames.map(
        (frame, i) =>
          i +
          ' ' +
          (images[Number(frame.imageIndex)] || '?') +
          ' ' +
          (string(frame.symbol) || '+' + frame.imageOffset),
      ),
    ]
      .map(redactLogLine)
      .join('\n')
    return { kind: 'macOS crash report', at, text }
  } catch {
    return null
  }
}

/** Crash reports macOS wrote for this app: which code stopped and why. Only the facts and the stack are kept. */
export function systemReports(dir: string, app: string, limit = 3): DiagnosticReport[] {
  let names: string[]
  try {
    names = readdirSync(dir).filter((name) => name.startsWith(app) && name.endsWith('.ips'))
  } catch {
    return []
  }
  const rows = names
    .flatMap((name) => {
      const path = join(dir, name)
      try {
        const st = statSync(path)
        return [{ path, at: st.mtimeMs, size: st.size }]
      } catch {
        return []
      }
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, limit)
  return rows.flatMap(({ path, at, size }) => {
    if (size > MAX_IPS_BYTES) return []
    const stamp = `${at}:${size}`
    const cached = reportCache.get(path)
    if (cached && cached.stamp === stamp) {
      reportCache.delete(path)
      reportCache.set(path, cached)
      return cached.report ? [cached.report] : []
    }
    try {
      const report = parseSystemReport(readFileSync(path, 'utf8'), at)
      putReportCache(path, stamp, report)
      return report ? [report] : []
    } catch {
      return []
    }
  })
}

/** Non-blocking async variant of systemReports with bounded reads and event-loop yields between reports. */
export async function systemReportsAsync(dir: string, app: string, limit = 3): Promise<DiagnosticReport[]> {
  let names: string[]
  try {
    names = (await readdir(dir)).filter((name) => name.startsWith(app) && name.endsWith('.ips'))
  } catch {
    return []
  }
  const entries = (
    await Promise.all(
      names.map(async (name) => {
        const path = join(dir, name)
        try {
          const st = await stat(path)
          return { path, at: st.mtimeMs, size: st.size }
        } catch {
          return undefined
        }
      }),
    )
  )
    .filter((row): row is { path: string; at: number; size: number } => !!row)
    .sort((a, b) => b.at - a.at)
    .slice(0, limit)

  const out: DiagnosticReport[] = []
  for (const { path, at, size } of entries) {
    if (size > MAX_IPS_BYTES) continue
    const stamp = `${at}:${size}`
    const cached = reportCache.get(path)
    if (cached && cached.stamp === stamp) {
      reportCache.delete(path)
      reportCache.set(path, cached)
      if (cached.report) out.push(cached.report)
      continue
    }
    try {
      const raw = await readFile(path, 'utf8')
      if (Buffer.byteLength(raw) > MAX_IPS_BYTES) continue
      const report = parseSystemReport(raw, at)
      putReportCache(path, stamp, report)
      if (report) out.push(report)
    } catch {
      /* Ignore unreadable or removed report. */
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  return out
}
