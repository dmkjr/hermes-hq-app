import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { canImport, hermesEmpty, type HermesReview, type HermesSelection } from '../../src/shared/hermesImport'
import type { HQBotDraft } from '../../src/shared/hqHost'
import { record, string } from '../../src/shared/identity'
import { directories, distinctRoots, localPath, statIfPresent } from './backupFiles'
import { firstTitle, type HQHost } from './host'
import { profileFolders, readHermes, type Source } from './hermesSource'
import type { HostJobs } from './jobs'
import { skillLimits } from './skills'
import { realPlace } from './policy'
import { HostError, type Fields, type HostPhone } from './types'

type Core = { host: HQHost; jobs: HostJobs }
type CreatedSkill = { folder: string; dev: number; ino: number }
type Ticket = { path: string; owner: string; until: number; revision?: string }
type Caller = { phone: HostPhone; here(): void }
const hash = (data: string) => createHash('sha256').update(data).digest('hex')
const invalid = (message: string) => new HostError('INVALID_REQUEST', message)
const again = () => invalid('Choose the Hermes profile again and review what to copy.')
const changed = () => new HostError('CONFLICT', 'The profile or available skills changed. Review the import again.')
const unsafe = () => invalid('Choose the original Hermes folder or a profile inside its profiles folder. HQ skips links.')
const failure = () => invalid('HQ couldn’t save the import. Check free space and folder permissions, then review again.')
const receipt = (path: string) => 'hermes.import.' + hash(path.normalize('NFC').toLowerCase())
function duplicate({ host }: Core, key: string) {
  // The ordinal never goes to another Bot, even if it takes the same name.
  if (host.store.db.prepare('SELECT 1 FROM settings s JOIN bots b ON b.ord=s.value WHERE s.name=?').get(key))
    throw new HostError('CONFLICT', 'This Hermes profile already has a Bot in HQ. Open it in Bots.')
}

export class HermesImport {
  private readonly tickets = new Map<string, Ticket>()
  private picking = false
  constructor(private readonly dir: string, private readonly folders: string) {}
  private get skills() { return localPath(join(dirname(this.folders), 'Skills')) }
  clear() { this.tickets.clear() }

  private checkDestination() {
    for (const dest of [this.dir, this.folders, this.skills]) {
      if (realPlace(localPath(dest)).normalize('NFC') !== localPath(dest).normalize('NFC')) throw unsafe()
    }
  }

  /** Paths can only arrive from the system picker. The receiving window or phone gets short-lived random names. */
  async choose(owner: string, picker: () => Promise<string | undefined>) {
    if (this.picking) throw again()
    this.picking = true
    try {
      const chosen = await picker()
      if (!chosen) return
      this.checkDestination()
      const { profiles, skipped } = await profileFolders(chosen)
      const until = Date.now() + 15 * 60_000
      for (const [id, entry] of this.tickets) if (entry.until <= Date.now() || entry.owner === owner) this.tickets.delete(id)
      return { skipped, profiles: profiles.map(({ name, main, path }) => {
        distinctRoots({ dir: this.dir, folders: dirname(this.folders), file: path })
        const ticket = randomUUID()
        this.tickets.set(ticket, { path, owner, until })
        return { ticket, name, main }
      }) }
    } catch (e) {
      if (e instanceof HostError) throw e
      throw unsafe()
    } finally { this.picking = false }
  }

  private lookup(owner: string, id: unknown) {
    const ticket = this.tickets.get(string(id))
    if (!ticket || ticket.owner !== owner || ticket.until <= Date.now()) throw again()
    return ticket
  }
  private async scan(owner: string, query: Fields, core?: Core) {
    const { ticket, history } = query
    if (typeof ticket !== 'string' || typeof history !== 'boolean') throw again()
    const entry = this.lookup(owner, ticket)
    const key = receipt(entry.path)
    if (core) duplicate(core, key)
    try {
      this.checkDestination()
      const taken = new Set<string>()
      let count = 0
      if (await statIfPresent(this.skills)) {
        await directories(this.skills)
        for (const row of readdirSync(this.skills, { withFileTypes: true })) {
          taken.add(row.name.toLowerCase())
          if (!row.name.startsWith('.') && (row.isDirectory() || row.isSymbolicLink())) count++
        }
      }
      // An old file could have been removed outside HQ, leaving a grant to its name.
      if (core) for (const row of core.host.store.db.prepare('SELECT DISTINCT skill FROM skill_bots').all()) taken.add(string(row.skill))
      const data = await readHermes(entry.path, history, taken, skillLimits.skills - count)
      const revision = hash(JSON.stringify([ticket, history, data]))
      const review: HermesReview = {
        ticket, revision, history, instructions: data.instructions.length, notes: data.notes.length,
        skills: data.skills.map(s => s.name), schedules: data.schedules.map(s => s.name),
        chats: data.chats.length, messages: data.chats.reduce((n, chat) => n + chat.lines.length, 0), warnings: data.warnings,
      }
      return { key, data, review, entry }
    } catch { throw unsafe() }
  }

  async review(owner: string, query: Fields, core?: Core) {
    const { review, entry } = await this.scan(owner, query, core)
    entry.revision = review.revision
    return review
  }

  /** Re-read the exact material, never accept import text, a folder, grants or a schedule from the client. */
  async prepare(owner: string, value: unknown, core?: Core) {
    const q = record(value)
    const ticket = this.lookup(owner, q.ticket)
    if (!ticket.revision || ticket.revision !== q.revision ||
        ['instructions', 'notes', 'skills', 'schedules', 'history'].some(key => typeof q[key] !== 'boolean')) throw again()
    const pick = q as HermesSelection
    const { data, key, review } = await this.scan(owner, q, core)
    if (review.revision !== pick.revision) throw changed()
    if (!canImport(review, pick)) throw invalid(hermesEmpty)
    return (destination: Core, draft: HQBotDraft) => {
      if (this.lookup(owner, pick.ticket).revision !== pick.revision) throw changed()
      duplicate(destination, key)
      const created: CreatedSkill[] = []
      const notify: (() => void)[] = []
      try {
        this.checkDestination()
        const bot = destination.host.bots.create({
          name: draft.name, model: draft.model, access: 'ask', instructions: pick.instructions ? data.instructions : '',
        }, id => {
          const { store } = destination.host
          const made = store.getBot(id)!
          if (localPath(made.folder).normalize('NFC') !== realpathSync(made.folder).normalize('NFC')) throw unsafe()
          store.db.prepare('INSERT OR REPLACE INTO settings(name,value) VALUES(?,?)').run(key, String(made.order))
          if (pick.notes) store.saveMemory(id, data.notes, Date.now())
          if (pick.history) saveChats(destination.host, id, data.chats)
          if (pick.schedules) for (const schedule of data.schedules)
            notify.push(destination.jobs.importPaused(id, schedule))
          if (pick.skills) publishSkills(destination.host, this.skills, data.skills, created)
        })
        // One picker consent is good for one Bot, including when it came from a paired device.
        for (const [id, entry] of this.tickets) if (entry.owner === owner) this.tickets.delete(id)
        for (const announce of notify) {
          try { announce() } catch { /* Already committed. */ }
        }
        return bot
      } catch (error) {
        // No recursive deletion. Only remove this attempt's own, exclusively created files.
        for (const { folder, dev, ino } of created) {
          try {
            if (realpathSync(folder) !== folder) continue
            const stat = lstatSync(join(folder, 'SKILL.md'))
            if (stat.dev !== dev || stat.ino !== ino || !stat.isFile()) continue
            unlinkSync(join(folder, 'SKILL.md'))
            rmdirSync(folder)
          } catch { /* Never touch other contents. */ }
        }
        throw error instanceof HostError ? error : failure()
      }
    }
  }

  /** A paired device needs a separate picker on the Mac, and cannot borrow the desktop's tickets. */
  phoneMethods(core: Core, choose: (name: string) => Promise<string | undefined>, writable: () => void,
    draft: (value: unknown) => HQBotDraft) {
    const owner = (by?: Caller) => {
      if (!by) throw again()
      by.here()
      writable()
      return 'phone/' + by.phone.id
    }
    return {
      'hq.hermes.choose': { scope: 'admin', run: async (_: Fields, by?: Caller) =>
        await this.choose(owner(by), () => choose(by!.phone.name)) ?? {} },
      'hq.hermes.review': { scope: 'admin', run: (q: Fields, by?: Caller) => this.review(owner(by), q, core) },
      'hq.hermes.create': { scope: 'admin', run: async (q: Fields, by?: Caller) => {
        const make = await this.prepare(owner(by), q, core)
        const model = string(q.model)
        const slash = model.indexOf('/')
        if (slash < 1) throw invalid('Choose a model for this Bot.')
        const bot = draft({ name: q.name, model: { provider: model.slice(0, slash), model: model.slice(slash + 1), effort: q.thinkingLevel } })
        owner(by)
        return { ok: true, agentId: make(core, bot).id }
      } },
    } as const
  }
}

/** Publish only a fresh SKILL.md. No enabling rows, no overwrites, no source filenames used as subpaths. */
function publishSkills(host: HQHost, root: string, skills: Source['skills'], created: CreatedSkill[]) {
  if (!skills.length) return
  mkdirSync(root, { recursive: true, mode: 0o700 })
  if (realpathSync(root).normalize('NFC') !== root.normalize('NFC') || lstatSync(root).isSymbolicLink()) throw unsafe()
  const present = new Set(readdirSync(root).filter(s => !s.startsWith('.')).map(s => s.toLowerCase()))
  if (present.size + skills.length > skillLimits.skills) throw changed()
  for (const { name, text } of skills) {
    if (present.has(name) || host.store.db.prepare('SELECT 1 FROM skill_bots WHERE skill=?').get(name)) throw changed()
    const folder = join(root, name)
    mkdirSync(folder, { mode: 0o700 })
    const file = openSync(join(folder, 'SKILL.md'), 'wx', 0o600)
    try {
      const { dev, ino } = fstatSync(file)
      created.push({ folder, dev, ino })
      writeFileSync(file, text)
    } finally { closeSync(file) }
  }
}

function saveChats(host: HQHost, bot: string, chats: Source['chats']) {
  for (const { title, lines } of chats) {
    const sid = 'agent:' + bot + ':hq-' + randomUUID()
    const last = lines.at(-1)!
    const label = firstTitle(title || lines[0].text)
    host.store.addChat({ sid, bot, kind: 'side', label }, lines[0].at)
    for (const line of lines) host.store.addMessage(sid, { ...line, web: true, apps: true, id: randomUUID(), run: randomUUID() })
    host.store.saveChat(sid, { preview: firstTitle(last.text), updated: last.at })
  }
}
