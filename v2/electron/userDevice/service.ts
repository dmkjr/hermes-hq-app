import { createHash } from 'node:crypto'
import { accessSync, constants, statSync } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { validProfile } from '../connection'
import type { ServerRequest } from '../../vendor/hermes/json-rpc-channel'
import {
  DEVICE_REFUSED, requestUserDeviceAgent, userDeviceAgentKey, userDeviceDeclaration, withAgentUserDeviceMode, withoutUserDeviceMachine,
  type DeviceAuthorizeRequestParams, type DeviceCancelRequestParams, type DeviceExecRequestParams, type DeviceReleaseRequestParams,
  type UserDeviceAgent, type UserDeviceAnswer, type UserDeviceDeclaration, type UserDeviceMode,
} from '../../vendor/hermes/user-device'
import { plain } from './confirm'
import { UserDeviceAuthority, type UserDeviceAuthorityDeps } from './authority'
import type { DeviceFacts } from './descriptor'
import { runDeviceExec } from './executor'
import { readUserDeviceSettings, writeUserDeviceSettings, type UserDeviceSettings } from './settings'

// Never hand a remote Bot the app's own secrets or launch state. PATH, HOME and locale stay.
const stripped = [
  /TOKEN/i, /SECRET/i, /PASSWORD/i, /PASSWD/i, /PASSPHRASE/i, /CREDENTIAL/i, /_KEY$/i, /_KEY_ID$/i,
  /^HERMES_/i, /^HQ_/i, /^npm_config_/i, /^npm_package_/i, /^pnpm_config_/i, /^ELECTRON_/i,
]
export function deviceExecEnv(base: NodeJS.ProcessEnv, cuaDriver: string | null): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(base).filter(([key]) => !stripped.some(name => name.test(key))))
  // Commands must reach the driver HQ reported, not another copy.
  if (cuaDriver) env.PATH = [dirname(cuaDriver), env.PATH].filter(Boolean).join(delimiter)
  return env
}
export function findOnPath(command: string, path = process.env.PATH) {
  for (const dir of path?.split(delimiter) ?? []) {
    if (!dir.startsWith('/')) continue
    const file = join(dir, command)
    try {
      accessSync(file, constants.X_OK)
      if (statSync(file).isFile()) return file
    } catch { /* not here */ }
  }
  return null
}

export async function findOnPathAsync(command: string, path = process.env.PATH): Promise<string | null> {
  for (const dir of path?.split(delimiter) ?? []) {
    if (!dir.startsWith('/')) continue
    const file = join(dir, command)
    try {
      await access(file, constants.X_OK)
      if ((await stat(file)).isFile()) return file
    } catch { /* not here */ }
  }
  return null
}

/** What a window lends the service for its one gateway. */
export interface DeviceHost {
  gateway: string
  /** The address and account behind the saved id. An answer given for another one is forgotten. */
  target: () => string
  name: () => string
  allowed: () => boolean
  redeclare: () => void
  /** Answer the cards in this window that no longer need a person. Cards from the `gone` Bots are refused. */
  settle: (gone: readonly string[]) => void
  /** Ask the person, outside the page, before the switch allows a Bot. */
  confirm: (profile: string) => boolean
  /** What the page shows about this Mac may be out of date. */
  changed: () => void
}

const locked = 'This Mac is read-only in HQ Bot.'
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

/**
 * The one place that decides whether a Bot on another machine may use this Mac. Windows bring the
 * requests and the person's answers. Grants and processes never leave the main process.
 */
export class UserDevices {
  private settings: UserDeviceSettings
  private authority: UserDeviceAuthority
  private links = new Set<DeviceLink>()
  private unsaved = false
  private clock = 0
  private answered = new Map<string, number>()
  private found?: DeviceFacts
  constructor(private file: string, private detect: (deviceId: string) => DeviceFacts,
    overrides: Partial<Pick<UserDeviceAuthorityDeps, 'run' | 'now'>> = {}) {
    this.settings = readUserDeviceSettings(file)
    this.authority = new UserDeviceAuthority({
      deviceId: this.settings.deviceId,
      agents: this.settings.agents,
      defaultMode: 'unset',
      shell: () => this.facts.shellExecutable,
      execHost: () => ({ env: deviceExecEnv(process.env, this.facts.cuaDriver), spawnCwd: this.facts.descriptor.home }),
      run: runDeviceExec,
      ...overrides,
    })
  }
  private get facts() { return this.found ??= this.detect(this.settings.deviceId) }
  /** Preloads device facts asynchronously so the first declaration avoids synchronous fs probing. */
  async preloadFacts(loader: (deviceId: string) => Promise<DeviceFacts>) {
    if (!this.found) this.found = await loader(this.settings.deviceId)
    return this.found
  }
  get deviceId() { return this.settings.deviceId }

  connect(host: DeviceHost) {
    // The local Hermes already runs here.
    if (!host.gateway || host.gateway === 'local') throw Error('Only a gateway on another machine can ask for this Mac.')
    const link = new DeviceLink(this, this.authority, host)
    this.checkTarget(host)
    this.links.add(link)
    return link
  }
  disconnect(link: DeviceLink) { this.links.delete(link) }

  /** A saved id that now names another address or account keeps no answers. */
  checkTarget(host: DeviceHost) {
    const target = digest(host.target())
    const prior = this.settings.targets[host.gateway]
    if (prior === target) return
    if (prior) this.forgetGateway(host.gateway)
    this.settings.targets[host.gateway] = target
  }
  declaration(gateway: string): UserDeviceDeclaration {
    return userDeviceDeclaration({ agents: this.authority.agents, defaultMode: 'unset', descriptor: this.facts.descriptor }, gateway)
  }
  setMode(agent: UserDeviceAgent, mode: UserDeviceMode) {
    if (this.authority.modeFor(agent) === mode && !this.unsaved) return
    // Allowing counts only once it is saved. Turning off counts at once, whatever the disk says.
    if (mode === 'on') this.save(withAgentUserDeviceMode(this.authority.agents, agent, mode, 'unset'))
    this.authority.setMode(agent, mode)
    this.answered.set(userDeviceAgentKey(agent), ++this.clock)
    try { if (mode === 'off') this.save(this.authority.agents) }
    catch { throw Error('Access is off for now, but HQ could not save that. Try again before you quit.') }
    finally { this.changed() }
  }
  /** `renamed` carries the answer to the Bot's new name. A later Bot under the old name is asked again. */
  forgetBot(gateway: string, profile: string, renamed?: string) {
    const agent = { connectionId: gateway, profile }
    const key = userDeviceAgentKey(agent)
    const { [key]: mode, ...others } = this.authority.agents
    // A Bot that had the new name before is gone too.
    const next = renamed ? { connectionId: gateway, profile: renamed } : undefined
    if (next) delete others[userDeviceAgentKey(next)]
    const agents = next && mode ? withAgentUserDeviceMode(others, next, mode, 'unset') : others
    this.authority.replaceAgents(agents, [key, ...(next ? [userDeviceAgentKey(next)] : [])])
    if (next) this.answered.set(userDeviceAgentKey(next), ++this.clock)
    this.forget(agents, gateway, [profile])
  }
  /**
   * Call before reading a gateway's Bots, and the result with every name once the whole list arrived.
   * A saved answer for a Bot missing from it is forgotten, so a later Bot of that name is asked again.
   */
  listing(gateway: string) {
    const started = this.clock
    return (names: readonly string[]) => {
      // Hermes always lists its default Bot, except from a gateway limited to one Bot.
      if (!names.includes('default')) return
      const agents = this.authority.agents
      const gone = Object.keys(agents).flatMap(key => {
        const [machine, profile] = JSON.parse(key) as [string, string]
        // An older list says nothing about an answer given while it was on its way.
        return machine === gateway && !names.includes(profile) && (this.answered.get(key) ?? 0) <= started ? [profile] : []
      })
      if (!gone.length) return
      const keys = gone.map(profile => userDeviceAgentKey({ connectionId: gateway, profile }))
      for (const key of keys) delete agents[key]
      this.authority.replaceAgents(agents, keys)
      this.forget(agents, gateway, gone)
    }
  }
  /** The answer never reached the gateway, so it does not count. The card stays. */
  takeBack(agent: UserDeviceAgent) {
    const { [userDeviceAgentKey(agent)]: _, ...agents } = this.authority.agents
    this.authority.replaceAgents(agents, [userDeviceAgentKey(agent)])
    this.forget(agents)
  }
  forgetGateway(gateway: string) {
    delete this.settings.targets[gateway]
    this.authority.forgetMachine(gateway)
    this.forget(withoutUserDeviceMachine(this.authority.agents, gateway))
  }
  private forget(agents: Record<string, UserDeviceMode>, gateway?: string, gone: readonly string[] = []) {
    if (JSON.stringify(agents) !== JSON.stringify(this.settings.agents)) {
      // Access is already gone here. A failed write must not stop the rest of the removal.
      try { this.save(agents) } catch { console.warn('Could not save who may use this Mac.') }
    }
    this.changed(gateway, gone)
  }
  private save(agents: Record<string, UserDeviceMode>) {
    this.unsaved = true
    writeUserDeviceSettings(this.file, { ...this.settings, agents })
    this.settings.agents = agents
    this.unsaved = false
  }
  private changed(gateway?: string, gone: readonly string[] = []) {
    for (const link of this.links) link.changed(link.gateway === gateway ? gone : [])
  }
  cancelAll() { this.authority.cancelAll() }
}

type Row = Record<string, unknown>
const text = (value: unknown): value is string => typeof value === 'string'
const optional = (value: unknown) => value == null || text(value)
function wellFormed(method: string, p: Row) {
  if (!text(p.device_id) || !text(p.session_id) || !p.session_id || !optional(p.profile) || (p.profile && !validProfile(p.profile as string))) return false
  if (method === 'device.authorize') return optional(p.summary) && optional(p.detail)
  if (method === 'device.release') return text(p.grant)
  if (!text(p.exec_id) || !p.exec_id) return false
  return method === 'device.cancel' || (method === 'device.exec' && text(p.grant) && text(p.command) && optional(p.cwd) && optional(p.stdin))
}

export class DeviceLink {
  private closed = false
  private running = new Map<string, { params: DeviceExecRequestParams; agent: UserDeviceAgent }>()
  constructor(private owner: UserDevices, private authority: UserDeviceAuthority, private host: DeviceHost) {}
  get gateway() { return this.host.gateway }
  private get allowed() { return !this.closed && this.host.allowed() }

  /** Read for each connection and after every change. Null offers nothing and withdraws an earlier offer. */
  declaration = (): UserDeviceDeclaration | null => {
    // Read once a gateway says it can use a person's own computer, which is when the switch appears.
    this.host.changed()
    if (!this.allowed) return null
    try {
      this.owner.checkTarget(this.host)
      return this.owner.declaration(this.gateway)
    } catch {
      return null
    }
  }
  mode(profile: string) { return this.authority.modeFor({ connectionId: this.gateway, profile }) }
  setMode(profile: string, on: boolean) {
    if (!this.allowed) throw Error(locked)
    if (on && this.mode(profile) !== 'on') {
      // The page only asks for the question. The yes covers the gateway it named, and nothing else.
      const target = this.host.target()
      if (!this.host.confirm(profile) || !this.allowed || this.host.target() !== target) return
    }
    this.owner.checkTarget(this.host)
    this.owner.setMode({ connectionId: this.gateway, profile }, on ? 'on' : 'off')
  }
  listing() { return this.owner.listing(this.gateway) }
  forgetBot(profile: string) { this.owner.forgetBot(this.gateway, profile) }
  changed(gone: readonly string[] = []) {
    this.host.settle(gone)
    this.host.redeclare()
    this.host.changed()
  }
  /** The window became read-only, or can make changes again. */
  accessChanged() {
    if (!this.allowed) this.authority.suspendMachine(this.gateway)
    this.changed()
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.owner.disconnect(this)
    this.stopRunning()
  }
  /** The connections that would carry the results are closing. */
  stopRunning() {
    for (const { params, agent } of this.running.values()) this.authority.cancel(params, agent)
  }

  // The gateway names the Bot. The one on screen may be a different one.
  private agent(frame: ServerRequest) { return requestUserDeviceAgent(this.gateway, frame.params) }
  private relay(frame: ServerRequest, answer: UserDeviceAnswer<object>) {
    return answer.ok ? frame.respond({ ...answer.result }) : frame.fail(answer.code, answer.message)
  }

  /** `ask` puts the first-use card in the chat the request came from. */
  request(frame: ServerRequest, ask: () => void) {
    const { method, params } = frame
    if (!wellFormed(method, params)) return void frame.fail(-32602, 'HQ Bot could not read this request.')
    if (!this.allowed) {
      if (method === 'device.authorize') frame.respond({ denied: true, reason: 'read-only' })
      else frame.fail(DEVICE_REFUSED, locked)
      return
    }
    // Only starting something rechecks the saved gateway. Trouble reading it must not block a stop.
    if (method === 'device.authorize' || method === 'device.exec') this.owner.checkTarget(this.host)
    const agent = this.agent(frame)
    if (method === 'device.authorize') {
      if (params.device_id === this.owner.deviceId && this.authority.modeFor(agent) === 'unset') ask()
      else this.relay(frame, this.authority.authorize(params as unknown as DeviceAuthorizeRequestParams, agent))
    } else if (method === 'device.exec') void this.exec(frame, agent)
    else if (method === 'device.cancel') this.relay(frame, this.authority.cancel(params as unknown as DeviceCancelRequestParams, agent))
    else this.relay(frame, this.authority.release(params as unknown as DeviceReleaseRequestParams, agent))
  }
  private async exec(frame: ServerRequest, agent: UserDeviceAgent) {
    const params = frame.params as unknown as DeviceExecRequestParams
    try {
      const pending = this.authority.exec(params, agent)
      this.running.set(frame.id, { params, agent })
      this.relay(frame, await pending)
    } catch {
      frame.fail(-32603, 'This Mac could not run the command.')
    } finally {
      this.running.delete(frame.id)
    }
  }

  /** A person answered the card. Throws, and leaves the card, when nothing was decided. */
  answer(frame: ServerRequest, allow: boolean) {
    if (!this.allowed) throw Error(locked)
    const agent = this.agent(frame)
    const before = this.authority.modeFor(agent)
    if (agent.profile) this.owner.setMode(agent, allow ? 'on' : 'off')
    // An older gateway did not say whose request this is, so the answer covers this chat's request only.
    const result = !allow ? { ok: true as const, result: { denied: true, reason: 'declined' } }
      : this.authority.authorize(frame.params as unknown as DeviceAuthorizeRequestParams, agent, true)
    if (this.relay(frame, result) !== false) return
    if (result.ok && 'grant' in result.result && result.result.grant)
      this.authority.release({ device_id: this.owner.deviceId, grant: result.result.grant, session_id: String(frame.params.session_id) }, agent)
    // Allow counts only for a request that was still open.
    if (allow && agent.profile && before === 'unset') this.owner.takeBack(agent)
    throw Error('Reconnect to Hermes before answering.')
  }
  /** Settle a card that something else decided: the switch, another card or read-only mode. True when it is answered. */
  settle(frame: ServerRequest, gone: readonly string[] = []) {
    const agent = this.agent(frame)
    if (agent.profile && gone.includes(agent.profile)) {
      frame.respond({ denied: true, reason: 'bot removed' })
      return true
    }
    if (this.allowed && this.authority.modeFor(agent) === 'unset') return false
    this.request(frame, () => {})
    return true
  }
  /** What the card says. The Bot is the one the gateway named, or missing when it named none. */
  card({ params }: ServerRequest) {
    const bot = plain(params.profile)
    const gateway = plain(this.host.name())
    return {
      title: 'Allow ' + (bot ? '@' + bot : 'a Bot') + ' on ' + gateway + ' to use this Mac?',
      detail: [...new Set([plain(params.summary), plain(params.detail)])].filter(Boolean).join('\n').slice(0, 20_000),
      device: { gateway, ...(bot ? { bot } : {}) },
    }
  }
}
