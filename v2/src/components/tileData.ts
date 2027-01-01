import { useCallback, useEffect, useState } from 'react'
import type { CronJobRow } from '../../vendor/hermes/gateway-contract.generated'
import { isHQ } from '../shared/availability'
import { uiText } from '../shared/localization'
import { get } from '../store'
import { errorText } from '../shared/identity'
import { noteList } from '../moreDetails'
import { legacyMetrics, parseDashboard, type Dashboard, type TileUsage } from '../shared/dashboard'
import { tileReference, tileSource, type Tile, type TileBoard } from '../shared/tiles'
import { tileJobs } from '../tileSchedules'
import { jobIssue } from '../shared/jobs'
import { pausedJob } from '../shared/tileModels'
import { useResource } from './ui'

// A failed refresh must not drop the last approved frames or unmount the editor.
export function useTileBoard(revision?: number) {
  const resource = useResource(() => window.hq.call('tiles', { action: 'list' }), [revision])
  const [board, store] = useState<TileBoard>()
  useEffect(() => {
    if (!resource.value) return
    store(resource.value)
    noteList({ board: resource.value })
  }, [resource.value])
  return { ...resource, board, store }
}

export function embeddedData(root: DocumentFragment, title: string): Dashboard | undefined {
  const blocks = root.querySelectorAll('script[type="application/json" i]')
  const marked = root.querySelector('script[type="application/json" i]#hq-tile')
  if (marked) return parseDashboard(marked.textContent || '')
  if (blocks.length !== 1) return
  const raw = blocks[0].textContent || ''
  if (raw.length > 64000) return
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const slots = root.querySelectorAll('[data-hq-field]')
  for (const slot of slots) {
    const key = slot.getAttribute('data-hq-field')!
    if (!Object.hasOwn(value, key) || !slot.matches('span,strong,b,td,dd,p,output,em,small,h1,h2,h3,div'))
      continue
    const field = (value as Record<string, unknown>)[key]
    if (typeof field === 'string' || typeof field === 'number') slot.textContent = String(field)
  }
  // Only infer a summary for a bare data block or a plain placeholder.
  if (
    slots.length ||
    root.querySelector(':not(script,title,meta,p,h1,h2,h3),[style],[data-hermes-send],[role=button]')
  )
    return
  const card = legacyMetrics(value, title)
  if (card) return { cards: [card], seconds: 30 }
}

async function liveData(profile: string, data: Dashboard, { usage, jobs }: { usage?: TileUsage; jobs?: CronJobRow[] }): Promise<Dashboard> {
  if (data.live === 'usage') {
    const { daily, total, days } = usage ?? (await window.hq.call('agentUsage', { profile, days: 7 }))
    return {
      ...data,
      source: isHQ(get().host) ? uiText('Token usage') : 'Hermes usage',
      cards: [
        {
          kind: 'metric',
          title: 'Tokens · ' + days + ' days',
          value: (total.input + total.output).toLocaleString(),
          caption: total.sessions + ' chats',
          points: daily.length > 1 ? daily.map((d) => d.input + d.output) : undefined,
        },
        {
          kind: 'metrics',
          title: 'Token breakdown',
          items: [
            { label: 'Input', value: total.input.toLocaleString() },
            { label: 'Output', value: total.output.toLocaleString() },
          ],
        },
      ],
    }
  }
  if (data.live === 'jobs') {
    const rows = jobs ?? (await tileJobs(profile))
    const failed = rows.filter((j) => jobIssue(j)).length
    const paused = rows.filter(pausedJob).length
    return {
      ...data,
      source: jobs ? uiText('Scheduled jobs') : 'Hermes Jobs',
      cards: [
        {
          kind: 'status',
          title: 'Scheduled jobs',
          items: [
            { label: 'Total', value: String(rows.length) },
            { label: 'Paused', value: String(paused) },
            { label: 'Need attention', value: String(failed), tone: failed ? 'bad' : 'good' },
          ],
        },
        ...rows.slice(0, 24).map((j) => ({
          kind: 'text' as const,
          title: j.name || j.job_id,
          text: jobIssue(j) || j.state || j.schedule || 'Scheduled',
        })),
      ],
    }
  }
  return data
}

// Combine simultaneous grid/dialog reads and limit load when revealing a page.
const TILE_READ_CONCURRENCY = 3
const queue: (() => void)[] = []
let running = 0
const pending = new Map<string, { task: Promise<ReadResult>; waiting: Set<() => boolean> }>()
function drain() {
  while (running < TILE_READ_CONCURRENCY && queue.length) queue.shift()!()
}
function withTileSlot<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      running++
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          running--
          drain()
        })
    }
    if (running < TILE_READ_CONCURRENCY) start()
    else queue.push(start)
  })
}
export function readTile(pin: Tile, wanted: () => boolean, quiet = false) {
  return withTileSlot(async () => {
    if (!wanted()) throw Error('Preview closed.')
    const file = await window.hq.call('tilePreview', { ...tileReference(pin), ...(quiet && { quiet }) })
    if (!wanted()) throw Error('Preview closed.')
    let data: Dashboard | undefined
    if (file.type === 'text' && /\.html?$/i.test(file.name)) {
      const template = document.createElement('template')
      template.innerHTML = file.data || ''
      data = embeddedData(template.content, pin.label)
    } else if (file.type === 'text' && /\.tile\.json$/i.test(file.name)) data = parseDashboard(file.data || '')
    if (data?.live) {
      if (!file.managedTile) throw Error('Choose Add Tile and select a live data source to connect a local Bot or gateway.')
      data = await liveData(pin.profile, data, file)
    }
    return { file, data, checked: Date.now() }
  })
}
type ReadResult = Awaited<ReturnType<typeof readTile>>
function queued(key: string, pin: Tile, active: () => boolean) {
  const current = pending.get(key)
  if (current) {
    current.waiting.add(active)
    return current.task
  }
  const waiting = new Set([active])
  const wanted = () => [...waiting].some((visible) => visible())
  const task = readTile(pin, wanted).finally(() => {
    pending.delete(key)
  })
  pending.set(key, { task, waiting })
  return task
}
type Reading = { key: string; result?: ReadResult; loading: boolean; error?: string; failures: number }
export function useTileData(pin: Tile, refreshOnBoardRead = true, fresh = false) {
  const key = tileSource(pin)
  // A fresh board from Tiles or Favorites can point to updated contents
  // at the same path. Keep the previous result while that read is pending.
  const snapshot = refreshOnBoardRead ? pin : undefined
  const [tick, bump] = useState(0)
  const reload = useCallback(() => bump((t) => t + 1), [])
  const [state, store] = useState<Reading>({ key, loading: true, failures: 0 })
  useEffect(() => {
    let active = true
    store((old) => (old.key === key ? { ...old, loading: true } : { key, loading: true, failures: 0 }))
    // A restored monitor may still have an earlier, pre-hide read in flight.
    // Wait it out, but never present that result as the newly authorized read.
    const prior = fresh && !state.result ? pending.get(key)?.task : undefined
    const read = () => queued(key, pin, () => active)
    const request = prior ? prior.catch(() => {}).then(() => active ? read() : undefined) : read()
    request
      .then((result) => {
        if (active && result) store({ key, result, loading: false, failures: 0 })
      })
      .catch((error) => {
        if (active)
          store((old) => ({ ...old, loading: false, failures: old.failures + 1, error: errorText(error) }))
      })
    return () => {
      active = false
    }
  }, [key, snapshot, pin.version, tick, fresh])
  const result = state.key === key ? state.result : undefined
  return {
    value: result?.file,
    data: result?.data,
    checked: result?.checked,
    loading: state.loading,
    error: state.error,
    failures: state.failures,
    reload,
  }
}
