import { uiText } from '../shared/localization'
import { offVisibilityChange, onVisibilityChange, windowHidden } from '../windowVisibility'
import { useEffect, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { defaultHead } from '../hq/heads/head'
import { isRemote } from '../shared/availability'
import { errorText, normalizedColor } from '../shared/identity'
import { matchWords } from '../shared/agent'
import type { GatewaySection } from '../shared/gateways'
import { linkChoices, type LinkChange, type LinkedBot, type LinkedTarget } from '../shared/linkedBots'
import { hasLinkedDrafts, keepLinkedDrafts } from '../linkedDrafts'
import { get, modal, set, toast, useHQ } from '../store'
import { Face } from './Face'
import { GatewaySignIn } from './GatewaySignIn'
import { OpenClawSignIn } from './OpenClawSignIn'
import { Dialog, Feedback, Row, Section, Toggle } from './ui'

export function showLinkedBots() {
  if (get().modal === 'search') modal()
  set({ gatewayOpen: 'bots' })
}

export function openLinkedBot(id: string, profile: string, directory = false, offer?: string, session?: string) {
  set({ linkedTarget: { id, profile, directory, offer, session }, sidebarOpen: false })
  modal('linkedChat')
}

/** Info and editors for a linked Bot, over whatever is open here. */
export function openLinkedProfile({ id, profile }: LinkedTarget, page: 'edit' | 'info' | 'face') {
  if (get().modal === 'search') modal()
  set({ linkedProfile: { id, profile, page } })
}

/** The same Bot in its own gateway's window, for what can't be changed from here. */
export function openLinkedSource({ id, profile }: LinkedTarget, action: 'edit' | 'info') {
  if (get().modal === 'search') modal()
  void window.hq.call('linkedBots', { [action]: { id, profile } }).catch(toast)
}

// Use existing window presence and opted-in background summaries. Only the
// explicit picker below can request a fresh read from closed gateways.
export function useRefreshLinkedBots() {
  const active = useHQ((s) => (!s.host ? undefined : isRemote(s.host) ? s.host.gatewayId : ''))
  const enabled = useHQ((s) => !s.gatewayOpen)
  const hasLinks = useHQ((s) => !!s.linkedBots?.length)
  useEffect(() => {
    if (!enabled || active === undefined || window.hq.utility) return
    let live = true
    const refresh = async () => {
      if (windowHidden()) return
      try {
        const { sources } = await window.hq.call('linkedBots', {})
        if (live && (sources.length || JSON.stringify(sources) !== JSON.stringify(get().linkedBots))) {
          set({ linkedBots: sources })
        }
        // A removed or signed-out gateway takes the words typed to its Bots along.
        if (live && hasLinkedDrafts())
          keepLinkedDrafts((await window.hq.call('gatewayList', undefined)).gateways.map((g) => g.id))
      } catch {
        // Keep the last labels while the saved directory is locked.
      }
    }
    void refresh()
    const stop = window.hq.listen((event) => {
      if (event.kind === 'linkedBotsChanged') void refresh()
    })
    const timer = hasLinks ? window.setInterval(refresh, 15000) : undefined
    onVisibilityChange(refresh)
    window.addEventListener('focus', refresh)
    return () => {
      live = false
      stop()
      clearInterval(timer)
      offVisibilityChange(refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [active, enabled, hasLinks])
}

export function LinkedFace({ bot, size }: { bot: Pick<LinkedBot, 'profile' | 'face'>; size: number }) {
  if (bot.face) return <Face bot={bot.face} size={size} />
  const { profile } = bot
  const head = defaultHead(profile, false)
  return <Face bot={{ head, shape: 'blob', color: normalizedColor(null, profile) }} size={size} />
}

export function LinkedBotsDialog({
  active,
  name,
  close,
}: {
  active: string
  name: string
  close: () => void
}) {
  const saved = useHQ((s) => s.linkedBots)
  const mac = useHQ((s) => s.host?.platform === 'darwin')
  const visibility = useHQ((s) => s.prefs.botVisibility)
  const [query, search] = useState('')
  const [login, signIn] = useState<'hermes' | 'openclaw'>()
  const [pending, queue] = useState<LinkChange[]>([])
  const writes = useRef(Promise.resolve())
  const [closing, finish] = useState(false)
  const [error, fail] = useState('')
  const [directory, show] = useState<GatewaySection[]>()
  const [attempt, reload] = useState(0)
  useEffect(() => {
    if (login) return
    let live = true
    const timers: ReturnType<typeof setTimeout>[] = []
    fail('')
    async function check(source?: string, retries = 0) {
      try {
        const result = await window.hq.call('linkedBots', { refresh: true, source })
        if (!live) return
        set({ linkedBots: result.sources })
        if (source === undefined) {
          const next = result.directory.filter((g) => g.id !== active)
          show(
            next.map((g) => {
              if (g.state === 'online' && !g.background) return g
              void check(g.id)
              return { ...g, state: 'connecting' }
            }),
          )
        } else {
          const row = result.directory.find((g) => g.id === source)
          const retry = row?.state === 'connecting' && retries < 4
          if (retry) timers.push(setTimeout(() => void check(source, retries + 1), 2000))
          show((prior) =>
            prior?.flatMap((g) => {
              if (g.id !== source) return [g]
              if (!row) return []
              return [row.state === 'connecting' && !retry ? { ...row, state: 'offline' as const } : row]
            }),
          )
        }
      } catch (err) {
        if (!live) return
        fail(errorText(err))
        show((prior) => prior?.map((g) => (g.id === source ? { ...g, state: 'offline' } : g)))
      }
    }
    void check()
    return () => {
      live = false
      timers.forEach(clearTimeout)
    }
  }, [active, login, attempt])
  const checking = (!directory && !error) || directory?.some((g) => g.state === 'connecting')
  useEffect(() => {
    if (closing && !pending.length) close()
  }, [closing, pending.length, close])
  function done() {
    if (closing) return
    if (pending.length) finish(true)
    else close()
  }
  function updateLinks(change: LinkChange) {
    if (closing) return
    // Reflect taps immediately without disabling a focused switch. Serialize
    // writes so a quick on/off pair also reaches secure storage in that order.
    queue((prior) => [...prior, change])
    fail('')
    writes.current = writes.current.then(async () => {
      try {
        const { sources } = await window.hq.call('linkedBots', { change })
        set({ linkedBots: sources })
      } catch (err) {
        finish(false)
        fail(errorText(err))
      } finally {
        queue((prior) => prior.filter((item) => item !== change))
      }
    })
  }
  if (login) {
    const Login = login === 'hermes' ? GatewaySignIn : OpenClawSignIn
    return (
      <Login
        stayInPicker
        initialError=""
        cancel={() => signIn(undefined)}
        close={() => {
          signIn(undefined)
          search('')
        }}
      />
    )
  }
  const q = query.trim().toLocaleLowerCase()
  const sources = directory?.map((source) => {
    const prior = saved?.find((s) => s.id === source.id)
    const bots = linkChoices(source, prior)
    const claw = source.engine === 'openclaw'
    const label = source.name + ' · ' + (source.harness === 'hq' ? 'HQ' : claw ? 'OpenClaw' : 'Hermes')
    const matches = bots.filter((b) => matchWords([label, b.name, '@' + b.profile].join(' '), q))
    if (!matches.length && !matchWords(label, q)) return null
    let all = prior?.all === true
    const selected = new Set(prior?.bots.filter((bot) => bot.individual).map((bot) => bot.profile))
    const excluded = new Set(prior?.excluded)
    for (const edit of pending) {
      if (edit.id !== source.id) continue
      if (edit.unavailable) selected.clear()
      else if (edit.profile === undefined) {
        all = edit.enabled
        excluded.clear()
      } else if (all) {
        if (edit.enabled) excluded.delete(edit.profile)
        else excluded.add(edit.profile)
      } else if (edit.enabled) selected.add(edit.profile)
      else selected.delete(edit.profile)
    }
    // A fresh list already drops Bots that are gone, and one that is only out of reach may come back.
    const unavailable = !all && source.state === 'offline' && source.signedOut ? selected.size : 0
    const change = (enabled: boolean, profile?: string) =>
      void updateLinks({ id: source.id, profile, enabled })
    return (
      <Section
        key={source.id}
        title={label}
        action={
          source.state !== 'online' && (
            <small>{source.state === 'connecting' ? uiText("Connecting…") : uiText("Offline")}</small>
          )
        }
      >
        {claw && (
          <Row
            className="gateway-description"
            detail={uiText("Include future Bots, except the ones you turn off.")}
            right={
              <Toggle
                label={'All Bots from ' + source.name}
                on={all}
                disabled={closing}
                change={(on) => change(on)}
              />
            }
          >
            {uiText("All Bots")}
          </Row>
        )}
        {matches.map((bot) => (
          <Row
            key={bot.profile}
            leading={<LinkedFace bot={bot} size={28} />}
            detail={'@' + bot.profile + ' · Main chat'}
            right={
              <Toggle
                label={bot.name + ' · @' + bot.profile + ' · ' + source.name}
                on={all ? !excluded.has(bot.profile) : selected.has(bot.profile)}
                disabled={closing}
                change={(on) => change(on, bot.profile)}
              />
            }
          >
            {bot.name}
          </Row>
        ))}
        {unavailable > 0 && (
          <Row action={closing ? undefined : () => void updateLinks({ id: source.id, enabled: false, unavailable: true })}>
            {uiText("Remove unavailable links (%@)").replace('%@', String(unavailable))}
          </Row>
        )}
        {!bots.length && source.state !== 'connecting' && (
          <Row>
            {source.state === 'online' ? 'No visible Bots' : 'Refresh when the gateway is available.'}
          </Row>
        )}
      </Section>
    )
  })
  return (
    <Dialog
      header
      label={uiText("Add Bots from gateways")}
      className="gateways-dialog"
      onClose={done}
      footer={
        <button className="primary" onClick={done} disabled={closing}>
          {uiText("Done")}
        </button>
      }
    >
      <div className="dialog-body">
        <input
          className="field"
          type="search"
          data-focus
          value={query}
          onChange={(e) => search(e.target.value)}
          placeholder={uiText("Search Bots and gateways")}
          aria-label={uiText("Search Bots and gateways")}
        />
        <p className="hint">
          Add Bots to {name} on this {mac ? 'Mac' : 'computer'}. You can chat here while each Bot stays on its original gateway.
          {visibility &&
            visibility !== 'all' &&
            ' Your sidebar is filtered. Use Search or show all Bots to find linked Bots.'}
        </p>
        <div className="gateway-options">
          <span role="status">{checking ? 'Checking gateways…' : uiText("Saved gateways")}</span>
          <button
            className="link"
            onClick={() => reload((n) => n + 1)}
            disabled={!!pending.length || closing}
          >
            {uiText("Refresh")}
          </button>
        </div>
        {error && <Feedback loading={false} error={error} reload={() => reload((n) => n + 1)} />}
        {sources}
        {directory && !checking && !sources?.some(Boolean) && (
          <p className="hint">
            {directory.length
              ? uiText("No matching Bots or gateways.")
              : 'Connect another gateway to choose its Bots.'}
          </p>
        )}
        <Section title={uiText("Connect another gateway")}>
          <Row
            icon={Plus}
            className={closing ? 'muted' : undefined}
            action={closing ? undefined : () => signIn('openclaw')}
          >
            {uiText("Connect to OpenClaw")}
          </Row>
          <Row
            icon={Plus}
            className={closing ? 'muted' : undefined}
            action={closing ? undefined : () => signIn('hermes')}
          >
            Add Hermes gateway
          </Row>
        </Section>
      </div>
    </Dialog>
  )
}
