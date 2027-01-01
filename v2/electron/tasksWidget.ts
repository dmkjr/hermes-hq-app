import { randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { record, string } from '../src/shared/identity'
import {
  tickable,
  widgetChoices,
  widgetViews,
  type WidgetView,
  type WidgetWords,
} from '../src/shared/tasksWidget'
import { readOnlyMessage } from '../src/shared/readOnly'
import type { HQTask, TaskList } from '../src/shared/tasks'
import { widgetKey } from '../src/shared/tileWidgets'
import { GatewayHttpError } from './gatewayHttp'
import { TasksDisabled } from './remoteTasks'

type State = 'live' | 'off' | 'needsAddOn' | 'noList' | 'signedOut'
type Listed = {
  name: string
  state: State
  views: { id: string; name: string }[]
  fixed?: boolean
  words?: WidgetWords
}
/** One gateway's Tasks, through its window or, when that is closed, its saved sign-in. */
export type TasksSource = {
  current: () => boolean
  writable: () => boolean
  read: () => Promise<TaskList>
  finish: (task: HQTask, timezone: string) => Promise<HQTask>
  /** The saved change reaches HQ's own windows. */
  changed?: () => void
  problem?: (detail: string) => void
  /** Closes what was opened only for this. */
  close?: () => void
}
export type TasksWidgetHost = {
  folder: string
  reload: () => Promise<unknown>
  /** Whether macOS says a Tasks widget is placed, or nothing when it can't say. */
  placed?: () => Promise<boolean | undefined>
  /** A gateway whose window is closed. `ticked` when a task waits for it, and not only a fresh list. */
  closed?: (account: string, ticked: boolean) => TasksSource | undefined
  /** Whether HQ still has this gateway, with the same sign-in. */
  known?: (account: string) => boolean
  now?: () => number
  /** How long a ticked row stays, as on the iPhone. */
  hold?: number
}
/** A circle ticked on the desktop. The widget leaves the note, and only HQ takes it away. */
type Tick = {
  file: string
  account: string
  task: string
  rev: number
  at: number
  due?: string
  sent?: number
}

const tickName = /^([0-9a-f]{16})\.([A-Za-z0-9_.-]{1,128})\.(\d{1,15})\.json$/
const halfWritten = /\.json\.[0-9a-f]{8}-[0-9a-f-]{27}$/
const wantDays = 3 * 86_400_000,
  often = 5 * 60_000,
  fresh = 2 * 60_000
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
const text = (value: unknown, max = 160) =>
  string(value)
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .trim()
    .slice(0, max)
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** What a window says about its words. Nothing in it is trusted. */
export function widgetWords(input: unknown): WidgetWords {
  const raw = record(input)
  const words: WidgetWords = {
    language: raw.language === 'zh-Hans' || raw.language === 'zh-Hant' ? raw.language : 'en',
    dates: '',
    timezone: zone,
    bots: (Array.isArray(raw.bots) ? raw.bots : [])
      .slice(0, 500)
      .map(record)
      .flatMap((bot) => (text(bot.id) && text(bot.name) ? [{ id: text(bot.id), name: text(bot.name) }] : [])),
  }
  try {
    words.dates = Intl.getCanonicalLocales(text(raw.dates, 60))[0] ?? ''
  } catch {
    /* The system's own. */
  }
  try {
    words.timezone = new Intl.DateTimeFormat('en', {
      timeZone: text(raw.timezone, 100) || undefined,
    }).resolvedOptions().timeZone
  } catch {
    /* This Mac's own. */
  }
  return words
}

function stateOf(error: unknown): State | undefined {
  if (error instanceof TasksDisabled) return 'off'
  if (error instanceof GatewayHttpError)
    return error.status === 404
      ? 'needsAddOn'
      : error.status === 401 || error.status === 403
        ? 'signedOut'
        : undefined
  return error instanceof Error && /Hermes HQ push add-on/.test(error.message) ? 'needsAddOn' : undefined
}
/** Not an answer from the gateway: the tick waits. */
function lost(error: unknown) {
  if (error instanceof GatewayHttpError)
    return (
      error.status === 0 ||
      error.status === 408 ||
      error.status === 429 ||
      (error.status >= 502 && error.status <= 504)
    )
  if (error instanceof TasksDisabled) return false
  return (
    !(error instanceof Error) ||
    error.constructor !== Error ||
    /reconnect|connection changed|timed out/i.test(error.message)
  )
}

/**
 * Keeps what the desktop's Tasks widgets show, and finishes the tasks ticked on them. The widget has no network. It
 * leaves a note for each tick, which stays until the gateway has answered, so a tick made while HQ is closed or
 * offline is saved once when it can be.
 */
export class TasksWidget {
  private tail: Promise<unknown> = Promise.resolve()
  private accounts?: Map<string, Listed>
  private sources = new Map<string, TasksSource>()
  private work = new Map<string, Promise<unknown>>()
  private dirtyRefresh = new Map<
    string,
    { name: string; words: WidgetWords; source: TasksSource; scheduled: Promise<void> }
  >()
  private watching: FSWatcher[] = []
  private watchTimers = new Set<ReturnType<typeof setTimeout>>()
  private retry?: ReturnType<typeof setTimeout>
  private round?: ReturnType<typeof setInterval>
  private stopped = false
  constructor(private host: TasksWidgetHost) {}

  private now() {
    return this.host.now?.() ?? Date.now()
  }
  private path(...parts: string[]) {
    return join(this.host.folder, ...parts)
  }
  /** One change to the folder at a time. The network is never waited for in here. */
  private serial<T>(work: () => Promise<T>) {
    const next = this.tail.then(work, work)
    this.tail = next.catch(() => {})
    return next
  }
  /** One read or save for each gateway at a time, so no tick is ever sent twice. */
  private each<T>(account: string, work: () => Promise<T>) {
    const next = (this.work.get(account) ?? Promise.resolve()).then(work, work)
    const tracked = next
      .catch(() => {})
      .finally(() => {
        if (this.work.get(account) === tracked) this.work.delete(account)
      })
    this.work.set(account, tracked)
    return next
  }
  private async save(name: string, data: string) {
    const path = this.path(name),
      next = path + '.' + randomUUID()
    await writeFile(next, data, { mode: 0o600 })
    await rename(next, path)
  }
  private async open() {
    if (this.accounts) return this.accounts
    for (const name of ['', 'tasks', 'ticks']) {
      await mkdir(this.path(name), { recursive: true, mode: 0o700 })
      await chmod(this.path(name), 0o700)
    }
    // Left by a quit in the middle of a write.
    for (const name of ['', 'tasks', 'ticks'])
      for (const file of await readdir(this.path(name)))
        if (halfWritten.test(file)) await rm(this.path(name, file), { force: true })
    const accounts = new Map<string, Listed>()
    try {
      const saved = record(JSON.parse(await readFile(this.path('task-accounts.json'), 'utf8')))
      for (const [account, value] of Object.entries(saved)) {
        const row = record(value)
        if (/^[0-9a-f]{16}$/.test(account) && Array.isArray(row.views))
          accounts.set(account, row as unknown as Listed)
      }
    } catch {
      /* The first list, or a damaged one, is written again. */
    }
    return (this.accounts = accounts)
  }
  /** Follows the notes the widget leaves: a tick, or a widget just placed. */
  async start() {
    await this.serial(() => this.open())
    if (this.stopped) return
    const follow = (name: string, act: () => void) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        this.watching.push(
          watch(this.path(name), (_event, file) => {
            if (this.stopped) return
            if (name === 'tasks' && file && file !== 'wanted.json') return
            if (timer) {
              clearTimeout(timer)
              this.watchTimers.delete(timer)
            }
            const next = setTimeout(() => {
              this.watchTimers.delete(next)
              if (!this.stopped) act()
            }, 60)
            next.unref?.()
            timer = next
            this.watchTimers.add(next)
          }),
        )
      } catch {
        /* The next round reads them. */
      }
    }
    follow('ticks', () => void this.drain())
    follow('tasks', () => void this.look())
    // Another device's changes, and gateways whose window is closed.
    this.round = setInterval(() => void this.look(), often)
    this.round.unref?.()
    void this.drain()
    // macOS can coalesce the first write while the file watcher is starting.
    // Recheck pending ticks once without waiting for the next five-minute refresh.
    const initial = setTimeout(() => {
      this.watchTimers.delete(initial)
      void this.drain()
    }, 1000)
    initial.unref?.()
    this.watchTimers.add(initial)
    // Removal while HQ was closed leaves no file event for this watcher.
    await this.clearIfRemoved()
  }
  stop() {
    this.stopped = true
    clearTimeout(this.retry)
    this.retry = undefined
    clearInterval(this.round)
    this.round = undefined
    for (const timer of this.watchTimers) clearTimeout(timer)
    this.watchTimers.clear()
    for (const row of this.watching.splice(0)) row.close()
  }
  /** Finishes what is ticked. A pass that already did leaves nothing here to do. */
  private async drain() {
    if (this.stopped) return
    const ticks = await this.ticks().catch(() => [])
    for (const account of new Set(ticks.map((tick) => tick.account)))
      void this.each(account, async () => {
        if ((await this.ticks(account)).length) await this.pass(account)
      }).catch(() => {})
  }
  private async clearIfRemoved() {
    if (await this.wanted().catch(() => true)) return false
    await this.serial(() => this.publish(false, undefined, undefined, true)).catch(() => {})
    return true
  }
  /** Reads every gateway again while a Tasks widget is on the desktop. */
  private async look() {
    if (this.stopped || (await this.clearIfRemoved())) return
    for (const account of (await this.serial(() => this.open())).keys())
      void this.each(account, () => this.pass(account)).catch(() => {})
  }
  private async ticks(account?: string): Promise<Tick[]> {
    const found: Tick[] = []
    for (const file of (await readdir(this.path('ticks'))).slice(0, 500)) {
      const parts = tickName.exec(file)
      if (!parts || !tickable(parts[2])) continue
      if (account && parts[1] !== account) continue
      const row = record(
        await readFile(this.path('ticks', file), 'utf8')
          .then(JSON.parse)
          .catch(() => undefined),
      )
      found.push({
        file,
        account: parts[1],
        task: parts[2],
        rev: Number(parts[3]),
        at: Number(row.at) * 1000 || 0,
        ...(typeof row.due === 'string' && row.due.length <= 40 && { due: row.due }),
        ...(Number.isSafeInteger(row.sent) && { sent: row.sent as number }),
      })
    }
    return found.sort((a, b) => a.at - b.at)
  }
  /** No task's words are written before a Tasks widget is on the desktop, and they go again once none is. */
  private async wanted() {
    const row = record(
      await readFile(this.path('tasks', 'wanted.json'), 'utf8')
        .then(JSON.parse)
        .catch(() => undefined),
    )
    if (!(Number(row.at) > 0)) return false
    // Just placed. macOS may not list it yet.
    if (Math.abs(this.now() - Number(row.at) * 1000) < fresh) return true
    const placed = await this.host.placed?.().catch(() => undefined)
    return placed ?? Number(row.at) * 1000 > this.now() - wantDays
  }

  /** A window's words and its way to the gateway. Reads the list and writes what the widgets show. */
  refresh(account: string, name: string, words: WidgetWords, source: TasksSource) {
    const key = widgetKey(account)
    this.sources.set(key, source)
    const pending = this.dirtyRefresh.get(key)
    if (pending) {
      pending.name = name
      pending.words = words
      pending.source = source
      return pending.scheduled
    }
    const entry = { name, words, source, scheduled: Promise.resolve() }
    if (this.work.has(key)) {
      this.dirtyRefresh.set(key, entry)
      entry.scheduled = this.each(key, async () => {
        this.dirtyRefresh.delete(key)
        if (!entry.source.current()) return
        await this.serial(async () => {
          const accounts = await this.open()
          const old = accounts.get(key)
          accounts.set(key, {
            name: text(entry.name),
            state: old?.state ?? 'noList',
            views: old?.views ?? [],
            words: entry.words,
          })
        })
        await this.pass(key)
      })
      return entry.scheduled
    }
    return this.each(key, async () => {
      if (!source.current()) return
      await this.serial(async () => {
        const accounts = await this.open()
        const old = accounts.get(key)
        accounts.set(key, { name: text(name), state: old?.state ?? 'noList', views: old?.views ?? [], words })
      })
      await this.pass(key)
    })
  }
  private source(account: string, ticked: boolean) {
    const open = this.sources.get(account)
    if (open?.current()) return open
    this.sources.delete(account)
    const closed = this.host.closed?.(account, ticked)
    return closed?.current() ? closed : undefined
  }

  /** Reads one gateway's list, finishes what was ticked, then writes the views and takes the finished notes away. */
  private async pass(account: string) {
    const source = this.source(account, (await this.ticks(account)).length > 0)
    if (!source || this.stopped) return
    try {
      await this.settle(account, source)
    } finally {
      source.close?.()
    }
  }
  private async settle(account: string, source: TasksSource) {
    let list: TaskList
    try {
      list = await source.read()
      if (!source.current()) return
    } catch (error) {
      if (!source.current()) return
      const state = stateOf(error)
      // Offline: the last list stays, and its days still turn.
      if (state) await this.quiet(account, state)
      else if ((await this.ticks(account)).length) this.later()
      else await this.serial(() => this.publish())
      return
    }
    if (list.enabled === false) return this.quiet(account, 'off')
    const done: Tick[] = []
    let saved = false
    const finished = new Set<string>()
    for (const tick of await this.ticks(account)) {
      const answer = finished.has(tick.task)
        ? 'dropped'
        : list.offline
          ? 'waits'
          : await this.finish(tick, list, source)
      if (answer === 'saved') finished.add(tick.task)
      if (answer === 'waits') {
        this.later()
        continue
      }
      done.push(tick)
      saved ||= answer === 'saved'
    }
    if (done.length) {
      const wait = Math.max(...done.map((tick) => tick.at)) + (this.host.hold ?? 1000) - this.now()
      if (wait > 0) await pause(Math.min(wait, this.host.hold ?? 1000))
      if (saved) {
        source.changed?.()
        // Without this read the widget would show the old row again. The note keeps it ticked until the next one.
        try {
          list = await source.read()
        } catch {
          return this.later()
        }
        if (!source.current()) return
      }
    }
    await this.live(account, list, !source.writable(), done)
  }
  private later() {
    if (this.stopped) return
    clearTimeout(this.retry)
    this.retry = setTimeout(() => void this.drain(), 60_000)
    this.retry.unref?.()
  }

  /**
   * Finishes one ticked task. One that may already have arrived is never sent again on a newer revision. A repeating
   * task ticked twice would finish two of its days, so its tick also counts only for the day it was made on.
   */
  private async finish(
    tick: Tick,
    list: TaskList,
    source: TasksSource,
  ): Promise<'saved' | 'dropped' | 'waits'> {
    const task = list.tasks.find((row) => row.id === tick.task)
    if (!task || task.status === 'done') return 'dropped'
    if (task.rev !== tick.rev && tick.sent !== undefined && task.rev !== tick.sent) return 'dropped'
    if (task.rev !== tick.rev && tick.sent === undefined && task.repeat) {
      if (tick.due !== task.due) return 'dropped'
      // One that counts from its completion can come out on the same day again.
      if (task.repeat.startsWith('after:')) {
        source.problem?.('This task changed somewhere else. Showing the latest.')
        return 'dropped'
      }
    }
    // An edit of its own still waits to sync.
    if (task.queued || !source.current()) return 'waits'
    if (!source.writable()) {
      source.problem?.(readOnlyMessage)
      return 'dropped'
    }
    // Written before it is sent, so a lost answer or a quit can't send it twice.
    if (tick.sent !== task.rev)
      await this.save(
        join('ticks', tick.file),
        JSON.stringify({ at: tick.at / 1000, due: tick.due, sent: task.rev }),
      )
    const timezone = (await this.serial(() => this.open())).get(tick.account)?.words?.timezone ?? zone
    try {
      await source.finish(task, timezone)
      return 'saved'
    } catch (error) {
      if (!source.current() || lost(error)) return 'waits'
      // The gateway said no to an older revision, so nothing arrived. The next pass sends it on the one it has.
      if (!task.repeat && error instanceof Error && error.message.includes('changed in HQ')) {
        await this.save(join('ticks', tick.file), JSON.stringify({ at: tick.at / 1000 }))
        return 'waits'
      }
      source.problem?.(error instanceof Error ? error.message : '')
      return 'dropped'
    }
  }

  private async live(account: string, list: TaskList, fixed: boolean, done: Tick[] = []) {
    const wanted = await this.wanted()
    await this.serial(async () => {
      const row = (await this.open()).get(account)
      if (!row) return
      const words = row.words ?? widgetWords(undefined)
      const choices = widgetChoices(account, list, words.language)
      Object.assign(row, { state: 'live', fixed, views: choices.map(({ id, name }) => ({ id, name })) })
      let changed = false
      const views = wanted ? widgetViews(choices, list, words, fixed, this.now()) : []
      for (const [at, view] of views.entries()) changed = (await this.view(choices[at].id, view)) || changed
      for (const tick of done) {
        await rm(this.path('ticks', tick.file), { force: true })
        changed = true
      }
      await this.publish(changed, new Set(views.map((_view, at) => choices[at].id)), account)
    })
  }
  private async quiet(account: string, state: State) {
    await this.serial(async () => {
      const row = (await this.open()).get(account)
      if (!row) return
      Object.assign(row, { state, views: [], fixed: undefined })
      // Tasks is off or missing there, so nothing ticked can be saved.
      if (state === 'off' || state === 'needsAddOn')
        for (const tick of await this.ticks(account)) await rm(this.path('ticks', tick.file), { force: true })
      await this.publish(false, new Set(), account)
    })
  }
  /** A view that says the same from a little later is not written again, and nothing is reloaded for it. */
  private async view(id: string, view: WidgetView) {
    const name = join('tasks', id + '.json')
    const kept = await readFile(this.path(name), 'utf8')
      .then((text) => JSON.parse(text) as WidgetView)
      .catch(() => undefined)
    const plain = (value: WidgetView, at: number) =>
      JSON.stringify({
        ...value,
        frames: value.frames.map((frame, index) => (index ? frame : { ...frame, at })),
      })
    const first = view.frames[0]?.at
    if (kept?.frames?.[0] && kept.frames[0].at <= first && plain(kept, first) === plain(view, first))
      return false
    await this.save(name, JSON.stringify(view))
    return true
  }
  /** Writes the one list every widget reads. `views` are all that `account` still has. With `none`, no gateway keeps any. */
  private async publish(changed = false, views?: Set<string>, account?: string, none = false) {
    const all = await this.open()
    for (const key of all.keys()) if (this.host.known?.(key) === false) all.delete(key)
    const accounts = [...all]
    for (const file of await readdir(this.path('tasks'))) {
      const id = /^([0-9a-f]{16}\.[0-9a-f]{16})\.json$/.exec(file)?.[1],
        owner = id?.slice(0, 16)
      if (!id || (!none && accounts.some(([key]) => key === owner) && (owner !== account || views?.has(id))))
        continue
      await rm(this.path('tasks', file), { force: true })
      changed = true
    }
    const live = accounts.find(([, row]) => row.state === 'live') ?? accounts[0]
    const index = JSON.stringify({
      version: 1,
      ...(live && { standard: live[0] }),
      accounts: accounts.map(([key, { name, state, views, fixed }]) => ({
        key,
        name,
        state,
        views,
        ...(fixed && { fixed }),
      })),
    })
    const saved = JSON.stringify(Object.fromEntries(accounts))
    if (saved !== (await readFile(this.path('task-accounts.json'), 'utf8').catch(() => '')))
      await this.save('task-accounts.json', saved)
    if (index !== (await readFile(this.path('tasks.json'), 'utf8').catch(() => ''))) {
      await this.save('tasks.json', index)
      changed = true
    }
    if (changed) await this.host.reload()
  }
  /** A gateway that was removed, or signed out of, leaves no list, no task and no tick. */
  forget(account: string) {
    const key = widgetKey(account)
    this.sources.delete(key)
    return this.serial(async () => {
      const had = (await this.open()).delete(key)
      for (const file of await readdir(this.path('ticks')))
        if (file.startsWith(key + '.')) await rm(this.path('ticks', file), { force: true })
      if (had) await this.publish()
    })
  }
}
