import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type { Chunk } from '../shared/chat-steps'
import { useHQ } from '../store'
import { transcriptScroll } from './transcriptScroll'

export function useTranscriptScroll(key: string, sid?: string, thread = false) {
  const gateway = useHQ((s) => s.host?.gatewayId)
  const account = useHQ((s) => s.host?.favoriteAccountDigest)
  const [jump, showJump] = useState(false)
  const scope = JSON.stringify([gateway, account, key, sid, thread])
  const scroll = useMemo(() => transcriptScroll(scope, showJump), [scope])
  useLayoutEffect(() => () => scroll.save(), [scroll])
  return { scroll, jump }
}

// A 90-message gateway page can already exceed a frame while typing.
// Keep a viewport on each side, plus any ongoing interactions.
const threshold = 72
const estimate = 56
const maxHeights = 2000
type View = { first?: string; last?: string; keep: string[] }
type MeasureMode = 'all' | 'missing' | 'none'

export function HistoryWindow({
  groups,
  find,
  target,
  scroll,
  thread,
  onEarlier,
  children,
}: {
  groups: Chunk[]
  find?: boolean
  target?: string
  scroll: ReturnType<typeof transcriptScroll>
  thread?: boolean
  onEarlier?: () => void
  children: (index: number) => ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const heights = useRef(new Map<string, number>())
  const scrollScope = useRef(scroll)
  if (scrollScope.current !== scroll) {
    scrollScope.current = scroll
    heights.current.clear()
  }
  const setHeight = (id: string, h: number) => {
    if (h <= 0) return
    const map = heights.current
    if (!map.has(id) && map.size >= maxHeights) {
      const oldest = map.keys().next().value
      if (oldest !== undefined) map.delete(oldest)
    }
    map.set(id, h)
  }
  const [viewState, setViewState] = useState<{ scroll: typeof scroll; view: View }>(() => ({
    scroll,
    view: { keep: [] },
  }))
  const view = viewState.scroll === scroll ? viewState.view : { keep: [] }
  const change = (next: View) => setViewState({ scroll, view: next })
  const [reading, read] = useState(false)
  const [selecting, select] = useState(false)
  const long = !thread && groups.length > threshold
  // Find uses real text nodes, including emphasis, table cells and disclosed
  // transcripts. Native Select All and sequential screen reader navigation
  // also need one continuous document. Restore windowing on exit.
  const full = !long || find || reading || selecting
  const first = groups.findIndex((g) => g.id === view.first)
  const last = groups.findIndex((g) => g.id === view.last)
  // Measure a returning reader's actual row on the first layout. A tall
  // message can span several estimated rows at the saved offset.
  const initial = first < 0 && scroll.initialRow ? groups.findIndex((g) => g.id === scroll.initialRow) : -1
  // An earlier page can absorb the first tool group or bundle. Keep the
  // rest of the old viewport mounted through the first measurement.
  const start = first >= 0 ? first : Math.max(0,
    last >= 0 ? last - 48 : initial >= 0 ? initial - 24 : groups.length - 48,
  )
  const end = last >= start ? last : Math.min(groups.length - 1, start + 48)
  const keep = new Set(view.keep)
  if (target) keep.add(target)
  // Message Actions falls back to the last actionable bubble, even when
  // reading an older page or while a pending answer occupies the tail.
  const tail = groups.findLastIndex(
    (g) => g.message && !g.message.pending && !g.message.update && g.message.role !== 'note',
  )
  const height = (id: string) => heights.current.get(id) ?? estimate

  const refresh = useEffectEvent((event: 'layout' | 'scroll' | 'end', measureMode: MeasureMode = event === 'layout' ? 'missing' : 'none') => {
    const resized = event === 'layout'
    const list = root.current!
    const pane = list.closest<HTMLElement>('.transcript,.thread-log')!
    if (!pane.clientHeight || !groups.length) return
    const offset = list.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop
    const rows = () => list.querySelectorAll<HTMLElement>(':scope > [data-history]')
    if (resized && measureMode !== 'none') {
      for (const node of rows()) {
        const id = node.dataset.history!
        if (measureMode === 'missing' && heights.current.has(id)) continue
        const h = node.getBoundingClientRect().height
        if (h > 0) setHeight(id, h)
      }
    }
    // Work in scroll-content coordinates, so scrolling during a slow read
    // is never undone by restoring the scrollTop from the start of a request.
    let y = offset
    const tops = groups.map((g) => {
      const top = y
      y += height(g.id)
      return top
    })
    const manual = scroll.sync(pane, groups, tops, thread ? 0 : 76, event, (index) => {
      const group = groups[index]
      if (!group.message?.files?.length) return
      return list.querySelector<HTMLElement>('[data-history="' + CSS.escape(group.id) + '"]')
        ?.querySelectorAll<HTMLElement>('.markdown > *')
    })
    const top = pane.scrollTop
    const bottom = top + pane.clientHeight
    if (manual && !find && !target && top < 96 && pane.scrollHeight - bottom > 140) onEarlier?.()
    if (!long) return
    const buffer = Math.max(700, pane.clientHeight)
    const from = Math.max(
      0,
      tops.findLastIndex((y) => y <= top - buffer),
    )
    const to = Math.max(
      from,
      tops.findLastIndex((y) => y <= bottom + buffer),
    )
    // Hysteresis avoids changing the React tree on every wheel event.
    if (
      !resized &&
      (start === 0 || tops[start] < top - buffer / 2) &&
      (end === groups.length - 1 || tops[end] > bottom + buffer / 2)
    )
      return
    const nextFirst = groups[from].id
    const nextLast = groups[to].id
    // Avoid scanning all mounted rows with querySelector on streaming/layout
    // frames when the visible window bounds did not move.
    if (resized && view.first === nextFirst && view.last === nextLast && !view.keep.length) return
    const next: View = { first: nextFirst, last: nextLast, keep: [] }
    const selection = window.getSelection()
    for (const node of rows()) {
      const id = node.dataset.history!
      if (
        node.contains(document.activeElement) ||
        (selection && !selection.isCollapsed && !selecting && selection.containsNode(node, true)) ||
        node.querySelector(
          'details[open],form,[aria-expanded="true"],[data-keep-history],audio[src],video[src]',
        )
      )
        next.keep.push(id)
    }
    if (
      next.first !== view.first ||
      next.last !== view.last ||
      next.keep.length !== view.keep.length ||
      next.keep.some((id, i) => id !== view.keep[i])
    )
      change(next)
  })

  useLayoutEffect(() => {
    const list = root.current!
    const pane = list.closest<HTMLElement>('.transcript,.thread-log')!
    const track = () => refresh('scroll')
    const end = () => refresh('end')
    const interrupt = () => scroll.interrupt(pane)
    const key = (e: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) interrupt()
    }
    pane.addEventListener('scroll', track, { passive: true })
    pane.addEventListener('scrollend', end)
    pane.addEventListener('wheel', interrupt, { passive: true })
    pane.addEventListener('pointerdown', interrupt)
    pane.addEventListener('keydown', key)
    return () => {
      pane.removeEventListener('scroll', track)
      pane.removeEventListener('scrollend', end)
      pane.removeEventListener('wheel', interrupt)
      pane.removeEventListener('pointerdown', interrupt)
      pane.removeEventListener('keydown', key)
    }
  }, [scroll])

  const observed = useRef(new WeakSet<Element>())
  const observerRef = useRef<ResizeObserver | null>(null)
  useLayoutEffect(() => {
    const list = root.current!
    const pane = list.closest<HTMLElement>('.transcript,.thread-log')!
    const seen = new WeakSet<Element>()
    observed.current = seen
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const el = entry.target as HTMLElement
        const id = el.dataset.history
        if (!id) continue
        const box = entry.borderBoxSize?.[0]
        const h = box ? box.blockSize : el.getBoundingClientRect().height
        if (h > 0) setHeight(id, h)
      }
      refresh('layout', 'none')
    })
    observerRef.current = observer
    observer.observe(pane)
    observer.observe(list.parentElement!)
    observer.observe(list)
    seen.add(pane)
    seen.add(list.parentElement!)
    seen.add(list)
    for (const node of list.children) {
      observer.observe(node, { box: 'border-box' })
      seen.add(node)
    }
    refresh('layout', 'missing')
    return () => {
      observer.disconnect()
      observerRef.current = null
    }
  }, [scroll, full, target])

  useLayoutEffect(() => {
    const observer = observerRef.current
    const list = root.current
    if (!observer || !list) return
    const seen = observed.current
    for (const node of list.children) {
      if (!seen.has(node)) {
        observer.observe(node, { box: 'border-box' })
        seen.add(node)
      }
    }
    refresh('layout', 'missing')
  }, [view, groups.length, groups[0]?.id, groups.at(-1)?.id])

  useLayoutEffect(() => {
    if (!long) return
    const list = root.current!
    const pane = list.closest<HTMLElement>('.transcript,.thread-log')!
    const selection = () => {
      const s = window.getSelection()
      if (!s?.rangeCount || s.isCollapsed || !s.getRangeAt(0).intersectsNode(list)) {
        select(false)
        return
      }
      if (selecting) return
      // A short excerpt only needs its own rows. Materialize a continuous
      // range when a drag crosses a gap or Select All comes from the app menu.
      const range = s.getRangeAt(0)
      const all =
        s.containsNode(list, false) ||
        (range.startContainer === list &&
          range.startOffset === 0 &&
          range.endContainer === list &&
          range.endOffset === list.childNodes.length)
      if (
        all ||
        Array.from(list.querySelectorAll(':scope > [aria-hidden]')).some((gap) => range.intersectsNode(gap))
      ) {
        flushSync(() => select(true))
        if (all) s.selectAllChildren(list)
      }
    }
    const key = (e: KeyboardEvent) => {
      if (
        e.key.toLowerCase() !== 'a' ||
        !(e.ctrlKey || e.metaKey) ||
        e.altKey ||
        e.defaultPrevented ||
        (e.target instanceof Element && e.target.closest('input,textarea,[contenteditable]'))
      )
        return
      e.preventDefault()
      flushSync(() => select(true))
      window.getSelection()?.selectAllChildren(list)
    }
    pane.addEventListener('keydown', key)
    document.addEventListener('selectionchange', selection)
    return () => {
      pane.removeEventListener('keydown', key)
      document.removeEventListener('selectionchange', selection)
    }
  }, [long, selecting])

  const rows: ReactNode[] = []
  let gap = 0
  function spacer(index: number) {
    if (gap) rows.push(<div aria-hidden="true" key={'gap:' + index} style={{ height: gap }} />)
    gap = 0
  }
  groups.forEach(({ id, shown }, i) => {
    if (!full && (i < start || i > end) && i !== tail && !keep.has(id)) {
      gap += height(id)
      return
    }
    spacer(i)
    rows.push(
      <div key={'row:' + (shown ?? id)} className="history-row" data-history={id}>
        {children(i)}
      </div>,
    )
  })
  spacer(groups.length)
  return (
    <div ref={root} className="chat-history" data-groups={groups.length}>
      {long && (
        <span className="history-access">
          <button aria-pressed={reading} onClick={() => read(!reading)}>
            Show all loaded messages
          </button>
        </span>
      )}
      {rows}
    </div>
  )
}
