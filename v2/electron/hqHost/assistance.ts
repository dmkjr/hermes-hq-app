import { createHash, randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { HQAssistance } from '../../src/shared/hqAssistance'
import { string } from '../../src/shared/identity'
import { say } from '../dialogText'
import { commitment, resolved, type Commitment } from './commitments'
import type { HQHost } from './host'
import type { PhoneCaller } from './phoneBots'
import { appTools } from './policy'
import { recipe, type Recipe } from './skillLearning'
import type { HostSkills } from './skills'
import type { StoredBot, StoredChat } from './store'
import { HostError, type Fields, type ToolFactory } from './types'

const minute = 60_000
const day = 1440 * minute
const conflict = () => new HostError('CONFLICT', 'These choices changed. Refresh and try again.')
const invalid = () => new HostError('INVALID_REQUEST', 'Choose a valid check-in or learning option.')
type Source = { sid: string; session: string; project: string }
type Pending = Source & Commitment & { id: string; revision: number; directory?: string; fingerprint?: string }
type Example = Source & { run: string; at: number }
type Idea = Recipe & { id: string; examples: Example[] }
type State = Pick<HQAssistance, 'revision' | 'checkIns' | 'daily' | 'quietStart' | 'quietEnd' | 'learning'> & {
  since: number; learnSince: number; sent: number[]; pending: Pending[]; ideas: Idea[]; ignored: string[]
}
type Deps = {
  host: HQHost
  skills: HostSkills
  work: ToolFactory
  now(): number
  readOnly(): boolean
  log(): void
}
function defaults(bot: StoredBot): State {
  return {
    revision: 'new-' + bot.order, checkIns: false, daily: 3, quietStart: 21, quietEnd: 8, learning: 'off',
    since: 0, learnSince: 0, sent: [], pending: [], ideas: [], ignored: [],
  }
}
const eligible = (chat: StoredChat | undefined): chat is StoredChat => !!chat && chat.kind !== 'job' && !chat.archived && !chat.hidden
const same = (a: string, b: string) => a.toLowerCase().replace(/\s+/g, ' ') === b.toLowerCase().replace(/\s+/g, ' ')
const shown = (idea: Idea) => idea.examples.length >= 2
const name = (bot: StoredBot) => 'assistance.' + bot.order
const source = (chat: StoredChat) => ({ sid: chat.sid, session: chat.sessionId, project: chat.project })
function quiet({ quietStart: start, quietEnd: end }: State, now: number) {
  const h = new Date(now).getHours()
  return start < end ? h >= start && h < end : start > end && (h >= start || h < end)
}

/** One observer for the whole account. No client polling, hidden chat, model request or remembered approval. */
export class HostAssistance {
  private readonly store
  private timer?: NodeJS.Timeout
  private stopped = false
  private checking?: Promise<void>
  private readonly work = new Set<Promise<unknown>>()
  private readonly abort = new AbortController()
  constructor(private readonly deps: Deps) {
    const { host } = deps
    this.store = host.store
    host.addMethods({
      'hq.assistance.get': { scope: 'read', run: (p) => this.get(string(p.agentId)) },
      'hq.assistance.change': { scope: 'write', run: (p, by) => this.change(string(p.agentId), p, by) },
    })
    host.listen((event, p) => {
      if (this.stopped || deps.readOnly()) return
      const final = event === 'chat' && p.state === 'final' && !p.checkIn
      const user = event === 'agent' && p.stream === 'user'
      if (final || user) {
        // Leave the transcript alone for Bots that haven't opted in.
        const bot = this.store.getBot(string(p.agentId))
        if (!bot) return
        const state = this.read(bot)
        if (user && state.pending.length) this.cancelled(bot, state, string(p.runId))
        if (final && (state.checkIns || state.learning !== 'off')) this.finished(bot, string(p.runId))
      }
      if (event === 'sessions.changed' && ['delete', 'reset', 'rewind', 'patch'].includes(string(p.action))) {
        const bot = this.store.getBot(string(p.agentId))
        if (bot) this.prune(bot)
      }
    })
  }
  start() {
    if (this.timer || this.stopped) return
    this.timer = setInterval(() => void this.tick(), minute)
    this.timer.unref()
    void this.tick()
  }
  async close() {
    this.stopped = true
    clearInterval(this.timer)
    this.abort.abort()
    await Promise.allSettled([...this.work, this.checking])
  }
  private track<T>(task: Promise<T>) {
    this.work.add(task)
    task.then(() => this.work.delete(task), () => this.work.delete(task))
    return task
  }
  private bot(id: string) {
    const bot = this.store.getBot(id)
    if (!bot) throw new HostError('NOT_FOUND', 'This Bot is no longer available. Refresh Bots and try again.')
    return bot
  }
  private read(bot: StoredBot): State {
    const row = this.store.db.prepare('SELECT value FROM settings WHERE name=?').get(name(bot))
    return row ? JSON.parse(String(row.value)) : defaults(bot)
  }
  private persist(bot: StoredBot, state: State) {
    if (this.stopped || this.deps.readOnly()) throw new HostError('READ_ONLY', 'HQ is read-only on this Mac. Allow changes in Gateways first.')
    state.revision = randomUUID()
    this.store.db.prepare('INSERT OR REPLACE INTO settings(name,value) VALUES(?,?)').run(name(bot), JSON.stringify(state))
  }
  private current(bot: StoredBot, ref: Source) {
    const chat = this.store.getChat(ref.sid)
    if (eligible(chat) && chat.bot === bot.id && chat.sessionId === ref.session && chat.project === ref.project) return chat
  }
  private prune(bot: StoredBot) {
    const state = this.read(bot)
    const now = this.deps.now()
    const before = state.pending.length + state.ideas.reduce((n, idea) => n + idea.examples.length, 0)
    state.pending = state.pending.filter((p) => this.current(bot, p) && (p.file ? p.revision === bot.revision && p.due > now : p.due > now - day))
    for (const item of state.ideas) item.examples = item.examples.filter((e) => e.at > now - 30 * day && this.current(bot, e))
    state.ideas = state.ideas.filter((item) => item.examples.length)
    if (before !== state.pending.length + state.ideas.reduce((n, idea) => n + idea.examples.length, 0) && !this.deps.readOnly()) this.persist(bot, state)
    return state
  }

  get(id: string): HQAssistance {
    const { revision, checkIns, daily, quietStart, quietEnd, learning, pending, ideas } = this.prune(this.bot(id))
    return {
      agentId: id, revision, checkIns, daily, quietStart, quietEnd, learning,
      pending: pending.map(({ id, title, due, file }) => ({ id, title, due, watching: !!file })),
      suggestions: ideas.filter(shown).map(({ id, name, description, instructions, examples }) => ({ id, name, description, instructions, count: examples.length })),
    }
  }

  async change(id: string, { field, value, revision }: Fields, by?: PhoneCaller) {
    const bot = this.bot(id)
    by?.here()
    by?.check(id)
    const state = this.prune(bot)
    if (state.revision !== revision) throw conflict()
    switch (field) {
      case 'checkIns':
        if (typeof value !== 'boolean') throw invalid()
        if (value && !state.checkIns) state.since = this.deps.now()
        state.checkIns = value
        if (!value) state.pending = []
        break
      case 'quietStart':
      case 'quietEnd':
      case 'daily':
        if (typeof value !== 'number' || !Number.isInteger(value) || (field === 'daily' ? value < 1 || value > 10 : value < 0 || value > 23)) throw invalid()
        state[field] = value
        break
      case 'learning':
        if (value !== 'off' && value !== 'review' && value !== 'auto') throw invalid()
        if (state.learning === 'off') state.learnSince = this.deps.now()
        state.learning = value
        if (value === 'off') state.ideas = []
        break
      case 'cancel':
        if (!state.pending.some((p) => p.id === value)) throw conflict()
        state.pending = state.pending.filter((p) => p.id !== value)
        break
      case 'dismiss':
      case 'save': {
        const idea = state.ideas.find((i) => i.id === value && shown(i))
        if (!idea) throw conflict()
        if (field === 'save') {
          await this.save(bot, idea, by, revision)
          return this.get(id)
        }
        this.retire(state, idea)
        break
      }
      default: throw invalid()
    }
    this.persist(bot, state)
    return this.get(id)
  }
  private retire(state: State, idea: Idea) {
    state.ideas = state.ideas.filter((i) => i.id !== idea.id)
    state.ignored = [...state.ignored, idea.name].slice(-200)
  }
  private save(bot: StoredBot, idea: Idea, by?: PhoneCaller, revision?: string) {
    const still = () => {
      if (this.stopped || this.deps.readOnly()) throw conflict()
      by?.here()
      by?.check(bot.id)
      const now = this.bot(bot.id)
      if (bot.order !== now.order || bot.revision !== now.revision) throw conflict()
      const state = this.prune(now)
      if (revision ? state.revision !== revision : state.learning !== 'auto') throw conflict()
      if (!state.ideas.some((i) => i.id === idea.id && shown(i))) throw conflict()
    }
    const { name, description, instructions } = idea
    return this.track(this.deps.skills.create({ name, description, instructions, bots: [bot.id] }, still).then(() => {
      if (this.stopped || this.deps.readOnly() || this.store.getBot(bot.id)?.order !== bot.order) return
      const state = this.read(bot)
      this.retire(state, idea)
      this.persist(bot, state)
      this.deps.host.runner.emit('agents.changed', { action: 'updated', agentId: bot.id })
    }))
  }

  /** A cancellation still counts if the subsequent model request fails. */
  private cancelled(bot: StoredBot, state: State, id: string) {
    const run = this.store.getRun(id)
    if (!run || run.job || run.run.startsWith('channel@')) return
    const chat = this.store.getChat(run.sid)
    if (!eligible(chat) || chat.bot !== bot.id || !state.checkIns) return
    const done = resolved(run.text, state.pending.filter((p) => p.sid === chat.sid).map((p) => p.title))
    if (!done.length) return
    state.pending = state.pending.filter((p) => p.sid !== chat.sid || !done.includes(p.title))
    this.persist(bot, state)
  }

  private finished(bot: StoredBot, id: string) {
    const run = this.store.getRun(id)
    if (!run || run.job || run.run.startsWith('channel@') || run.state !== 'done') return
    const chat = this.store.getChat(run.sid)
    if (!eligible(chat) || chat.bot !== bot.id) return
    const state = this.prune(bot)
    const rows = this.store.runMessages(run.sid, id)
    const last = rows.at(-1)
    if (last?.role !== 'assistant' || !last.text.trim() || last.id.startsWith('notice-') ||
        rows.some((r) => r.call?.error || r.ended || r.calls?.some((c) => ['schedule_add', 'tasks_add', 'save_skill'].includes(c.name)))) return
    // A batched or interrupted exchange is ambiguous. Never teach from a page or a connected app.
    if (rows[0].role !== 'user' || this.store.db.prepare("SELECT 1 FROM messages WHERE sid=? AND seq>? AND role='user' LIMIT 1").get(chat.sid, rows[0].seq)) return
    const external = this.store.used(chat.sid, ['fetch_page', 'WebFetch', 'WebSearch', 'web_search', ...appTools])
    const now = this.deps.now()
    if (state.checkIns && run.created >= state.since) {
      const item = commitment(run.text, external || rows.some((r) => r.call) ? '' : last.text, run.created)
      if (item && !state.pending.some((p) => p.sid === run.sid && same(p.title, item.title)) && state.pending.length < 12) {
        const pending = { ...item, ...source(chat), revision: bot.revision, id: randomUUID() }
        state.pending.push(pending)
        this.persist(bot, state)
        if (item.file) this.track(this.inspect(bot, pending)).catch(this.deps.log)
      }
    }
    if (external || chat.project || state.learning === 'off' || run.created < state.learnSince ||
        /\b(?:failed|unable|couldn['’]t|cannot|can['’]t|declined|denied)\b|无法|無法|失败|失敗/i.test(last.text)) return
    const skill = recipe(bot.order, run.text, rows)
    if (!skill || state.ignored.includes(skill.name)) return
    let idea = state.ideas.find((i) => i.name === skill.name)
    if (!idea) {
      if (state.ideas.length >= 40) {
        const old = state.ideas.findIndex((i) => !shown(i))
        if (old < 0) return
        state.ideas.splice(old, 1)
      }
      idea = { ...skill, id: randomUUID(), examples: [] }
      state.ideas.push(idea)
    }
    if (idea.examples.some((e) => e.run === id) || shown(idea)) return
    idea.examples.push({ ...source(chat), run: id, at: now })
    this.persist(bot, state)
    // Failed auto-saves stay available for manual review. Never retry a write on a timer.
    if (shown(idea) && state.learning === 'auto') this.save(bot, idea).catch(this.deps.log)
  }

  /** Only read_file, at its least privilege, for one explicitly named small file in the Bot's own folder. */
  private async fingerprint(bot: StoredBot, item: Pending) {
    const file = item.file!
    try {
      if (/^[\\/]{2}/.test(bot.folder)) return
      const root = await lstat(bot.folder)
      const directory = root.dev + ':' + root.ino
      if (!root.isDirectory() || (item.directory && directory !== item.directory)) return
      const info = await lstat(join(bot.folder, file))
      if (!info.isFile() || info.nlink !== 1 || info.size > 48_000 || this.stopped || this.deps.readOnly()) return
      const current = this.store.getBot(bot.id)
      if (current?.order !== bot.order || current.revision !== bot.revision || !this.current(bot, item) ||
          !this.read(bot).pending.some((p) => p.id === item.id)) return
      const tool = this.deps.work({
        bot: bot.id, sid: item.sid, run: item.id, folder: bot.folder,
        guard: { access: 'ask', approve: async () => 'deny', question: async () => undefined },
        memory: { read: () => '', write: () => { throw invalid() } },
      }).find((t) => t.name === 'read_file')
      const result = await tool?.run({ path: file, lines: 2000 }, { id: item.id, signal: this.abort.signal, progress() {} })
      if (!result || result.error || result.images || /more characters on this line\]|Read on from line \d+\.$/.test(result.text)) return
      return { directory, digest: createHash('sha256').update(result.text).digest('hex') }
    } catch { return }
  }
  private async inspect(bot: StoredBot, item: Pending) {
    const fingerprint = await this.fingerprint(bot, item)
    if (this.stopped || this.deps.readOnly()) return
    const current = this.store.getBot(bot.id)
    if (current?.order !== bot.order || current.revision !== bot.revision) return
    const state = this.read(current)
    const live = state.pending.find((p) => p.id === item.id)
    if (!live || !this.current(bot, live)) return
    if (!fingerprint) state.pending = state.pending.filter((p) => p !== live)
    else if (!live.fingerprint) {
      live.directory = fingerprint.directory
      live.fingerprint = fingerprint.digest
    } else if (live.directory !== fingerprint.directory) state.pending = state.pending.filter((p) => p !== live)
    else if (live.fingerprint !== fingerprint.digest) return this.deliver(bot, state, live)
    else return
    this.persist(bot, state)
  }
  tick(): Promise<void> {
    return (this.checking ??= this.check().catch(this.deps.log).finally(() => { this.checking = undefined }))
  }
  private async check() {
    if (this.stopped || this.deps.readOnly()) return
    const enabled = this.store.db.prepare("SELECT id FROM bots JOIN settings ON settings.name='assistance.' || bots.ord").all()
    for (const { id } of enabled) {
      if (this.stopped || this.deps.readOnly()) return
      const bot = this.store.getBot(String(id))
      if (!bot) continue
      const state = this.prune(bot)
      if (!state.checkIns || !state.pending.length || !this.available(state)) continue
      for (const item of state.pending.sort((a, b) => a.due - b.due)) {
        if (this.stopped || this.deps.readOnly() || this.read(bot).revision !== state.revision) break
        if (!this.idle(item.sid)) continue
        if (item.file) await this.inspect(bot, item)
        else if (item.due <= this.deps.now() && this.deliver(bot, state, item)) break
      }
    }
  }
  private idle(sid: string) {
    return Number(this.store.getChat(sid)?.extra.snoozedUntil ?? 0) <= this.deps.now() &&
      !this.store.runsIn(['waiting', 'running'], sid).length
  }
  private available(state: State) {
    const now = this.deps.now()
    return !quiet(state, now) && state.sent.filter((at) => at > now - day).length < state.daily &&
      !state.sent.some((at) => at > now - 10 * minute)
  }
  private deliver(bot: StoredBot, state: State, item: Pending) {
    const chat = this.current(bot, item)
    const at = this.deps.now()
    if (!chat || !this.idle(item.sid) || !this.available(state) || (item.file && item.due <= at)) return false
    const text = say(item.file ? 'The file “%@” changed.' : 'Checking in about “%@”. Is this taken care of?', item.title)
    const runId = 'check-in-' + item.id
    // A crash after commit can lose a notification, never deliver the same reminder twice. Notices stay out of model context.
    this.store.tx(() => {
      state.pending = state.pending.filter((p) => p.id !== item.id)
      state.sent = [...state.sent.filter((t) => t > at - day), at]
      this.persist(bot, state)
      this.store.addMessage(item.sid, { id: 'notice-' + item.id, role: 'assistant', run: runId, text, at })
      this.store.saveChat(item.sid, { updated: at, preview: text })
    })
    const about = { agentId: bot.id, sessionKey: item.sid, sessionId: chat.sessionId }
    this.deps.host.runner.emit('chat', { ...about, checkIn: true, runId, seq: 1, state: 'final',
      message: { role: 'assistant', content: [{ type: 'text', text }], timestamp: at } })
    this.deps.host.runner.emit('sessions.changed', { ...about, action: 'end' })
    return true
  }
}
