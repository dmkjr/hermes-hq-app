import { hqAccess, type HQAccess, type HQBotDraft, type HQChatSkill, type HQModelChoice } from '../../src/shared/hqHost'
import { string } from '../../src/shared/identity'
import type { HostStore, StoredBot } from './store'
import { HostError, type DriverRegistry, type Fields, type HostPhone } from './types'

// Bots from a phone. Windows change Bots with desktop actions, where Full access asks in a dialog of the system's. A phone
// asks for Face ID or its passcode itself, so here it must say that it did, and this Mac always tells the person.

/** The phone behind a request, as in `host.ts`. */
export type PhoneCaller = {
  phone: HostPhone
  here(): void
  check(bot: string, sid?: string): void
}
type Change = Partial<Pick<StoredBot, 'name' | 'instructions' | 'access' | 'autoApprove' | 'model' | 'avatar' | 'emoji'>>
type Notes = { text: string; revision: string; limit: number }
/** What the host lends. Each part checks again what it is given. */
type Deps = {
  store: Pick<HostStore, 'bots' | 'getBot'>
  drivers: Pick<DriverRegistry, 'get'>
  bot(id: unknown): StoredBot
  /** `copyOf` also takes over which skills are on. */
  create(draft: HQBotDraft, more: { emoji?: string; description?: string; avatar?: string; copyOf?: string }): StoredBot
  save(id: string, revision: number, change: Change): StoredBot
  /** `still` is asked again once the Bot's replies have stopped. */
  remove(id: string, still: () => void): Promise<void>
  /** Whether this phone may use Bots with Full access, as it is now. */
  full(phone: string): boolean
  avatar(picture: string): Promise<string>
  emit(event: string, payload: Fields): void
  now(): number
  notes: { get(id: string): Notes; save(id: string, revision: unknown, text: unknown): Notes }
  about: { get(): Notes; save(revision: unknown, text: unknown): Notes }
}

const limits = { name: 80, instructions: 100_000, avatar: 3 * 1024 * 1024 }
const picture = /^data:image\/(?:jpeg|png|gif|webp);base64,[a-z0-9+/]+=*$/i
const invalid = (message: string) => new HostError('INVALID_REQUEST', message)
export const confirmRequired = () => new HostError('CONFIRM_REQUIRED', 'Confirm that it is you first.', { code: 'CONFIRM_REQUIRED' })
export const fullAccess = () =>
  new HostError('FULL_ACCESS', 'This Bot has Full access, so a phone can only read it and stop it. Use it on your Mac.', { code: 'FULL_ACCESS' })
const wireEffort = (effort?: string) => (effort === 'none' ? 'off' : effort || null)
const rank = (access: HQAccess) => hqAccess.indexOf(access)
export const emojiOf = (value: unknown) => Array.from(string(value).trim()).slice(0, 8).join('')
/** Windows use the page of the Bot, which asks with a system dialog. */
export function checkWindow(p: Fields) {
  if (['access', 'confirmFullAccess', 'autoApprove', 'confirmAutoApprove', 'instructions'].some((name) => p[name] !== undefined)) throw invalid('Change this on the Bot’s page in HQ.')
}

export class PhoneBots {
  constructor(private readonly deps: Deps) {}

  async get(p: Fields, by: PhoneCaller): Promise<Fields> {
    for (;;) {
      const { avatar } = this.deps.bot(p.agentId)
      const small = await this.deps.avatar(avatar)
      // The revision must belong to everything that is shown with it.
      const bot = this.deps.bot(p.agentId)
      if (bot.avatar !== avatar) continue
      return {
        agentId: bot.id, name: bot.name, description: bot.description, emoji: bot.emoji, avatar: small,
        model: bot.model ? bot.model.provider + '/' + bot.model.model : '', thinkingLevel: wireEffort(bot.model?.effort),
        instructions: bot.instructions, instructionsLimit: limits.instructions, access: bot.access, autoApprove: !!bot.autoApprove, revision: bot.revision,
        ...(this.barred(bot, by) ? { phone: 'read' } : {}),
      }
    }
  }
  create(p: Fields, by: PhoneCaller): Fields {
    const access = this.access(p.access) ?? 'ask'
    const autoApprove = this.automatic(p, access)
    if (access === 'full') this.confirmed(p, by)
    const model = this.model(p, this.deps.store.bots()[0]?.model)
    if (!model) throw invalid('Choose a model for this Bot.')
    const bot = this.deps.create(
      { name: string(p.name), instructions: string(p.instructions), access, autoApprove, model },
      { emoji: emojiOf(p.emoji), ...(p.avatar == null ? {} : { avatar: this.picture(p.avatar) }) },
    )
    if (access === 'full') this.gave(bot, by)
    return { ok: true, agentId: bot.id, name: bot.name, revision: bot.revision }
  }
  update(p: Fields, by: PhoneCaller): Fields {
    const bot = this.deps.bot(p.agentId)
    const access = this.access(p.access)
    const autoApprove = this.automatic(p, access ?? bot.access)
    const changes = ['name', 'emoji', 'avatar', 'model', 'thinkingLevel', 'instructions', 'access', 'autoApprove'].filter((name) => p[name] !== undefined)
    if (!changes.length) throw invalid('Choose what to change.')
    // Whoever sees a Bot that may do too much can always hold it back.
    const lower = access !== undefined && rank(access) < rank(bot.access)
    if (!lower || changes.length > 1) by.check(bot.id)
    const raised = (access === 'full' && bot.access !== 'full') || (autoApprove === true && !bot.autoApprove)
    if (raised) this.confirmed(p, by)
    const model = p.model !== undefined || p.thinkingLevel !== undefined ? this.model(p, bot.model) : undefined
    const saved = this.deps.save(bot.id, p.expectedRevision as number, {
      ...(p.name === undefined ? {} : { name: string(p.name) }),
      ...(p.emoji === undefined ? {} : { emoji: emojiOf(p.emoji) }),
      ...(p.avatar === undefined ? {} : { avatar: p.avatar === null ? '' : this.picture(p.avatar) }),
      ...(p.instructions === undefined ? {} : { instructions: string(p.instructions) }),
      ...(model ? { model } : {}),
      ...(access === undefined ? {} : { access }),
      ...(autoApprove === undefined ? {} : { autoApprove }),
    })
    if (raised) this.gave(saved, by, bot.name)
    return { ok: true, agentId: saved.id, revision: saved.revision }
  }
  /** For windows as well. A copy never gets Full access: nobody was asked. */
  duplicate(p: Fields, by?: PhoneCaller): Fields {
    const bot = this.deps.bot(p.agentId)
    by?.check(bot.id)
    if (p.name !== undefined && typeof p.name !== 'string') throw invalid('Choose a name of up to ' + limits.name + ' characters.')
    if (!bot.model) throw invalid('Choose a model for this Bot.')
    const { emoji, description, avatar, instructions, model } = bot
    const access = bot.access === 'full' ? 'ask' : bot.access
    const made = this.deps.create({ name: p.name ?? this.nextName(bot.name), instructions, access, model }, { emoji, description, avatar, copyOf: bot.id })
    return { ok: true, agentId: made.id, name: made.name, revision: made.revision, access }
  }
  /** The folder stays on this Mac. */
  async remove(p: Fields, by: PhoneCaller): Promise<Fields> {
    const { id } = this.deps.bot(p.agentId)
    const still = () => {
      by.here()
      by.check(id)
    }
    still()
    await this.deps.remove(id, still)
    return { ok: true, agentId: id }
  }

  notes(p: Fields): Fields {
    const { id } = this.deps.bot(p.agentId)
    return { ...this.deps.notes.get(id), agentId: id }
  }
  saveNotes(p: Fields, by: PhoneCaller): Fields {
    const { id } = this.deps.bot(p.agentId)
    by.check(id)
    return { ...this.deps.notes.save(id, p.revision, p.text), agentId: id }
  }
  about(by: PhoneCaller): Fields {
    return { ...this.deps.about.get(), canSave: !this.everyone(by) }
  }
  saveAbout(p: Fields, by: PhoneCaller): Fields {
    if (this.everyone(by)) throw fullAccess()
    return { ...this.deps.about.save(p.revision, p.text), canSave: true }
  }
  /** Every Bot reads what stands there, so one with Full access closes it for a phone that may not use that Bot. */
  private everyone(by: PhoneCaller) {
    return this.deps.store.bots().some((bot) => this.barred(bot, by))
  }

  private barred(bot: StoredBot, by: PhoneCaller) {
    return bot.access === 'full' && !this.deps.full(by.phone.id)
  }
  private access(value: unknown): HQAccess | undefined {
    if (value === undefined) return
    if (!hqAccess.includes(value as HQAccess)) throw invalid('Choose what this Bot may do.')
    return value as HQAccess
  }
  private automatic(p: Fields, access: HQAccess) {
    if (p.autoApprove === undefined) return
    if (typeof p.autoApprove !== 'boolean' || (p.autoApprove && access !== 'full')) throw invalid('Auto-approval requires Full access.')
    return p.autoApprove
  }
  private confirmed(p: Fields, by: PhoneCaller) {
    if (!this.deps.full(by.phone.id)) throw fullAccess()
    if (p.confirmFullAccess !== true || (p.autoApprove === true && p.confirmAutoApprove !== true)) throw confirmRequired()
  }
  /** `before` is what the person here knows the Bot by. A new name must not hide which one it is. */
  private gave(bot: StoredBot, { phone }: PhoneCaller, before = bot.name) {
    this.deps.emit('hq.access.changed', { kind: 'bot', ...(bot.autoApprove && { autoApprove: true }), phone: { id: phone.id, name: phone.name }, agentId: bot.id, name: before, ...(before === bot.name ? {} : { renamed: bot.name }), at: this.deps.now() })
  }
  /** A level belongs to the model it was chosen for. */
  private model(p: Fields, before?: HQModelChoice): HQModelChoice | undefined {
    let next = before
    if (p.model !== undefined) {
      const [, provider, model] = /^([^/\s\u0000-\u001f\u007f]+)\/([^]+)$/.exec(string(p.model).trim()) ?? []
      if (!provider || string(p.model).length > 400) throw invalid('Choose an available model.')
      if (provider !== before?.provider || model !== before.model) {
        if (!this.deps.drivers.get(provider)) throw invalid('Choose an available model.')
        next = { provider: provider as HQModelChoice['provider'], model }
      }
    }
    if (p.thinkingLevel === undefined) return next
    const level = p.thinkingLevel === null ? '' : string(p.thinkingLevel)
    if (level ? !/^[a-z]{1,20}$/.test(level) : p.thinkingLevel !== null) throw invalid('Choose an available reasoning effort.')
    if (!next) throw invalid('Choose a model for this Bot.')
    return { provider: next.provider, model: next.model, ...(level ? { effort: level === 'off' ? 'none' : level } : {}) }
  }
  private picture(value: unknown) {
    const avatar = string(value)
    if (avatar.length >= limits.avatar || !picture.test(avatar)) throw invalid('Choose a JPEG, PNG, GIF or WebP picture under 2 MB.')
    return avatar
  }
  private nextName(name: string) {
    const taken = new Set(this.deps.store.bots().map((bot) => bot.name.toLowerCase()))
    for (let i = 2; ; i++) {
      const end = ' ' + i
      let start = ''
      // Never half of a sign that takes two places.
      for (const sign of name) if (start.length + sign.length + end.length <= limits.name) start += sign
        else break
      const next = start.trimEnd() + end
      if (!taken.has(next.toLowerCase())) return next
    }
  }
}

// --------------------------------------------------- Methods the service adds

type Method = { scope: 'read' | 'write'; readOnly?: boolean; run(p: Fields, by?: PhoneCaller): unknown }
type Skills = {
  forPhone(bot: string): Promise<HQChatSkill[]>
  setBot(name: unknown, bot: string, on: boolean, revision: unknown, still: () => void): Promise<HQChatSkill>
}
type Host = { bots: { get(id: string): { id: string } | undefined }; runner: { emit(event: string, payload: Fields): void } }

/** Which skills a Bot may use. Making, changing and deleting them stays on the Mac. */
export function skillMethods(host: Host, skills: Skills): Record<string, Method> {
  const known = (id: unknown) => {
    const bot = host.bots.get(string(id))
    if (!bot) throw new HostError('NOT_FOUND', 'This Bot is no longer available. Refresh Bots and try again.')
    return bot.id
  }
  return {
    'hq.skills.list': { scope: 'read', run: async (p) => ({ skills: await skills.forPhone(known(p.agentId)) }) },
    'hq.skills.set': {
      scope: 'write',
      run: async (p, by) => {
        const agentId = known(p.agentId)
        const still = () => {
          by?.here()
          known(agentId)
          by?.check(agentId)
        }
        still()
        const skill = await skills.setBot(p.name, agentId, p.on === true, p.revision, still)
        host.runner.emit('agents.changed', { action: 'updated', agentId })
        return { skill }
      },
    },
  }
}
/** Lets the calling phone, and never another one, use Bots with Full access. Giving it up always works. */
export function fullMethod(deps: {
  confirm(phone: string, name: string): Promise<boolean>
  cancel?(phone: string): void
  is(phone: string): boolean
  set(phone: string, full: boolean): void
  checkWritable(): void
  emit(event: string, payload: Fields): void
  now(): number
}): Record<string, Method> {
  return {
    'hq.phone.full': {
      scope: 'write',
      readOnly: true,
      run: async (p, by) => {
        const { id, name } = by!.phone
        const full = p.on === true
        if (full) {
          deps.checkWritable()
          if (p.confirm !== true) throw confirmRequired()
        }
        if (!full) deps.cancel?.(id)
        if (deps.is(id) === full) return { full }
        if (full) {
          // A paired device's own assertion about Face ID cannot authorize itself.
          if (!(await deps.confirm(id, name))) throw new HostError('CANCELLED', 'Allow Full access in Settings → Phones on your Mac.')
          by!.here()
          deps.checkWritable()
        }
        deps.set(id, full)
        if (full) deps.emit('hq.access.changed', { kind: 'phone', phone: { id, name }, at: deps.now() })
        return { full }
      },
    },
  }
}
