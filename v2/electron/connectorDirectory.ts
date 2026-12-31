import { gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import picked from '../src/shared/pickedConnectors.json'
import blocked from '../src/shared/blockedConnectors.json'
import known from '../src/shared/composioDirectory.json'
import { record, string } from '../src/shared/identity'
import { indexConnector, searchConnectors, serverName, type Connector, type IndexedConnector } from '../src/shared/connectorSearch'
import type { ServiceRpc } from './mcpAccounts'
import { AppLogos } from './appLogos'

/** A connector a Bot already has, matched to the list by its web address. */
export type InstalledConnector = { server: string; name: string; description: string; host: string; url: string; picked: boolean }
export type DirectoryQuery =
  | { action: 'search'; query: string; limit: number }
  | { action: 'installed'; profile: string }
  | { action: 'add'; profile: string; url: string }
  /** The picture for a connector on the list, or for an app HQ knows by its slug. */
  | { action: 'logo'; url: string }
  | { action: 'logo'; slug: string }
type DirectoryReply = {
  total?: number
  results?: Connector[]
  installed?: InstalledConnector[]
  /** Added: the server's name, and whether it still needs a sign-in. */
  server?: string
  signIn?: boolean
  logo?: string
}
export type ConnectorDirectoryOps = { connectorDirectory: [DirectoryQuery, DirectoryReply] }

const address = (url: string) => url.replace(/\/+$/, '')
const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')
const names = new Set([
  ...Object.keys(known).map((slug) => plain(slug).replace(/mcp$/, '')),
  ...picked.apps.map((app) => plain(app.slug)),
  ...Object.keys(picked.reserved),
  'composio', 'shop',
])

export class ConnectorDirectory {
  private list?: Promise<{ rows: IndexedConnector[]; byAddress: Map<string, IndexedConnector> }>
  constructor(
    private rpc: ServiceRpc,
    private file = join(__dirname, 'connectorDirectory.json.gz'),
    private logos = new AppLogos(),
  ) {}
  private load() {
    this.list ??= (async () => {
      const { apps } = JSON.parse((await promisify(gunzip)(await readFile(this.file))).toString()) as {
        apps: [name: string, description: string, url: string, sse?: number, icon?: string][]
      }
      const off = blocked.hosts as string[]
      const rows = apps
        .filter(([, , url]) => !off.some((host) => ('.' + new URL(url).hostname).endsWith('.' + host)))
        .map(([name, description, url, , icon]) => indexConnector({ name, description, url, icon }))
      return { rows, byAddress: new Map(rows.map((row) => [address(row.url), row])) }
    })()
    this.list.catch(() => (this.list = undefined))
    return this.list
  }
  private async servers(profile: string) {
    const reply = record(await this.rpc(profile, 'mcp.servers.list', { profile }))
    if (!Array.isArray(reply.servers)) throw Error('This gateway does not list connectors.')
    return reply.servers.map(record)
  }
  async run(q: DirectoryQuery): Promise<DirectoryReply> {
    if (q.action === 'search') {
      if (typeof q.query !== 'string' || q.query.length > 200) throw Error('Try a shorter search.')
      if (!picked.showCommunity) return { total: 0, results: [] }
      const { rows } = await this.load()
      const found = searchConnectors(rows, q.query, Math.min(Math.max(1, Number(q.limit) || 1), 300))
      return { total: found.total, results: found.rows }
    }
    if (q.action === 'logo') {
      // Only pictures the list names, so a page can't make the app read any address it likes.
      if ('url' in q) return { logo: await this.logos.get((await this.load()).byAddress.get(address(string(q.url)))?.icon) }
      return { logo: await this.logos.app(string(q.slug)) }
    }
    if (q.action === 'installed') {
      const servers = await this.servers(q.profile)
      const { byAddress } = await this.load()
      return {
        installed: servers.flatMap((server) => {
          const url = string(server.url)
          const app = picked.apps.find((row) => address(row.url) === address(url))
          const row = app ?? byAddress.get(address(url))
          if (!row || server.source !== 'config') return []
          return [{ server: string(server.name), name: row.name, description: row.description, host: new URL(url).hostname, url: row.url, picked: !!app }]
        }),
      }
    }
    // Only addresses on the list can be added here. Anything else goes through the Bot's own server settings.
    const app = picked.apps.find((row) => row.url === q.url)
    const row = app ?? (picked.showCommunity ? await this.load() : undefined)?.byAddress.get(address(string(q.url)))
    if (!row) throw Error('This connector is no longer on the list. Refresh and try again.')
    const { profile } = q
    const servers = await this.servers(profile)
    if (servers.some((server) => address(string(server.url)) === address(row.url)))
      throw Error('This Bot already has this connector. Refresh to see it.')
    const taken = servers.map((server) => string(server.name))
    const name = app
      ? serverName(app.slug, app.url, taken, () => false)
      : serverName(row.name, row.url, taken, (id) => names.has(id))
    const add = async (oauth: boolean) => {
      const saved = record(await this.rpc(profile, 'mcp.servers.add', {
        profile, name, config: { url: row.url, ...(oauth ? { auth: 'oauth' } : {}) },
      }, 60000).catch(() => undefined))
      if (saved.ok !== true) throw Error('Hermes could not add this app. Refresh and try again.')
    }
    const remove = () => this.rpc(profile, 'mcp.servers.remove', { profile, name }).catch(() => {})
    if (app && !('open' in app)) {
      await add(true)
      return { server: name, signIn: true }
    }
    // The list doesn't say who needs a sign-in, so let Hermes try without one first.
    await add(false)
    const tried = record(await this.rpc(profile, 'mcp.servers.test', { profile, name, refresh: true }, 60000)
      .catch(() => ({ ok: false })))
    if (tried.ok === true) return { server: name, signIn: false }
    await remove()
    if (tried.oauth_needed !== true && !/\b401\b|authentication required|unauthorized/i.test(string(tried.error)))
      throw Error('This connector isn’t answering right now. Nothing was added.')
    await add(true)
    return { server: name, signIn: true }
  }
}
