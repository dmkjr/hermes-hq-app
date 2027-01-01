import type { HQMcpDraft } from '../../src/shared/hqMcp'
import { record, string } from '../../src/shared/identity'
import { LineProcess, type Spawn } from './cli'
import type { Fields } from './types'

// One short-lived session per operation. No shared state between Bots and no retry of a possible write.
type Request = { jsonrpc: '2.0'; id?: number; method: string; params?: Fields }
type Transport = {
  send(message: Request, version?: string): Promise<Fields>
  close(version?: string): Promise<void>
}
export type McpIO = { fetch?: typeof fetch; spawn?: Spawn; environment(): NodeJS.ProcessEnv; home: string }
export type McpTool = { name: string; description: string; inputSchema: Fields }
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const maxBytes = 4 * 1024 * 1024
const bad = () => Error('Invalid MCP response')
export class McpAuthError extends Error {}

/** Never forward RPC errors, stderr or credentials echoed by a server. */
function reply(value: unknown, id: number, secrets: string[] = []): Fields | undefined {
  const frame = record(value)
  if (frame.jsonrpc !== '2.0') throw bad()
  if (frame.method !== undefined || frame.id !== id) return
  const result = frame.result
  if (frame.error !== undefined || !result || typeof result !== 'object' || Array.isArray(result)) throw bad()
  if (secrets.length) {
    const json = JSON.stringify(result)
    if (secrets.some((secret) => json.includes(JSON.stringify(secret).slice(1, -1)))) throw bad()
  }
  return record(result)
}

/** Streamable HTTP may leave the stream open after the response. Stop at our matching JSON-RPC id. */
async function receive(response: Response, id: number, secrets: string[]) {
  const kind = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  const reader = response.body?.getReader()
  if (!reader) throw bad()
  const decoder = new TextDecoder()
  let buffer = '', bytes = 0
  const boundary = /\r?\n\r?\n/g
  try {
    if (kind !== 'application/json' && kind !== 'text/event-stream') throw bad()
    for (;;) {
      const { value, done } = await reader.read()
      bytes += value?.length ?? 0
      if (bytes > maxBytes) throw bad()
      buffer += decoder.decode(value, { stream: !done })
      if (kind === 'text/event-stream') {
        for (;;) {
          const end = boundary.exec(buffer)
          if (!end) {
            boundary.lastIndex = Math.max(0, buffer.length - 3)
            break
          }
          boundary.lastIndex = 0
          const data = buffer.slice(0, end.index).split(/\r?\n/).filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart()).join('\n')
          buffer = buffer.slice(end.index + end[0].length)
          if (!data) continue
          const result = reply(JSON.parse(data), id, secrets)
          if (result) return result
        }
      }
      if (done) break
    }
    if (kind === 'application/json') {
      const result = reply(JSON.parse(buffer), id, secrets)
      if (result) return result
    }
    throw bad()
  } finally {
    void reader.cancel().catch(() => {})
  }
}

function http(server: Extract<HQMcpDraft, { transport: 'http' }>, io: McpIO, signal: AbortSignal, check: () => void): Transport {
  const send = io.fetch ?? fetch
  let session = ''
  const headers = (version?: string) => ({
    Accept: 'application/json, text/event-stream',
    ...(version && { 'MCP-Protocol-Version': version }),
    ...(session && { 'Mcp-Session-Id': session }),
    ...(server.token && { Authorization: 'Bearer ' + server.token }),
  })
  return {
    async send(message, version) {
      check()
      const response = await send(server.url, {
        method: 'POST', signal, redirect: 'error', credentials: 'omit',
        headers: { ...headers(version), 'Content-Type': 'application/json' },
        body: JSON.stringify(message),
      })
      if (!response.ok || message.id === undefined) {
        void response.body?.cancel().catch(() => {})
        if ([401, 403].includes(response.status)) throw new McpAuthError()
        if (!response.ok) throw bad()
        return {}
      }
      if (message.method === 'initialize') {
        session = response.headers.get('Mcp-Session-Id') ?? ''
        if (!/^[\x21-\x7e]{0,1024}$/.test(session)) {
          session = ''
          void response.body?.cancel().catch(() => {})
          throw bad()
        }
      }
      return receive(response, message.id, [server.token ?? '', session.length >= 6 ? session : ''].filter(Boolean))
    },
    async close(version) {
      if (!session || signal.aborted) return
      try {
        check()
        const response = await send(server.url, { method: 'DELETE', headers: headers(version), redirect: 'error', credentials: 'omit',
          signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]) })
        await response.body?.cancel()
      } catch { /* Some servers do not allow clients to end sessions. */ }
    },
  }
}

function stdio(server: Extract<HQMcpDraft, { transport: 'stdio' }>, io: McpIO, signal: AbortSignal, check: () => void): Transport {
  // An installed server runs as the user, never in the Bot's folder, with no inherited API keys or shell.
  const env = Object.fromEntries(Object.entries(io.environment()).filter(([key]) =>
    /^(PATH|HOME|USERPROFILE|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|LANG|LOCALAPPDATA|APPDATA)$/i.test(key)))
  let pending: { id: number; done(result: Fields): void; fail(error: Error): void } | undefined
  let bytes = 0
  const reject = () => {
    pending?.fail(bad())
    pending = undefined
  }
  check()
  const child = new LineProcess({
    file: server.executable, args: server.args, env, cwd: io.home, spawn: io.spawn, graceMs: 300, maxLine: maxBytes,
    onExit: reject,
    onLine(line) {
      try {
        bytes += Buffer.byteLength(line)
        if (bytes > maxBytes) throw bad()
        const value = record(JSON.parse(line))
        if (value.method && value.id !== undefined) {
          child.send({ jsonrpc: '2.0', id: value.id, ...(value.method === 'ping'
            ? { result: {} } : { error: { code: -32601, message: 'Method not found' } }) })
        } else if (pending) {
          const result = reply(value, pending.id)
          if (result) {
            pending.done(result)
            pending = undefined
          }
        }
      } catch {
        reject()
        void child.stop()
      }
    },
  })
  const stop = () => { reject(); void child.stop() }
  signal.addEventListener('abort', stop, { once: true })
  return {
    async send(message) {
      check()
      if (!child.alive || !child.send(message)) throw bad()
      const { id } = message
      if (id === undefined) return {}
      return new Promise<Fields>((done, fail) => { pending = { id, done, fail } })
    },
    async close() {
      signal.removeEventListener('abort', stop)
      await child.stop()
    },
  }
}

export async function mcpSession<T>(server: HQMcpDraft, io: McpIO, signal: AbortSignal, allowed: () => void,
  work: (tools: McpTool[], call: (name: string, args: Fields) => Promise<Fields>) => Promise<T>): Promise<T> {
  const check = () => { signal.throwIfAborted(); allowed() }
  check()
  const wire = server.transport === 'http' ? http(server, io, signal, check) : stdio(server, io, signal, check)
  let version: string | undefined, id = 0
  const request = (method: string, params: Fields) => wire.send({ jsonrpc: '2.0', id: ++id, method, params }, version)
  try {
    const hello = await request('initialize', {
      protocolVersion: versions[0], capabilities: {}, clientInfo: { name: 'HQ Bot', version: '2' },
    })
    const negotiated = string(hello.protocolVersion)
    const advertised = record(hello.capabilities).tools
    if (!versions.includes(negotiated) || record(advertised) !== advertised) throw bad()
    version = negotiated
    await wire.send({ jsonrpc: '2.0', method: 'notifications/initialized' }, version)
    const tools = new Map<string, McpTool>()
    let cursor = '', total = 0
    for (let page = 0; ; page++) {
      if (page >= 32) throw bad()
      const listed = await request('tools/list', cursor ? { cursor } : {})
      if (!Array.isArray(listed.tools) || listed.tools.length + tools.size > 1024) throw bad()
      total += Buffer.byteLength(JSON.stringify(listed))
      if (total > maxBytes) throw bad()
      for (const entry of listed.tools) {
        const raw = record(entry)
        const name = string(raw.name), inputSchema = record(raw.inputSchema)
        if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(name) || tools.has(name) || inputSchema.type !== 'object') throw bad()
        tools.set(name, { name, inputSchema, description: string(raw.description).slice(0, 2000) })
      }
      if (listed.nextCursor != null && typeof listed.nextCursor !== 'string') throw bad()
      cursor = string(listed.nextCursor)
      if (!cursor) break
    }
    check()
    return await work([...tools.values()], async (name, args) => {
      if (!tools.has(name)) throw bad()
      const result = await request('tools/call', { name, arguments: args })
      check()
      return result
    })
  } finally {
    await wire.close(version)
  }
}
