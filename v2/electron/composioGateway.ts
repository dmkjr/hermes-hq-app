import { createHash, createHmac, randomBytes } from 'node:crypto'
import { validProfile } from './connection'
import { errorText, record, string } from '../src/shared/identity'
import { maskSecrets } from '../src/shared/maskSecrets'
import { JsonRpcGatewayError } from '../vendor/hermes/json-rpc-channel'
import type { ServiceRpc } from './mcpAccounts'
import type { GatewayHttp } from './gatewayHttp'
import { connection, sessionId, type Connection, type Project } from './composioApi'
const field = 'dispatch-composio'
const key = 'COMPOSIO_API_KEY'
const name = 'composio'
export const changed = 'Composio or its Bot access changed. Review the project and try again.'
const gatewayError = 'Check the gateway connection and try again.'
const keyRemains = 'The Composio key remains in Vault & keys.'
const keyUnknown = 'The Composio key could not be checked. Check Vault & keys.'
const differentKey = 'This Bot has a different project key. Review it in Vault & keys.'
const limited = 'The gateway is limiting key checks. Try again in 30 seconds.'
const limitedNote = limited + ' ' + keyRemains
const unconfirmed = 'The gateway did not confirm the new Bot access.'
const refusalCodes = new Set([4001, 4063, 4090])
export type GrantKind = 'failed' | 'unconfirmed' | 'limited'
export class GrantError extends Error {
  constructor(message: string, readonly kind: GrantKind, readonly alsoLimited = false) { super(message) }
}
export function safeGrantError(error: unknown, secret: string | string[] = '', limit = 240) {
  let text = error instanceof Error ? error.message : String(error)
  for (const value of typeof secret === 'string' ? [secret] : secret)
    if (value) text = text.replaceAll(value, '[redacted]')
  text = errorText(Error(maskSecrets(text))).replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!text || /^[[{]/.test(text) || /\{\s*"/.test(text)) return gatewayError
  return text.slice(0, limit)
}
const keyMask = (value: string) => {
  const clean = value.replace(/[\x00-\x1f\x7f\x80-\x9f]/g, '')
  return clean.length < 12 ? '***' : clean.slice(0, 4) + '...' + clean.slice(-4)
}
export type GatewayRecord = { identity: string; shared?: Connection; version?: number; profiles: string[] }
export type Grant = {
  profile: string
  state: 'on' | 'off' | 'disabled' | 'conflict' | 'unavailable'
  revision: string
  /** An HQ Bot can have access to selected accounts only. */
  selected?: boolean
  /** This HQ Bot can make changes without asking in any writable account it receives. */
  autoApprove?: boolean
}
/** Where a project is shared and Bots get access to it. */
export type ComposioPlace = Pick<ComposioGateway, 'token' | 'gateway' | 'write' | 'access' | 'importKey' | 'replaceKey' | 'apply'>
export class ComposioGateway {
  private salt = randomBytes(32)
  constructor(
    private rpc: ServiceRpc,
    private http: GatewayHttp,
    private owner: (profile: string) => string | undefined,
  ) {}
  token(v: unknown) {
    return createHmac('sha256', this.salt).update(JSON.stringify(v)).digest('hex')
  }
  private async call(profile: string, method: string, params: Record<string, unknown>, keepError = false) {
    const id = this.owner(profile)
    if (!id) throw Error(changed)
    const result = await this.rpc(profile, method, params).catch((error) => {
      if (this.owner(profile) !== id) throw Error(changed)
      throw keepError ? error : Error(gatewayError)
    })
    if (this.owner(profile) !== id) throw Error(changed)
    return record(result)
  }
  async gateway(): Promise<GatewayRecord> {
    const response = await this.call('default', 'profiles.list', { include_sessions: false })
    if (!Array.isArray(response.profiles)) throw Error(changed)
    const profiles = response.profiles.map(record)
    const home = profiles.find((p) => p.name === 'default')
    if (!home || profiles.filter((p) => p.name === 'default').length !== 1) throw Error(changed)
    const identity = createHash('sha256')
      .update(JSON.stringify([this.owner('default'), response.install_id ?? '']))
      .digest('hex')
    if (home.ui_meta != null && (typeof home.ui_meta !== 'object' || Array.isArray(home.ui_meta)))
      throw Error(changed)
    const raw = record(home.ui_meta)[field]
    const shared = connection(raw)
    if (raw != null && !shared) throw Error(changed)
    const revisions = home.ui_meta_revisions
    if (revisions !== undefined && (!revisions || typeof revisions !== 'object' || Array.isArray(revisions)))
      throw Error(changed)
    const revision = record(revisions)[field]
    if (
      revision !== undefined &&
      (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)
    )
      throw Error(changed)
    const version = revisions === undefined ? undefined : Number(revision ?? 0)
    const names = profiles
      .map((p) => string(p.name))
      .filter((p) => p !== 'all' && validProfile(p))
      .sort()
    return { identity, shared, version, profiles: [...new Set(names)] }
  }
  async write(before: GatewayRecord, next?: Connection) {
    const current = await this.gateway()
    if (this.token(before) !== this.token(current)) throw Error(changed)
    const value = next ? { userId: next.userId, sessionId: next.sessionId, allBots: next.allBots } : null
    const answer = await this.call('default', 'profiles.configure', {
      name: 'default',
      ui_meta: { [field]: value },
      ...(before.version !== undefined ? { ui_meta_expected_revisions: { [field]: before.version } } : {}),
    })
    if (record(answer.applied).ui_meta !== true)
      throw Error('The gateway did not confirm the Composio project.')
    const result = await this.gateway()
    if (result.identity !== before.identity || this.token(result.shared ?? null) !== this.token(value))
      throw Error(changed)
    return result
  }
  async grant(profile: string, session: string): Promise<Grant> {
    const owner = this.owner(profile)
    if (!owner) throw Error(changed)
    const reply = await this.call(profile, 'mcp.servers.list', { profile })
    if (!Array.isArray(reply.servers)) throw Error(changed)
    const servers = reply.servers.map(record).filter((r) => r.name === name)
    if (servers.length > 1) throw Error(changed)
    const row = servers[0]
    const state = !row
      ? 'off'
      : row.source !== 'config' || !session || sessionId(row.url) !== session
        ? 'conflict'
        : row.enabled === false
          ? 'disabled'
          : 'on'
    return { profile, state, revision: this.token([profile, owner, session, row]) }
  }
  private async confirmGrant(profile: string, session: string) {
    const deadline = Date.now() + 1000
    for (;;) {
      try {
        const grant = await this.grant(profile, session)
        if (grant.state === 'on' || Date.now() >= deadline) return grant
      } catch {
        if (Date.now() >= deadline) return undefined
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 150))
    }
  }
  async access(g: GatewayRecord) {
    const grants: Grant[] = []
    for (let i = 0; i < g.profiles.length; i += 3) {
      const group = await Promise.all(
        g.profiles.slice(i, i + 3).map(async (profile) => {
          try {
            return await this.grant(profile, g.shared?.sessionId ?? '')
          } catch {
            return { profile, state: 'unavailable', revision: '' } as Grant
          }
        }),
      )
      grants.push(...group)
    }
    return grants
  }
  async importKey(profile: string, g: GatewayRecord) {
    if (
      !g.shared ||
      !g.profiles.includes(profile) ||
      !['on', 'disabled'].includes((await this.grant(profile, g.shared.sessionId)).state)
    )
      throw Error(changed)
    if (!(await this.envState(profile)).present || this.token(await this.gateway()) !== this.token(g))
      throw Error(changed)
    return this.reveal(profile)
  }
  private async envState(profile: string) {
    const identity = this.owner(profile)
    if (!identity) throw Error(changed)
    const answer = await this.http({ profile, path: '/api/env', includeDefaultProfile: true })
    if (this.owner(profile) !== identity) throw Error(changed)
    if (!Object.keys(answer).some((k) => typeof record(answer[k]).is_set === 'boolean'))
      throw Error('Could not verify this Bot’s environment.')
    const field = record(answer[key])
    if (key in answer && typeof field.is_set !== 'boolean') throw Error(changed)
    if (field.managed === true || field.read_only === true || field.channel_managed === true)
      throw Error('This Bot’s project key is managed by the host.')
    return { present: field.is_set === true, preview: typeof field.redacted_value === 'string' ? field.redacted_value : '' }
  }
  private async reveal(profile: string) {
    const identity = this.owner(profile)
    if (!identity) throw Error(changed)
    const stored = await this.http({
      profile,
      path: '/api/env/reveal',
      includeDefaultProfile: true,
      method: 'POST',
      body: { key },
    }).catch((error) => {
      if (this.owner(profile) !== identity) throw Error(changed)
      if ((error as { status?: unknown })?.status === 429) throw new GrantError(limitedNote, 'limited')
      throw error
    })
    if (this.owner(profile) !== identity) throw Error(changed)
    return string(stored.value)
  }
  // Only replaces the key this app saved earlier. A key from another project stays untouched.
  async replaceKey(project: Project, grant: Grant, previous: string) {
    const { profile } = grant
    if ((await this.grant(profile, project.sessionId)).revision !== grant.revision) throw Error(changed)
    if (!(await this.envState(profile)).present || (await this.reveal(profile)) !== previous) throw Error(changed)
    const saved = await this.http({ profile, path: '/api/env', includeDefaultProfile: true, method: 'PUT',
      body: { key, value: project.key } })
    if (saved.ok === false || (await this.reveal(profile)) !== project.key)
      throw Error('The gateway did not save the project key.')
    await this.call(profile, 'reload.mcp', { confirm: true }).catch(() => {})
  }
  async apply(project: Project, grant: Grant, on: boolean) {
    const { profile } = grant,
      identity = this.owner(profile)
    const validate = () => {
      if (!identity || this.owner(profile) !== identity) throw Error(changed)
    }
    validate()
    const before = await this.grant(profile, project.sessionId)
    if (
      grant.revision !== before.revision ||
      (on ? before.state !== 'off' : !['on', 'disabled'].includes(before.state))
    )
      throw Error(changed)
    const request = { profile, path: '/api/env', includeDefaultProfile: true }
    const state = async () => { validate(); const info = await this.envState(profile); validate(); return info }
    const env = async () => (await state()).present
    const set = await env()
    const off = async () => {
      try { const fresh = await this.grant(profile, project.sessionId); return fresh.state === 'off' && fresh.revision === grant.revision } catch { return false }
    }
    const rollback = async (): Promise<string> => {
      if (!(await off())) return keyRemains
      try {
        if (!(await env())) return ''
        if ((await this.reveal(profile)) !== project.key) return differentKey
      } catch (error) {
        return error instanceof GrantError && error.kind === 'limited' ? limitedNote : keyUnknown
      }
      validate()
      if (!(await off())) return keyRemains
      try {
        const reply = await this.http({ ...request, method: 'DELETE', body: { key } })
        if (reply.ok !== false && !(await env())) return ''
      } catch { /* Check below whether the key is still there. */ }
      try {
        return (await env()) ? keyRemains : ''
      } catch {
        return keyUnknown
      }
    }
    const erase = async () => {
      validate()
      const removed = 'The server was removed. '
      const foreign = removed + 'A different project key remains in Vault & keys.'
      if (!(await env())) throw new GrantError(foreign, 'failed')
      let stored: string
      try {
        stored = await this.reveal(profile)
      } catch (error) {
        if (error instanceof GrantError && error.kind === 'limited')
          throw new GrantError(removed + 'The Composio key remains in Vault & keys. Try again in 30 seconds.', 'failed', true)
        throw new GrantError(removed + 'The Composio key remains in Vault & keys.', 'failed')
      }
      if (stored !== project.key) throw new GrantError(foreign, 'failed')
      validate()
      const reply = await this.http({ ...request, method: 'DELETE', body: { key } })
      if (reply.ok === false || (await env())) throw new GrantError('Check the remaining project key in Vault & keys.', 'failed')
    }
    if (on) {
      if (set) {
        if ((await this.reveal(profile)) !== project.key)
          throw new GrantError('This Bot already has a Composio key. Review it in Vault & keys before granting access.', 'failed')
      } else {
        const saved = await this.http({ ...request, method: 'PUT', body: { key, value: project.key } })
        const after = await state()
        if (saved.ok === false || !after.present)
          throw new GrantError('The gateway did not save the project key.', 'failed')
        // A preview can prove the key is not ours without a reveal; without a preview that check is a limit.
        if (after.preview && !after.preview.includes(keyMask(project.key)))
          throw new GrantError(differentKey, 'failed')
      }
      const live = await this.grant(profile, project.sessionId)
      if (live.revision !== grant.revision) {
        if (live.state === 'on') {
          validate()
          await this.call(profile, 'reload.mcp', { confirm: true }).catch(() => {})
          return
        }
        throw new GrantError(changed + ' ' + keyRemains, 'failed')
      }
      let addError: GrantError | undefined
      let refused = false
      try {
        const result = await this.call(profile, 'mcp.servers.add', {
          profile,
          name,
          config: { url: project.url, headers: { 'x-api-key': '${COMPOSIO_API_KEY}' } },
        }, true)
        if (result.ok !== true)
          addError = new GrantError(unconfirmed + ' ' + keyRemains, 'unconfirmed')
      } catch (error) {
        if (error instanceof GrantError) addError = error
        else if (error instanceof JsonRpcGatewayError && typeof error.code === 'number' && refusalCodes.has(error.code)) {
          refused = true
          addError = new GrantError(safeGrantError(error, project.key), 'failed')
        } else {
          const reason = safeGrantError(error, project.key).replace(/[.。]+$/, '')
          addError = new GrantError(reason + '. ' + unconfirmed + ' ' + keyRemains, 'unconfirmed')
        }
      }
      const checked = await this.confirmGrant(profile, project.sessionId)
      if (checked?.state === 'on') {
        validate()
        await this.call(profile, 'reload.mcp', { confirm: true }).catch(() => {})
        return
      }
      if (!addError) throw new GrantError(unconfirmed + ' ' + keyRemains, 'unconfirmed')
      if (!refused) throw addError
      const note = await rollback()
      const message = note ? addError.message.replace(/[.。]+$/, '') + '. ' + note : addError.message
      throw new GrantError(message, 'failed', note === limitedNote)
    }
    if ((await this.grant(profile, project.sessionId)).revision !== grant.revision) throw Error(changed)
    if (set && (await this.reveal(profile)) !== project.key) throw new GrantError(differentKey, 'failed')
    validate()
    const result = await this.call(profile, 'mcp.servers.remove', { profile, name })
    if (!result.removed) throw new GrantError('The server removal was not confirmed. Check the Bot’s MCP servers.' + (set ? ' ' + keyRemains : ''), 'unconfirmed')
    if ((await this.grant(profile, project.sessionId)).state !== 'off') throw Error(changed)
    if (set) await erase()
    validate()
    const after = await this.grant(profile, project.sessionId)
    if (after.state !== 'off') throw new GrantError(unconfirmed, 'unconfirmed')
    await this.call(profile, 'reload.mcp', { confirm: true }).catch(() => {})
  }
}
