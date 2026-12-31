import { useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { emptyThread } from '../../shared/messages'
import { errorText } from '../../shared/identity'
import { uiText } from '../../shared/localization'
import {
  requestReadOnly,
  windowReadOnly,
  type GatewayRequest as Request,
  type GatewayRequestList,
} from '../../shared/gatewayRequests'
import type { Question } from '../../shared/types'
import { offVisibilityChange, onVisibilityChange, windowHidden } from '../../windowVisibility'
import { Prompt, type PromptHost } from '../Prompts'

const none: GatewayRequestList = { requests: [], read: [], checking: [], unchecked: [] }
const every = 20_000
const useList = create<{ list?: GatewayRequestList; error?: string }>(() => ({}))

// One reader for every Approvals and Needs You card on the page.
let cards = 0
let stop: (() => void) | undefined
let flight: Promise<void> | undefined
let again = false
let era = 0
function load(): Promise<void> {
  if (flight) {
    again = true
    return flight
  }
  const at = era
  const work = async () => {
    do {
      again = false
      try {
        const { list } = await window.hq.call('gatewayRequests', { action: 'list' })
        if (at === era) useList.setState({ list: list ?? none, error: undefined })
      } catch (error) {
        if (at === era) useList.setState({ list: undefined, error: errorText(error) })
      }
    } while (again && at === era)
  }
  const now = work().finally(() => {
    if (flight === now) flight = undefined
  })
  return (flight = now)
}
function watch() {
  const poll = () => {
    if (!windowHidden()) void load()
  }
  const timer = setInterval(poll, every)
  const off = window.hq.listen((event) => {
    if (event.kind === 'gatewayRequests') poll()
  })
  onVisibilityChange(poll)
  return () => {
    clearInterval(timer)
    off()
    offVisibilityChange(poll)
    era++
    flight = undefined
    useList.setState({ list: undefined, error: undefined }, true)
    void window.hq.call('gatewayRequests', { action: 'close' }).catch(() => {})
  }
}

/** What waits on the other gateways. `key` changes when the saved gateways do. */
export function useGatewayRequests(on: boolean, key: string, tick: number) {
  const { list, error } = useList()
  useEffect(() => {
    if (!on) return
    cards++
    stop ??= watch()
    return () => {
      cards--
      // Leave a moment, so a card that is drawn again keeps its connections.
      setTimeout(() => {
        if (cards) return
        stop?.()
        stop = undefined
      }, 1000)
    }
  }, [on])
  useEffect(() => {
    if (on && !windowHidden()) void load()
  }, [on, key, tick])
  return { list: on ? list : undefined, error: on ? error : undefined, loading: on && !error && (!list || !!list.checking.length) }
}

const blockedText = (r: Request) =>
  r.blocked === 'window'
    ? uiText(windowReadOnly)
    : r.blocked === 'gateway'
      ? uiText(requestReadOnly)
      : r.blocked
        ? uiText('This conversation is read-only.')
        : undefined

/** One request of another gateway, with the words and choices its own chat has. */
export function GatewayPrompt({ r, question }: { r: Request; question: Question }) {
  const [local, change] = useState<Pick<Question, 'draft' | 'minimized' | 'locked'>>({})
  const shown = useRef(r.ticket)
  shown.current = r.ticket
  const q = useMemo(
    () => ({
      ...question,
      draft: local.draft,
      minimized: local.minimized,
      locked: question.locked || local.locked ? { ...question.locked, ...local.locked } : undefined,
    }),
    [question, local],
  )
  const t = useMemo(() => ({ ...emptyThread(r.profile, r.sid), sid: r.sid, prompts: [q] }), [q, r.profile, r.sid])
  const host: PromptHost = {
    // Two gateways can have a Bot of the same name. A standing rule must say which one it is for.
    name: r.name + ' · ' + r.bot,
    claw: r.openClaw,
    hq: r.hq,
    blocked: blockedText(r),
    online: true,
    current: () =>
      shown.current === q.frame && !!useList.getState().list?.requests.some((n) => n.ticket === q.frame && !n.blocked),
    update: (next) =>
      change((old) => {
        const { draft, minimized, locked } = next({ ...q, ...old, locked: { ...q.locked, ...old.locked } })
        return { draft, minimized, locked }
      }),
    // The ticket says which request this is. Main knows its gateway, Bot and chat, and checks them.
    answer: async ({ value, answers, include, reason, dismiss, lock }) => {
      try {
        const { remaining } = await window.hq.call('gatewayRequests', {
          action: 'answer',
          ticket: r.ticket,
          value,
          ...(lock ? { lock } : { answers, include, reason, dismiss }),
        })
        if (!remaining?.length)
          useList.setState(({ list }) => ({
            list: list && { ...list, requests: list.requests.filter((n) => n.ticket !== r.ticket) },
          }))
        return { remaining }
      } finally {
        void load()
      }
    },
    refresh: load,
  }
  return <Prompt q={q} t={t} chatKey={'gateway:' + r.ticket} listed host={host} />
}
