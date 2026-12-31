import { CloudSleep } from './cloudSleep'
import { CloudPending } from './cloudPending'
import { randomUUID } from 'node:crypto'
import { record } from '../src/shared/identity'
import type { CloudCommand, CloudView, CloudAction, CloudAgent, CloudReview } from '../src/shared/cloud'
import { agentAt, cloudAsleep, cloudFailed, cloudHost, cloudOnline, cloudPending } from '../src/shared/cloud'
import { type CloudPortal } from './cloudPortal'
import {
  agentsFrom,
  cloudForms,
  cloudSchema,
  estimate,
  label,
  money,
  teamStatus,
  type CloudSchema,
} from './cloudTools'
import { reviewCloud } from './cloudReview'

const unavailable = 'This Nous Portal account does not offer that control.'
const changed = 'The Cloud account or agent changed. Refresh and review it again.'
type Review = {
  review: CloudReview
  account: string
  agent?: string
  args: Record<string, unknown>
  expires: number
  snapshot: string
  timer: NodeJS.Timeout
}
type Navigation = {
  open: (url: string) => Promise<void>
  desktop: (agent: CloudAgent, account: string) => Promise<void>
  connect: (agent: CloudAgent, account: string, building: boolean) => Promise<void>
  clear: (account: string, agent?: string, address?: string) => void | Promise<void>
}
/** Nous answered, and said no. Nothing was started. */
class CloudRefusal extends Error {}
const empty = (): CloudView => ({ agents: [], forms: [] })
type Tool = 'agents' | 'agent' | 'team_gateway'
export class CloudManager {
  private busy?: { signal: AbortSignal; read: boolean }
  private tools = new Map<Tool, CloudSchema>()
  private toolsAccount?: string
  private toolsAt = 0
  private reviews = new Map<string, Review>()
  private creates = new Map<string, number>()
  constructor(readonly portal: CloudPortal, readonly sleep = new CloudSleep(), readonly pending = new CloudPending()) {}
  discard(owner: string) {
    const row = this.reviews.get(owner)
    if (row) clearTimeout(row.timer)
    this.reviews.delete(owner)
  }
  private invalidate() {
    for (const key of this.reviews.keys()) this.discard(key)
    this.tools.clear()
    this.toolsAccount = undefined
    this.toolsAt = 0
  }
  private async schemas(account: string, signal: AbortSignal, force = false) {
    if (!force && this.tools.size > 0 && this.toolsAccount === account && Date.now() - this.toolsAt < 300_000) return
    const reply = record(await this.portal.rpc(account, 'tools/list', {}, signal))
    signal.throwIfAborted()
    const tools = new Map<Tool, CloudSchema>()
    if (Array.isArray(reply.tools))
      for (const tool of reply.tools) {
        const { name, inputSchema } = record(tool)
        if (name === 'agent' || name === 'agents' || name === 'team_gateway')
          tools.set(name, cloudSchema(inputSchema))
      }
    if (!tools.get('agents')?.has('list')) throw Error('Cloud agent listing is unavailable on this account.')
    this.tools = tools
    this.toolsAccount = account
    this.toolsAt = Date.now()
  }
  private async call(
    account: string,
    signal: AbortSignal,
    tool: Tool,
    action: string,
    agent?: CloudAgent,
    fields: Record<string, unknown> = {},
  ) {
    const branch = this.tools.get(tool)?.get(action)
    if (!branch) throw Error(unavailable)
    const args = { ...fields, [branch.key]: action }
    if (agent) args[branch.idKey] = branch.idKey === 'name' ? agent.name : agent.id
    const result = record(
      await this.portal.rpc(account, 'tools/call', { name: tool, arguments: args }, signal),
    )
    signal.throwIfAborted()
    if (result.isError === true)
      throw new CloudRefusal('Nous Portal declined this request. Check the selected agent and your permissions.')
    if (result.structuredContent != null) return result.structuredContent
    const text = Array.isArray(result.content)
      ? result.content
          .map((v) => record(v).text)
          .filter((v) => typeof v === 'string')
          .join('\n')
      : ''
    try {
      return JSON.parse(text) as unknown
    } catch {
      return text
    }
  }
  private async list(
    account: string,
    signal: AbortSignal,
    selected?: string,
    freshSchemas = false,
  ): Promise<CloudView> {
    await this.schemas(account, signal, freshSchemas)
    const list = await this.call(account, signal, 'agents', 'list')
    if (typeof list !== 'object' || !list) throw Error('Nous Portal did not provide an agent list.')
    const meta = record(list),
      org = record(meta.organization)
    const agents = agentsFrom(list)
    if (new Set(agents.map(agent => agent.id)).size !== agents.length)
      throw Error('Nous Portal returned duplicate agent IDs. Refresh before choosing an agent.')
    this.sleep.update(agents)
    const summary: CloudView = {
      account,
      agents,
      forms: cloudForms(this.tools.get('agent') ?? new Map()),
      balance: money(
        meta.balanceUsd ?? meta.balance_usd ?? meta.balance ?? org.balanceUsd ?? org.balance_usd,
      ),
      organization: label(org.name, meta.organizationName, meta.org_name, meta.accountName),
      building: this.pending.resume(agents),
    }
    if (!selected) return summary
    const target = agents.find((agent) => agent.id === selected)
    if (!target) return summary
    summary.selected = target.id
    // A name-addressed action is ambiguous if two agents have the same display name.
    const duplicate = agents.some(other => other.id !== target.id && other.name.toLowerCase() === target.name.toLowerCase())
    const supports = (tool: Tool, action: string) => {
      const branch = this.tools.get(tool)?.get(action)
      return branch && (!duplicate || branch.idKey !== 'name')
    }
    if (duplicate) summary.forms = summary.forms.filter(form => form.action === 'create' || supports('agent', form.action))
    const info = this.tools.get('agents')
    const read = async (tool: Tool, action: string) => {
      if (!supports(tool, action)) return
      try {
        return await this.call(account, signal, tool, action, target)
      } catch {
        signal.throwIfAborted()
        this.portal.assert(account)
      }
    }
    const [detailRaw, costRaw, teamRaw] = await Promise.all([
      read('agents', info?.has('status') ? 'status' : 'get'),
      read('agents', 'cost_estimate'),
      read('team_gateway', 'status'),
    ])
    const detail = agentsFrom(detailRaw).find((a) => a.id === selected)
    if (detail) {
      for (const [key, value] of Object.entries(detail))
        if (
          value !== undefined &&
          !(Array.isArray(value) && !value.length) &&
          !(key === 'status' && value === 'unknown') &&
          !(key === 'name' && value === selected)
        )
          Object.assign(target, { [key]: value })
    }
    this.sleep.update([target])
    target.cost = estimate(costRaw)
    Object.assign(target, teamStatus(teamRaw) ?? {})
    return summary
  }
  /** The Portal's agent behind a gateway. Nothing without a Portal sign-in, an answer or a match. */
  async behind(owner: string, address: string, abort: AbortSignal, nav: Navigation) {
    const view = await this.command(owner, { kind: 'list' }, abort, nav).catch(() => undefined)
    abort.throwIfAborted()
    const agent = agentAt(view?.agents ?? [], address)
    return agent && view?.account ? { agent, account: view.account } : undefined
  }
  /**
   * Starts the hosted agent behind a sleeping gateway and waits until it runs. An agent that is only
   * idle, or belongs to another Cloud account, wakes with the next request to its own address.
   */
  async wake(address: string, abort: AbortSignal, wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))) {
    const account = this.portal.account
    if (!account) return
    const signal = AbortSignal.any([abort, AbortSignal.timeout(200000)])
    // Only one Portal request runs at a time. Between them Hermes Cloud stays usable.
    const exclusive = async <T>(work: () => Promise<T>) => {
      if (this.busy && !(this.busy.read && this.busy.signal.aborted))
        throw Error('Finish or cancel the current Cloud request first.')
      const operation = { signal, read: false }
      this.busy = operation
      try { return await work() } finally { if (this.busy === operation) this.busy = undefined }
    }
    const host = cloudHost(address)
    const find = async () => {
      const { agents } = await this.list(account, signal)
      const agent = agents.find((row) => cloudHost(row.address) === host)
      const branch = this.tools.get('agent')?.get('start')
      const named = agents.filter((row) => row.name.toLowerCase() === agent?.name.toLowerCase()).length === 1
      return { agent, canStart: !!branch && (branch.idKey !== 'name' || named) }
    }
    const first = await exclusive(async () => {
      // Without an answer from Nous Portal the gateway's own address can still wake it.
      const found = await find().catch(() => undefined)
      signal.throwIfAborted()
      const agent = found?.agent
      if (!agent || cloudOnline(agent.status)) return
      if (cloudAsleep(agent.status)) {
        if (found.canStart) await this.call(account, signal, 'agent', 'start', agent)
        else if (/^(stopped|paused|suspended)$/i.test(agent.status))
          throw Error('Hermes Cloud doesn’t offer to start this agent. Open it in Hermes Cloud.')
      }
      return agent
    })
    if (!first) return
    const idle = /^(sleeping|asleep|idle)$/i
    const wakes = idle.test(first.status)
    for (let tries = 0; tries < 45; tries++) {
      // A missed read, or someone using Hermes Cloud meanwhile, only delays the next look.
      const seen = await exclusive(find).catch(() => undefined)
      signal.throwIfAborted()
      if (seen) {
        const { agent } = seen
        if (!agent || cloudOnline(agent.status) || (wakes && idle.test(agent.status))) return
        if (cloudFailed(agent.status)) throw Error('This agent didn’t start on Nous’s side. Check it in Hermes Cloud.')
      }
      await wait(4000)
      signal.throwIfAborted()
    }
    throw Error('This agent is still starting. Try again in a minute.')
  }
  async command(owner: string, q: CloudCommand, abort: AbortSignal, nav: Navigation): Promise<CloudView> {
    // Back and Refresh cancel silent polling. A transport may still be
    // draining that read when the next click arrives. Never preempt a write.
    if (this.busy && !(this.busy.read && this.busy.signal.aborted))
      throw Error('Finish or cancel the current Cloud request first.')
    abort.throwIfAborted()
    if (q.kind === 'discard') {
      this.discard(owner)
      return empty()
    }
    const signal = AbortSignal.any([
      abort,
      AbortSignal.timeout(q.kind === 'login' ? 610000 : q.kind === 'confirm' ? 330000 : 65000),
    ])
    const operation = { signal, read: q.kind === 'list' || q.kind === 'detail' }
    this.busy = operation
    try {
      const previous = this.portal.account
      if (q.kind === 'login') {
        const account = await this.portal.signIn(nav.open, signal)
        if (previous) await nav.clear(previous)
        this.invalidate()
        return await this.list(account, signal)
      }
      if (q.kind === 'gatewayDesktop' || q.kind === 'desktopSignOut') throw Error(unavailable)
      if (q.kind === 'list') return previous ? await this.list(previous, signal, undefined, q.refresh === true) : empty()
      if (!('account' in q)) throw Error(changed)
      const account = q.account
      this.portal.assert(account)
      if (q.kind === 'logout') {
        this.portal.signOut(account)
        this.invalidate()
        await nav.clear(account)
        return empty()
      }
      if (q.kind === 'detail') return await this.list(account, signal, q.agent, q.refresh === true)
      if (q.kind === 'desktop' || q.kind === 'connect') {
        const view = await this.list(account, signal, q.agent)
        const agent = view.agents.find((a) => a.id === q.agent)
        if (!agent?.address || cloudAsleep(agent.status) || cloudPending(agent.status))
          throw Error('Start the agent and wait for its dashboard to be ready.')
        signal.throwIfAborted()
        if (q.kind === 'desktop') await nav.desktop(agent, account)
        else {
          await nav.connect(agent, account, q.kind === 'connect' && q.building === true)
          if (this.pending.read()?.id === agent.id) this.pending.clear()
        }
        return view
      }
      if (q.kind === 'review') {
        this.discard(owner)
        const { agent, action } = q.draft
        const view = await this.list(account, signal, agent, true)
        const target = view.agents.find((a) => a.id === agent)
        const checked = reviewCloud(q.draft, view.forms, view.agents)
        const key = account + '|' + checked.review.name.toLowerCase()
        if (action === 'create' && (this.creates.get(key) ?? 0) > Date.now())
          throw Error(
            'A creation request for this name may still be running. Refresh the list before creating another agent.',
          )
        const review = { ...checked.review, id: randomUUID(), cost: target?.cost }
        const timer = setTimeout(() => this.discard(owner), 120000)
        timer.unref()
        this.reviews.set(owner, {
          review,
          account,
          agent,
          args: checked.args,
          expires: Date.now() + 120000,
          timer,
          snapshot: this.snapshot(view, agent, action),
        })
        return { ...view, review }
      }
      if (q.kind !== 'confirm') throw Error(unavailable)
      const item = this.reviews.get(owner)
      if (!item || item.account !== account || item.review.id !== q.review || item.expires <= Date.now())
        throw Error(changed)
      this.discard(owner)
      const { agent, review, args } = item,
        { action, name } = review
      if ((review.paid && q.paid !== true) || (action === 'destroy' && q.name !== name))
        throw Error('Review the impact and confirm this agent first.')
      const current = await this.list(account, signal, agent, true)
      if (this.snapshot(current, agent, action) !== item.snapshot || item.expires <= Date.now())
        throw Error(changed)
      const target = current.agents.find((a) => a.id === agent)
      if (action !== 'create' && !target) throw Error(changed)
      const key = account + '|' + name.toLowerCase()
      if (action === 'create') {
        if (
          (this.creates.get(key) ?? 0) > Date.now() ||
          current.agents.some((a) => a.name.toLowerCase() === name.toLowerCase())
        )
          throw Error(changed)
        this.creates.set(key, Date.now() + 10 * 60 * 1000)
        // Remembered before it is sent. If HQ stops waiting, the next visit finds the agent and carries on.
        this.pending.save({ name, size: typeof args.size === 'string' ? args.size : undefined, made: Date.now() })
      }
      signal.throwIfAborted()
      let reply: unknown
      try {
        reply = await this.call(account, signal, 'agent', action, target, args)
      } catch (error) {
        if (action === 'create' && error instanceof CloudRefusal) {
          this.pending.clear()
          this.creates.delete(key)
          throw error
        }
        // The answer didn't come back, but the machine may still be on its way. Look for it by name.
        if (action === 'create' && !signal.aborted) return await this.list(account, signal)
        throw Error(
          'Could not confirm the change. It may still be running on Nous Portal. Refresh before trying again.',
        )
      }
      if (agent && (action === 'stop' || action === 'destroy')) {
        this.sleep.update([{address:target?.address, status:'stopped'}])
        await nav.clear(account, agent, target?.address)
      }
      const created = action === 'create' ? agentsFrom(reply).find((a) => a.name === name)?.id : undefined
      const waiting = this.pending.read()
      if (created && waiting?.name === name) this.pending.save({ ...waiting, id: created })
      try {
        const view = await this.list(account, signal, created ?? agent)
        if (action === 'create') view.selected ??= view.agents.find((a) => a.name === name)?.id
        return { ...view, message: 'Request accepted. Changes may take a few minutes.' }
      } catch {
        throw Error('Request accepted. Refresh to check its progress.')
      }
    } finally {
      if (this.busy === operation) this.busy = undefined
    }
  }
  private snapshot(view: CloudView, agent: string | undefined, action: CloudAction) {
    const target = view.agents.find((a) => a.id === agent)
    const branch = this.tools.get('agent')?.get(action)
    return JSON.stringify([
      view.account,
      branch?.idKey, branch?.key,
      view.organization,
      view.balance,
      view.forms.find((f) => f.action === action),
      // Accrued usage may tick while the review is open. A rate change needs fresh consent.
      target && { ...target, cost: target.cost?.split(' · ').filter(line => !line.endsWith(' to date')).join(' · ') || undefined },
    ])
  }
}
