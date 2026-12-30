import type { GatewayClient } from '../vendor/hermes/node/gateway-client'
import type {
  CanonicalListResult,
  CanonicalProfileRow,
  SessionActiveListResult,
} from '../vendor/hermes/gateway-contract.generated'
import { millis, storedId, string } from '../src/shared/identity'
import { ordinaryChat } from '../src/shared/sessionVisibility'
import type { WaitingChats } from '../src/shared/types'

export type LiveChat = { status: string; at: number; preview: string; source?: string }
export const liveRank: Record<string, number> = {
  waiting: 3,
  working: 2,
  streaming: 2,
  starting: 1,
  resuming: 1,
}
const missingRecheck = 600000

/** Which chats work or wait right now, on every Bot. No chat is opened. */
export function liveChats(client: () => Pick<GatewayClient, 'request'>) {
  let missing = 0
  return {
    recheck() {
      missing = 0
    },
    async read() {
      const live = new Map<string, LiveChat>()
      if (missing && Date.now() - missing < missingRecheck) return live
      try {
        const { sessions } = await client().request<SessionActiveListResult>('session.active_list', {})
        missing = 0
        for (const row of Array.isArray(sessions) ? sessions : []) {
          const id = string(row?.session_key),
            status = string(row?.status)
          if (id && (liveRank[status] ?? 0) >= (liveRank[live.get(id)?.status ?? ''] ?? 0))
            live.set(id, {
              status,
              at: millis(row.last_active),
              preview: string(row.preview),
              source: string(row.source) || undefined,
            })
        }
      } catch (error) {
        if ((error as { code?: number }).code !== -32601) throw error
        missing = Date.now()
      }
      return live
    },
  }
}

type Source = {
  client: () => Pick<GatewayClient, 'request'>
  rows: () => ReadonlyMap<string, CanonicalProfileRow>
  list: (profile: string) => Promise<CanonicalListResult>
  cacheMs?: number
}
const unknownFor = 300000

/** Chats that wait for a person, including ones this window never opened. */
export class WaitingReader {
  private live
  private owners = new Map<string, string>()
  private unknown = new Map<string, number>()
  private epoch = 0
  private cached?: { value: WaitingChats; until: number; epoch: number }
  private inFlight?: { promise: Promise<WaitingChats>; epoch: number }
  constructor(private source: Source) {
    this.live = liveChats(source.client)
  }
  /** Only ordinary chats have a place in the lists. Runs and helpers do not. */
  note(profile: string, sessions: unknown) {
    for (const row of Array.isArray(sessions) ? sessions : []) {
      const id = storedId(row)
      if (!id || !ordinaryChat(row)) continue
      this.owners.delete(id)
      this.owners.set(id, profile)
      this.unknown.delete(id)
    }
    while (this.owners.size > 5000) this.owners.delete(this.owners.keys().next().value!)
  }
  invalidate() {
    this.epoch++
    this.cached = undefined
    this.inFlight = undefined
  }
  forget() {
    this.invalidate()
    this.live.recheck()
    this.owners.clear()
    this.unknown.clear()
  }
  read(): Promise<WaitingChats> {
    // Share a read under way, and default cacheMs=0 so two-read confirmation never reuses a prior snapshot.
    const myEpoch = this.epoch
    const ttl = this.source.cacheMs ?? 0
    const now = Date.now()
    if (ttl > 0 && this.cached && this.cached.epoch === myEpoch && this.cached.until > now) {
      return Promise.resolve(this.cached.value)
    }
    if (this.inFlight && this.inFlight.epoch === myEpoch) {
      return this.inFlight.promise
    }
    const flight = {
      epoch: myEpoch,
      promise: Promise.resolve().then(() => this.readUncached(myEpoch)),
    }
    const settled = flight.promise.then(
      (value) => {
        if (this.inFlight === flight) this.inFlight = undefined
        if (ttl > 0 && this.epoch === myEpoch) {
          this.cached = { value, until: Date.now() + ttl, epoch: myEpoch }
        }
        return value
      },
      (error) => {
        if (this.inFlight === flight) this.inFlight = undefined
        throw error
      },
    )
    flight.promise = settled
    this.inFlight = flight
    return settled
  }
  private async readUncached(myEpoch: number): Promise<WaitingChats> {
    const live = await this.live.read()
    const main = new Map<string, string>()
    for (const [profile, { canonical_session: own }] of this.source.rows())
      for (const id of [own?.id, own?.resolved_id]) if (id) main.set(id, profile)
    const waiting = [...live].filter(([, chat]) => chat.status === 'waiting').map(([id]) => id)
    const now = Date.now()
    const lost = waiting.filter(
      (id) =>
        !main.has(id) &&
        !this.owners.has(id) &&
        ordinaryChat({ id, source: live.get(id)?.source }) &&
        now - (this.unknown.get(id) ?? -Infinity) > unknownFor,
    )
    // The live list does not name a chat's Bot. Ask only when one is waiting.
    for (const profile of lost.length ? this.source.rows().keys() : []) {
      if (myEpoch !== this.epoch) break
      if (lost.every((id) => this.owners.has(id))) break
      try {
        const listed = await this.source.list(profile)
        if (myEpoch !== this.epoch) break
        this.note(profile, listed.sessions)
      } catch {
        /* Another Bot can own it. */
      }
    }
    if (myEpoch === this.epoch) {
      this.unknown = new Map([...this.unknown].filter(([id]) => live.has(id)))
      for (const id of lost) if (!this.owners.has(id)) this.unknown.set(id, now)
      while (this.unknown.size > 5000) this.unknown.delete(this.unknown.keys().next().value!)
    }
    const owned = (ids: string[]) =>
      ids.flatMap((sid) => {
        const own = main.get(sid),
          profile = own ?? this.owners.get(sid)
        return profile ? [{ profile, sid, main: !!own }] : []
      })
    const working = owned(
      [...live]
        .filter(([, chat]) => chat.status === 'working' || chat.status === 'streaming')
        .map(([id]) => id),
    )
    return {
      ...(working.length ? { working } : {}),
      busy: [...live.values()].some((chat) => liveRank[chat.status]),
      chats: owned(waiting),
    }
  }
}
