import { uiText } from '../../shared/localization'
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { threadMeta } from '../../threadViews'
import { get, loadMain, loadShareChat, selectBot, set, toast, useHQ } from '../../store'
import type { QuickAction } from '../../shared/quickActions'
import { presenceOf, usePresence } from '../../botPresence'
import { Prompt } from '../Prompts'
import { useResource } from '../ui'
import { isHQ } from '../../shared/availability'
import { errorText } from '../../shared/identity'
import { windowHidden } from '../../windowVisibility'
import { activityRows, gatewayHealth, type ActivityRead } from './activityModel'
import { openRequests, otherRequests, unopenedRequests, waitingChats, type OtherRequest, type WaitingChat } from './requests'
import { GatewayPrompt, useGatewayRequests } from './GatewayRequest'
import { safeSummary, savedSession } from './savedSession'

export const reportsActivity = (a: QuickAction) =>
  a.kind === 'gateway-status' || a.kind === 'active-runs' || a.kind === 'needs-you' || a.kind === 'approvals'

async function readActivity(profiles: string[], profile: string) {
  // HQ knows of every chat that waits, also a schedule's, which no list of chats shows.
  const own = isHQ(get().host) ? await window.hq.call('waitingChats', undefined).catch(() => undefined) : undefined
  const status = window.hq.call('favoriteStatus', { profile }).catch(() => undefined)
  const reads: ActivityRead[] = []
  for (let i = 0; i < profiles.length; i += 3) {
    reads.push(
      ...(await Promise.all(
        profiles.slice(i, i + 3).map(async (bot) => {
          const [live, delegation, active] = await Promise.all([
            window.hq.call('sessions', { profile: bot, scope: 'live' }).catch(() => undefined),
            window.hq.rpc(bot, 'delegation.status', {}).catch(() => undefined),
            // An older gateway or OpenClaw has no such list. Requests in open chats still show.
            window.hq.rpc(bot, 'session.active_list', {}).catch(() => undefined),
          ])
          const sessions = Array.isArray(live?.sessions) ? live.sessions : undefined
          return {
            profile: bot,
            sessions,
            waiting: own
              ? own.chats.flatMap(({ profile, sid }) => (profile === bot ? [{ profile, sid, title: '' }] : []))
              : waitingChats(bot, active?.sessions, sessions),
            more: !!live?.next_cursor || (live?.sessions?.length || 0) >= 200,
            helpers: Array.isArray(delegation?.active) ? delegation.active : undefined,
          }
        }),
      )),
    )
  }
  return { reads, report: await status }
}

type Snapshot = Awaited<ReturnType<typeof readActivity>>
const Context = createContext<{ snapshot?: Snapshot; loading: boolean; tick: number }>({ loading: false, tick: 0 })

// One bounded read per refresh, shared by every expanded activity card.
export function ActivityProvider({
  profile,
  enabled,
  tick,
  children,
}: {
  profile: string
  enabled: boolean
  tick: number
  children: ReactNode
}) {
  const bots = useHQ((s) => s.bots)
  const online = useHQ((s) => s.status === 'online')
  const gateway = useHQ((s) => s.host?.gatewayId)
  const profiles = bots.filter((b) => !b.hidden && !b.members).map((b) => b.id)
  // A non-default profile query scopes /api/status to that one Bot and can
  // hide a failure on another channel. Use the account report when available.
  const selected = profiles.includes('default')
    ? 'default'
    : profiles.includes(profile)
      ? profile
      : profiles[0]
  const scope = JSON.stringify([gateway, selected, profiles])
  const { value, loading } = useResource(
    async () => {
      if (enabled && online && selected) return { scope, data: await readActivity(profiles, selected) }
    },
    [scope, enabled, online, tick],
    true,
  )
  const snapshot = value?.scope === scope && online ? value.data : undefined
  return <Context.Provider value={{ snapshot, loading, tick }}>{children}</Context.Provider>
}

async function openOwner(profile: string, sid: string) {
  const { workspace, host, prefs } = get()
  try {
    const row = await savedSession(profile, sid)
    const current = get()
    if (
      current.workspace !== workspace ||
      current.prefs.quickPage !== prefs.quickPage ||
      current.host?.gatewayId !== host?.gatewayId
    )
      return
    if (
      row &&
      current.status === 'online' &&
      current.bots.some((b) => b.id === profile && !b.hidden && !b.members)
    )
      return await selectBot(profile, sid, false, row)
  } catch {
    /* A missing owner must never redirect to the Bot's main chat. */
  }
  toast('This conversation is unavailable. Refresh Favorites.')
}

// The words of a request are only in its chat. Read each waiting one in the
// background, up to three at a time. Nothing is selected, marked read or answered.
function useWaitingChats(waiting: WaitingChat[], read: unknown) {
  const tried = useRef<{ read: unknown; keys: Set<string>; running: number }>({ read, keys: new Set(), running: 0 })
  const online = useHQ((s) => s.status === 'online')
  const latest = useRef(waiting)
  latest.current = waiting
  const rows = JSON.stringify(waiting.map((w) => [w.profile, w.sid]))
  useEffect(() => {
    const state = tried.current
    if (state.read !== read) {
      state.read = read
      state.keys.clear()
    }
    const next = () => {
      if (!online || get().status !== 'online') return
      for (const { profile, sid } of latest.current) {
        const key = JSON.stringify([profile, sid])
        if (state.running >= 3) return
        if (state.keys.has(key)) continue
        state.keys.add(key)
        state.running++
        const main = get().bots.find((b) => b.id === profile)?.session === sid
        // A chat that cannot be read keeps its row, which leads there.
        void (main ? loadMain(profile) : loadShareChat(profile, sid))
          .catch(() => {})
          .finally(() => {
            state.running--
            next()
          })
      }
    }
    next()
  }, [rows, read, online])
}

// Bots the shared list already calls waiting. They stand in for a gateway whose
// requests could not be read, and lead to its own window.
function useOtherRequests(tick: number, only?: string) {
  const shared = useHQ((s) => (s.gatewayTabs?.enabled ? s.gatewayTabs : undefined))
  const names = shared?.gateways.filter((g) => g.id !== shared.id) ?? []
  const ids = JSON.stringify(names.map((g) => g.id))
  const on = !!names.length && !only
  const { value, reload } = useResource(
    async () => (on && !windowHidden() ? window.hq.call('gatewayDirectory', { refresh: false }) : []),
    [on, ids, tick],
    true,
  )
  useEffect(() => {
    if (!on) return
    return window.hq.listen((event) => {
      if (event.kind === 'gatewayRosterChanged' && !windowHidden()) reload()
    })
  }, [on, reload])
  // A Bot there starting or finishing to wait is a reason to read its requests again.
  const marked = on ? otherRequests(value, names) : []
  const { list, error, loading } = useGatewayRequests(on, ids + JSON.stringify(marked.map((o) => [o.gateway, o.sid])), tick)
  return {
    here: on ? shared?.gateways.find((g) => g.id === shared.id)?.name : undefined,
    requests: list?.requests ?? [],
    rows: marked.filter((o) => !list?.read.includes(o.gateway)),
    unchecked: list?.unchecked ?? [],
    error,
    loading,
  }
}

async function openOther({ gateway, profile, sid }: Pick<OtherRequest, 'gateway' | 'profile' | 'sid'>) {
  try {
    await window.hq.call('gatewayUse', { id: gateway, profile, sid })
  } catch (error) {
    if (!errorText(error).includes('Gateway change cancelled')) toast(error)
  }
}

function Requests({ a }: { a: QuickAction }) {
  const { snapshot, tick } = useContext(Context)
  const threads = useHQ(threadMeta)
  const bots = useHQ((s) => s.bots).filter((b) => !b.hidden && !b.members)
  const name = (profile: string) => bots.find((b) => b.id === profile)?.name || profile
  const requests = openRequests(
    threads,
    bots.map((b) => b.id),
    a.bot,
  )
  const waiting = unopenedRequests(snapshot?.reads ?? [], Object.values(threads), a.bot)
  useWaitingChats(waiting, snapshot)
  const readOnly = useHQ((s) => s.host?.readOnly)
  const others = useOtherRequests(tick, a.bot)
  const count = requests.length + waiting.length + others.requests.length + others.rows.length
  // With several gateways on one card, every row says which one it is.
  const place = others.here ? others.here + ' · ' : ''
  const missed = (
    <>
      {others.loading && <small role="status">{uiText('Checking other gateways…')}</small>}
      {!!others.unchecked.length && (
        <small>{uiText('Not checked: %@').replace('%@', () => others.unchecked.join(', '))}</small>
      )}
      {others.error && <small role="status">{others.error}</small>}
    </>
  )
  // Say so when only this window's chats could be checked.
  const checked = !!snapshot && snapshot.reads.every((r) => (a.bot && a.bot !== r.profile) || r.waiting)
  // No all-clear before every gateway has answered or is named as not checked.
  if (!count && others.loading) return missed
  if (!count)
    return a.kind === 'approvals' ? (
      <>
        <strong>{uiText('No Approvals Waiting')}</strong>
        <small>{uiText('Tool permissions and bot questions show here for one-tap answers.')}</small>
        {!checked && <small>{uiText('Only open chats were checked.')}</small>}
        {missed}
      </>
    ) : (
      <>
        <small>{uiText(checked ? 'No pending requests.' : 'No pending requests in open chats.')}</small>
        {missed}
      </>
    )
  return (
    <>
      <small role="status">{uiText('%@ waiting').replace('%@', String(count))}</small>
      {readOnly && !!requests.length && (
        <small role="status">
          {uiText('This window is read-only. Allow changes to this gateway to answer.')}
        </small>
      )}
      {requests.map(({ id, chatKey, thread, question }) => (
        <section className="qa-request" key={id} aria-label={place + name(thread.profile)}>
          <button className="link" onClick={() => void selectBot(thread.profile, thread.sid)}>
            {uiText('Open')} {place}
            {name(thread.profile)}
          </button>
          {question.type === 'approval' || question.type === 'clarify' || question.type === 'device' ? (
            <Prompt q={question} t={thread} chatKey={chatKey} listed />
          ) : (
            <small>{uiText('A reply is needed.')}</small>
          )}
        </section>
      ))}
      {waiting.map((w) => (
        <section className="qa-request" key={'waiting|' + w.profile + '|' + w.sid} aria-label={place + name(w.profile)}>
          <button className="link" onClick={() => void openOwner(w.profile, w.sid)}>
            {uiText('Open')} {place}
            {name(w.profile)}
            {w.title && ' · ' + safeSummary(w.title)}
          </button>
          <small>{uiText('Status unconfirmed. Open chat to review.')}</small>
        </section>
      ))}
      {others.requests.map((r) => (
        <section className="qa-request" key={'request|' + r.ticket} aria-label={r.name + ' · ' + r.bot}>
          <button className="link" onClick={() => void openOther(r)}>
            {uiText('Open')} {r.name} · {r.bot}
          </button>
          {r.question ? (
            <GatewayPrompt key={r.ticket} r={r} question={r.question} />
          ) : (
            <small>
              {uiText(
                r.ownChat
                  ? 'A reply is needed.'
                  : r.openClaw
                    ? 'Respond in OpenClaw'
                    : 'Status unconfirmed. Open chat to review.',
              )}
            </small>
          )}
        </section>
      ))}
      {others.rows.map((o) => (
        <section
          className="qa-request"
          key={'other|' + o.gateway + '|' + o.profile}
          aria-label={o.name + ' · ' + o.bot}
        >
          <button className="link" onClick={() => void openOther(o)}>
            {uiText('Open')} {o.name} · {o.bot}
          </button>
          <small>{uiText(o.openClaw ? 'Respond in OpenClaw' : 'Status unconfirmed. Open chat to review.')}</small>
        </section>
      ))}
      {missed}
    </>
  )
}

// A standing problem, such as a provider that needs signing in again.
function Problems({ a }: { a: QuickAction }) {
  const bots = useHQ((s) => s.bots).filter((b) => !b.hidden && !b.members && (!a.bot || a.bot === b.id))
  const alerts = usePresence(
    useShallow((s) => bots.map((bot) => presenceOf(s, bot).attention ?? '')),
  )
  return bots.map((bot, i) => {
    const attention = alerts[i]
    return (
      attention && (
        <section className="qa-request" key={bot.id} aria-label={bot.name}>
          <button className="link" onClick={() => void selectBot(bot.id)}>
            {uiText('Open')} {bot.name}
          </button>
          <small className="qa-late">{attention}</small>
        </section>
      )
    )
  })
}

export function Activity({ a }: { a: QuickAction }) {
  const { snapshot, loading } = useContext(Context)
  const threads = useHQ(threadMeta)
  const bots = useHQ((s) => s.bots).filter((b) => !b.hidden && !b.members)
  const online = useHQ((s) => s.status === 'online')
  const name = (profile: string) => bots.find((b) => b.id === profile)?.name || profile
  const { chats, helpers, partial } = activityRows(
    (snapshot?.reads ?? bots.map((b) => ({ profile: b.id }))).filter((r) => !a.bot || r.profile === a.bot),
    Object.values(threads),
  )
  const health = gatewayHealth(snapshot?.report)
  const aggregate = !a.bot ? snapshot?.report?.active : undefined
  const total = Math.max(chats.length, aggregate || 0)
  const warning = !online
    ? 'Offline · Activity may be stale.'
    : !snapshot && loading
      ? 'Checking activity…'
      : [
          health.stale && 'Stale gateway report',
          (partial || health.partial || total > chats.length) && 'Partial report',
        ]
          .filter(Boolean)
          .join(' · ')
  const totals =
    total +
    (total === 1 ? ' active chat' : ' active chats') +
    ' · ' +
    helpers.length +
    (helpers.length === 1 ? ' helper' : ' helpers')
  if (a.kind === 'gateway-status')
    return (
      <>
        <strong>
          {!online ? uiText("Offline") : !snapshot && loading ? 'Checking gateway…' : health.label}
          {!!health.outages.length && ' · ' + health.outages.length + ' down'}
        </strong>
        {warning && <small role="status">{warning}</small>}
        {online && snapshot && <small>{totals}</small>}
        {health.outages.slice(0, 4).map((p) => (
          <small className="qa-late" key={p.label}>
            {p.label} · {p.state}
          </small>
        ))}
        <button className="link" onClick={() => set({ gatewayOpen: true })}>
          {uiText("Gateways")}
        </button>
      </>
    )
  return (
    <>
      {a.kind !== 'active-runs' && <Requests a={a} />}
      {a.kind === 'needs-you' && <Problems a={a} />}
      {a.kind !== 'approvals' && (
        <>
          {warning && <small role="status">{warning}</small>}
          {online && (snapshot || chats.length + helpers.length > 0) && (
            <>
              <small>
                {total} running · {helpers.length} {helpers.length === 1 ? 'helper' : 'helpers'}
              </small>
              {chats.map((c) => (
                <button
                  className="link"
                  key={c.profile + '|' + c.sid}
                  onClick={() => void openOwner(c.profile, c.sid)}
                >
                  {name(c.profile)} · {safeSummary(c.title)}
                </button>
              ))}
              {helpers.map((h) => (
                <button
                  className="link"
                  key={'helper|' + h.profile + '|' + h.id}
                  disabled={!h.owner}
                  onClick={() => void openOwner(h.profile, h.owner)}
                >
                  Helper · {name(h.profile)} · {safeSummary(h.goal)}
                  {!h.owner && ' · Owner unavailable'}
                </button>
              ))}
            </>
          )}
        </>
      )}
    </>
  )
}
