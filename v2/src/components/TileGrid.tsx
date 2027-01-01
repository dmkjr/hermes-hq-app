import { uiText } from '../shared/localization'
import { windowHidden } from '../windowVisibility'
import { useEffect, useRef, useState, type PointerEvent, type MouseEvent } from 'react'
import { ArrowDownRight, GripVertical, MoreHorizontal, RefreshCw, Eye, Minus } from 'lucide-react'
import {
  tileName,
  tilePage,
  tileSource,
  tileSizes,
  type Tile,
  type TileChange,
  type TilePage,
  type TileSize,
} from '../shared/tiles'
import { type Bot } from '../shared/types'
import { isHQ } from '../shared/availability'
import { get } from '../store'
import { jobIssue } from '../shared/jobs'
import { pausedJob, tileJobKey, type ScheduledTile } from '../shared/tileModels'
import { tileSchedules } from '../tileSchedules'
import { Button, useResource } from './ui'
import { TileFace, type TileReading } from './TilePreview'
import { Face } from './Face'
import { useTileWork } from './TileMaking'

type Props = {
  view: 'grid' | 'cards' | 'list'
  names: boolean
  pins: Tile[]
  pages: TilePage[]
  busy: boolean
  readOnly?: boolean
  filter: boolean
  editing: boolean
  approve: (pin: Tile) => void
  remove: (pin: Tile) => void
  revision: number
  show: (p: Tile) => boolean
  owner: (p: Tile) => Bot | undefined
  open: (p: Tile) => void
  options: (p: Tile, index: number, e: MouseEvent<HTMLButtonElement>) => void
  save: (op: TileChange) => Promise<boolean>
  schedule: (p: Tile) => void
}
export const positionChange = (p: Tile, page: string, size: TileSize = p.size ?? 'small') => ({
  action: 'edit' as const,
  id: p.id,
  page,
  size,
  title: p.title ?? '',
})
type Drag = { pin: Tile; mode: 'move' | 'resize'; target?: Tile; page?: string; size?: TileSize }
type GridItemProps = Props & {
  pin: Tile
  index: number
  drag?: Drag
  begin: (e: PointerEvent<HTMLButtonElement>, mode: Drag['mode'], pin: Tile) => void
  job?: ScheduledTile['job']
  now: number
}
function age(time: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - time) / 60000))
  return minutes < 1
    ? 'now'
    : minutes < 60
      ? minutes + 'm ago'
      : minutes < 1440
        ? Math.floor(minutes / 60) + 'h ago'
        : new Date(time).toLocaleDateString()
}
function GridItem({
  view,
  names,
  pin,
  index,
  owner,
  open,
  options,
  busy,
  readOnly,
  filter,
  editing,
  approve,
  remove,
  pages,
  drag,
  begin,
  show,
  job,
  schedule,
  now,
}: GridItemProps) {
  const [reading, report] = useState<TileReading>({})
  const work = useTileWork(pin.id)
  const bot = owner(pin)
  const approved = !!bot && show(pin)
  const title = tileName(pin)
  const issue = job && jobIssue(job)
  const state = pin.jobId
    ? !job
      ? 'Check schedule'
      : pausedJob(job)
        ? 'Paused'
        : issue
          ? issue.startsWith('Overdue')
            ? 'Overdue'
            : 'Needs attention'
          : job.state === 'completed'
            ? 'Completed'
            : job.last_run_at
              ? 'Ran ' + age(Date.parse(job.last_run_at), now)
              : 'Scheduled'
    : ''
  const status =
    !bot
      ? 'Bot unavailable'
      : work.working
      ? uiText('%@ is changing it…').replace('%@', () => bot.name)
      : approved && reading.error
        ? 'Refresh failed'
        : state ||
          (approved &&
            reading.checked &&
            (reading.asOf
              ? 'As of ' + age(Date.parse(reading.asOf), now)
              : reading.seconds
                ? (reading.live ? 'Live · ' : 'Checked ') + age(reading.checked, now)
                : ''))
  const version = pin.version && Number.isSafeInteger(pin.version) && pin.version > 0
    ? 'Version ' + pin.version
    : undefined
  const resizing = drag?.mode === 'resize' && drag.pin.id === pin.id
  const failed = !!((approved && reading.error) || issue)
  const detail = [
    approved && reading.error,
    issue,
    job?.next_run_at && 'Next run ' + new Date(job.next_run_at).toLocaleString(),
    isHQ(get().host) && pin.kind !== 'link' ? undefined : pin.value,
  ]
    .filter(Boolean)
    .join('\n')
  return (
    <article
      className="dashboard-tile"
      data-editing={editing || undefined}
      data-tile-index={index}
      data-size={(resizing && drag.size) || pin.size || 'small'}
      data-working={work.working || undefined}
      data-changed={work.changed || undefined}
      aria-busy={work.working || undefined}
      data-moving={drag?.pin.id === pin.id || undefined}
      data-target={drag?.target === pin || undefined}
    >
      {view!=='list'&&<TileFace pin={pin} show={approved} reportState={report} />}
      <button
        className="tile-open"
        title={view==='grid'&&!names?title+'\n'+detail:detail}
        aria-description={[version, approved && reading.summary].filter(Boolean).join(' · ') || undefined}
        disabled={!bot && !editing}
        onClick={() => open(pin)}
      >
        {bot && <Face bot={bot} size={20} still />}
        <span className="tile-caption">
          <span className={view==='grid'&&!names?'sr-only':'ellipsis'}>
            <span className="sr-only">{editing ? uiText("Edit") + " " : uiText("Open") + " "}</span>
            {title}
          </span>
          <small className="ellipsis" data-failed={failed || undefined}>
            {!work.working && (bot?.name || pin.profile)}
            {view!=='grid'&&pin.sessionTitle?' · '+pin.sessionTitle:''}
            {filter ? ' · ' + pages.find((p) => p.id === tilePage(pages, pin))?.name : ''}
            {status ? (work.working ? '' : ' · ') + status : ''}
          </small>
        </span>
      </button>
      <Button
        label={'Options for ' + title}
        plain
        icon={MoreHorizontal}
        aria-haspopup="menu"
        disabled={busy}
        onClick={(e) => options(pin, index, e)}
      />
      {view!=='list' && bot && !approved && pin.kind !== 'link' && !editing && (
        <button
          className="tile-approve secondary"
          aria-label={'Show preview for ' + title}
          onClick={e => {
            e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('.tile-open')?.focus({preventScroll: true})
            approve(pin)
          }}
        >
          <Eye size={15} /> {uiText("Show preview")}
        </button>
      )}
      {editing && (
        <Button plain icon={Minus} className="tile-remove" label={'Remove ' + title}
          disabled={busy} onClick={() => remove(pin)} />
      )}
      {view==='grid' && !filter && !busy && !readOnly && (
        <>
          <Button
            label={'Move ' + title}
            size={16}
            icon={GripVertical}
            plain
            className="tile-grip"
            onPointerDown={(e) => begin(e, 'move', pin)}
            onClick={(e) => {
              if (e.detail === 0) options(pin, index, e)
            }}
          />
          <Button
            label={'Resize ' + title}
            size={16}
            icon={ArrowDownRight}
            plain
            className="tile-grip tile-resize"
            onPointerDown={(e) => begin(e, 'resize', pin)}
            onClick={(e) => {
              if (e.detail === 0) options(pin, index, e)
            }}
          />
        </>
      )}
      {resizing && drag.size && <span className="tile-size-hint">{tileSizes[drag.size]}</span>}
      {bot && failed && (!readOnly || reading.error) && (
        <Button
          label={(reading.error ? 'Retry ' : 'Review schedule for ') + title}
          className="tile-retry"
          plain
          icon={RefreshCw}
          size={15}
          onClick={() => {
            if (approved && reading.error)
              document.dispatchEvent(new CustomEvent('hq-tile-refresh', { detail: pin.id }))
            else schedule(pin)
          }}
        />
      )}
    </article>
  )
}

export function TileGrid(props: Props) {
  const { pins, pages, save } = props
  const [drag, preview] = useState<Drag>()
  const [now, clock] = useState(Date.now)
  const stop = useRef<() => void>(undefined)
  const linked = pins.filter((p) => p.jobId && props.owner(p))
  const signature = JSON.stringify(linked.map((p) => [p.profile, p.jobId]))
  const schedules = useResource(
    async () => (linked.length ? (await tileSchedules(linked)).linked : []),
    [signature, props.revision],
    true,
  )
  useEffect(() => {
    const timer = setInterval(() => {
      if (!windowHidden()) {
        clock(Date.now())
        if (linked.length && !schedules.loading) schedules.reload()
      }
    }, 30000)
    return () => clearInterval(timer)
  }, [signature, schedules.loading])
  useEffect(() => () => stop.current?.(), [])
  const jobs = new Map(schedules.value?.map(({ pin, job }) => [tileJobKey(pin.profile, job.job_id), job]))
  function begin(event: PointerEvent<HTMLButtonElement>, mode: Drag['mode'], pin: Tile) {
    if (event.button !== 0 || !event.isPrimary || stop.current) return
    const handle = event.currentTarget
    const grid = handle.closest<HTMLElement>('.tiles-grid')!
    const box = handle.parentElement!.getBoundingClientRect()
    const style = getComputedStyle(grid)
    const cols = Number(style.getPropertyValue('--cols'))
    const gap = parseFloat(style.columnGap)
    const unit = (grid.clientWidth + gap) / cols
    const { clientX: x, clientY: y, pointerId } = event
    let draft: Drag = { pin, mode }
    function move(e: globalThis.PointerEvent) {
      if (e.pointerId !== pointerId) return
      const dx = e.clientX - x,
        dy = e.clientY - y
      if (mode === 'resize') {
        const w = Math.max(1, Math.round((box.width + gap + dx) / unit))
        const h = Math.max(1, Math.round((box.height + gap + dy) / (unit + 52)))
        const size =
          h >= 3
            ? 'extraLarge'
            : h === 2
              ? w === 1
                ? 'tall'
                : 'large'
              : w === 1
                ? 'small'
                : w > 2
                  ? 'banner'
                  : 'medium'
        draft = { pin, mode, size }
      } else {
        const hit = document.elementFromPoint(e.clientX, e.clientY)
        const index = hit?.closest<HTMLElement>('[data-tile-index]')?.dataset.tileIndex
        const target = index === undefined ? undefined : pins[Number(index)]
        const page = hit?.closest<HTMLElement>('[data-tile-page]')?.dataset.tilePage
        draft = { pin, mode, target: target === pin ? undefined : target, page }
      }
      preview(draft)
    }
    function cancel() {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('blur', cancel)
      window.removeEventListener('keydown', key, true)
      stop.current = undefined
      preview(undefined)
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        cancel()
      }
    }
    function finish(e: globalThis.PointerEvent) {
      if (e.pointerId !== pointerId) return
      cancel()
      const page = tilePage(pages, pin)
      if (draft.target) void save({ action: 'move', id: pin.id, target: draft.target.id })
      else if (draft.page && page !== draft.page) void save(positionChange(pin, draft.page))
      else if (draft.size && draft.size !== (pin.size || 'small'))
        void save(positionChange(pin, page, draft.size))
    }
    stop.current = cancel
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('blur', cancel)
    window.addEventListener('keydown', key, true)
    preview(draft)
  }
  return (
    <div className="tiles-grid" data-view={props.view}>
      {pins.map((pin, index) => (
        <GridItem
          key={JSON.stringify([tileSource(pin), !!props.owner(pin) && props.show(pin), props.view === 'list'])}
          {...props}
          pin={pin}
          index={index}
          begin={begin}
          drag={drag}
          now={now}
          job={pin.jobId ? jobs.get(tileJobKey(pin.profile, pin.jobId)) : undefined}
        />
      ))}
    </div>
  )
}
