import { onThisComputer } from '../src/shared/computer'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import type { AgentPluginRow, PluginsManageResult } from '../vendor/hermes/gateway-contract.generated'
import {
  botNames,
  browserPlugin,
  browserSource,
  everyBotPush,
  installByHandPrompt,
  installPrompt,
  offerLevel,
  oldPushPlugin,
  pushPlugin,
  pushSource,
  restartPrompt,
  versionAtLeast,
  wantedBrowser,
  wantedPush,
  type AddOnEnd,
  type AddOnEvent,
  type AddOnNeed,
  type AddOnRequest,
  type AddOnRun,
  type AddOnState,
  type AddOnStep,
  type AddOnStepId,
  type BrowserNeed,
  type PushState,
  type Say,
} from '../src/shared/addOns'
import { changesFor, releaseChanges, type AddOnChange, type ChangingAddOn } from '../src/shared/addOnNotes'
import { browserUpdatePrompt } from '../src/shared/browserSetup'
import type { UpdateStepState } from '../src/shared/hermesUpdate'
import { record, string } from '../src/shared/identity'
import { GatewayHttpError, type GatewayHttp } from './gatewayHttp'

type Host = {
  http: GatewayHttp
  plugins(profile: string, params: Record<string, unknown>): Promise<PluginsManageResult>
  /** Every Bot on this gateway. The main one has the id "default". */
  bots(): { id: string; name: string }[]
  online(): boolean
  writable(): boolean
  /** Hermes Cloud: its Bots browse elsewhere, and nobody can reach its computer to restart it. */
  cloud: boolean
  file?: string
  emit(event: AddOnEvent): void
  /** The add-on's public release commits. Without them the notes built into HQ are shown. */
  releases?(plugin: ChangingAddOn): Promise<unknown>
  /** It finished or stopped, for someone who may have closed the sheet long ago. */
  ended?(run: AddOnRun): void
  wait?(ms: number): Promise<void>
  now?(): number
}
type Saved = {
  offered?: string
  browserOffered?: string
  byHand?: boolean
  need?: AddOnNeed
  notOut?: { want: string; at: number }
}
type Installed =
  | { kind: 'tooOld' | 'ready' | 'needsRestart' | 'unavailable' }
  | { kind: 'notOut'; have: string; want: string }
type BrowserRead = {
  state: 'unknown' | 'absent' | 'other' | 'current' | BrowserNeed
  version: string
  on: boolean
}
const pushRoute = '/api/plugins/' + pushPlugin
const say = (key: string, ...values: string[]): Say => ({ key, values })
const day = 24 * 3600_000
const hasPush = (rows: AgentPluginRow[]) =>
  rows.some(
    (row) => row.name === pushPlugin && row.status === 'enabled' && versionAtLeast(row.version, everyBotPush),
  )

/**
 * Setting up or updating HQ's add-ons on one gateway, from one click: every Bot gets its own copy, the main
 * Bot (or the person) restarts Hermes once, and HQ watches until the add-ons answer.
 */
export class AddOns {
  private run?: AddOnRun
  private saved: Saved = {}
  private checking?: Promise<void>
  private serial = 0
  private watch = 0
  private plan?: { push: PushState; bots: { id: string; name: string }[]; browser: BrowserRead }
  private asking?: { id: string; done: (answer: { ok: boolean; reason?: string }) => void }
  private left?: { text: string; mainReplaced: boolean; push: boolean; browser: boolean }
  private wait: (ms: number) => Promise<void>
  private now: () => number
  private closed = false
  private wakeFollow?: () => void
  private offlineSeen = false
  constructor(private host: Host) {
    this.wait = host.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.()))
    this.now = host.now ?? Date.now
    try {
      const raw = record(JSON.parse(readFileSync(host.file!, 'utf8')))
      const need = record(raw.need)
      const push = string(need.push)
      const browser = string(need.browser)
      const notOut = record(raw.notOut)
      this.saved = {
        offered: string(raw.offered) || undefined,
        browserOffered: string(raw.browserOffered) || undefined,
        byHand: raw.byHand === true || undefined,
        need:
          push || browser
            ? {
                push: push === 'missing' || push === 'outdated' || push === 'bots' ? push : undefined,
                bots: Array.isArray(need.bots)
                  ? need.bots.filter((name) => typeof name === 'string').slice(0, 200)
                  : [],
                browser: browser === 'off' || browser === 'outdated' ? browser : undefined,
              }
            : undefined,
        notOut:
          string(notOut.want) && typeof notOut.at === 'number'
            ? { want: string(notOut.want), at: notOut.at }
            : undefined,
      }
    } catch {
      // First visit to this gateway.
    }
  }
  private save(change: Partial<Saved>) {
    this.saved = { ...this.saved, ...change }
    if (this.host.file)
      try {
        writeFileSync(this.host.file, JSON.stringify(this.saved), { mode: 0o600 })
      } catch {
        // Without storage the offer is made again after the next launch.
      }
  }
  state(): AddOnState {
    const late = this.saved.notOut
    return {
      run: this.run,
      need: this.saved.need,
      // For a day there is nothing newer to update to. Then HQ looks again.
      notOut: late && late.want === wantedPush && this.now() - late.at < day ? late.want : undefined,
      byHand: !this.host.cloud && !!this.saved.byHand,
      canChoose: !this.host.cloud,
      push: this.installed,
    }
  }
  private installed?: AddOnState['push']
  private epoch = 0
  private publish(extra: Partial<AddOnEvent> = {}) {
    if (!this.closed) this.host.emit({ kind: 'addOns', state: this.state(), ...extra })
  }
  close() {
    this.closed = true
    this.reset()
  }
  /** Notifies an active restart watcher of connection changes so it avoids busy-polling. */
  connectionChanged(online: boolean) {
    if (!online) {
      this.offlineSeen = true
      return
    }
    this.wakeFollow?.()
  }
  /** Another sign-in, or a closed window: nothing pending for the old one. */
  reset() {
    this.watch++
    this.serial++
    this.epoch++
    this.run = undefined
    this.installed = undefined
    this.left = undefined
    this.offlineSeen = false
    this.wakeFollow?.()
    this.wakeFollow = undefined
    this.asking?.done({ ok: false })
    this.asking = undefined
  }
  private get busy() {
    return !!this.run && (this.run.phase !== 'ended' || this.run.watching)
  }

  async request(q: AddOnRequest): Promise<AddOnState> {
    switch (q.action) {
      case 'state':
        return this.state()
      case 'installed':
        await this.pushState()
        return this.state()
      case 'asked': {
        const asking = this.asking
        if (asking && asking.id === q.id)
          asking.done({ ok: q.ok === true, reason: string(q.reason).slice(0, 500) || undefined })
        return this.state()
      }
      case 'dismiss':
        if (this.run?.phase === 'asking' || (this.run?.phase === 'ended' && !this.run.watching))
          this.run = undefined
        this.publish()
        return this.state()
      case 'launch':
        if (this.busy || !this.host.writable()) return this.state()
        await this.check(false)
        return this.state()
    }
    if (!this.host.writable()) throw Error('Read-only gateway. Open Gateways to allow changes.')
    switch (q.action) {
      case 'check':
        // One under way comes back into view instead of starting over. The look after launch may still be
        // reading every Bot: the sheet says so, then this check follows unless that one had an offer.
        if (!this.busy && this.checking) {
          this.run = this.fresh(++this.runs)
          this.publish()
          await this.checking
          if (this.run?.phase === 'checking') this.run = undefined
        }
        if (!this.busy) await this.check(true)
        return this.state()
      case 'byHand':
        if (typeof q.on !== 'boolean' || this.host.cloud) throw Error('Choose who restarts Hermes.')
        this.save({ byHand: q.on || undefined })
        if (this.run?.phase === 'asking')
          this.patch({
            byHand: q.on,
            steps: this.run.steps.map((step) =>
              step.id === 'restart' ? { ...step, note: this.restartPlan(q.on) } : step,
            ),
          })
        else this.publish()
        return this.state()
      case 'install':
        if (this.run?.phase !== 'asking') throw Error('Check the add-ons first.')
        void this.install()
        return this.state()
      case 'askInstead': {
        const left = this.left
        if (this.run?.end?.kind !== 'yours' || !left) throw Error('Check the add-ons first.')
        void this.ask(left)
        return this.state()
      }
      default:
        throw Error('Choose an add-on step.')
    }
  }

  private patch(change: Partial<AddOnRun>) {
    if (!this.run) return
    this.run = { ...this.run, ...change }
    this.publish()
  }
  private step(id: AddOnStepId, state: UpdateStepState, note?: Say) {
    if (!this.run) return
    const now = this.now()
    this.patch({
      steps: this.run.steps.map((step): AddOnStep =>
        step.id !== id
          ? step
          : {
              ...step,
              state,
              note: state === 'done' ? undefined : note,
              ...(state === 'active' && step.state !== 'active' ? { started: now } : {}),
              ...(state === 'done' || state === 'skipped'
                ? { started: step.started ?? now, finished: now }
                : {}),
            },
      ),
    })
  }
  private end(end: AddOnEnd, watching = false) {
    if (!this.run) return
    const worked = this.run.phase === 'working' || this.run.watching
    const now = this.now()
    this.patch({
      phase: 'ended',
      end,
      watching,
      steps: this.run.steps.map((step) =>
        step.state !== 'active'
          ? step
          : end.kind === 'on'
            ? { ...step, state: 'done', note: undefined, finished: now }
            : end.kind === 'failed'
              ? { ...step, state: 'failed', note: undefined, finished: now }
              : step,
      ),
    })
    if (worked && !this.closed && (end.kind === 'on' || end.kind === 'failed')) this.host.ended?.(this.run)
  }
  private bot() {
    return this.host.bots().find((bot) => bot.id === 'default')
  }
  private restartPlan(byHand: boolean) {
    return byHand
      ? say('You do it on Hermes’s computer. HQ waits for it.')
      : say('Opens %@’s chat to do it. Replies pause a few seconds.', this.bot()?.name ?? 'Hermes')
  }

  // MARK: What Hermes has

  private async pushState() {
    const { epoch } = this
    const found = await this.readPush()
    // A new sign-in meanwhile has its own answer.
    if (epoch === this.epoch && !this.closed) this.installed = found
    return found
  }
  private async readPush(): Promise<{ state: PushState; version: string }> {
    const read = async (path: string) => {
      try {
        return { status: 200, body: await this.host.http({ profile: 'default', path, timeout: 10000 }) }
      } catch (error) {
        return {
          status: error instanceof GatewayHttpError ? error.status : 0,
          body: {} as Record<string, unknown>,
        }
      }
    }
    const now = await read(pushRoute + '/status')
    if (now.status === 200) {
      const version = string(now.body.pluginVersion)
      return { state: versionAtLeast(version, wantedPush) ? 'ready' : 'outdated', version }
    }
    if (now.status !== 404) return { state: 'unknown', version: '' }
    const old = await read('/api/plugins/' + oldPushPlugin + '/status')
    return {
      state: old.status === 200 ? 'outdated' : old.status === 404 ? 'missing' : 'unknown',
      version: '',
    }
  }
  private async browserState(): Promise<BrowserRead> {
    try {
      const health = await this.host.http({
        profile: 'default',
        path: '/api/plugins/' + browserPlugin + '/health',
        timeout: 8000,
      })
      const version = string(health.version).trim().slice(0, 40)
      const drift = Array.isArray(health.drift) ? health.drift : []
      const on = versionAtLeast(version, wantedBrowser) && health.installed === true && !drift.length
      if (health.protocol !== 3) return { state: 'other', version, on }
      if (!versionAtLeast(version, wantedBrowser))
        return { state: drift.length && health.installed !== true ? 'off' : 'outdated', version, on }
      return { state: on ? 'current' : 'other', version, on }
    } catch (error) {
      return {
        state: error instanceof GatewayHttpError && error.status === 404 ? 'absent' : 'unknown',
        version: '',
        on: false,
      }
    }
  }
  private async list(profile: string) {
    const rows = (await this.host.plugins(profile, { action: 'list' })).plugins
    if (!Array.isArray(rows)) throw Error('The plugin list is unavailable.')
    return rows
  }
  /** Bots without a current copy of their own. One whose list can't be read is left out: no offer on a guess. */
  private async botsWithout() {
    const targets = this.host.bots().filter((bot) => bot.id !== 'default')
    const slots: Array<{ id: string; name: string; version?: string } | undefined> = new Array(targets.length)
    let complete = true
    let next = 0
    const worker = async () => {
      while (next < targets.length) {
        const index = next++
        const bot = targets[index]
        try {
          const rows = await this.list(bot.id)
          if (!hasPush(rows))
            slots[index] = { ...bot, version: rows.find((row) => row.name === pushPlugin)?.version }
        } catch {
          complete = false
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, targets.length) }, worker))
    const without = slots.filter((row): row is { id: string; name: string; version?: string } => !!row)
    return { without, complete }
  }

  private runs = 0
  private fresh(serial: number, started = this.now()): AddOnRun {
    return {
      serial,
      phase: 'checking',
      setUp: false,
      addOns: 'push',
      bot: this.bot()?.name ?? 'Hermes',
      watching: false,
      byHand: this.state().byHand,
      canChoose: !this.host.cloud,
      steps: [{ id: 'check', state: 'active', started }],
    }
  }
  private check(asked: boolean) {
    return (this.checking ??= this.look(asked).finally(() => {
      this.checking = undefined
    }))
  }
  private async look(asked: boolean) {
    const serial = ++this.serial
    this.watch++
    const started = this.now()
    const fresh = () => this.fresh(serial, started)
    if (asked) {
      this.run = fresh()
      this.publish()
    }
    const current = () => serial === this.serial && !this.closed
    const push = await this.pushState()
    if (!current()) return
    if (push.state === 'unknown') return void (asked && this.end({ kind: 'unreachable' }))
    if (asked && push.state === 'ready') this.step('check', 'active', say('Checking each Bot’s copy'))
    const swept = push.state === 'ready' ? await this.botsWithout() : { without: [], complete: true }
    const browser = await this.browserState()
    if (!current()) return
    const browserNeed = browser.state === 'off' || browser.state === 'outdated' ? browser.state : undefined
    // A list that couldn't be read never clears what is already known.
    const known = this.saved.need
    const bots =
      swept.without.length || swept.complete || known?.push !== 'bots'
        ? swept.without.map((bot) => bot.name)
        : known.bots
    const need: AddOnNeed = {
      push: push.state !== 'ready' ? push.state : bots.length ? 'bots' : undefined,
      bots: push.state === 'ready' ? bots : [],
      browser: browser.state === 'unknown' ? known?.browser : browserNeed,
    }
    this.save({
      need: need.push || need.browser ? need : undefined,
      ...(need.push ? {} : { notOut: undefined }),
    })
    const pushWork = push.state !== 'ready' || swept.without.length > 0
    if (!pushWork && !browserNeed) {
      this.publish()
      if (asked) this.end({ kind: 'upToDate' })
      return
    }
    const offer =
      asked ||
      (pushWork && this.saved.offered !== offerLevel) ||
      (!!browserNeed && this.saved.browserOffered !== wantedBrowser)
    if (!offer) return this.publish()
    const main = this.bot()
    if (!main) {
      this.publish()
      if (asked)
        this.end({
          kind: 'failed',
          title: say('Couldn’t Start the Update'),
          reason: say('Couldn’t find the main Bot on this gateway. Open Bots and try again.'),
        })
      return
    }
    // A first setup brings the browser add-on too, except where its Bots browse in the cloud.
    const setUp = push.state === 'missing'
    let brings = false
    if (setUp && !this.host.cloud && browser.state === 'absent')
      brings = await this.list('default').then(
        (rows) => !rows.some((row) => [browserPlugin, 'dispatch-browser'].includes(row.name)),
        () => false,
      )
    if (!current()) return
    this.save({
      ...(pushWork ? { offered: offerLevel } : {}),
      ...(browserNeed ? { browserOffered: wantedBrowser } : {}),
    })
    this.plan = {
      push: push.state,
      bots: swept.without,
      browser: brings ? { ...browser, state: 'absent' } : browser,
    }
    this.brings = brings
    const all = this.host.bots().length
    const install = swept.without.length
      ? say(
          browserNeed ? 'For %@, and the browser add-on for all' : 'For %@',
          botNames(swept.without.map((bot) => bot.name)),
        )
      : pushWork && all > 1
        ? say('For all %@ Bots', String(all))
        : undefined
    this.run = {
      ...fresh(),
      phase: 'asking',
      setUp,
      bot: main.name,
      need: { ...need, push: pushWork ? need.push : undefined, browser: browserNeed },
      addOns: !pushWork ? 'browser' : browserNeed || brings ? 'both' : 'push',
      steps: [
        { id: 'check', state: 'done', started, finished: this.now() },
        { id: 'install', state: 'waiting', note: install },
        { id: 'restart', state: 'waiting', note: this.restartPlan(this.state().byHand) },
        { id: 'verify', state: 'waiting' },
      ],
    }
    // The notes say what is new for whoever is furthest behind.
    const behind = swept.without.map((bot) => bot.version ?? '')
    const from = !behind.length
      ? push.version
      : behind.every(Boolean)
        ? behind.reduce((low, next) => (versionAtLeast(next, low) ? low : next))
        : ''
    const parts: [ChangingAddOn, { from?: string; setUp: boolean; bots: string[] }][] = []
    if (pushWork)
      parts.push([pushPlugin, { from: from || undefined, setUp, bots: swept.without.map((bot) => bot.name) }])
    if (browserNeed || brings)
      parts.push([browserPlugin, { from: browser.version || undefined, setUp, bots: [] }])
    this.run.changes = parts.map(([plugin, q]) =>
      changesFor(plugin, this.host.releases ? q : { ...q, live: [] }),
    )
    this.publish(asked ? {} : { offer: true })
    if (this.host.releases) for (const [plugin, q] of parts) void this.readChanges(serial, plugin, q)
  }
  private brings = false
  private async readChanges(
    serial: number,
    plugin: ChangingAddOn,
    q: { from?: string; setUp: boolean; bots: string[] },
  ) {
    let live: AddOnChange[] = []
    try {
      live = releaseChanges(await this.host.releases?.(plugin), plugin, q.from)
    } catch {
      // Offline, or GitHub's hourly limit. The notes built into HQ stay.
    }
    if (serial !== this.serial || this.closed || !this.run?.changes) return
    const next = changesFor(plugin, { ...q, live })
    this.patch({ changes: this.run.changes.map((row) => (row.plugin === plugin ? next : row)) })
  }

  // MARK: Installing

  private put(profile: string, identifier: string) {
    // HQ's own add-ons replace an older copy, and pass the scan's caution about community sources.
    // Hermes still refuses one it finds dangerous.
    return this.host
      .plugins(profile, { action: 'install', identifier, force: true, enable: true })
      .then(
        (result) => (result.ok === true || !!(result as { name?: string }).name) && !result.consent_required,
      )
  }
  private async installPush(main: boolean): Promise<Installed> {
    let listed: AgentPluginRow[]
    try {
      listed = await this.list('default')
    } catch (error) {
      return {
        kind: /method not found|unknown method|-32601/i.test(String(error)) ? 'tooOld' : 'unavailable',
      }
    }
    const others = this.host.bots().filter((bot) => bot.id !== 'default')
    const total =
      (main ? 1 : 0) +
      others.length +
      (this.plan!.browser.state === 'off' || this.plan!.browser.state === 'outdated' ? 1 : 0)
    let index = 0
    const progress = (name: string) => {
      index++
      this.step(
        'install',
        'active',
        total > 1 ? say('%1$@ · %2$@ of %3$@', name, String(index), String(total)) : say('%@', name),
      )
    }
    let probe: string | undefined
    if (main) {
      progress(this.run!.bot)
      if (!(await this.put('default', pushSource).catch(() => false))) return { kind: 'unavailable' }
      if (listed.some((row) => row.name === oldPushPlugin))
        await this.host.plugins('default', { action: 'remove', name: oldPushPlugin }).catch(() => {})
      probe = 'default'
    }
    let added = 0
    let missed = 0
    for (const bot of others) {
      progress(bot.name)
      const theirs = await this.list(bot.id).catch(() => undefined)
      if (!theirs || hasPush(theirs)) continue
      if (!(await this.put(bot.id, pushSource).catch(() => false))) {
        missed++
        continue
      }
      if (theirs.some((row) => row.name === oldPushPlugin))
        await this.host.plugins(bot.id, { action: 'remove', name: oldPushPlugin }).catch(() => {})
      added++
      probe ??= bot.id
    }
    if (!main && !added && missed) return { kind: 'unavailable' }
    const copy = probe && (await this.list(probe).catch(() => [])).find((row) => row.name === pushPlugin)
    if (copy && versionAtLeast(copy.version, '0')) {
      this.version = copy.version
      const want = main ? wantedPush : everyBotPush
      // A restart can't bring an add-on that isn't published yet.
      if (!versionAtLeast(copy.version, want)) return { kind: 'notOut', have: copy.version, want }
    }
    this.step('install', 'active', say('Checking it loaded'))
    for (let tries = 0; tries < 4; tries++) {
      if ((await this.pushState()).state === 'ready') return { kind: added ? 'needsRestart' : 'ready' }
      await this.wait(2000)
    }
    return { kind: 'needsRestart' }
  }
  private version?: string
  private browserVersion?: string
  private async installBrowser(): Promise<Installed> {
    this.step('install', 'active', say('%@’s browser add-on', this.run!.bot))
    if (!(await this.put('default', browserSource).catch(() => false))) return { kind: 'unavailable' }
    const copy = (await this.list('default').catch(() => [])).find((row) => row.name === browserPlugin)
    if (!copy || !versionAtLeast(copy.version, '0')) return { kind: 'needsRestart' }
    this.browserVersion = copy.version
    return versionAtLeast(copy.version, wantedBrowser)
      ? { kind: 'needsRestart' }
      : { kind: 'notOut', have: copy.version, want: wantedBrowser }
  }

  private async install() {
    const run = this.run!
    const serial = this.serial
    const plan = this.plan!
    const current = () => serial === this.serial && !this.closed
    this.version = this.browserVersion = undefined
    this.patch({ phase: 'working' })
    this.step('install', 'active')
    const pushWork = run.addOns !== 'browser'
    const update = plan.browser.state === 'off' || plan.browser.state === 'outdated'
    const main = plan.push !== 'ready'
    let result: Installed = { kind: 'needsRestart' }
    try {
      if (pushWork) result = await this.installPush(main)
      if (!current()) return
      if (result.kind === 'tooOld')
        return this.end({
          kind: 'failed',
          title: say('Update Hermes First'),
          reason: say(
            'This Hermes is too old to add plugins, so the add-on can’t be set up yet. Update Hermes, then try again.',
          ),
        })
      let browserIn = false
      if ((update || this.brings) && (!pushWork || result.kind !== 'unavailable' || update)) {
        const added = await this.installBrowser()
        if (!current()) return
        browserIn = added.kind === 'needsRestart'
        if (!pushWork) {
          if (added.kind === 'notOut') {
            this.step('install', 'done')
            return this.end({ kind: 'notOut', have: added.have, want: added.want, browser: true })
          }
          if (added.kind === 'unavailable')
            return await this.ask(
              { text: browserUpdatePrompt, mainReplaced: false, push: false, browser: true },
              true,
            )
        }
      }
      if (pushWork && !browserIn && run.addOns === 'both') this.patch({ addOns: 'push' })
      if (result.kind === 'notOut') {
        this.save({ notOut: { want: wantedPush, at: this.now() } })
        if (!browserIn) {
          this.step('install', 'done')
          return this.end({ kind: 'notOut', have: result.have, want: result.want, browser: false })
        }
        // The browser add-on went in all the same, so the restart is still needed for it.
        this.patch({ addOns: 'browser' })
        return await this.restart({
          text: restartPrompt({ push: false, browserUpdate: true }),
          mainReplaced: false,
          push: false,
          browser: true,
        })
      }
      if (result.kind === 'unavailable')
        return await this.ask(
          {
            text: this.state().byHand ? installByHandPrompt : installPrompt,
            mainReplaced: main,
            push: true,
            browser: update && browserIn,
          },
          true,
        )
      if (result.kind === 'ready' && !browserIn) {
        this.step('install', 'done')
        this.step('restart', 'skipped', say('Not needed'))
        this.step('verify', 'done')
        this.save({ need: undefined, notOut: undefined })
        return this.end({ kind: 'on', version: this.version })
      }
      await this.restart({
        text: restartPrompt({
          push: pushWork,
          browserSetup: this.brings && browserIn,
          browserUpdate: update && browserIn,
        }),
        mainReplaced: main,
        push: pushWork,
        browser: update && browserIn,
      })
    } catch {
      if (current())
        this.end({
          kind: 'failed',
          title: say('The Update Didn’t Finish'),
          reason: say('Hermes couldn’t confirm this change. Try again in a moment.'),
        })
    }
  }
  private async restart(left: NonNullable<AddOns['left']>) {
    this.step('install', 'done')
    if (!this.state().byHand) return this.ask(left)
    this.left = left
    this.step('restart', 'active', say('Waiting for you to restart it on its computer.'))
    this.end({ kind: 'yours' }, true)
    void this.follow(left, true)
  }
  /** Hands the rest to the main Bot in its chat. `whole`: Hermes wouldn't let HQ install it, so the Bot does that too. */
  private async ask(left: NonNullable<AddOns['left']>, whole = false) {
    const serial = this.serial
    const name = this.run!.bot
    const before = this.run!
    if (whole) this.step('install', 'active', say('%@ installs it from its chat', name))
    else {
      this.patch({ phase: 'working', end: undefined })
      this.step('restart', 'active', say('Asked %@ in its chat. Usually under a minute.', name))
    }
    const id = randomUUID()
    const answer = await new Promise<{ ok: boolean; reason?: string }>((done) => {
      this.asking?.done({ ok: false })
      this.asking = { id, done }
      this.publish({ ask: { id, profile: 'default', text: onThisComputer(left.text, process.platform) } })
      void this.wait(60000).then(() =>
        done({ ok: false, reason: 'The Bot’s chat didn’t open in time. Try again.' }),
      )
    })
    if (this.asking?.id === id) this.asking = undefined
    if (serial !== this.serial || this.closed) return
    if (!answer.ok) {
      // The wait for the person's own restart goes on.
      if (before.end?.kind === 'yours')
        return this.patch({ phase: 'ended', end: before.end, steps: before.steps })
      return this.end({
        kind: 'failed',
        title: say('Couldn’t Ask %@', name),
        reason: say(answer.reason ?? 'Couldn’t open the Bot’s chat. Try again.'),
      })
    }
    this.left = undefined
    this.patch({ watching: true })
    void this.follow(left, whole && this.state().byHand)
  }

  /** Watches for the restart: often at first, then for fifteen minutes, or a day when the person does it. */
  private async follow(left: NonNullable<AddOns['left']>, byHand: boolean) {
    const watch = ++this.watch
    const serial = this.serial
    const live = () => watch === this.watch && serial === this.serial && !this.closed && !!this.run
    const began = this.now()
    const deadline = began + (byHand ? day : 15 * 60_000)
    if (!byHand) this.patch({ watching: true })
    let dropped = !this.host.online() || this.offlineSeen
    this.offlineSeen = false
    let pushUp = !left.push
    while (this.now() < deadline) {
      const passed = this.now() - began
      const step = passed < 4 * 60_000 ? 3_000 : passed < 15 * 60_000 ? 20_000 : 60_000
      await new Promise<void>((resolve) => {
        let done = false
        const finish = () => {
          if (done) return
          done = true
          if (this.wakeFollow === finish) this.wakeFollow = undefined
          resolve()
        }
        this.wakeFollow = finish
        void this.wait(step).then(finish, finish)
      })
      if (!live()) return
      if (!this.host.online() || this.offlineSeen) {
        dropped = true
        this.offlineSeen = false
      }
      if (this.now() - began >= 4 * 60_000 && this.run!.phase === 'working') this.end({ kind: 'slow' }, true)
      if (!pushUp) {
        const { state, version } = await this.pushState()
        if (!live()) return
        // Other Bots' copies don't change what the main one answers, so then the restart itself must be seen.
        if (state !== 'ready' || !(left.mainReplaced || dropped)) continue
        if (version) this.version = version
        pushUp = true
      }
      let browser: BrowserRead | undefined
      if (left.browser) {
        browser = await this.browserState()
        if (!live()) return
        if (!versionAtLeast(browser.version, wantedBrowser)) continue
      }
      return await this.finish(left, browser, live)
    }
    if (!live()) return
    this.left = undefined
    const reason = byHand
      ? say('Hermes hasn’t restarted with the add-on. Restart it on its computer, then update again.')
      : say('Hermes’s add-on hasn’t come up. Check %@’s chat, or try again.', this.run!.bot)
    this.end({
      kind: 'failed',
      title: say(pushUp && left.browser ? 'Browser Add-on Isn’t Updated Yet' : 'The Add-on Isn’t On Yet'),
      reason,
    })
  }
  private async finish(
    left: NonNullable<AddOns['left']>,
    browser: BrowserRead | undefined,
    live: () => boolean,
  ) {
    this.left = undefined
    this.patch({ phase: 'working', end: undefined, watching: false })
    this.step('install', 'done')
    this.step('restart', 'done')
    this.step('verify', 'active', say(left.push ? 'Checking each Bot’s copy' : 'Checking the browser add-on'))
    const known = this.saved.need
    let bots: string[] = []
    if (left.push) {
      const { without } = await this.botsWithout()
      if (!live()) return
      bots = without.map((bot) => bot.name)
    }
    const browserNeed = browser ? (browser.on ? undefined : known?.browser) : known?.browser
    const push = left.push ? (bots.length ? ('bots' as const) : undefined) : known?.push
    this.save({
      need:
        push || browserNeed
          ? { push, bots: left.push ? bots : (known?.bots ?? []), browser: browserNeed }
          : undefined,
      ...(left.push ? { notOut: undefined } : {}),
    })
    const name = this.run!.bot
    if (bots.length)
      return this.end({
        kind: 'failed',
        title: say(bots.length === 1 ? '%@ Still Needs It' : '%@ Still Need It', botNames(bots)),
        reason: say(
          bots.length === 1
            ? 'Hermes restarted with the add-on, but that Bot’s own copy didn’t go in. Try again, or ask %@ in its chat.'
            : 'Hermes restarted with the add-on, but those Bots’ own copies didn’t go in. Try again, or ask %@ in its chat.',
          name,
        ),
      })
    if (browser && !browser.on)
      return this.end({
        kind: 'failed',
        title: say('Browser Add-on Is Still Off'),
        reason: say(
          'Hermes restarted, but its browser add-on didn’t come up. Try again, or ask %@ in its chat.',
          name,
        ),
      })
    this.end({ kind: 'on', version: left.push ? this.version : this.browserVersion })
  }
}
