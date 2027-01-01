import { randomBytes } from 'node:crypto'
import { authorizationPage } from './authorizationPage'
import { responseJSON } from './gatewayHttp'
import { record, string } from '../src/shared/identity'
import { maskSecrets } from '../src/shared/maskSecrets'

const backend = 'https://backend.composio.dev'
const sessions = '/api/v3.1/tool_router/session'
const invalid = 'Composio returned an unexpected response. Check your project and try again.'
const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,199}$/.test(v)
const clean = (s: unknown) => maskSecrets(string(s)).slice(0, 450)
export const plausibleKey = (key: unknown): key is string =>
  typeof key === 'string' && /^[a-zA-Z0-9_.-]{8,256}$/.test(key)
export type Connection = { userId: string; sessionId: string; allBots: boolean }
export type Project = Connection & {
  url: string
  multi: boolean
  key: string
  label: string
  identity: string
}
export type Toolkit = {
  slug: string
  alias?: string
  name: string
  description: string
  noAuth: boolean
  status: string
  custom: boolean
}
export type AppAccount = { canIdentify?: boolean; id: string; status: string; alias: string; created: string }
export function serviceLink(s: unknown) {
  const page = authorizationPage(s)
  if (!/^(?:[a-z0-9-]+\.)*composio\.dev$/.test(page.host))
    throw Error('Composio did not supply a trusted address.')
  return page
}
export function sessionId(s: unknown) {
  try {
    const { url } = serviceLink(s),
      link = new URL(url)
    if (link.search || link.hash) return
    return link.pathname.match(/^\/(?:api\/)?tool_router\/(?:v\d+\/)?([\w.-]+)\/mcp\/?$/)?.[1]
  } catch {
    return
  }
}
export function connection(value: unknown): Connection | undefined {
  if (value == null) return
  const { userId, sessionId, allBots } = record(value)
  if (!id(userId) || !id(sessionId))
    throw Error('The gateway’s Composio record is incomplete. Check the project on the host.')
  return { userId, sessionId, allBots: allBots === true }
}
export function isProject(raw: unknown): raw is Project {
  const p = record(raw)
  return (
    !!connection(p) &&
    plausibleKey(p.key) &&
    sessionId(p.url) === p.sessionId &&
    typeof p.identity === 'string' &&
    typeof p.label === 'string' &&
    typeof p.multi === 'boolean'
  )
}
function identifier(value: unknown) {
  if (!id(value)) throw Error('Choose an available Composio app or account.')
  return value
}
function items(body: Record<string, unknown>) {
  if (!Array.isArray(body.items)) throw Error(invalid)
  return body.items.map(record)
}
export function aliasName(s: string) {
  const alias = string(s).toLowerCase().replace(/[^a-z0-9_\s-]/g, '').replace(/[_\s-]+/g, '-')
    .replace(/^-/, '').slice(0, 32).replace(/-$/, '')
  if (string(s).trim() && !alias) throw Error('Enter an account name with letters or numbers.')
  return alias
}
const identities = new Map<string, [string, Record<string, string>]>([
  ['googledrive', ['GOOGLEDRIVE_GET_ABOUT', { fields: 'user' }]],
  ['notion', ['NOTION_GET_ABOUT_ME', {}]],
  ['clickup', ['CLICKUP_GET_AUTHORIZED_USER', {}]],
  ['salesforce', ['SALESFORCE_GET_USER_INFO', {}]],
  ['gmail', ['GMAIL_GET_PROFILE', { user_id: 'me' }]],
  ['googlecalendar', ['GOOGLECALENDAR_GET_CALENDAR', { calendar_id: 'primary' }]],
  ['linear', ['LINEAR_GET_CURRENT_USER', {}]],
  ['outlook', ['OUTLOOK_OUTLOOK_GET_PROFILE', { user_id: 'me' }]],
  ['github', ['GITHUB_GET_THE_AUTHENTICATED_USER', {}]],
])
class CallbackRejected extends Error {}
/** `status` is 0 when nobody can tell whether the request arrived. */
export class ServiceError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}
/** One action of an app, as Composio describes it. None of it is to be trusted. */
export type AppTool = {
  slug: string
  toolkit: string
  app: string
  name: string
  description: string
  tags: string[]
  schema: Record<string, unknown>
  noAuth: boolean
}
export type AppTask = { slug: string; toolkit: string; description: string; schema?: Record<string, unknown> }
export type AppAnswer = { result: string; data: unknown; error: unknown }
export class ComposioApi {
  constructor(private fetcher: typeof fetch = (...args) => fetch(...args)) {}
  private async send(
    key: string,
    path: string,
    query?: Record<string, string>,
    method = 'GET',
    body?: unknown,
    signal: AbortSignal = AbortSignal.timeout(25000),
  ) {
    if (!plausibleKey(key)) throw Error('Enter a project API key from Composio.')
    const url = new URL(backend + path)
    if (query) url.search = new URLSearchParams(query).toString()
    const response = await this.fetcher(url, {
      method,
      headers: {
        'x-api-key': key,
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'omit',
      redirect: 'error',
      signal,
    }).catch(() => {
      throw new ServiceError('Could not reach Composio. Check the connection and try again.', 0)
    })
    if (!response.ok || response.redirected) {
      if (!response.redirected && record(body).callback_url && [400, 422].includes(response.status)) {
        // Limit the error body too. Only a callback validation error permits a second link request.
        const error = await responseJSON(new Response(response.body), 16000).catch(() => ({}))
        const reason = JSON.stringify(error)
        if (/callback(?:_url| URL)/i.test(reason) && /invalid|unsupported|not (?:allowed|supported|permitted)|unknown field|unexpected|extra_forbidden/i.test(reason))
          throw new CallbackRejected()
      }
      await response.body?.cancel().catch(() => {})
      throw new ServiceError(
        response.status === 401 || response.status === 403
          ? 'Check your Composio project key and permissions.'
          : response.status === 404
            ? 'Composio could not find this project session or account.'
            : response.status === 429
              ? 'Composio is busy. Wait a moment and try again.'
              : 'Composio declined the request. Check project access and the app’s authentication configuration.',
        response.redirected ? 0 : response.status,
      )
    }
    return responseJSON(response, 4 * 1024 * 1024).catch(() => {
      throw new ServiceError(invalid, 0)
    })
  }
  /** `own` is who HQ's own Bots are to Composio. Their session can't run code, call an app's service directly or spend credits. */
  async verify(key: string, known: Connection | undefined, wasMulti = false, own?: string) {
    const userId = known?.userId ?? own ?? 'dispatch-' + randomBytes(6).toString('hex')
    const result = known
      ? await this.send(key, sessions + '/' + identifier(known.sessionId))
      : await this.send(key, sessions, undefined, 'POST', {
          user_id: userId,
          manage_connections: { enable: true },
          multi_account: { enable: true, max_accounts_per_toolkit: 5, require_explicit_selection: !!own },
          ...(own ? { workbench: { enable: false }, proxy_execute: { enable: false }, instant: false } : {}),
        })
    const config = record(result.config)
    const user = string(config.user_id ?? result.user_id)
    const multi = record(config.multi_account ?? result.multi_account).enable
    const session = identifier(result.session_id ?? result.id)
    const url = string(record(result.mcp).url)
    if ((user && user !== userId) || (known && session !== known.sessionId) || sessionId(url) !== session)
      throw Error('The session does not match this Composio project.')
    return {
      userId,
      sessionId: session,
      allBots: known?.allBots ?? false,
      url,
      multi: typeof multi === 'boolean' ? multi : !known || wasMulti,
    }
  }
  async catalog(p: Project, search = '', cursor = '', connected = false, only = '') {
    if (
      typeof search !== 'string' ||
      search.length > 300 ||
      typeof cursor !== 'string' ||
      cursor.length > 1200
    )
      throw Error('Shorten the app search.')
    const response = await this.send(p.key, sessions + '/' + identifier(p.sessionId) + '/toolkits', {
      limit: '50',
      ...(search ? { search } : {}),
      ...(cursor ? { cursor } : {}),
      ...(only ? { toolkits: identifier(only) } : {}),
      ...(connected ? { is_connected: 'true' } : {}),
    })
    const results: Toolkit[] = items(response).map((r) => {
      const meta = record(r.meta),
        account = record(r.connected_account),
        status = string(account.status).toUpperCase(),
        alias = clean(account.alias)
      const schemes = Array.isArray(r.auth_schemes) ? r.auth_schemes : []
      const noAuth = r.is_no_auth === true || r.no_auth === true || meta.isNoAuth === true
      return {
        slug: identifier(r.slug),
        name: clean(r.name) || identifier(r.slug),
        description: clean(meta.description),
        status,
        ...(status && alias ? { alias } : {}),
        noAuth,
        custom:
          !noAuth &&
          !status &&
          schemes.length > 0 &&
          schemes.every((s) => ['OAUTH1', 'OAUTH2'].includes(s)) &&
          Array.isArray(r.composio_managed_auth_schemes) &&
          !r.composio_managed_auth_schemes.length,
      }
    })
    return { results, next: response.next_cursor != null ? String(response.next_cursor) : '' }
  }
  async identity(p: Project, slug: string, account: string) {
    const lookup = identities.get(slug)
    if (!lookup) throw Error('This app cannot report account details.')
    const [tool, args] = lookup
    const answer = await this.send(p.key, '/api/v3/tools/execute/' + tool, undefined, 'POST', {
      user_id: p.userId, connected_account_id: identifier(account), arguments: args,
    })
    if (answer.successful !== true) throw Error('Could not verify the account.')
    const data = record(answer.data), response = record(data.response_data)
    const notion = record(record(record(response.bot).owner).user)
    const calendar = record(data.calendar_data)
    for (const row of [record(data.user), response, data, record(notion.person), notion, calendar]) {
      for (const value of [row.email, row.emailAddress, row.mail, row.userPrincipalName, row.id, row.summary]) {
        if (typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
          return clean(value)
      }
    }
    for (const row of [record(data.user), notion, response, data]) {
      const name = clean(row.displayName || row.name || row.login || row.username)
      if (name && name.length <= 120 && !/[\x00-\x1f]/.test(name)) return name
    }
    throw Error('The app did not report an identity.')
  }
  async accounts(p: Project, slug: string, signal?: AbortSignal): Promise<AppAccount[]> {
    const target = identifier(slug)
    const answer = await this.send(p.key, '/api/v3.1/connected_accounts', {
      user_ids: p.userId,
      toolkit_slugs: target,
      order_by: 'created_at',
      order_direction: 'asc',
      limit: '50',
    }, 'GET', undefined, signal)
    return items(answer)
      .filter(
        (r) =>
          (r.user_id === p.userId || (p.identity !== 'hq' && !r.user_id)) &&
          (record(r.toolkit).slug === target || (p.identity !== 'hq' && !record(r.toolkit).slug)) &&
          ['ACTIVE', 'EXPIRED', 'INACTIVE'].includes(string(r.status).toUpperCase()),
      )
      .map((r) => ({
        id: identifier(r.id ?? r.nanoid),
        status: string(r.status).toUpperCase(),
        canIdentify: identities.has(target) && r.user_id === p.userId && record(r.toolkit).slug === target,
        alias: clean(r.alias),
        created: clean(r.created_at ?? r.createdAt),
      }))
  }
  /** Actions that fit a task. Composio's own advice for models is left out. */
  async find(p: Project, task: string, signal?: AbortSignal) {
    const answer = await this.send(p.key, sessions + '/' + identifier(p.sessionId) + '/search', undefined, 'POST', {
      queries: [{ use_case: task }], search_strategy: 'tool_search',
    }, signal)
    if (!Array.isArray(answer.results)) throw new ServiceError(invalid, 0)
    const schemas = record(answer.tool_schemas)
    const slugs = answer.results.map(record).flatMap((row) => [row.primary_tool_slugs, row.related_tool_slugs])
      .flatMap((list) => (Array.isArray(list) ? list.filter(id) : []))
    const tools: AppTask[] = [...new Set(slugs)].slice(0, 20).map((slug) => {
      const row = Object.hasOwn(schemas, slug) ? record(schemas[slug]) : {}
      return {
        slug, toolkit: id(row.toolkit) ? row.toolkit : '', description: clean(row.description),
        ...(row.input_schema && typeof row.input_schema === 'object' ? { schema: record(row.input_schema) } : {}),
      }
    })
    const connected = (Array.isArray(answer.toolkit_connection_statuses) ? answer.toolkit_connection_statuses : []).map(record)
      .flatMap((row) => (id(row.toolkit) ? [{ toolkit: row.toolkit, on: row.has_active_connection === true }] : []))
    return { tools, connected }
  }
  async tool(p: Project, slug: string, signal?: AbortSignal): Promise<AppTool> {
    const row = await this.send(p.key, '/api/v3.1/tools/' + identifier(slug), undefined, 'GET', undefined, signal)
    const toolkit = record(row.toolkit)
    // The answer has to be about this very action, or its tags would say nothing about what runs.
    if (row.slug !== slug || !id(toolkit.slug)) throw new ServiceError(invalid, 0)
    return {
      slug, toolkit: toolkit.slug, app: clean(toolkit.name) || toolkit.slug, name: clean(row.name) || slug, description: clean(row.description),
      tags: Array.isArray(row.tags) ? row.tags.filter((tag) => typeof tag === 'string') : [],
      schema: record(row.input_parameters), noAuth: row.no_auth === true,
    }
  }
  /** Runs one action once. Never asked twice: a lost answer doesn't mean that nothing happened. */
  async execute(p: Project, slug: string, input: string, account: string | undefined, signal: AbortSignal): Promise<AppAnswer> {
    const row = await this.send(p.key, sessions + '/' + identifier(p.sessionId) + '/execute', undefined, 'POST', {
      tool_slug: identifier(slug), arguments: JSON.parse(input) as unknown, ...(account ? { account: identifier(account) } : {}),
    }, signal)
    return { result: string(row.result_type), data: row.data, error: row.error }
  }
  async detail(p: Project, slug: string) {
    const target = identifier(slug)
    const current = await this.catalog(p, '', '', false, slug)
    const app = current.results.find((r) => r.slug === slug)
    if (!app) throw Error('Choose an app from this project.')
    const [rows, tools, configs] = await Promise.all([
      this.accounts(p, slug),
      this.send(p.key, '/api/v3/tools', { toolkit_slug: target, limit: '50' }).catch(() => undefined),
      app.custom ? this.send(p.key, '/api/v3/auth_configs', { limit: '200' }).catch(() => undefined) : undefined,
    ])
    return {
      app: { ...app, custom: app.custom && !(configs && Array.isArray(configs.items) && items(configs).some(row =>
        string(row.status).toUpperCase() !== 'DISABLED' && record(row.toolkit).slug === target)) },
      accounts: rows,
      tools: tools
        ? items(tools)
            .slice(0, 50)
            .map((t) => ({ name: clean(t.name ?? t.slug), description: clean(t.description) }))
        : undefined,
    }
  }
  async link(p: Project, slug: string, alias: string, callback?: string) {
    const dir = alias ? sessions : '/api/v3/tool_router/session'
    const data = await this.send(p.key, dir + '/' + identifier(p.sessionId) + '/link', undefined, 'POST', {
      toolkit: identifier(slug),
      ...(callback ? { callback_url: callback } : {}),
      ...(alias ? { alias: aliasName(alias) } : {}),
    }).catch(async error => {
      if (!(error instanceof CallbackRejected) || !callback) throw error
      return this.send(p.key, dir + '/' + identifier(p.sessionId) + '/link', undefined, 'POST',
        { toolkit: identifier(slug), ...(alias ? { alias: aliasName(alias) } : {}) })
    })
    return { page: serviceLink(data.redirect_url), account: identifier(data.connected_account_id) }
  }
  async rename(p: Project, account: string, alias: string) {
    await this.send(p.key, '/api/v3.1/connected_accounts/' + identifier(account), undefined, 'PATCH', {
      alias: aliasName(alias),
    })
  }
  async disconnect(p: Project, account: string) {
    await this.send(p.key, '/api/v3/connected_accounts/' + identifier(account), undefined, 'DELETE')
  }
}
