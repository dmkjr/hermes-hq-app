import { useEffect, useMemo, useRef } from 'react'
import { create } from 'zustand'
import { gatewayScope, pairKey } from './sessionReads'
import { pullReader, type PullChat } from './shared/pullReader'
import type { PullStatus } from './shared/pullStatus'
import { get } from './store'
import { offVisibilityChange, onVisibilityChange, windowHidden } from './windowVisibility'

// Where each coding chat's work stands, for the marks on a project page. A
// gateway keeps its own answers, so switching never shows another one's.
type Marks = Record<string, PullStatus>
export const usePulls = create<{
  marks: Record<string, Marks>
  // Someone changed a mark or a repository link here. `chat` names the one to read again.
  revision: number
  chat?: PullChat
  // Project folders that turned out not to be a repository, as `folderNote` writes them.
  notRepository: string[]
}>(() => ({ marks: {}, revision: 0, notRepository: [] }))

export const folderNote = (scope: string, project: string) => scope + '\0' + project

const pollEvery = 180_000,
  remembered = 2000
const reader = pullReader({
  ask: (request) => window.hq.call('chatPulls', request),
  publish: (scope, change, chats) =>
    usePulls.setState((state) => {
      const marks = { ...state.marks[scope] }
      for (const chat of chats) {
        const pair = pairKey(chat.profile, chat.id),
          next = change(chat, marks[pair])
        delete marks[pair]
        if (next) marks[pair] = next
      }
      return {
        marks: { ...state.marks, [scope]: Object.fromEntries(Object.entries(marks).slice(-remembered)) },
      }
    }),
})
const readPulls = (scope: string, chats: PullChat[], how: { force?: boolean; opened?: boolean } = {}) =>
  reader.read(scope, chats, {
    ...how,
    current: () => gatewayScope(get().host, get().gatewayTabs?.id) === scope,
  })

/** Reads one chat's mark again now. */
export const readPull = (scope: string, chat: PullChat) => readPulls(scope, [chat], { force: true })

export function recheckPulls(chat?: PullChat) {
  if (!chat) reader.forget()
  usePulls.setState((s) => ({ revision: s.revision + 1, chat }))
}

const none: Marks = {}
export const usePullMarks = (scope: string, on: boolean) => usePulls((s) => (on && s.marks[scope]) || none)

/** Reads the marks of the listed chats while their page is on screen, and again when a Bot finishes. */
export function usePullReads(
  scope: string,
  rows: (PullChat & { busy: boolean })[],
  on: boolean,
  open?: PullChat,
) {
  const latest = useRef(rows)
  latest.current = rows
  const list = useMemo(() => JSON.stringify(rows.map((row) => pairKey(row.profile, row.id)).sort()), [rows])
  // A chat that comes on screen is read again, so a merge made a minute ago shows.
  // This comes before the list's own read, which then leaves that chat out.
  const opened =
    open && rows.some((row) => row.id === open.id && row.profile === open.profile)
      ? pairKey(open.profile, open.id)
      : ''
  useEffect(() => {
    if (on && opened)
      void readPulls(
        scope,
        latest.current.filter((row) => pairKey(row.profile, row.id) === opened),
        { opened: true },
      )
  }, [on, scope, opened])
  const revision = usePulls((s) => s.revision)
  const seen = useRef(revision)
  useEffect(() => {
    if (!on) return
    const read = () => {
      if (!windowHidden()) void readPulls(scope, latest.current)
    }
    read()
    const timer = setInterval(read, pollEvery)
    onVisibilityChange(read)
    return () => {
      clearInterval(timer)
      offVisibilityChange(read)
    }
  }, [scope, list, on])
  useEffect(() => {
    if (seen.current === revision) return
    seen.current = revision
    if (!on) return
    const { chat } = usePulls.getState()
    void readPulls(scope, chat ? [chat] : latest.current, { force: true })
  }, [revision, scope, on])
  const working = useRef(new Set<string>())
  useEffect(() => {
    const now = new Set(rows.filter((row) => row.busy).map((row) => pairKey(row.profile, row.id)))
    const finished = rows.filter((row) => !row.busy && working.current.has(pairKey(row.profile, row.id)))
    working.current = now
    if (on && finished.length) void readPulls(scope, finished, { force: true })
  }, [rows, on, scope])
  /** Asked for by hand: the pull requests still waiting are read from GitHub again, the rest from the add-on. */
  return () => {
    const marks = usePulls.getState().marks[scope] ?? none
    const open = latest.current
      .filter((row) => ['open', 'draft', 'unknown'].includes(marks[pairKey(row.profile, row.id)]?.state))
      .slice(0, 4)
    const others = latest.current.filter((row) => !open.includes(row))
    void readPulls(scope, open, { force: true }).then(() => readPulls(scope, others, { force: true }))
  }
}
