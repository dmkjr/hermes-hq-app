import type { GatewayClient } from '../vendor/hermes/node/gateway-client'
import { finishedReply } from '../src/shared/chatPreview'
import { toMessages } from '../src/shared/messages'
import { millis, record, string } from '../src/shared/identity'
import type { Bot, Question } from '../src/shared/types'
import type { AlertChat, AlertHandlers, AlertSource } from './backgroundAlerts'
import { decisionInfo } from './claw/decision'
import { liveChats, liveRank } from './liveChats'
import { Profiles } from './profiles'
import { outsideChat } from '../src/shared/sessionVisibility'
import { readTranscriptPage } from './transcriptPage'

const rank = liveRank
const rosterGap = 60000

/** Hermes lists the chats that work or wait without opening any of them. */
export function hermesAlerts(
  client: GatewayClient,
  { changed }: AlertHandlers,
  connect?: (profile: string) => GatewayClient,
): AlertSource {
  const activity = liveChats(() => client)
  const tips = new Map<string, string>()
  const profiles = new Profiles(() => client)
  const owners = new Map<string, string>()
  const working = new Set<string>()
  const readers = new Set<GatewayClient>()
  const pooled = new Map<string, { client: GatewayClient; refs: number }>()
  let closed = false
  let bots: Bot[] = [],
    rosterAt = 0,
    dirty = true
  client.on('event', (event) => {
    if (event.type === 'gateway.ready') activity.recheck()
    else if (event.type !== 'sessions.changed') return
    const changes = record(event.payload).changes
    for (const row of Array.isArray(changes) ? changes.slice(0, 500) : []) {
      const { profile, session_ids: ids } = record(row)
      if (typeof profile !== 'string' || !Array.isArray(ids)) continue
      for (const id of ids.slice(0, 500)) if (typeof id === 'string') owners.set(id, profile)
    }
    while (owners.size > 5000) owners.delete(owners.keys().next().value!)
    dirty = true
    changed()
  })
  client.start()
  client.drain()
  const statuses = () => activity.read()
  return {
    async read() {
      let live = await statuses()
      if (
        dirty ||
        Date.now() - rosterAt >= rosterGap ||
        [...working].some((id) => !rank[live.get(id)?.status ?? ''])
      ) {
        dirty = false
        try {
          bots = (await profiles.list()).filter((b) => !b.hidden)
        } catch (error) {
          dirty = true
          throw error
        }
        rosterAt = Date.now()
        // A turn can start while the roster is read. Its own message is not a reply.
        live = await statuses()
      }
      working.clear()
      for (const [id, { status }] of live) if (rank[status]) working.add(id)
      const chats: AlertChat[] = []
      const own = new Set<string>()
      const activeTips = new Set<string>()
      for (const bot of bots) {
        const row = profiles.rows.get(bot.id)
        const main = row?.canonical_session
        const last = string(row?.last_session?.id)
        if (last && !owners.has(last)) owners.set(last, bot.id)
        if (!main?.id) continue
        const ids = [main.resolved_id, main.id].filter((id): id is string => !!id)
        const current = ids.map((id) => live.get(id)).find((state) => state && rank[state.status])
        for (const id of ids) own.add(id)
        tips.set(main.id, ids[0])
        activeTips.add(main.id)
        chats.push({
          sid: main.id,
          profile: bot.id,
          main: true,
          at: millis(main.last_active),
          preview: string(main.preview),
          busy: !!current,
          waiting: current?.status === 'waiting',
        })
      }
      for (const key of tips.keys()) if (!activeTips.has(key)) tips.delete(key)
      while (tips.size > 500) tips.delete(tips.keys().next().value!)
      const shown = new Set(bots.map((b) => b.id))
      for (const [sid, { status, at, preview, source }] of live) {
        const profile = owners.get(sid)
        if (own.has(sid) || !profile || !shown.has(profile)) continue
        chats.push({
          sid,
          profile,
          main: false,
          at,
          preview,
          busy: !!rank[status],
          waiting: status === 'waiting',
          ...(outsideChat({ id: sid, source }) ? { outside: true } : {}),
        })
      }
      return { names: new Map(bots.map((b) => [b.id, b.name])), chats }
    },
    // A roster preview does not say who wrote it. A turn that failed, or one Bot
    // answering another, must not read as a reply for the person.
    async verify({ profile, sid }) {
      if (closed) return
      const id = tips.get(sid) ?? sid
      let entry: { client: GatewayClient; refs: number } | undefined
      if (profile !== 'default') {
        entry = pooled.get(profile)
        if (!entry) {
          const own = connect?.(profile)
          if (!own) return
          entry = { client: own, refs: 0 }
          pooled.set(profile, entry)
          readers.add(own)
          own.start()
          own.drain()
        }
        entry.refs++
      }
      try {
        const page = await readTranscriptPage(entry?.client ?? client, id, 48)
        if (
          page.available === false ||
          page.reset ||
          (page.session_id && page.session_id !== id) ||
          !page.rows?.length
        )
          return
        return finishedReply(toMessages(page.rows))
      } finally {
        if (entry) {
          entry.refs--
          if (entry.refs <= 0) {
            if (pooled.get(profile) === entry) pooled.delete(profile)
            readers.delete(entry.client)
            entry.client.kill()
          }
        }
      }
    },
    stale: () => {
      dirty = true
    },
    close: () => {
      closed = true
      client.kill()
      pooled.clear()
      for (const reader of readers) reader.kill()
      readers.clear()
    },
  }
}

type ClawReader = {
  roster(input: {}): Promise<Bot[]>
  activity(): Promise<AlertChat[]>
  tools(profile: string): {
    listen?(receive: (name: string, payload: Record<string, unknown>) => void): () => void
  }
  close(): void
}
/** OpenClaw also announces each approval and question, so its alert can name it. */
export function clawAlerts(
  chat: ClawReader,
  { changed, asked, settled }: AlertHandlers,
  named: (bots: Bot[]) => Bot[] = (bots) => bots,
): AlertSource {
  let bots: Bot[] = []
  let listening = false
  let rosterDirty = true
  let rosterAt = 0
  const receive = (name: string, payload: Record<string, unknown>) => {
    if (name === 'connection.closed') {
      listening = false
      rosterDirty = true
      return changed()
    }
    if (name === 'connection.gap' || name === 'agents.changed' || name === 'roster.changed') {
      rosterDirty = true
      return changed()
    }
    if (name === 'sessions.changed') return changed()
    const event = askedEvent(name, payload)
    if (event) event.over ? settled(event.id) : ask(event.id, event.sid, event.question)
  }
  const ask = (id: string, sid: string, question: Question | undefined) => {
    const bot = bots.find((b) => b.session === sid || sid.startsWith('agent:' + b.id + ':'))
    if (bot && question) asked({ id, profile: bot.id, sid, question })
  }
  return {
    async read() {
      if (rosterDirty || !bots.length || Date.now() - rosterAt >= rosterGap) {
        rosterDirty = false
        try {
          bots = named(await chat.roster({})).filter((b) => !b.hidden)
        } catch (error) {
          rosterDirty = true
          throw error
        }
        rosterAt = Date.now()
      }
      if (!listening && bots[0]) {
        chat.tools(bots[0].id).listen?.(receive)
        listening = true
      }
      const shown = new Set(bots.map((b) => b.id))
      return {
        names: new Map(bots.map((b) => [b.id, b.name])),
        chats: (await chat.activity()).filter((row) => shown.has(row.profile)),
      }
    },
    stale: () => {
      rosterDirty = true
    },
    close: () => chat.close(),
  }
}
type AskedEvent = { id: string; over: true } | { id: string; over: false; sid: string; question?: Question }
/** What an event says about a request: that it waits for the person, or that it is over. */
export function askedEvent(name: string, payload: Record<string, unknown>): AskedEvent | undefined {
  const asks = /^(?:(?:exec|plugin|openclaw)\.approval|question)\.(requested|removed|resolved)$/.exec(name)
  if (!asks && name !== 'session.approval') return
  const over = asks ? asks[1] !== 'requested' : payload.phase === 'terminal'
  if (name.startsWith('question.')) {
    const id = 'question:' + string(payload.id)
    return over ? { id, over } : { id, over, sid: string(payload.sessionKey), question: clawQuestion(id, payload) }
  }
  const item = asks ? payload : record(payload.approval)
  const from = asks ? name.split('.')[0] : string(item.kind)
  const family =
    from === 'plugin' ? 'plugin' : from === 'openclaw' || from === 'system-agent' ? 'system-agent' : 'exec'
  const info = decisionInfo(item, family)
  const id = family + ':' + info.id
  if (over) return { id, over }
  if (info.invalid || info.expired) return
  return {
    id,
    over,
    sid: info.sid || string(payload.sessionKey),
    question: {
      id,
      type: 'approval',
      generation: 0,
      expiresAt: info.expiresAt || undefined,
      title: info.title,
      detail: info.command,
    },
  }
}
function clawQuestion(id: string, payload: Record<string, unknown>): Question | undefined {
  const [first] = Array.isArray(payload.questions) ? payload.questions.map(record) : []
  const expiresAt = millis(payload.expiresAtMs) || undefined
  if (!first || (expiresAt && expiresAt <= Date.now())) return
  return {
    id,
    type: 'clarify',
    generation: 0,
    title: string(first.question) || string(first.header),
    expiresAt,
  }
}
