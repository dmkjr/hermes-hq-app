import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { PrivateRecord, type SecureCipher } from './privateRecord'
import { ComposioApi, aliasName, isProject, plausibleKey, type Project } from './composioApi'
import { changed, GrantError, safeGrantError, type GatewayRecord, type Grant, type GrantKind, type ComposioPlace } from './composioGateway'
import { openAuthorizationPage } from './authorizationPage'
import { HostError } from './hqHost/types'
import type { AppMode, AppPermission, MacAccess, MacApp } from './hqHost/appAccess'
import type { GoogleKind, GoogleView } from './hqHost/googleApps'
import { record, string } from '../src/shared/identity'
type Ticket = { ticket: string; host: string }
export type State = {
  revision: string
  configured: boolean
  linked: boolean
  label: string
  multiple: boolean
  all: boolean
  grants: Grant[]
}
type Catalog = Awaited<ReturnType<ComposioApi['catalog']>>
export type AppDetail = Awaited<ReturnType<ComposioApi['detail']>> & { revision: string; permissions?: AppPermission[] }
type Result = { state?: State; catalog?: Catalog; details?: AppDetail; flow?: Ticket; message?: string; local?: MacAccess; google?: GoogleView }
export type ComposioQuery =
  | { action: 'status' }
  | { action: 'macApps'; profile?: string }
  | { action: 'macAccess'; revision: string; profile: string; kind: MacApp; on: boolean }
  | { action: 'googleAccess'; revision: string; profile: string; kind: GoogleKind; on: boolean }
  | { action: 'cancel'; ticket: string }
  | ({ revision: string } & (
      | { action: 'setup'; label: string; key?: string; profile?: string }
      | { action: 'forget' }
      | { action: 'unlink' }
      | { action: 'access'; changes: Record<string, boolean>; all: boolean }
      | { action: 'catalog'; search?: string; cursor?: string; connected?: boolean; scan?: boolean }
      | { action: 'detail'; slug: string }
      | { action: 'appPermission'; slug: string; before: string; id: string; profile: string; mode: AppMode }
      | { action: 'connect'; slug: string; alias: string; before: string }
      | { action: 'identity'; slug: string; id: string; before: string }
      | { action: 'rename'; slug: string; id: string; alias: string; before: string }
      | { action: 'disconnect'; slug: string; id: string; before: string }
      | { action: 'open'; ticket: string; host: string }
      | { action: 'check'; ticket: string }
    ))
export type ComposioOps = { composio: [ComposioQuery, Result] }
export const projectFile = (root: string, cipher: SecureCipher) =>
  new PrivateRecord(join(root, 'composio-project.bin'), cipher, isProject)
type Link = Awaited<ReturnType<ComposioApi['link']>> & {
  ticket: string
  slug: string
  expires: number
  revision: string
}
function matches(p: Project | undefined, g: GatewayRecord): p is Project {
  return (
    !!p && p.identity === g.identity && p.userId === g.shared?.userId && p.sessionId === g.shared.sessionId
  )
}
/** What HQ says of a project that a gateway shares between computers. HQ's own Bots have it to themselves. */
const words = {
  link: 'Connect the gateway’s project on this Mac first.',
  forgot: 'Forgot the key on this Mac. Bot access and connected apps are unchanged.',
  access: 'Bot access verified. Start a new chat to use the updated tools.',
}
export type ComposioWords = typeof words
const BULK_LIMIT = 479
const keyRemains = 'The Composio key remains in Vault & keys.'
const keyUnknown = 'The Composio key could not be checked. Check Vault & keys.'
type BulkItem = { profile: string; kind: GrantKind; reason: string }
function shorten(reason: string, cap: number) {
  const tail = reason.includes(keyRemains) ? keyRemains : reason.includes(keyUnknown) ? keyUnknown : ''
  const base = tail ? reason.replace(tail, '').replace(/[.\s]+$/, '') : reason
  const suffix = tail ? (base ? '. ' : '') + tail : ''
  const room = Math.max(0, cap - suffix.length)
  return (base.length > room ? base.slice(0, Math.max(0, room - 1)).trimEnd() + '…' : base) + suffix
}
function nameClause(names: string[], limit: number) {
  if (!names.length) return ''
  const suffix = ' not attempted'
  for (let keep = names.length; keep > 0; keep--) {
    const text = names.slice(0, keep).join(', ') + suffix + (keep < names.length ? ` (+${names.length - keep} more)` : '')
    if (text.length <= limit) return text
  }
  return ''
}
function bulkFailure(items: BulkItem[], isLimited: boolean) {
  const start = 'Bot access failed or could not be confirmed. '
  const next = isLimited ? 'Try again in 30 seconds to finish.' : 'Try again.'
  const labels = { failed: 'failed', unconfirmed: 'could not be confirmed', limited: 'not attempted' } as const
  const failed = items.filter((item) => item.kind !== 'limited')
  const names = items.filter((item) => item.kind === 'limited').map((item) => '@' + item.profile)
  for (const shown of [2, 1, 0]) {
    if (shown > failed.length || (!shown && !names.length)) continue
    const more = failed.length > shown ? ` (+${failed.length - shown} more)` : ''
    const room = BULK_LIMIT - start.length - next.length - more.length - 3
    const clause = nameClause(names, shown ? Math.max(0, Math.floor(room * 0.35)) - 2 : room)
    const prefixes = failed.slice(0, shown).map((item) => '@' + item.profile + ' ' + labels[item.kind] + (item.reason ? ': ' : ''))
    const used = prefixes.reduce((n, text) => n + text.length, 0) + Math.max(0, shown - 1) * 2
    const budget = room - (clause ? clause.length + (shown ? 2 : 0) : 0) - used
    if (shown && budget < shown * 8) continue
    const cap = shown ? Math.floor(budget / shown) : 0
    const entries = failed.slice(0, shown).map((item, i) => prefixes[i] + (item.reason ? shorten(item.reason, cap) : ''))
    const joined = entries.reduce((text, part) => (text ? text + (/[.!?。！？…]$/.test(text) ? ' ' : '; ') + part : part), '')
    const body = (clause ? clause + (shown ? '; ' : '') : '') + joined + more
    const text = start + body + (/[.!?。！？…]$/.test(body) ? ' ' : '. ') + next
    if (text.length < BULK_LIMIT) return text
  }
  const clause = nameClause(names, BULK_LIMIT - start.length - next.length - 2)
  return start + (clause ? clause + '. ' : '') + next
}
export class Composio {
  private busy = false
  private epoch = 0
  /** One sign-in for each caller: '' is a window, anything else the id of a phone. */
  private links = new Map<string, Link>()
  private stopCallback?: () => void
  /** Ends the sign-in of one caller, or every one. */
  private drop(caller?: string) {
    if (!caller) this.stopCallback?.()
    if (caller === undefined) this.links.clear()
    else this.links.delete(caller)
  }
  private async callback() {
    this.stopCallback?.()
    const path = '/composio/' + randomUUID()
    let host = ''
    // The callback is a return page only. An ACTIVE account from Composio is the sole proof of success.
    const server = createServer({ maxHeaderSize: 8192, headersTimeout: 10000 }, (req, res) => {
      const match = req.method === 'GET' && req.headers.host === host && req.url?.split('?')[0] === path
      res.writeHead(match ? 200 : 400, { 'content-type': 'text/plain', 'cache-control': 'no-store',
        'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'", connection: 'close' })
      res.end(match ? 'You can close this page and return to HQ Bot.' : 'Invalid sign-in return.')
      if (match) stop()
    })
    const stop = () => { clearTimeout(timer); server.close() }
    const timer = setTimeout(stop, 15 * 60000)
    timer.unref()
    this.stopCallback = stop
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    server.unref()
    const address = server.address()
    if (address && typeof address !== 'string') {
      host = '127.0.0.1:' + address.port
      return 'http://' + host + path
    }
  }
  constructor(
    private gateway: ComposioPlace,
    private api: ComposioApi,
    private file: Pick<PrivateRecord<Project>, 'read' | 'write' | 'clear' | 'check'>,
    private approve: () => Promise<void>,
    private open: (url: string) => Promise<void>,
    private writable: () => boolean,
    /** For HQ's own Bots: who they are to Composio, and what is true for them. */
    private own?: {
      user(): string
      words: ComposioWords
      permissions?(p: Project, slug: string, ids: Map<string, string>): AppPermission[]
      change?(p: Project, slug: string, id: string, profile: string, mode: AppMode): void
      disconnected?(p: Project, slug: string, id: string): void
    },
  ) {
    this.words = own?.words ?? words
  }
  private words: ComposioWords
  clear() {
    this.drop()
    this.epoch++
  }
  /** A phone was removed, or stopped waiting. */
  leave(caller: string) {
    this.drop(caller)
  }
  /** Where a phone signs in. A window never gets the address: this computer opens it there. */
  page(caller: string, ticket: string) {
    const link = this.links.get(caller)
    if (link?.ticket === ticket) return { url: link.page.url, expiresAt: link.expires }
  }
  private async state(g: GatewayRecord, stored: Project | undefined): Promise<State> {
    const grants = g.shared ? await this.gateway.access(g) : []
    const project = matches(stored, g) ? stored : undefined
    return {
      configured: !!g.shared,
      linked: !!project,
      label: project?.label ?? '',
      multiple: project?.multi ?? false,
      all: !!g.shared?.allBots,
      grants,
      revision: this.gateway.token([g, stored, grants]),
    }
  }
  // A saved all-Bots choice is matched to the same account, session and Mac.
  // Merely importing another device’s setup never opts this Mac into granting access.
  async reconcile() {
    if (this.busy || !this.writable()) return
    const p = this.file.read()
    if (!p?.allBots) return
    this.busy = true
    const epoch = this.epoch
    try {
      const g = await this.gateway.gateway()
      if (!g.shared?.allBots || !matches(p, g)) return
      const grants = await this.gateway.access(g)
      for (const row of grants.filter((x) => x.state === 'off')) {
        if (!this.writable() || epoch !== this.epoch) return
        const fresh = await this.gateway.gateway()
        if (!fresh.shared?.allBots || !matches(p, fresh)) return
        await this.gateway.apply(p, row, true).catch(() => {})
      }
    } finally {
      this.busy = false
    }
  }
  async run(q: ComposioQuery, caller = '', still?: () => void): Promise<Result> {
    if (q.action === 'macApps' || q.action === 'macAccess' || q.action === 'googleAccess' || (q.action === 'appPermission' && !this.own?.change)) throw Error(changed)
    if (q.action === 'cancel') {
      if (this.links.get(caller)?.ticket === q.ticket) this.drop(caller)
      return {}
    }
    const reading = ['status', 'catalog', 'detail'].includes(q.action)
    if (this.busy && !reading) throw Error('Wait for the current Composio change.')
    if (!reading) this.busy = true
    const epoch = this.epoch
    const guard = () => {
      if (epoch !== this.epoch || (!reading && !this.writable())) throw Error(changed)
      still?.()
    }
    const secrets = [typeof (q as { key?: unknown }).key === 'string' ? (q as { key: string }).key.trim() : '']
    try {
      guard()
      const g = await this.gateway.gateway(),
        stored = this.file.read()
      if (stored?.key) secrets.push(stored.key)
      guard()
      const current = await this.state(g, stored)
      guard()
      if (q.action === 'status') return { state: current }
      if (current.revision !== q.revision) throw Error(changed)
      const verify = async () => {
        guard()
        const live = await this.gateway.gateway()
        if (this.gateway.token(live) !== this.gateway.token(g)) throw Error(changed)
        guard()
      }
      if (q.action === 'setup') {
        this.file.check()
        const label = string(q.label).trim()
        if (!label || label.length > 80 || /[\x00-\x1f]/.test(label))
          throw Error('Give this project a short name on this Mac.')
        let key = string(q.key).trim()
        if (q.profile) {
          if (key) throw Error('Choose only one key source.')
          await this.approve()
          await verify()
          key = await this.gateway.importKey(q.profile, g)
        }
        if (!plausibleKey(key) || label.includes(key))
          throw Error('Enter a valid Composio key and a separate project name.')
        const verified = await this.api.verify(key, g.shared, matches(stored, g) && stored.multi, this.own?.user())
        await verify()
        const project: Project = {
          ...verified,
          key,
          label,
          identity: g.identity,
          allBots: matches(stored, g) && stored.allBots && verified.allBots,
        }
        if (!g.shared) await this.gateway.write(g, verified)
        guard()
        const previous = matches(stored, g) && stored.key !== key ? stored.key : ''
        this.file.write(project)
        this.drop()
        // A replaced key also has to reach the Bots that were using the old one.
        const failed: string[] = []
        for (const grant of previous ? current.grants : []) {
          if (grant.state !== 'on' && grant.state !== 'disabled') continue
          guard()
          await this.gateway.replaceKey(project, grant, previous).catch(() => failed.push('@' + grant.profile))
        }
        if (failed.length)
          throw Error('The new key is saved, but could not be updated for ' + failed.join(', ') + '. Review it in Vault & keys.')
        return { message: 'Project verified. Review which Bots can use the connected apps.' }
      }
      if (q.action === 'forget') {
        this.file.clear()
        this.drop()
        return { message: this.words.forgot }
      }
      if (q.action === 'unlink') {
        if (!g.shared || g.shared.allBots || current.grants.some((t) => t.state !== 'off'))
          throw Error('Turn off All Bots, revoke all Bot grants and resolve unavailable or conflicting servers first.')
        await verify()
        const reviewed = await this.state(g, stored)
        if (reviewed.revision !== current.revision) throw Error(changed)
        await this.gateway.write(g)
        this.file.clear()
        this.drop()
        return { message: 'Project unlinked. The accounts remain in your Composio dashboard.' }
      }
      if (!matches(stored, g)) throw Error(this.words.link)
      const p = stored
      if (q.action === 'access') {
        if (q.all && current.grants.some((g) => g.selected))
          throw Error('Turn off the selected accounts before granting access to all apps.')
        const changes = Object.entries(record(q.changes))
        if (typeof q.all !== 'boolean' || (!changes.length && q.all === current.all && q.all === p.allBots))
          throw Error('Choose a change to Bot access.')
        const requests = changes.map(([name, on]) => {
          const grant = current.grants.find((t) => t.profile === name)
          if (
            !grant ||
            typeof on !== 'boolean' ||
            (on ? grant.state !== 'off' : !['on', 'disabled'].includes(grant.state))
          )
            throw Error(changed)
          return { grant, on }
        })
        if (
          q.all &&
          current.grants.some(
            (r) =>
              r.state === 'unavailable' ||
              r.state === 'conflict' ||
              r.state === 'disabled' ||
              (q.changes[r.profile] ?? r.state === 'on') !== true,
          )
        )
          throw Error('Enable every current Bot to include future Bots.')
        await verify()
        if (g.shared?.allBots && !q.all) {
          await this.gateway.write(g, { ...g.shared, allBots: false })
          this.file.write({ ...p, allBots: false })
        }
        const failed: BulkItem[] = []
        let limited = false
        for (let index = 0; index < requests.length; index++) {
          const { grant, on } = requests[index]
          guard()
          const live = await this.gateway.gateway()
          if (!matches(p, live) || live.shared?.allBots !== (g.shared?.allBots === true && q.all))
            throw Error(changed)
          try {
            await this.gateway.apply(p, grant, on)
          } catch (e) {
            if (requests.length === 1) throw e
            const kind = e instanceof GrantError ? e.kind : 'failed'
            const stop = kind === 'limited' || (e instanceof GrantError && e.alsoLimited)
            if (stop) limited = true
            if (kind !== 'limited') failed.push({ profile: grant.profile, kind, reason: safeGrantError(e, p.key, 240) })
            if (stop) {
              for (const rest of requests.slice(index + (kind === 'limited' ? 0 : 1)))
                failed.push({ profile: rest.grant.profile, kind: 'limited', reason: '' })
              break
            }
          }
        }
        if (failed.length) throw Error(bulkFailure(failed, limited))
        guard()
        if (q.all) {
          if (!g.shared!.allBots) await this.gateway.write(g, { ...g.shared!, allBots: true })
          this.file.write({ ...p, allBots: true })
        }
        return { message: this.words.access }
      }
      if (q.action === 'catalog') {
        const catalog = await this.api.catalog(p, q.search, q.cursor, q.connected)
        guard()
        // Amortize gateway and Bot access checks when sorting a large directory.
        // Return bounded batches so an abandoned search stops making requests.
        const seen = new Set([q.cursor || ''])
        while (q.scan && catalog.next && seen.size < 5) {
          if (seen.has(catalog.next)) throw Error('Composio repeated a page. Try loading the list again.')
          seen.add(catalog.next)
          const page = await this.api.catalog(p, q.search, catalog.next, q.connected)
          guard()
          catalog.results.push(...page.results)
          catalog.next = page.next
        }
        return { catalog }
      }
      const detail = async (slug: string) => {
        const raw = await this.api.detail(p, slug)
        guard()
        const ids = new Map<string, string>()
        const accounts = raw.accounts.map((a) => {
          const hash = this.gateway.token([p.identity, p.sessionId, slug, a.id])
          ids.set(hash, a.id)
          return { ...a, id: hash }
        })
        const permissions = this.own?.permissions?.(p, slug, raw.app.noAuth ? new Map([['@app', '']]) : ids)
        return {
          ids,
          details: { ...raw, accounts, ...(permissions && { permissions }), revision: this.gateway.token([current.revision, slug, accounts, raw.app.noAuth]) },
        }
      }
      if (q.action === 'open' || q.action === 'check') {
        const f = this.links.get(caller)
        if (!f || f.ticket !== q.ticket || f.revision !== current.revision || f.expires <= Date.now())
          throw Error('The sign-in expired. Check connected accounts.')
        const flow = { ticket: f.ticket, host: f.page.host }
        if (q.action === 'open') {
          guard()
          await openAuthorizationPage(f.page, q.host, this.open)
          return { flow }
        }
        const read = await detail(f.slug)
        if (!read.details.accounts.some((a) => read.ids.get(a.id) === f.account && a.status === 'ACTIVE'))
          return { flow, message: 'Waiting for this account to connect.' }
        this.drop(caller)
        return { details: read.details, message: 'Account connected.' }
      }
      const { ids, details } = await detail(q.slug)
      if (q.action === 'detail') return { details }
      if (details.revision !== q.before) throw Error(changed)
      if (q.action === 'appPermission') {
        const account = details.app.noAuth && q.id === '@app' ? '' : ids.get(q.id)
        if (account === undefined || (!!account && (details.app.noAuth ||
          !details.accounts.some((a) => a.id === q.id && (q.mode === 'off' || a.status === 'ACTIVE'))))) throw Error(changed)
        await verify()
        const fresh = await this.state(g, stored)
        guard()
        if (fresh.revision !== current.revision || !this.own?.change) throw Error(changed)
        this.own.change(p, q.slug, account, q.profile, q.mode)
        return { message: this.words.access }
      }
      if (q.action === 'identity') {
        const account = ids.get(q.id)
        if (!account || !details.accounts.some(a => a.id === q.id && a.canIdentify && a.status === 'ACTIVE')) throw Error(changed)
        await verify()
        const label = await this.api.identity(p, q.slug, account)
        await verify()
        return { message: 'Signed in as ' + label }
      }
      const alias = q.action === 'disconnect' ? '' : aliasName(q.alias)
      if (alias && details.accounts.some((a) => a.alias === alias))
        throw Error('Use a different account name.')
      await verify()
      if (q.action === 'connect') {
        if (details.app.noAuth) throw Error('This app does not require sign-in.')
        if (details.accounts.some((a) => a.status === 'ACTIVE') && (!p.multi || !alias))
          throw Error('Choose a new account name or disconnect the current account first.')
        if (!p.multi && alias) throw Error('This session only supports one account per app.')
        this.drop(caller)
        // A phone can't come back to a page on this computer.
        const callback = caller ? undefined : await this.callback().catch(() => undefined)
        guard()
        const link = await this.api.link(p, q.slug, alias, callback).catch(error => {
          if (!caller) this.stopCallback?.()
          throw error
        })
        guard()
        const ticket = randomUUID()
        const entry = {
          ...link,
          ticket,
          slug: q.slug,
          expires: Date.now() + 15 * 60000,
          revision: current.revision,
        }
        this.links.set(caller, entry)
        return { flow: { ticket, host: link.page.host } }
      }
      const account = ids.get(q.id)
      if (!account) throw Error(changed)
      if (q.action === 'disconnect') {
        await this.api.disconnect(p, account)
        this.own?.disconnected?.(p, q.slug, account)
      }
      else if (q.action === 'rename') await this.api.rename(p, account, alias)
      else throw Error(changed)
      const next = (await detail(q.slug)).details
      const result = next.accounts.find((a) => a.id === q.id)
      if (q.action === 'disconnect' ? !!result : result?.alias !== alias)
        throw Error('The account change could not be verified. Refresh to check it.')
      return {
        message: q.action === 'disconnect' ? 'Account disconnected.' : 'Account name saved.',
        details: next,
      }
    } catch (error) {
      // A phone that was removed, or a Bot it may not change, has a sentence of its own.
      if (error instanceof HostError) throw error
      throw Error(safeGrantError(error, secrets, 479))
    } finally {
      if (!reading) this.busy = false
    }
  }
}
