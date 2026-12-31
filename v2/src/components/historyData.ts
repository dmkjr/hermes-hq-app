import { anchoredAt, threadsFor, type ThreadInfo } from '../shared/threads'
import { chunks, type Chunk } from '../shared/chat-steps'
import { visibleQuestions } from '../shared/questions'
import { foldVoiceTurns } from '../shared/voiceRecord'
import { sentKey } from '../shared/hqSending'
import type { Message, Thread } from '../shared/types'

export type Placement = { info: ThreadInfo; newest: boolean }
export type Placements = ReadonlyMap<string, Placement[]>
export const noMarkers: Placements = new Map()

export type Group = Chunk & { stamp?: string }

export const MAX_AUTO_BACKFILL = 2

// A card answers against an exact live message, including inside a tool
// bundle. An identical transcript received after a replay has fresh owners.
export function sameOwners(a: Group, b: Group): boolean {
  return (
    a.source === b.source &&
    (!a.activity ||
      (!!b.activity &&
        a.activity.length === b.activity.length &&
        a.activity.every((child, i) => sameOwners(child, b.activity![i]))))
  )
}

// Chunks and link metadata are plain data. Most branches (notably Messages)
// are shared by identity. Compare regenerated arrays and derived cards too.
export function sameData(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true
  // A deeply nested tool result should simply render again.
  if (
    depth > 16 ||
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) => Object.hasOwn(b, key) && sameData(Reflect.get(a, key), Reflect.get(b, key), depth + 1),
    )
  )
}

export type HistoryBuildInput = {
  rows: Message[]
  prompts: Thread['prompts']
  /** HQ's own Bots: a person's bubble goes by the name its message was sent with. */
  ownKeys?: boolean
  markers: Placements
  expandedVoice: ReadonlySet<string>
  showSteps: boolean
  activeRun?: string
  layout?: 'line' | 'bottom' | 'header' | 'rows' | 'bubbles'
  showCards?: boolean
  changes?: 'folded' | 'expanded' | 'hidden'
  running: boolean
  target?: string
  day: (time: number) => string
  stampText: (time: number) => string
}

export type HistoryBuildCache = {
  input: HistoryBuildInput
  grouped: Group[]
  live: Message[]
  voiceCounts: Map<string, number>
  byId: Map<string, Group>
}

function sameBuildOptions(a: HistoryBuildInput, b: HistoryBuildInput) {
  return (
    a.prompts === b.prompts &&
    a.ownKeys === b.ownKeys &&
    a.markers === b.markers &&
    a.expandedVoice === b.expandedVoice &&
    a.showSteps === b.showSteps &&
    a.activeRun === b.activeRun &&
    a.layout === b.layout &&
    a.showCards === b.showCards &&
    a.changes === b.changes &&
    a.running === b.running &&
    a.target === b.target &&
    a.day === b.day &&
    a.stampText === b.stampText
  )
}

function canFastUpdateStreamingTail(prev: HistoryBuildCache, next: HistoryBuildInput): boolean {
  if (!sameBuildOptions(prev.input, next)) return false
  const prevRows = prev.input.rows
  const nextRows = next.rows
  if (prevRows.length !== nextRows.length || nextRows.length === 0) return false
  const lastIndex = nextRows.length - 1
  const prevTail = prevRows[lastIndex]
  const nextTail = nextRows[lastIndex]
  if (prevTail === nextTail) return false
  if (
    prevTail.id !== nextTail.id ||
    prevTail.role !== 'assistant' ||
    nextTail.role !== 'assistant' ||
    !prevTail.pending ||
    !nextTail.pending ||
    prevTail.run !== nextTail.run ||
    prevTail.time !== nextTail.time ||
    prevTail.update ||
    nextTail.update ||
    prevTail.author ||
    nextTail.author ||
    prevTail.files !== nextTail.files ||
    prevTail.files?.length ||
    prevTail.reaction !== nextTail.reaction ||
    prevTail.reactions !== nextTail.reactions ||
    prevTail.replyContext !== nextTail.replyContext ||
    prevTail.sourceLine !== nextTail.sourceLine ||
    prevTail.fallback !== nextTail.fallback ||
    prevTail.delivery !== nextTail.delivery ||
    prevTail.decision !== nextTail.decision ||
    prevTail.stopped !== nextTail.stopped ||
    prevTail.protectedTurn !== nextTail.protectedTurn ||
    prevTail.commentary !== nextTail.commentary ||
    prevTail.voiceTitle ||
    nextTail.voiceTitle ||
    nextTail.text.includes('MEDIA:') ||
    nextTail.text.includes('![')
  )
    return false
  const prevLastGroup = prev.grouped.at(-1)
  if (!prevLastGroup || prevLastGroup.id !== nextTail.id || prevLastGroup.message !== prevTail) return false
  for (let i = 0; i < lastIndex; i++) {
    if (prevRows[i] !== nextRows[i]) return false
  }
  return true
}

/**
 * Builds transcript groups while preserving object identities for settled groups.
 * On streaming tail text deltas, updates only the final pending group in O(1)
 * without re-running chunks() or allocating fresh settled group wrappers.
 */
export function buildGroupedHistory(
  input: HistoryBuildInput,
  previous?: HistoryBuildCache,
): HistoryBuildCache {
  if (previous && canFastUpdateStreamingTail(previous, input)) {
    const nextTail = input.rows[input.rows.length - 1]
    const prevLast = previous.grouped[previous.grouped.length - 1]
    const updatedLast: Group = { ...prevLast, message: nextTail }
    const grouped = previous.grouped.slice(0, -1)
    grouped.push(updatedLast)
    const byId = new Map(previous.byId)
    byId.set(updatedLast.id, updatedLast)
    return {
      input,
      grouped,
      live: previous.live,
      voiceCounts: previous.voiceCounts,
      byId,
    }
  }

  let priorTime = 0
  const excluded = new Set(input.markers.keys())
  if (input.target) excluded.add(input.target)
  const { rows, counts } = foldVoiceTurns(input.rows, excluded, input.expandedVoice)
  const { groups, live } = chunks(visibleQuestions(rows, input.prompts), input.showSteps, input.activeRun, {
    layout: input.layout,
    showCards: input.showCards,
    changes: input.changes,
    busy: input.running,
    reveal: !!input.target,
    day: input.day,
  })
  const prevById = previous?.byId
  const byId = new Map<string, Group>()
  const grouped = groups.map((g) => {
    const at = g.message?.time
    const stamp =
      at && priorTime && (at - priorTime >= 15 * 60 * 1000 || input.day(priorTime) !== input.day(at))
        ? input.stampText(at)
        : undefined
    if (at) priorTime = at
    const candidate: Group = {
      ...g,
      stamp,
      ...(input.ownKeys && g.message?.role === 'user' && { shown: sentKey(g.message) }),
    }
    const existing = prevById?.get(candidate.id)
    const kept = existing && sameOwners(existing, candidate) && sameData(existing, candidate) ? existing : candidate
    byId.set(kept.id, kept)
    return kept
  })
  return { input, grouped, live, voiceCounts: counts, byId }
}

export function threadIndex(
  owner: Parameters<typeof threadsFor>[0],
  t: Thread,
  previous = noMarkers,
): Placements {
  const threads = threadsFor(owner, t)
  if (!threads.length) return noMarkers
  const map = new Map<string, Placement[]>()
  const settled = t.rows.findLastIndex(
    (r) => r.role === 'assistant' && !r.pending && !r.commentary && !r.stopped && !!r.text.trim(),
  )
  for (const info of threads) {
    const m = anchoredAt(t.rows, info.row)
    if (m) map.set(m.id, [...(map.get(m.id) ?? []), { info, newest: t.rows.lastIndexOf(m) >= settled }])
  }
  if (!map.size) return noMarkers
  let changed = map.size !== previous.size
  for (const [id, items] of map) {
    const prior = previous.get(id)
    if (prior && sameData(items, prior)) map.set(id, prior)
    else changed = true
  }
  return changed ? map : previous
}
