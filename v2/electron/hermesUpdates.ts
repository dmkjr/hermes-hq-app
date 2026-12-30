import { isDeepStrictEqual } from 'node:util'
import { errorText } from '../src/shared/identity'
import {
  installMethod,
  newProgress,
  notInPlace,
  progressState,
  readProgress,
  sameVersion,
  stopsReading,
  unanswered,
  updateEnding,
  updateSteps,
  type GatewayVersion,
  type HermesUpdateAnswer,
  type HermesUpdateRequest,
  type HermesUpdateRun,
  type UpdateEnd,
  type UpdateProgress,
  type UpdateStepState,
  normalVersion,
  completedVersion,
} from '../src/shared/hermesUpdate'
import { GatewayHttpError, type GatewayHttp } from './gatewayHttp'
import * as maintenance from './maintenance'

type Host = {
  /** Read again for every request, so a run goes on when its gateway's window opens or closes. */
  http(gateway: string): GatewayHttp
  about(gateway: string): { name: string; address: string }
  /** Hermes gateways HQ can reach, by id. The local one only while its window is open. */
  gateways(): string[]
  locked(gateway: string): boolean
  /** Changes when another account signs in. A version read for the earlier one is dropped. */
  grant?(gateway: string): string
  botName(gateway: string, profile: string): string
  changed(answer: HermesUpdateAnswer): void
  /** `seen`: a window has its sheet open. */
  ended(run: HermesUpdateRun, seen: boolean): void
  wait?(ms: number): Promise<void>
}
type Live = {
  run: HermesUpdateRun
  review?: string
  job?: maintenance.Run
  progress: UpdateProgress
  shown: Set<number>
  wake?: () => void
}
const lockedMessage = 'Read-only gateway. Open Gateways to allow changes.'

/**
 * Every Hermes update this app started, by gateway. The runs live here rather than in a window:
 * a sheet can close, or its gateway's window can open, while the update carries on.
 */
export class HermesUpdates {
  private runs = new Map<string, Live>()
  private versions = new Map<string, GatewayVersion & { grant?: string }>()
  private reading = new Set<string>()
  private serial = 0
  private wait: (ms: number) => Promise<void>
  /** Service calls to any saved Hermes gateway, through its open window when there is one. */
  http(gateway: string) {
    return this.host.http(gateway)
  }
  locked(gateway: string) {
    return this.host.locked(gateway)
  }
  constructor(private host: Host) {
    this.wait = host.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.()))
  }
  answer(): HermesUpdateAnswer {
    const versions = [...this.versions].flatMap(([id, { grant, ...row }]) =>
      grant === this.host.grant?.(id) ? [[id, { ...row, locked: this.host.locked(id) || undefined }]] : [],
    )
    return { runs: [...this.runs.values()].map((live) => live.run), versions: Object.fromEntries(versions) }
  }
  private publish() {
    this.host.changed(this.answer())
  }
  private patch(live: Live, change: Partial<HermesUpdateRun>) {
    const next = { ...live.run, ...change }
    if (isDeepStrictEqual(live.run, next)) return
    live.run = next
    if (this.runs.get(live.run.gateway) === live) this.publish()
  }
  private target(gateway: unknown) {
    if (typeof gateway !== 'string' || !this.host.gateways().includes(gateway))
      throw Error('Choose a saved Hermes gateway.')
    return gateway
  }
  private current(live: Live) {
    return this.runs.get(live.run.gateway) === live
  }
  forget(gateway: string) {
    this.versions.delete(gateway)
    if (this.runs.delete(gateway)) this.publish()
  }

  async request(q: HermesUpdateRequest, viewer = 0): Promise<HermesUpdateAnswer> {
    if (q.action === 'list') return this.answer()
    if (q.action === 'versions') {
      const known = new Set(this.host.gateways())
      const wanted = Array.isArray(q.gateways) ? q.gateways.filter((id) => known.has(id)).slice(0, 100) : []
      // A slow machine never holds up the others.
      const queue = [...new Set(wanted)]
      const next = async (): Promise<void> => {
        const id = queue.shift()
        if (id === undefined) return
        await this.readVersion(id)
        return next()
      }
      await Promise.all(Array.from({ length: 4 }, next))
      return this.answer()
    }
    const gateway = this.target(q.gateway)
    const live = this.runs.get(gateway)
    switch (q.action) {
      case 'show':
        if (live) {
          const wasClosed = live.shown.size === 0
          live.shown.add(viewer)
          if (wasClosed) live.wake?.()
        }
        return this.answer()
      case 'hide':
        this.hide(gateway, viewer)
        return this.answer()
      case 'dismiss':
        // A run under way stays. Closing its sheet only hides it.
        if (live && live.run.phase !== 'working') this.runs.delete(gateway)
        this.publish()
        return this.answer()
      case 'check':
        if (live?.run.phase === 'working') return this.answer()
        await this.check(gateway, viewer)
        return this.answer()
      case 'attach': {
        // An update that was already running, for example after HQ was reopened.
        if (live) return this.answer()
        const found = await maintenance.updateStatus(this.host.http(gateway), {}).catch(() => undefined)
        if (found?.status.running && !this.runs.has(gateway))
          this.adopt(
            gateway,
            { profile: 'default', operation: 'hermes-update', pid: found.pid, actionId: found.id },
            JSON.stringify({ version: this.versions.get(gateway)?.version }),
          )
        return this.answer()
      }
    }
    if (this.host.locked(gateway)) throw Error(lockedMessage)
    if (!live) throw Error('Check for updates first.')
    const http = this.host.http(gateway)
    switch (q.action) {
      case 'start':
        await this.start(live)
        break
      case 'cancel':
        if (!live.job?.actionId) throw Error('This update can no longer be cancelled safely.')
        await maintenance.changeUpdate(http, { action: 'cancel', actionId: live.job.actionId })
        break
      case 'force':
        if (!live.job?.actionId || typeof q.revision !== 'string')
          throw Error('The active work changed. Review it again.')
        await maintenance.changeUpdate(http, {
          action: 'force',
          actionId: live.job.actionId,
          revision: q.revision,
        })
        break
      case 'channel': {
        if (live.run.phase === 'working' || live.run.changing || !live.review)
          throw Error('Check for updates first.')
        this.patch(live, { changing: true, error: undefined })
        try {
          await maintenance.changeUpdate(http, {
            action: 'channel',
            channel: q.channel as maintenance.UpdateChannel,
            review: live.review,
          })
          await this.check(gateway, viewer)
        } catch (error) {
          this.patch(live, { changing: false, error: errorText(error) })
        }
        break
      }
      default:
        throw Error('Choose a valid update step.')
    }
    return this.answer()
  }
  /** A closed window can no longer be looking at a sheet. */
  left(viewer: number) {
    for (const gateway of this.runs.keys()) this.hide(gateway, viewer)
  }
  private hide(gateway: string, viewer: number) {
    const live = this.runs.get(gateway)
    if (!live?.shown.delete(viewer) || live.shown.size) return
    // An ended run that was seen is done. Nothing had started for one still asking.
    if (live.run.phase !== 'working') {
      this.runs.delete(gateway)
      this.publish()
    }
  }

  private async readVersion(gateway: string) {
    if (this.reading.has(gateway) || this.runs.get(gateway)?.run.phase === 'working') return
    this.reading.add(gateway)
    const grant = this.host.grant?.(gateway)
    try {
      const http = this.host.http(gateway)
      const [status, answer] = await Promise.allSettled([
        maintenance.hermesVersion(http),
        maintenance.checkUpdate(http, false, true),
      ])
      if (grant !== this.host.grant?.(gateway)) return
      const version = status.status === 'fulfilled' ? status.value : undefined
      if (answer.status === 'fulfilled') {
        const check = answer.value
        this.note(gateway, {
          version: check.version || version,
          available: check.available,
          target: check.target || check.rollback || undefined,
        })
      }
      // A gateway without the update check still says which version it runs. One that has neither says nothing.
      else if (version) this.note(gateway, { version, available: false })
      else if (!(answer.reason instanceof GatewayHttpError && [404, 405].includes(answer.reason.status)))
        this.unread(gateway)
    } catch {
      if (grant === this.host.grant?.(gateway)) this.unread(gateway)
    } finally {
      this.reading.delete(gateway)
    }
  }
  /** A gateway that is off keeps the version it last reported. */
  private unread(gateway: string) {
    const known = this.versions.get(gateway)
    if (known?.version && known.grant === this.host.grant?.(gateway)) return
    this.versions.set(gateway, {
      available: false,
      problem: 'Could not read this gateway’s version.',
      grant: this.host.grant?.(gateway),
    })
    this.publish()
  }
  private note(gateway: string, value: GatewayVersion) {
    if (value.version || value.available)
      this.versions.set(gateway, { ...value, grant: this.host.grant?.(gateway) })
    this.publish()
  }

  private async check(gateway: string, viewer: number) {
    const http = this.host.http(gateway)
    const previous = this.runs.get(gateway)
    const live: Live = {
      progress: newProgress(),
      shown: previous?.shown ?? new Set([viewer]),
      run: {
        gateway,
        ...this.host.about(gateway),
        serial: ++this.serial,
        phase: 'checking',
        commits: [],
        lines: [],
        work: [],
        workCount: 0,
        selectable: false,
        canCancel: false,
        canForce: false,
        cancelling: false,
        steps: [{ id: 'check', state: 'active', started: Date.now() }],
        ...(previous?.run.changing ? { channel: previous.run.channel, selectable: true } : {}),
      },
    }
    this.runs.set(gateway, live)
    this.publish()
    let check: Awaited<ReturnType<typeof maintenance.checkUpdate>>
    let from: string | undefined
    try {
      check = await maintenance.checkUpdate(http, true)
      from = check.version || (await maintenance.hermesVersion(http).catch(() => undefined))
    } catch (error) {
      if (this.current(live)) this.end(live, { kind: 'failed', reason: errorText(error), checking: true })
      return
    }
    if (!this.current(live)) return
    this.note(gateway, {
      version: from,
      available: check.available,
      target: check.target || check.rollback || undefined,
    })
    live.review = JSON.stringify(check)
    live.run = {
      ...live.run,
      from,
      to: check.target || check.rollback || undefined,
      commits: check.commits,
      channel: check.channel,
      selectable: check.selectable && !this.host.locked(gateway),
    }
    if (!check.known)
      return this.end(live, {
        kind: 'failed',
        checking: true,
        reason: check.message || 'Hermes couldn’t reach its update source. Try again later.',
      })
    if (!check.available) return this.end(live, { kind: 'upToDate', version: from })
    if (!maintenance.canOffer(check)) {
      return this.end(live, {
        kind: 'cantUpdate',
        method: installMethod(check.method) ?? (check.message.replace(/\.$/, '') || notInPlace),
        command: check.command || undefined,
      })
    }
    const now = Date.now()
    const busy = check.work?.count ?? 0
    this.patch(live, {
      phase: 'asking',
      steps: updateSteps.map((id) =>
        id === 'check'
          ? { id, state: 'done', started: live.run.steps[0].started, finished: now }
          : { id, state: 'waiting' },
      ),
      work: check.work?.labels ?? [],
      workCount: busy,
      note: check.rollback
        ? { key: 'This moves %1$@ back to release %2$@.', values: [live.run.name, check.rollback] }
        : undefined,
    })
  }

  private async start(live: Live) {
    if (live.run.phase !== 'asking') throw Error('Check for updates first.')
    const { gateway } = live.run
    this.patch(live, { phase: 'working', started: Date.now(), note: undefined, error: undefined })
    try {
      live.job = await maintenance.runMaintenance(
        this.host.http(gateway),
        {
          profile: 'default',
          operation: 'hermes-update',
          review: live.review,
        },
        true,
      )
    } catch (error) {
      if (error instanceof maintenance.UpdateRefusal)
        this.end(live, {
          kind: 'cantUpdate',
          method: installMethod(error.code) ?? error.message.replace(/\.$/, ''),
          command: error.command || undefined,
        })
      else this.end(live, { kind: 'failed', reason: errorText(error) })
      return
    }
    void this.follow(live)
  }
  /** An update the maintenance page started, followed the same way. */
  adopt(gateway: string, job: maintenance.Run, review?: string) {
    if (this.runs.get(gateway)?.run.phase === 'working') return
    let check: Partial<Awaited<ReturnType<typeof maintenance.checkUpdate>>> = {}
    try {
      check = JSON.parse(review ?? '{}')
    } catch {
      /* Only the words before the update are missing. */
    }
    const now = Date.now()
    const live: Live = {
      job,
      progress: newProgress(),
      shown: this.runs.get(gateway)?.shown ?? new Set(),
      run: {
        gateway,
        ...this.host.about(gateway),
        serial: ++this.serial,
        phase: 'working',
        started: now,
        from: check.version || undefined,
        to: check.target || check.rollback || undefined,
        commits: check.commits ?? [],
        lines: [],
        work: [],
        workCount: 0,
        selectable: false,
        canCancel: false,
        canForce: false,
        cancelling: false,
        steps: updateSteps.map((id) =>
          id === 'check' ? { id, state: 'done', started: now, finished: now } : { id, state: 'waiting' },
        ),
      },
    }
    this.runs.set(gateway, live)
    this.publish()
    void this.follow(live)
  }

  private step(live: Live, states: Partial<Record<string, UpdateStepState>>) {
    const now = Date.now()
    return live.run.steps.map((step) => {
      const state = states[step.id] ?? step.state
      if (state === step.state) return step
      return {
        ...step,
        state,
        ...(state === 'active' ? { started: now } : {}),
        ...(state === 'done' || state === 'skipped' || state === 'failed'
          ? { started: step.started ?? now, finished: now }
          : {}),
      }
    })
  }
  private async follow(live: Live) {
    const { gateway } = live.run
    const began = Date.now()
    let sawRunning = false
    let missed = 0
    let tracked = true
    // The wait for Bots alone can take half an hour. The steps say where it is.
    while (Date.now() - began < 3 * 3600_000) {
      const delay = live.shown.size > 0 ? (live.progress.gap ? 5000 : 2000) : live.progress.gap ? 15000 : 10000
      await new Promise<void>((resolve) => {
        let done = false
        const finish = () => {
          if (done) return
          done = true
          if (live.wake === finish) live.wake = undefined
          resolve()
        }
        live.wake = finish
        void this.wait(delay).then(finish, finish)
      })
      if (!this.current(live)) return
      let read: Awaited<ReturnType<typeof maintenance.updateStatus>> | undefined
      try {
        read = await maintenance.updateStatus(this.host.http(gateway), live.job!)
      } catch (error) {
        if (error instanceof GatewayHttpError && [404, 405].includes(error.status)) {
          tracked = false
          break
        }
      }
      if (!this.current(live)) return
      if (read?.lost) {
        // Not registered yet, or the restarted gateway has forgotten it. Its version then says what happened.
        if (sawRunning || live.progress.gap || ++missed > 10) {
          tracked = false
          break
        }
        continue
      }
      live.progress = read ? readProgress(live.progress, read.status) : unanswered(live.progress)
      const p = live.progress
      sawRunning ||= !!read?.status.running
      const waiting = !!read?.status.waiting
      const states = Object.fromEntries(
        updateSteps.filter((id) => id !== 'confirm').map((id) => [id, progressState(p, id, waiting)]),
      )
      this.patch(live, {
        steps: this.step(live, states),
        lines: p.lines,
        drain:
          states.drain === 'active'
            ? {
                names: (p.drain?.profiles ?? []).map((name) => this.host.botName(gateway, name)),
                until: p.deadline,
              }
            : undefined,
        ...(read
          ? {
              work: waiting ? (read.work?.labels ?? []) : [],
              workCount: waiting ? (read.work?.count ?? 0) : 0,
              workRevision: read.work?.revision,
              canCancel: read.status.canCancel,
              canForce: read.canForce,
              cancelling: read.status.cancelling,
            }
          : {}),
      })
      if (p.finished) break
      if (read && !read.status.running && sawRunning) {
        live.progress = { ...p, finished: true, code: p.code ?? 0 }
        break
      }
    }
    await this.confirm(live, tracked)
  }
  private async confirm(live: Live, tracked: boolean) {
    const { gateway, from: before } = live.run
    const p = live.progress
    const code = tracked ? p.code : undefined
    const stopped =
      p.cancelled || (code ?? 0) !== 0 || /^(failed|interrupted)$/.test(p.receipt?.outcome ?? '')
    const quiet = {
      canCancel: false,
      canForce: false,
      cancelling: false,
      drain: undefined,
      work: [],
      workCount: 0,
    }
    if (stopped) this.patch(live, quiet)
    else {
      const skipped = !p.drain && live.run.steps.find((s) => s.id === 'drain')?.state !== 'done'
      this.patch(live, {
        ...quiet,
        steps: this.step(live, {
          check: 'done',
          drain: skipped ? 'skipped' : 'done',
          install: 'done',
          restart: 'done',
          confirm: 'active',
        }),
      })
    }
    const http = () => this.host.http(gateway)
    let receipt = p.receipt
    if (!receipt?.outcome)
      receipt = await Promise.resolve()
        .then(() => maintenance.readReceipt(http(), { actionId: live.job?.actionId, code }))
        .catch(() => undefined)
    // The status of a run names its outcome only. The full receipt says why Hermes stopped.
    else if (stopped && !p.cancelled && !receipt.stop && live.job?.actionId) {
      const stop = await maintenance.stopReason(http(), live.job.actionId).catch(() => '')
      if (stop) receipt = { ...receipt, stop }
    }
    // The dashboard restarts last. Read until the version moves, for up to a minute and a half.
    let after: string | undefined
    for (let attempt = 0; attempt < (p.cancelled ? 1 : 18); attempt++) {
      if (attempt) await this.wait(5000)
      if (!this.current(live)) return
      const version = await Promise.resolve()
        .then(() => maintenance.hermesVersion(http()))
        .catch(() => undefined)
      if (!version) continue
      after = version
      if (!before || !sameVersion(before, version) || stopsReading(attempt, code)) break
    }
    if (!this.current(live)) return
    const end = updateEnding({ code, receipt, before, after, lines: p.lines, cancelled: p.cancelled })
    const installed = receipt?.version ?? completedVersion(p.lines)
    if (end.kind === 'unchanged' && end.version && installed && !sameVersion(installed, end.version))
      live.run = {
        ...live.run,
        note: {
          key: 'Hermes says it installed %1$@, but %2$@ still reports %3$@. Restarting Hermes may finish it.',
          values: [normalVersion(installed), live.run.name, normalVersion(end.version)],
        },
      }
    if (end.kind === 'updated' && receipt?.owed)
      live.run = { ...live.run, note: { key: receipt.owed, values: [] } }
    if (after) {
      const known = this.versions.get(gateway)
      this.versions.set(
        gateway,
        end.kind === 'updated'
          ? { version: after, available: false, grant: this.host.grant?.(gateway) }
          : { available: false, ...known, version: after, grant: this.host.grant?.(gateway) },
      )
    }
    this.end(live, end)
  }
  private end(live: Live, end: UpdateEnd) {
    const worked = live.run.phase === 'working'
    const good = end.kind === 'updated' || end.kind === 'unchanged' || end.kind === 'unconfirmed'
    const now = Date.now()
    this.patch(live, {
      phase: 'ended',
      end,
      canCancel: false,
      canForce: false,
      cancelling: false,
      changing: false,
      drain: undefined,
      steps: live.run.steps.map((step) =>
        step.state !== 'active'
          ? step
          : good
            ? { ...step, state: 'done', finished: now }
            : end.kind === 'failed'
              ? { ...step, state: 'failed', finished: now }
              : { ...step, state: 'waiting' },
      ),
    })
    if (worked && this.current(live)) this.host.ended(live.run, live.shown.size > 0)
  }
}
