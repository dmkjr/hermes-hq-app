import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { copyFile, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { record, string } from '../../src/shared/identity'
import { attachmentOf } from '../../src/shared/messages'
import { records, repeatRules, validDay } from '../../src/shared/taskActions'
import { serializeTaskFields, taskLink, type TaskFields, type TaskStatus } from '../../src/shared/tasks'
import type { PhoneCaller } from './phoneBots'
import type { HostStore, StoredBot, StoredChat } from './store'
import { nextDue, zoneOf, type Anchor } from './taskRepeat'
import { HostError, type Fields, type Origin } from './types'

// The list of tasks the person and their Bots share. What it answers is what the Tasks page already reads, so a task has the
// same fields as with other Bots. Words from a phone that may not use Full access never reach such a Bot, so each task
// remembers which phones wrote on it.

const MiB = 1024 * 1024
export const taskLimits = { tasks: 5000, done: 300, made: 50, log: 50, lists: 50, name: 60, file: 10 * MiB, files: 2048 * MiB, note: 500 }
const controls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g
const invalid = (message: string) => new HostError('INVALID_REQUEST', message)
const gone = () => new HostError('NOT_FOUND', 'This task was deleted.')
const noFile = () => new HostError('NOT_FOUND', 'This file is no longer on this task.')
const noBot = () => new HostError('NOT_FOUND', 'This Bot is no longer available. Choose another one.')
export const replied = 'Replied in its chat'

type Step = { id: string; title: string; who: 'me' | 'bot'; done: boolean }
type Made = { id: string; title: string; kind: 'file' | 'link' | 'note'; ref: string; by: string; at: string; size?: number; type?: string }
type Log = { at: string; by: string; text: string; kind?: 'change' }
export type Task = {
  id: string
  rev: number
  title: string
  notes: string
  who: 'me' | 'bot' | 'together'
  bot: string | null
  status: TaskStatus
  status_note: string
  due: string | null
  repeat: string | null
  prep: false
  steps: Step[]
  made: Made[]
  source: Fields
  created_at: string
  updated_at: string
  done_at: string | null
  created_by: string
  log: Log[]
  watch: string
  chat: { profile: string; session_id: string } | null
  section: string | null
  position: number
  starts: string | null
  alert: number | null
  priority: number
  tags: string[]
  offer: { kind: 'done'; by: string; text: string; kept: boolean } | null
}
/** What stays on this computer. */
type Kept = {
  /** Phones that wrote words on it. */
  phones?: string[]
  /** How it was before the reply under way took it up. */
  before?: { status: TaskStatus; note: string }
  /** Another chat in which a Bot says it works on it. */
  sid?: string
  anchor?: Anchor
  /** A Bot wrote on it, unasked, in a chat with text from elsewhere. */
  origin?: Origin
}
export type StoredTask = Task & { kept: Kept }
export type Section = { id: string; name: string; color?: string; icon?: string; bot?: string; today: boolean; adds: 'ask' | 'auto'; phone?: string }
type Settings = { enabled: boolean; capture: 'ask' | 'auto' | 'off'; sort: string; group: string }
type Page = { settings: Partial<Settings>; sections: Section[] }
/** Where a Bot's own file is, and a piece of one. */
export type TaskFiles = {
  own(bot: string, raw: string): { folder: string; path: string; name: string; size: number }
  part(path: string, p: Fields, by: PhoneCaller | undefined, still: () => string): Promise<Fields & { size: number }>
}
export type TaskDeps = {
  store: HostStore
  dir: string
  now(): number
  zone?: string
  checkWritable(): void
  emit(event: string, payload: Fields): void
  /** Whether this phone may use Bots with Full access, as it is now. */
  full(phone: string): boolean
  /** What a chat waits for from the person. */
  waits(sid: string): string | undefined
  /** Where files for a chat go. */
  folder(chat: StoredChat): Promise<string>
  /** Deletes an empty chat nobody can find any more, or puts one with words in it among the archived ones. */
  release(chat: StoredChat): void
}

const editable = ['title', 'notes', 'who', 'bot', 'section', 'due', 'starts', 'repeat', 'alert', 'position', 'priority', 'tags', 'steps', 'status', 'keep_open'] as const
const words = ['title', 'notes', 'tags', 'watch'] as const
const plain = (value: unknown, most: number) => string(value).replace(controls, ' ').trim().slice(0, most)
const line = (value: unknown, most: number) => plain(value, most).replace(/\s+/g, ' ')
const id32 = () => randomUUID().replaceAll('-', '')
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
export const newStep = (title: string, who: 'me' | 'bot' = 'bot'): Step => ({ id: id32(), title: line(title, 120), who, done: false })

export class HostTasks {
  private files?: TaskFiles
  private real?: string
  constructor(private readonly deps: TaskDeps) {}

  readonly methods = {
    'tasks.list': { scope: 'read' as const, run: (p: Fields) => this.list(p) },
    'tasks.file.read': { scope: 'read' as const, run: (p: Fields, by?: PhoneCaller) => this.read(p, by) },
    'tasks.settings.get': { scope: 'read' as const, run: () => this.settingsView() },
    'tasks.create': { scope: 'write' as const, run: (p: Fields, by?: PhoneCaller) => this.create(p, by) },
    'tasks.update': { scope: 'write' as const, run: (p: Fields, by?: PhoneCaller) => this.update(p, by) },
    'tasks.delete': { scope: 'write' as const, run: (p: Fields, by?: PhoneCaller) => this.remove(p, by) },
    'tasks.settings.set': { scope: 'write' as const, run: (p: Fields) => this.saveSettings(p) },
    'tasks.sections.set': { scope: 'write' as const, run: (p: Fields, by?: PhoneCaller) => this.saveSections(p, by) },
    'tasks.attach': { scope: 'write' as const, run: (p: Fields, by?: PhoneCaller) => this.attach(p, by) },
    'tasks.detach': { scope: 'write' as const, run: (p: Fields, by?: PhoneCaller) => this.detach(p, by) },
  }
  use(files: TaskFiles) {
    this.files = files
  }

  // ----------------------------------------------------------------- Saving

  private get db() {
    return this.deps.store.db
  }
  private page(): Page & { rev: number } {
    const row = this.db.prepare(`SELECT revision, value FROM documents WHERE name='tasks'`).get()
    let saved: Fields = {}
    try {
      saved = record(JSON.parse(string(row?.value) || '{}'))
    } catch {
      // Damaged settings are the usual ones.
    }
    return { rev: Number(row?.revision ?? 0), settings: record(saved.settings), sections: records(saved.sections) as unknown as Section[] }
  }
  /** Every change has a number of its own, so a client that read the last one knows it has everything. */
  private bump(change: Partial<Page> = {}) {
    const { rev, settings, sections } = this.page()
    this.db.prepare(`INSERT OR REPLACE INTO documents(name,revision,value,updated) VALUES('tasks',?,?,?)`)
      .run(rev + 1, JSON.stringify({ settings, sections, ...change }), this.deps.now())
    return rev + 1
  }
  /** One change: saved whole, then told. */
  private change<T>(work: () => T): { value: T; rev: number } {
    const done = this.deps.store.tx(() => ({ value: work(), rev: this.bump() }))
    this.deps.emit('tasks.changed', { rev: done.rev })
    return done
  }
  private parse = (row: Record<string, unknown>) => {
    const task = JSON.parse(string(row.value)) as StoredTask
    return { ...task, id: string(row.id), rev: Number(row.rev), kept: task.kept ?? {} }
  }
  all(): StoredTask[] {
    return (this.db.prepare('SELECT id, rev, value FROM tasks ORDER BY created, rowid').all() as Record<string, unknown>[]).map(this.parse)
  }
  get(id: unknown) {
    const row = typeof id === 'string' && this.db.prepare('SELECT id, rev, value FROM tasks WHERE id=?').get(id)
    return row ? this.parse(row) : undefined
  }
  private one(id: unknown) {
    const task = this.get(id)
    if (!task) throw gone()
    return task
  }
  private in(sid: string) {
    return (this.db.prepare('SELECT id, rev, value FROM tasks WHERE chat=?').all(sid) as Record<string, unknown>[]).map(this.parse)
  }
  private save(task: StoredTask, touched = true): StoredTask {
    const at = this.deps.now()
    const next = { ...task, rev: task.rev + 1, log: task.log.slice(-taskLimits.log), ...(touched ? { updated_at: new Date(at).toISOString() } : {}) }
    this.db.prepare('UPDATE tasks SET rev=?, bot=?, chat=?, value=?, updated=? WHERE id=?')
      .run(next.rev, next.bot ?? '', next.chat?.session_id ?? '', JSON.stringify(next), at, next.id)
    return next
  }
  private log(by: string, text: string, kind?: 'change'): Log {
    return { at: new Date(this.deps.now()).toISOString(), by, text, ...(kind ? { kind } : {}) }
  }

  // ----------------------------------------------------------------- Showing

  get zone() {
    return this.deps.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  }
  get on() {
    return this.page().settings.enabled !== false
  }
  get capture() {
    return this.settingsView().capture as Settings['capture']
  }
  /** As clients get it. A task whose Bot waits for an answer says so, for as long as it does. */
  view = ({ kept: _kept, ...task }: StoredTask): Task => {
    const waits = task.chat && task.status !== 'done' ? this.deps.waits(task.chat.session_id) : undefined
    return waits === undefined ? task : { ...task, status: 'needs_you', status_note: waits }
  }
  private settingsView(): Fields {
    const { settings: s } = this.page()
    return {
      enabled: s.enabled !== false, capture: s.capture ?? 'ask', sort: s.sort ?? 'smart', group: s.group ?? 'smart', goals: false, ideas: false,
    }
  }
  private sectionsView(sections = this.page().sections) {
    return sections.map(({ phone: _phone, ...section }) => section)
  }
  private list(p: Fields): Fields {
    const { rev, sections } = this.page()
    if (p.since === rev) return { rev, unchanged: true }
    const settings = this.settingsView()
    const all = settings.enabled ? this.all() : []
    const done = all.filter((task) => task.status === 'done').sort((a, b) => (b.done_at ?? '').localeCompare(a.done_at ?? ''))
    const old = new Set(done.slice(taskLimits.done).map((task) => task.id))
    return {
      rev, tasks: all.filter((task) => !old.has(task.id)).map(this.view), settings, sections: this.sectionsView(sections),
      fields: true, files: true, lists: true, custom_repeat: true, repeats: [...repeatRules], pages: false,
    }
  }
  private answer({ value, rev }: { value: StoredTask; rev: number }): Fields {
    return { task: this.view(value), rev }
  }

  // ---------------------------------------------------------------- Changing

  /** Throws when this phone may not write to a Bot that this task is with. */
  private mayWrite(by: PhoneCaller | undefined, ...tasks: Pick<Task, 'bot' | 'chat'>[]) {
    if (by) for (const bot of new Set(tasks.flatMap((task) => [task.bot, task.chat?.profile]))) if (bot) by.check(bot)
  }
  private fields(p: Fields): TaskFields & { keep_open?: true } {
    const given = Object.fromEntries(editable.flatMap((name) => (p[name] === undefined ? [] : [[name, p[name]]])))
    if (!Object.keys(given).length) return {}
    // Together with the words of the offer, which nobody may change this way.
    if (given.keep_open !== undefined) {
      if (given.keep_open !== true) throw invalid('Review the request to close this task.')
      return { keep_open: true }
    }
    for (const name of ['due', 'starts', 'repeat', 'section', 'bot'] as const) if (given[name] === '') given[name] = null
    try {
      const fields = serializeTaskFields(given) as TaskFields
      if (fields.steps && new Set(fields.steps.map((step) => step.id)).size !== fields.steps.length) throw Error('Invalid task step.')
      return fields
    } catch (error) {
      throw invalid(error instanceof Error ? error.message : 'HQ couldn’t read this task.')
    }
  }
  private source(value: unknown): Fields {
    const raw = record(value)
    const kind = ['app', 'chat', 'reminders'].includes(string(raw.kind)) ? string(raw.kind) : 'app'
    const text = (name: string) => (line(raw[name], 300) ? { [name]: line(raw[name], 300) } : {})
    return { kind, ...text('profile'), ...text('session_id'), ...text('reminder_id') }
  }
  /** Which Bot a task goes to when nobody said. */
  private usual(section: string | null) {
    const list = this.page().sections.find((one) => one.id === section)?.bot
    return (list && this.deps.store.getBot(list) ? list : undefined) ?? this.deps.store.bots()[0]?.id
  }
  /** Makes the parts of a task agree with each other. */
  private settle(task: StoredTask, before?: StoredTask): StoredTask {
    const next = { ...task }
    if (next.section && !this.page().sections.some((section) => section.id === next.section)) next.section = null
    if (next.who === 'me') {
      next.bot = null
      next.steps = next.steps.map((step) => ({ ...step, who: 'me' }))
    } else {
      next.bot ??= this.usual(next.section) ?? null
      if (!next.bot || !this.deps.store.getBot(next.bot)) throw noBot()
      if (next.chat && next.chat.profile !== next.bot) next.chat = null
    }
    // Work of a Bot that comes back is a schedule.
    if (next.who === 'bot') next.repeat = null
    if (!before || before.due !== next.due || before.repeat !== next.repeat) {
      const { hq_recurrence: anchor, ...source } = next.source
      const zone = next.repeat && next.due ? zoneOf(next.due, string(record(anchor).zone), before?.kept.anchor?.zone, this.zone) : undefined
      next.source = source
      next.kept = { ...next.kept, anchor: next.repeat ? { ...(zone ? { zone } : {}), ...(next.due ? { day: Number(next.due.slice(8, 10)) } : {}) } : undefined }
    }
    return next
  }
  /** Reminders ring by the clock of a named place, which clients read from here. */
  private recurrence(task: StoredTask): StoredTask {
    const { hq_recurrence: _old, ...source } = task.source
    const zone = task.kept.anchor?.zone
    return { ...task, source: zone && task.repeat && task.due?.includes('T') ? { ...source, hq_recurrence: { due: task.due, repeat: task.repeat, zone, rev: task.rev + 1 } } : source }
  }
  private setStatus(task: StoredTask, status: TaskStatus, by: string): StoredTask {
    const clear = { status_note: '', kept: { ...task.kept, before: undefined, sid: undefined } }
    if (status !== 'done')
      return { ...task, ...clear, status, done_at: null, log: task.status === 'done' ? [...task.log, this.log(by, 'Reopened')] : task.log }
    const done = { ...task, ...clear, offer: null, watch: '', log: [...task.log, this.log(by, 'Done')] }
    if (!task.repeat || task.who === 'bot') return { ...done, status, done_at: new Date(this.deps.now()).toISOString() }
    const { due, ...anchor } = nextDue(task.due, task.repeat, task.kept.anchor ?? {}, this.deps.now(), this.zone)
    // After the year 9999 there is no next time.
    if (!validDay(due.slice(0, 10))) return { ...done, status, done_at: new Date(this.deps.now()).toISOString() }
    const moved = task.due ? Date.parse(due.slice(0, 10)) - Date.parse(task.due.slice(0, 10)) : 0
    return {
      ...done, status: 'open', done_at: null, due, steps: task.steps.map((step) => ({ ...step, done: false })),
      starts: task.starts ? new Date(Date.parse(task.starts) + moved).toISOString().slice(0, 10) : null,
      kept: { ...done.kept, anchor }, log: [...done.log, this.log(by, 'repeats: due ' + due)],
    }
  }
  /** Adds one. `phones` wrote the words. */
  add(fields: TaskFields, more: { by: string; source: Fields; phones?: string[]; request?: string; origin?: Origin }) {
    if (!fields.title) throw invalid('Enter a title for the new task.')
    if (Number(this.db.prepare('SELECT COUNT(*) AS n FROM tasks').get()?.n) >= taskLimits.tasks) throw invalid('This list is full. Delete tasks you no longer need.')
    const at = this.deps.now()
    const time = new Date(at).toISOString()
    const { status, ...rest } = fields
    let task = this.settle({
      notes: '', who: 'me', bot: null, status_note: '', due: null, repeat: null, steps: [], section: null, starts: null, alert: null,
      priority: 0, tags: [], ...rest, title: fields.title, id: id32(), rev: 0, status: 'open', prep: false, made: [], source: more.source, created_at: time, updated_at: time,
      done_at: null, created_by: more.by, log: [this.log(more.by, 'Added')], watch: '', chat: null, position: rest.position || at / 1000,
      offer: null, kept: { ...(more.phones?.length ? { phones: more.phones } : {}), ...(more.origin ? { origin: more.origin } : {}) },
    } as StoredTask)
    if (status && status !== 'open') task = this.setStatus(task, status, more.by)
    task = this.recurrence(task)
    this.db.prepare('INSERT INTO tasks(id,rev,bot,chat,request,value,created,updated) VALUES(?,0,?,?,?,?,?,?)')
      .run(task.id, task.bot ?? '', '', more.request ?? '', JSON.stringify(task), at, at)
    return this.save(task)
  }
  private create(p: Fields, by?: PhoneCaller): Fields {
    const raw = record(p.fields)
    const fields = this.fields(raw)
    const request = p.idempotencyKey === undefined ? '' : string(p.idempotencyKey)
    if (request.length > 200 || ('keep_open' in fields)) throw invalid('HQ couldn’t read this task.')
    const row = request && this.db.prepare('SELECT id FROM tasks WHERE request=?').get(request)
    if (row) return { task: this.view(this.one(row.id)), rev: this.page().rev }
    return this.answer(this.change(() => {
      const task = this.add(fields, { by: 'you', source: { ...this.source(raw.source), ...this.anchor(raw.source) }, phones: by && [by.phone.id], request })
      this.mayWrite(by, task)
      return task
    }))
  }
  private anchor(source: unknown): Fields {
    const zone = string(record(record(source).hq_recurrence).zone)
    return zone && zone.length <= 100 ? { hq_recurrence: { zone } } : {}
  }
  private update(p: Fields, by?: PhoneCaller): Fields {
    const before = this.one(p.id)
    const raw = record(p.fields)
    const { keep_open: keepOpen, ...fields } = this.fields(raw)
    if (this.sameChat(before, raw.chat) && Object.keys(raw).length === 1) return { task: this.view(before), rev: this.page().rev }
    // A wait that opened since is no change anyone made.
    if (p.rev !== before.rev)
      throw new HostError('CONFLICT', 'This task changed. Look at it again before you save.', { task: this.view(before) })
    const { status, ...rest } = fields
    // The status a client shows may be the one of an open question.
    const next: StoredTask = { ...before, ...rest }
    if (raw.watch !== undefined) next.watch = line(raw.watch, 300)
    if (raw.chat !== undefined) next.chat = this.link(raw.chat)
    if (keepOpen && next.offer) next.offer = { ...next.offer, kept: true }
    if (raw.source !== undefined) next.source = { ...before.source, ...this.anchor(raw.source) }
    const spoken = words.some((name) => !same(next[name], before[name])) ||
      !same(next.steps.map(({ id, title, who }) => [id, title, who]), before.steps.map(({ id, title, who }) => [id, title, who]))
    const given = next.who !== before.who || next.bot !== before.bot || !same(next.chat, before.chat)
    if (spoken || given) this.mayWrite(by, before, next)
    if (by && spoken) next.kept = { ...next.kept, phones: [...new Set([...(next.kept.phones ?? []), by.phone.id])] }
    const chat = before.chat
    const saved = this.change(() => {
      let task = this.settle(next, before)
      if (status && status !== before.status) task = this.setStatus(task, status, 'you')
      this.mayWrite(given ? by : undefined, task)
      // On this computer the person sees what they hand over.
      if (!by && (task.who !== before.who || task.bot !== before.bot)) task.kept = { ...task.kept, phones: undefined }
      if (task.who !== before.who || task.bot !== before.bot) {
        task = { ...task, status: task.status === 'done' ? 'done' : 'open', status_note: '', offer: null, kept: { ...task.kept, before: undefined } }
        task.log = [...task.log, this.log('you', task.bot ? 'Given to ' + this.deps.store.getBot(task.bot)!.name : 'Yours alone now')]
      }
      return this.save(this.recurrence(task))
    })
    if (chat && saved.value.chat?.session_id !== chat.session_id) this.release(chat.session_id)
    return this.answer(saved)
  }
  private sameChat({ chat }: StoredTask, value: unknown) {
    const { profile, session_id: sid } = record(value)
    return !!chat && chat.profile === profile && chat.session_id === sid
  }
  private link(value: unknown): Task['chat'] {
    const { profile, session_id: sid } = record(value)
    if (!profile && !sid) return null
    const chat = typeof sid === 'string' ? this.deps.store.getChat(sid) : undefined
    if (!chat || chat.bot !== profile || chat.kind !== 'side') throw new HostError('NOT_FOUND', 'This chat is no longer available.')
    return { profile: chat.bot, session_id: chat.sid }
  }
  /** A hidden chat that belongs to no task could never be found again. */
  private release(sid: string) {
    if (this.in(sid).length) return
    const chat = this.deps.store.getChat(sid)
    if (chat?.hidden) this.deps.release(chat)
  }
  private remove(p: Fields, by?: PhoneCaller): Fields {
    const task = this.one(p.id)
    this.mayWrite(by, task)
    const files = this.db.prepare(`SELECT id, name FROM task_files WHERE task=? AND path=''`).all(task.id) as { id: string; name: string }[]
    const { rev } = this.change(() => {
      this.db.prepare('DELETE FROM task_files WHERE task=?').run(task.id)
      this.db.prepare('DELETE FROM tasks WHERE id=?').run(task.id)
    })
    if (task.chat) this.release(task.chat.session_id)
    for (const { id, name } of files) this.drop(this.place(id, name))
    return { ok: true, rev }
  }

  // -------------------------------------------------------- Settings, lists

  private saveSettings(p: Fields): Fields {
    const now = this.settingsView()
    const fields = record(p.fields)
    const next: Partial<Settings> = {}
    for (const [name, value] of Object.entries(fields)) {
      if (name === 'enabled' && typeof value === 'boolean') next.enabled = value
      else if (name === 'capture' && (value === 'ask' || value === 'auto' || value === 'off')) next.capture = value
      else if ((name === 'sort' || name === 'group') && typeof value === 'string' && /^[a-z_]{1,20}$/.test(value)) next[name] = value
      // Goals and ideas stay off.
      else if (now[name] !== value) throw invalid('This setting isn’t available for these Bots.')
    }
    if (Object.keys(next).length) {
      const rev = this.deps.store.tx(() => this.bump({ settings: { ...this.page().settings, ...next } }))
      this.deps.emit('tasks.changed', { rev })
    }
    return this.settingsView()
  }
  private saveSections(p: Fields, by?: PhoneCaller): Fields {
    const { rev, sections: before } = this.page()
    if (p.expectedRev !== undefined && p.expectedRev !== rev) throw new HostError('CONFLICT', 'Your lists changed. Look at them again before you save.')
    // A list left out is deleted, so it must be one that this screen showed.
    if (Array.isArray(p.known) && before.some(({ id }) => !(p.known as unknown[]).includes(id))) throw new HostError('CONFLICT', 'Your lists changed. Look at them again before you save.')
    if (!Array.isArray(p.sections) || p.sections.length > taskLimits.lists) throw invalid('HQ can keep 50 lists. Delete one you no longer need.')
    const known = new Map(before.map((section) => [section.id, section]))
    const names = new Set<string>()
    const seen = new Set<string>()
    const sections = p.sections.map((value): Section => {
      const raw = record(value)
      const old = known.get(string(raw.id))
      // Deleted on another screen. Saving it again would bring it back without its tasks.
      if (string(raw.id) && !old) throw new HostError('CONFLICT', 'Your lists changed. Look at them again before you save.')
      const name = line(raw.name, 1000)
      const key = name.normalize('NFC').toLowerCase()
      if (!name || name.length > taskLimits.name) throw invalid('Enter a list name up to 60 characters.')
      if (names.has(key) || (old && seen.has(old.id))) throw invalid('Choose a different list name.')
      names.add(key)
      if (old) seen.add(old.id)
      const bot = string(raw.bot)
      if (bot && bot !== old?.bot) {
        if (!this.deps.store.getBot(bot)) throw noBot()
        by?.check(bot)
      }
      const phone = by && name !== old?.name ? by.phone.id : name === old?.name ? old.phone : undefined
      return {
        id: old?.id ?? id32(), name, today: raw.today !== false, adds: raw.adds === 'ask' ? 'ask' : 'auto',
        ...(line(raw.color, 30) ? { color: line(raw.color, 30) } : {}), ...(line(raw.icon, 60) ? { icon: line(raw.icon, 60) } : {}),
        ...(bot ? { bot } : {}), ...(phone ? { phone } : {}),
      }
    })
    const saved = this.deps.store.tx(() => {
      for (const task of this.all()) if (task.section && !sections.some((section) => section.id === task.section)) this.save({ ...task, section: null }, false)
      return this.bump({ sections })
    })
    this.deps.emit('tasks.changed', { rev: saved })
    return { sections: this.sectionsView(sections), rev: saved }
  }
  sections() {
    return this.page().sections
  }

  // ------------------------------------------------------------------- Files

  private get folder() {
    return join((this.real ??= realpathSync(this.deps.dir)), 'task-files')
  }
  /** Kept under its id. The ending stays, because that is how the page knows what it can show. */
  private place(id: string, name: string) {
    const ending = extname(name).toLowerCase()
    return join(this.folder, /^\.[a-z0-9]{1,10}$/.test(ending) ? id + ending : id)
  }
  private drop(path: string) {
    try {
      rmSync(path, { force: true })
    } catch {
      // Cleared the next time HQ opens.
    }
  }
  private async attach(p: Fields, by?: PhoneCaller): Promise<Fields> {
    const may = () => {
      const task = this.one(p.id)
      this.mayWrite(by, task)
      if (task.made.length >= taskLimits.made) throw invalid('A task can hold 50 files and links. Remove one first.')
      return task
    }
    may()
    const at = new Date(this.deps.now()).toISOString()
    const put = (made: Made) => {
      const task = may()
      const phones = by ? [...new Set([...(task.kept.phones ?? []), by.phone.id])] : task.kept.phones
      return this.save({ ...task, made: [...task.made, made], kept: { ...task.kept, phones } })
    }
    if (p.kind === 'link') {
      const ref = taskLink(p.url)
      if (!ref) throw invalid('Enter a complete web, email or phone link.')
      return this.answer(this.change(() => put({ id: id32(), title: line(p.title, 200) || ref, kind: 'link', ref, by: 'you', at })))
    }
    if (p.kind !== 'file') throw invalid('Choose a file or a link.')
    const name = line(string(p.name).split(/[/\\]/).at(-1), 200).replace(/^\.+/, '')
    const data = string(p.data)
    if (!name) throw invalid('Choose a file with a name.')
    if (data.length > taskLimits.file * 1.4) throw invalid('That file is too large. Attach one under 10 MB.')
    if (!data || data.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw invalid('That file couldn’t be read. Attach it again.')
    const bytes = Buffer.from(data, 'base64')
    if (bytes.length > taskLimits.file) throw invalid('That file is too large. Attach one under 10 MB.')
    const held = Number(this.db.prepare(`SELECT SUM(size) AS n FROM task_files WHERE path=''`).get()?.n)
    if (held + bytes.length > taskLimits.files) throw invalid('Your tasks hold too many files. Delete some you no longer need.')
    const id = id32()
    const type = attachmentOf(name).mime
    mkdirSync(this.folder, { recursive: true, mode: 0o700 })
    chmodSync(this.folder, 0o700)
    try {
      await writeFile(this.place(id, name), bytes, { flag: 'wx', mode: 0o600 })
      by?.here()
      this.deps.checkWritable()
      return this.answer(this.change(() => {
        const saved = put({ id, title: name, kind: 'file', ref: name, by: 'you', at, size: bytes.length, type })
        this.db.prepare(`INSERT INTO task_files(id,task,name,type,size,path,created) VALUES(?,?,?,?,?,'',?)`).run(id, saved.id, name, type, bytes.length, this.deps.now())
        return saved
      }))
    } catch (error) {
      this.drop(this.place(id, name))
      if (error instanceof HostError) throw error
      throw new HostError('UNAVAILABLE', 'HQ couldn’t save this file. Check this Mac’s free space.')
    }
  }
  private detach(p: Fields, by?: PhoneCaller): Fields {
    const task = this.one(p.id)
    const made = task.made.find((one) => one.id === p.item)
    if (!made) throw noFile()
    this.mayWrite(by, task)
    const saved = this.change(() => {
      this.db.prepare('DELETE FROM task_files WHERE id=? AND task=?').run(made.id, task.id)
      return this.save({ ...task, made: task.made.filter((one) => one !== made) })
    })
    if (made.by === 'you' && made.kind === 'file') this.drop(this.place(made.id, made.ref))
    return this.answer(saved)
  }
  /** Where a file of a task is. For this computer only. */
  file(id: unknown, item: unknown) {
    const made = this.one(id).made.find((one) => one.id === item && one.kind === 'file')
    const row = made && this.db.prepare('SELECT path, name FROM task_files WHERE id=? AND task=?').get(made.id, string(id))
    if (!made || !row) throw noFile()
    if (made.by === 'you') return { path: this.place(made.id, made.ref), name: made.ref, type: made.type ?? '', folder: this.folder }
    if (!this.files || !this.deps.store.getBot(made.by)) throw noFile()
    // The Bot's folder, or a link on the way, may be different by now.
    const { path, folder } = this.files.own(made.by, string(row.path))
    return { path, name: made.ref, type: made.type ?? '', folder }
  }
  private async read(p: Fields, by?: PhoneCaller): Promise<Fields> {
    if (!this.files) throw noFile()
    const { path, name, type } = this.file(p.id, p.item)
    const part = await this.files.part(path, p, by, () => this.file(p.id, p.item).path)
    return { id: p.item, name, mime: type || attachmentOf(name).mime, ...part }
  }
  /** Puts what the person attached where the Bot can read it, and says where. */
  async lend(task: StoredTask, chat: StoredChat): Promise<{ title: string; path: string }[]> {
    const mine = task.made.filter((one) => one.kind === 'file' && one.by === 'you')
    if (!mine.length) return []
    const dir = await this.deps.folder(chat)
    const lent: { title: string; path: string }[] = []
    for (const { id, ref } of mine) {
      const path = join(dir, id.slice(0, 8) + '-' + ref.replace(/[<>:"|?*/\\]/g, '-'))
      await copyFile(this.place(id, ref), path, 1 /* COPYFILE_EXCL: a link the Bot put there is never followed */).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      })
      lent.push({ title: ref, path })
    }
    return lent
  }

  // ------------------------------------------------- What Bots read and write

  /** Whether a Bot may read this. With Full access it gets no words of a phone that may not use such Bots. */
  readable(task: Pick<StoredTask, 'kept'>, full: boolean) {
    return !full || !(task.kept.phones ?? []).some((phone) => !this.deps.full(phone))
  }
  sectionName(id: string | null, full: boolean) {
    const section = this.page().sections.find((one) => one.id === id)
    return section && (!full || !section.phone || this.deps.full(section.phone)) ? section.name : undefined
  }
  /** The phones whose words are in this chat. */
  writers(sid: string) {
    return (this.db.prepare(`SELECT DISTINCT phone FROM runs WHERE sid=? AND phone<>''`).all(sid) as { phone: string }[]).map((row) => row.phone)
  }
  byBot(bot: StoredBot, sid: string, fields: TaskFields, made: { path: string; made: Made }[] = [], origin?: Origin) {
    return this.change(() => {
      const task = this.add(fields, { by: bot.id, source: { kind: 'chat', profile: bot.id, session_id: sid }, phones: this.writers(sid), origin })
      return made.length ? this.changeByBot(bot, sid, task.id, (one) => one, made) : task
    }).value
  }
  /** One change by a Bot, on the task as it is now. */
  editByBot(bot: StoredBot, sid: string, id: string, edit: (task: StoredTask) => StoredTask, made: { path: string; made: Made }[] = []) {
    return this.change(() => this.changeByBot(bot, sid, id, edit, made)).value
  }
  private changeByBot(bot: StoredBot, sid: string, id: string, edit: (task: StoredTask) => StoredTask, made: { path: string; made: Made }[]) {
    const now = this.one(id)
    let task = edit(now)
    for (const one of made) {
      const old = task.made.find((item) => item.by === bot.id && item.kind === one.made.kind && item.ref === one.made.ref && item.kind !== 'note')
      if (old?.kind === 'file') this.db.prepare('DELETE FROM task_files WHERE id=?').run(old.id)
      task = { ...task, made: [...task.made.filter((item) => item !== old), one.made] }
      if (one.made.kind === 'file')
        this.db.prepare('INSERT INTO task_files(id,task,name,type,size,path,created) VALUES(?,?,?,?,?,?,?)')
          .run(one.made.id, id, one.made.ref, one.made.type ?? '', one.made.size ?? 0, one.path, this.deps.now())
    }
    if (task.made.length > taskLimits.made) throw invalid('This task already holds 50 files and links.')
    const phones = [...new Set([...(task.kept.phones ?? []), ...this.writers(sid)])]
    return this.save(this.recurrence({ ...task, kept: { ...task.kept, phones: phones.length ? phones : undefined } }))
  }
  finished = (task: StoredTask, status: TaskStatus, by: string) => this.setStatus(task, status, by)
  entry = (by: string, text: string, kind?: 'change') => this.log(by, text, kind)
  made(bot: string, title: string, kind: Made['kind'], ref: string): { path: string; made: Made } {
    const base = { id: id32(), title: line(title, 200), kind, by: bot, at: new Date(this.deps.now()).toISOString() }
    if (kind !== 'file') return { path: '', made: { ...base, title: base.title || line(ref, 200), ref } }
    if (!this.files) throw invalid('Files can’t be added to tasks here.')
    const { path, name, size } = this.files.own(bot, ref)
    return { path, made: { ...base, title: base.title || name, ref: name, size, type: attachmentOf(name).mime } }
  }

  // ------------------------------------------------------- What replies change

  /** HQ opened. Nothing works or waits yet, whatever was saved. */
  start() {
    this.deps.store.tx(() => {
      for (const task of this.all()) if (task.status === 'working' && task.kept.before) this.rest(task, 'HQ closed before it finished')
      this.bump()
    })
    try {
      const kept = new Set((this.db.prepare(`SELECT id, name FROM task_files WHERE path=''`).all() as { id: string; name: string }[]).map((row) => this.place(row.id, row.name)))
      for (const name of readdirSync(this.folder)) if (/^[0-9a-f]{32}(\.|$)/.test(name) && !kept.has(join(this.folder, name))) this.drop(join(this.folder, name))
    } catch {
      // No file was attached yet.
    }
  }
  /** A reply began in this chat. */
  began(sid: string) {
    const tasks = this.in(sid).filter((task) => task.who !== 'me' && task.status !== 'done')
    if (tasks.length)
      this.change(() => {
        for (const task of tasks)
          this.save({ ...task, status: 'working', status_note: '', kept: { ...task.kept, before: task.kept.before ?? { status: task.status, note: task.status_note } } })
      })
  }
  /** It ended. What the Bot said about the task itself counts, and it is never done by itself. */
  ended(sid: string, reason: 'done' | 'stopped' | 'failed' | 'interrupted') {
    const rows = this.db.prepare(`SELECT id, rev, value FROM tasks WHERE chat=? OR json_extract(value,'$.kept.sid')=?`).all(sid, sid)
    const tasks = (rows as Record<string, unknown>[]).map(this.parse).filter((task) => task.kept.before)
    if (tasks.length)
      this.change(() => {
        for (const task of tasks) this.rest(task, reason === 'done' ? replied : reason === 'stopped' ? 'Stopped' : 'The reply didn’t finish')
      })
  }
  private rest(task: StoredTask, note: string) {
    const { before, sid: _sid, ...kept } = task.kept
    if (task.status !== 'working') return this.save({ ...task, kept }, false)
    const ready = before?.status === 'ready' && note === replied
    this.save({ ...task, kept, status: ready ? 'ready' : 'open', status_note: ready ? before.note : task.status_note || note })
  }
  /** A question or request in this chat opened or closed. */
  waitChanged(sid: string) {
    if (this.db.prepare('SELECT 1 FROM tasks WHERE chat=?').get(sid)) this.change(() => {})
  }
  chatGone(sid: string) {
    if (this.in(sid).length) this.change(() => this.in(sid).forEach((task) => this.save({ ...task, chat: null, kept: { ...task.kept, before: undefined }, status: task.status === 'working' ? 'open' : task.status }, false)))
  }
  /** Its tasks become the person's own again. */
  botGone(bot: string) {
    const tasks = this.all().filter((task) => task.bot === bot || task.chat?.profile === bot)
    const sections = this.page().sections
    if (!tasks.length && !sections.some((section) => section.bot === bot)) return
    const rev = this.deps.store.tx(() => {
      for (const task of tasks)
        this.save(this.settle({
          ...task, ...(task.bot === bot ? { who: 'me' as const, bot: null } : {}), chat: task.chat?.profile === bot ? null : task.chat,
          ...(task.status === 'done' ? {} : { status: 'open' as const, status_note: '' }), offer: task.offer?.by === bot ? null : task.offer, kept: { ...task.kept, before: undefined },
        }, task), false)
      return this.bump({ sections: sections.map((section) => (section.bot === bot ? { ...section, bot: undefined } : section)) })
    })
    this.deps.emit('tasks.changed', { rev })
  }
}
