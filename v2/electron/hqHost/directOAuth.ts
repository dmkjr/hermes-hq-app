import { createHash, randomBytes } from 'node:crypto'
import type { DirectApp } from '../../src/shared/hqDirect'
import { record, string } from '../../src/shared/identity'
import { mcpCallback } from '../mcpCallback'

// Trusted first-party endpoints only. No callback, discovery document or model controls a destination.
const issuers = { notion: 'https://mcp.notion.com', linear: 'https://mcp.linear.app' }
export const directResource = (slug: DirectApp) => issuers[slug] + '/mcp'
const scopes = { notion: 'default', linear: 'read write' }
export type DirectToken = { client: string; access: string; refresh?: string; expires?: number }
export type DirectClient = { id: string; redirect: string }
type Auth = { slug: DirectApp; request: typeof fetch; signal: AbortSignal }
const secret = () => randomBytes(32).toString('base64url')
const failed = () => Error('Sign-in did not finish. Try connecting again.')
const clean = (value: unknown) => {
  if (typeof value !== 'string' || !value || value.length > 16384 || /[\s\x00-\x1f\x7f]/.test(value)) throw failed()
  return value
}
async function post({ slug, request, signal }: Auth, endpoint: 'register' | 'token', body: URLSearchParams | string) {
  const response = await request(issuers[slug] + '/' + endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    headers: { Accept: 'application/json', 'Content-Type': typeof body === 'string' ? 'application/json' : 'application/x-www-form-urlencoded' },
    body,
  })
  if (!response.ok || !response.body) throw failed()
  const reader = response.body.getReader()
  let value = ''
  const decoder = new TextDecoder()
  try {
    for (;;) {
      const { done, value: chunk } = await reader.read()
      if (done) break
      value += decoder.decode(chunk, { stream: true })
      if (value.length > 64_000) throw failed()
    }
  } finally { await reader.cancel().catch(() => {}) }
  signal.throwIfAborted()
  return record(JSON.parse(value + decoder.decode()))
}
async function tokens(auth: Auth, client: string, grant: Record<string, string>): Promise<DirectToken> {
  const reply = await post(auth, 'token', new URLSearchParams({ ...grant, client_id: client, resource: directResource(auth.slug) }))
  if (string(reply.token_type).toLowerCase() !== 'bearer') throw failed()
  const seconds = Number(reply.expires_in)
  return {
    client, access: clean(reply.access_token),
    refresh: reply.refresh_token == null ? grant.refresh_token : clean(reply.refresh_token),
    expires: Number.isFinite(seconds) && seconds > 0 ? Date.now() + seconds * 1000 : undefined,
  }
}
export function refreshDirect(auth: Auth, current: DirectToken) {
  return tokens(auth, current.client, { grant_type: 'refresh_token', refresh_token: clean(current.refresh) })
}

/** One short-lived listener. Reuse a public client and its exact redirect URI when the port is available. */
export async function authorizeDirect(auth: Auth, saved: DirectClient | undefined, register: (client: DirectClient) => void,
  open: (url: string) => Promise<void>): Promise<DirectToken> {
  const { slug, signal } = auth
  signal.throwIfAborted()
  type Callback = { code?: string; iss?: string }
  let receive!: (value: Callback) => void
  const received = new Promise<Callback>((resolve) => { receive = resolve })
  const listen = (port: number) => mcpCallback(port, receive, () => !signal.aborted)
  const port = saved && /^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(saved.redirect) ? Number(new URL(saved.redirect).port) : 0
  const local = port ? await listen(port).catch(() => listen(0)) : await listen(0)
  const cancelled = () => receive({})
  signal.addEventListener('abort', cancelled, { once: true })
  try {
    signal.throwIfAborted()
    let client = saved?.redirect === local.redirect ? saved.id : ''
    if (!client) {
      const data = await post(auth, 'register', JSON.stringify({
        client_name: 'HQ Bot', redirect_uris: [local.redirect], grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'], token_endpoint_auth_method: 'none', scope: scopes[slug],
      }))
      client = clean(data.client_id)
      register({ id: client, redirect: local.redirect })
    }
    const verifier = secret()
    const params = new URLSearchParams({
      client_id: client, redirect_uri: local.redirect, code_challenge_method: 'S256', response_type: 'code',
      state: secret(), resource: directResource(slug), scope: scopes[slug], prompt: 'consent',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    })
    const url = issuers[slug] + '/authorize?' + params.toString()
    local.bind(url)
    signal.throwIfAborted()
    await open(url)
    const result = await received
    signal.throwIfAborted()
    if (!result.code || (result.iss !== undefined && result.iss !== issuers[slug])) throw failed()
    return await tokens(auth, client, {
      grant_type: 'authorization_code', code: result.code, code_verifier: verifier, redirect_uri: local.redirect,
    })
  } finally {
    signal.removeEventListener('abort', cancelled)
    local.close()
  }
}
