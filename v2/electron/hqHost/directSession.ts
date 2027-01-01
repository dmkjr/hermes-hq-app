import { randomUUID } from 'node:crypto'
import type { DirectApp } from '../../src/shared/hqDirect'
import { record, string } from '../../src/shared/identity'
import { directResource } from './directOAuth'
import type { Fields } from './types'

const invalid = () => Error('The app returned an unreadable answer.')
export class SignInExpired extends Error {}

/** Read one bounded request response. A streaming server can keep the SSE connection open. */
async function readReply(response: Response, id: string) {
  if (response.status === 401) throw new SignInExpired()
  if (!response.ok || !response.body) throw invalid()
  const stream = response.headers.get('content-type')?.includes('text/event-stream')
  const decoder = new TextDecoder()
  const reader = response.body.getReader()
  let buffer = '', size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      size += value?.length ?? 0
      if (size > 2_000_000) throw invalid()
      buffer += decoder.decode(value, { stream: !done })
      if (stream) {
        const events = buffer.split(/\r?\n\r?\n/)
        buffer = done ? '' : events.pop()!
        for (const event of events) {
          const data = event.split(/\r?\n/).filter((s) => s.startsWith('data:')).map((s) => s.slice(5).trimStart()).join('\n')
          if (!data) continue
          const result = record(JSON.parse(data))
          if (result.id === id) return result
        }
      }
      if (done) {
        if (stream) throw invalid()
        const result = record(JSON.parse(buffer))
        if (result.id !== id) throw invalid()
        return result
      }
    }
  } finally { await reader.cancel().catch(() => {}) }
}

/** Only these known, read-only operations on first-party servers can bypass a change confirmation. */
const safeNames: Record<DirectApp, Set<string>> = {
  notion: new Set(['notion-search', 'notion-fetch', 'notion-get-comments', 'notion-get-teams', 'notion-get-users', 'notion-get-self']),
  linear: new Set(['get_issue', 'list_issues', 'list_comments', 'list_projects', 'get_project', 'list_teams', 'get_team', 'list_users',
    'get_user', 'list_cycles', 'list_issue_labels', 'list_issue_statuses', 'list_documents', 'get_document', 'search_documentation']),
}
export type DirectAction = { name: string; description: string; reads: boolean; schema: Fields }

/** A short-lived, independent MCP session for one discovery or call. Credentials never enter an RPC payload. */
export class DirectSession {
  private session?: string
  private version = '2025-11-25'
  constructor(private slug: DirectApp, private request: typeof fetch, private token: string, private signal: AbortSignal) {}
  private headers(): Record<string, string> {
    return {
      Authorization: 'Bearer ' + this.token, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json',
      'MCP-Protocol-Version': this.version, ...(this.session ? { 'Mcp-Session-Id': this.session } : {}),
    }
  }
  private async send(method: string, params: Fields = {}) {
    const notify = method === 'notifications/initialized'
    const id = randomUUID()
    const response = await this.request(directResource(this.slug), {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([this.signal, AbortSignal.timeout(45_000)]), headers: this.headers(),
      body: JSON.stringify({ jsonrpc: '2.0', ...(!notify && { id }), method, params }),
    })
    if (notify) {
      await response.body?.cancel()
      if (!response.ok) throw invalid()
      return {}
    }
    const reply = await readReply(response, id)
    if (reply.jsonrpc !== '2.0' || reply.error || !reply.result) throw invalid()
    if (method === 'initialize') {
      this.session = response.headers.get('Mcp-Session-Id') || undefined
      const version = string(record(reply.result).protocolVersion)
      if (!['2025-03-26', '2025-06-18', '2025-11-25'].includes(version)) throw invalid()
      this.version = version
    }
    return record(reply.result)
  }
  async list(): Promise<DirectAction[]> {
    await this.send('initialize', { protocolVersion: this.version, capabilities: {}, clientInfo: { name: 'HQ Bot', version: '1' } })
    await this.send('notifications/initialized')
    const actions = new Map<string, DirectAction>()
    let cursor = ''
    for (let page = 0; page < 8; page++) {
      const { tools, nextCursor } = await this.send('tools/list', cursor ? { cursor } : {})
      if (!Array.isArray(tools)) throw invalid()
      for (const item of tools) {
        const tool = record(item), name = string(tool.name)
        if (!/^[\w.-]{1,128}$/.test(name) || actions.has(name) || actions.size >= 400) throw invalid()
        const hints = record(tool.annotations)
        const reads = safeNames[this.slug].has(name) && hints.readOnlyHint !== false && hints.destructiveHint !== true
        actions.set(name, { name, description: string(tool.description).slice(0, 600), reads, schema: record(tool.inputSchema) })
      }
      cursor = string(nextCursor)
      if (!cursor) return [...actions.values()]
    }
    throw invalid()
  }
  async call(name: string, args: Fields) {
    const result = await this.send('tools/call', { name, arguments: args })
    const data = Array.isArray(result.content) ? result.content.map((item) => string(record(item).text)).filter(Boolean).join('\n') : ''
    return { text: data || JSON.stringify(result.structuredContent ?? null), error: result.isError === true }
  }
  close() {
    if (!this.session || this.signal.aborted) return
    void this.request(directResource(this.slug), { method: 'DELETE', headers: this.headers(), redirect: 'error',
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(4000)]) }).then((r) => r.body?.cancel()).catch(() => {})
  }
}
