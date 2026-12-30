import { uiText } from '../shared/localization'
import { allowance, usageTitle, type UsageDirection } from '../shared/allowance'
import { useUsageDirection } from './useUsage'
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MutableRefObject } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpDown, CalendarDays, Clock3, RefreshCw, X } from 'lucide-react'
import { providerMark } from '../shared/header-model'
import { primaryWindow, type ProviderLimits } from '../shared/usageLimits'
import { ProviderMark } from './ProviderMark'
import { Button } from './ui'
import { allowanceId, ResetReminder, useResetReminders } from './ResetReminder'
import { windowHidden, onVisibilityChange, offVisibilityChange } from '../windowVisibility'

const resetDate = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
})

export function tone(group: ProviderLimits, left: number) {
  return 100 - left >= group.danger ? 'low' : 100 - left >= group.warn ? 'warning' : 'normal'
}

function name(group: ProviderLimits) {
  return [group.name, group.account].filter(Boolean).join(' · ')
}

type Allowance = ProviderLimits['windows'][number]

function windowName(w: Allowance) {
  return w.label + (w.modelOnly ? ' · Model limit' : '')
}

function summary(group: ProviderLimits, direction: UsageDirection) {
  const limits = group.windows.map((w) => windowName(w) + ' ' + allowance(w.left, group.precision, direction).text)
  return [name(group), group.status, ...limits, group.balance].filter(Boolean).join(' · ')
}

function Rings({ groups }: { groups: ProviderLimits[] }) {
  const direction = useUsageDirection()
  const group = groups[0]
  const more = groups.length > 1
  const blocked = !more && group.status === 'Rate limited'
  const paused = !more && group.status === 'Paused'
  const main = !more && !blocked && !paused && primaryWindow(group)
  const windows = main
    ? group.windows.filter((w) => w === main || (!w.modelOnly && (!w.expiresAt || w.stale)))
    : []
  // The last reported window goes on the outside. Always keep the tightest cap.
  const drawn = windows.slice(-2)
  if (main && !drawn.includes(main)) drawn[0] = main
  const unavailable = !more && !drawn.length
  return (
    <>
      <svg
        className="limit-rings"
        width="34"
        height="34"
        viewBox="0 0 34 34"
        fill="none"
        strokeWidth="2.1"
        aria-hidden="true"
      >
        {drawn.length ? (
          drawn.reverse().map((w, i) => {
            const { fill } = allowance(w.left, group.precision, direction)
            const radius = 15.75 - i * 4.25
            return (
              <g key={i} data-tone={tone(group, w.left)}>
                <circle className="limit-track" cx="17" cy="17" r={radius} />
                {fill > 0 && (
                  <circle
                    className="limit-arc"
                    cx="17"
                    cy="17"
                    r={radius}
                    pathLength="100"
                    strokeLinecap="round"
                    strokeDasharray={fill + ' 100'}
                  />
                )}
              </g>
            )
          })
        ) : (
          <circle
            className="limit-track"
            data-blocked={blocked || undefined}
            cx="17"
            cy="17"
            r="15.75"
            pathLength="100"
            strokeDasharray={unavailable ? '4 6' : undefined}
          />
        )}
      </svg>
      {more ? (
        <span className="limit-count">+{groups.length}</span>
      ) : (
        <ProviderMark
          brand={providerMark(group.slug)}
          size={drawn.length > 1 ? 13 : 16}
          fallback={<span className="limit-initials" data-initials={Array.from(group.name).slice(0, 2).join('')} />}
        />
      )}
    </>
  )
}

function timeLeft(at: number, now: number) {
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000))
  const hours = Math.floor(minutes / 60)
  if (hours >= 24) return Math.floor(hours / 24) + 'd' + (hours % 24 ? ' ' + (hours % 24) + 'h' : '')
  if (hours) return hours + 'h' + (minutes % 60 ? ' ' + (minutes % 60) + 'm' : '')
  return minutes + 'm'
}

// Account and window labels may repeat. A sibling reorder must not move an open disclosure.
function keyed<T>(items: T[], identity: (item: T) => (string | number | boolean | undefined)[]) {
  const seen = new Map<string, number>()
  return items.map((item) => {
    const parts = identity(item)
    let label = ''
    for (let i = 0; i < parts.length; i++) {
      if (i) label += '\0'
      const v = parts[i]
      label += v === undefined ? '' : String(v)
    }
    const occurrence = seen.get(label) ?? 0
    seen.set(label, occurrence + 1)
    return { key: `${label}\0${occurrence}`, item }
  })
}

export function usageAccounts(groups: ProviderLimits[]) {
  return keyed(groups, (group) => [group.slug, group.account])
}

type Account = ReturnType<typeof usageAccounts>[number]

function Segments({ fill }: { fill: number }) {
  const id = useId()
  return (
    <svg className="limit-ticks" viewBox="0 0 168 14" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <pattern id={id} width="6" height="14" patternUnits="userSpaceOnUse">
          <rect x="1" width="4" height="14" rx="2" fill="currentColor" />
        </pattern>
        <mask id={id + '-mask'} style={{ maskType: 'alpha' }}>
          <rect width="168" height="14" fill={'url(#' + id + ')'} />
        </mask>
        <linearGradient id={id + '-color'} x1="0" x2="0" y1="0" y2="1">
          <stop stopColor="var(--meter-shine)" />
          <stop offset="0.8" stopColor="var(--meter-color)" />
        </linearGradient>
      </defs>
      <g mask={'url(#' + id + '-mask)'}>
        <rect width="100%" height="14" fill="currentColor" opacity="0.14" />
        <rect className="limit-fill" width={fill + '%'} height="14" fill={'url(#' + id + '-color)'} />
      </g>
    </svg>
  )
}

function MeterSummary({ group }: { group: ProviderLimits }) {
  const direction = useUsageDirection()
  return (
    <>
      <span className="limit-brand">
        <ProviderMark brand={providerMark(group.slug)} size={22} />
        <span>{name(group)}</span>
      </span>
      <span className="limit-readings">
        {group.windows.map((w, i) => {
          const reading = allowance(w.left, group.precision, direction)
          return (
            <span key={i} className="limit-reading" data-tone={tone(group, w.left)}>
              <span>{windowName(w)}</span>
              <Segments fill={reading.fill} />
              <strong>
                {reading.percent}<span className="sr-only"> {direction}</span>
              </strong>
            </span>
          )
        })}
        {group.notes.map((note, i) => (
          <span key={i} className="limit-note">
            {note.label}
            {note.resetsAt != null && ' · Resets ' + resetDate.format(note.resetsAt)}
          </span>
        ))}
      </span>
    </>
  )
}

function NextReset({ accounts, now }: { accounts: Account[]; now: number }) {
  let next: { title: string; at: number } | undefined
  for (const { item } of accounts) {
    for (const w of item.windows) {
      if (w.resetsAt != null && w.resetsAt > now && (!next || w.resetsAt < next.at))
        next = { title: name(item) + ' · ' + windowName(w), at: w.resetsAt }
    }
  }
  if (!next) return null
  return (
    <footer className="limit-next">
      <Clock3 size={14} aria-hidden="true" />
      Next reset
      <time dateTime={new Date(next.at).toISOString()} title={resetDate.format(next.at)}>
        {next.title} in <strong>{timeLeft(next.at, now)}</strong>
      </time>
    </footer>
  )
}

function UsageOverview({
  accounts,
  source,
  now,
  reload,
  loading,
  close,
}: {
  accounts: Account[]
  source: ProviderLimits
  now: number
  reload: () => void
  loading: boolean
  close: () => void
}) {
  const direction = useUsageDirection()
  const [lowest, sort] = useState(false)
  const [choice, choose] = useState<string | undefined>(() =>
    accounts.length === 1 && accounts[0].item.windows.length ? accounts[0].key : undefined,
  )
  const active = accounts.find((a) => a.key === choice && a.item.windows.length)
  const remaining = (a: Account) => primaryWindow(a.item)?.left ?? Infinity
  const rows = useMemo(
    () => (lowest ? [...accounts].sort((a, b) => remaining(a) - remaining(b)) : accounts),
    [accounts, lowest],
  )
  const detailID = useId()

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
    const at = buttons.findIndex((button) => button === event.target)
    if (at < 0) return
    const previous = (at + buttons.length - 1) % buttons.length
    const following = (at + 1) % buttons.length
    const next = {
      ArrowUp: previous,
      ArrowLeft: previous,
      ArrowDown: following,
      ArrowRight: following,
      Home: 0,
      End: buttons.length - 1,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    const button = buttons[next]
    button.focus()
    button.scrollIntoView({ block: 'nearest' })
    if (active) choose(button.dataset.account)
  }

  return (
    <>
      <header>
        <h3>{usageTitle(direction)}</h3>
        {accounts.length > 1 && (
          <button type="button" className="limit-sort" aria-pressed={lowest} onClick={() => sort(!lowest)}>
            <ArrowUpDown size={15} aria-hidden="true" /> {direction === 'left' ? 'Lowest first' : 'Most used first'}
          </button>
        )}
        <Button
          plain
          icon={RefreshCw}
          size={15}
          label={uiText("Refresh usage limits")}
          aria-disabled={loading}
          className={loading ? 'limit-refreshing' : ''}
          onClick={() => {
            if (!loading) reload()
          }}
        />
        <Button plain icon={X} size={16} label={uiText("Close usage details")} onClick={close} />
      </header>
      <div className="limit-providers" role="group" aria-label={uiText("Provider accounts")} onKeyDown={navigate}>
        {rows.map(({ key, item }) => {
          if (!item.windows.length)
            return (
              <div className="limit-summary" key={key}>
                <MeterSummary group={item} />
              </div>
            )
          return (
            <button
              key={key}
              type="button"
              className="limit-summary"
              aria-expanded={key === active?.key}
              aria-controls={key === active?.key ? detailID : undefined}
              aria-description={uiText("Show usage and reset details")}
              data-source={item === source || undefined}
              onClick={() => choose(key === active?.key ? undefined : key)}
              data-account={key}
            >
              <MeterSummary group={item} />
            </button>
          )
        })}
      </div>
      {active ? (
        <section className="limit-inspect" aria-label={name(active.item)} key={active.key} id={detailID}>
          <h4>{name(active.item)}</h4>
          <Allowances group={active.item} now={now} />
          <ModelShares group={active.item} />
        </section>
      ) : <NextReset accounts={accounts} now={now} />}
    </>
  )
}

function AllowanceRow({ group, window: w, now }: { group: ProviderLimits; window: Allowance; now: number }) {
  const [exact, setExact] = useState(false)
  const { left, resetsAt } = w
  const direction = useUsageDirection()
  const amount = allowance(left, group.precision, direction).text
  const detail = direction === 'used' ? w.usedDetail ?? w.detail : w.detail
  const ResetIcon = exact ? CalendarDays : Clock3
  const reading = (
    <>
      <span className="limit-amount">{windowName(w)}</span>
      <span className="limit-caption">
        {resetsAt != null && (
          <time dateTime={new Date(resetsAt).toISOString()}>
            <ResetIcon size={14} aria-hidden="true" />
            <span key={String(exact)}>
              {uiText("Resets")} {exact ? resetDate.format(resetsAt) : 'in ' + timeLeft(resetsAt, now)}
            </span>
          </time>
        )}
        <span>{amount}</span>
      </span>
      {detail && <span className="limit-meta">{detail}</span>}
    </>
  )
  const attributes = { className: 'limit-allowance', 'data-tone': tone(group, left) }
  if (resetsAt == null) return (
    <div {...attributes} role="group" aria-label={[windowName(w), amount, detail].filter(Boolean).join(' ')}>
      {reading}
    </div>
  )
  return (
    <div className="limit-row">
    <button
      {...attributes}
      type="button"
      aria-pressed={exact}
      aria-description={exact ? 'Show time remaining' : 'Show exact reset time'}
      title={exact ? 'Show time remaining' : resetDate.format(resetsAt)}
      onClick={() => setExact(!exact)}
    >
      {reading}
    </button>
    <ResetReminder group={group} window={w} name={name(group)} low={tone(group, left) !== 'normal'} now={now} />
    </div>
  )
}

const Allowances = memo(function Allowances({ group, now }: { group: ProviderLimits; now: number }) {
  const windows = useMemo(
    () => keyed(group.windows, (w) => [w.label, !!w.modelOnly, !!w.expiresAt]),
    [group.windows],
  )
  const reminderIds = useMemo(() => group.windows.map((w) => allowanceId(group, w)), [group])
  useResetReminders(reminderIds)
  if (!windows.length) return null
  return (
    <div className="limit-allowances" role="group" aria-label={uiText("Allowance windows")}>
      {windows.map(({ key, item }) => (
        <AllowanceRow key={key} group={group} window={item} now={now} />
      ))}
    </div>
  )
})

function ModelShares({ group }: { group: ProviderLimits }) {
  if (!group.shares.length) return null
  return (
    <div className="limit-shares">
      <h4>{uiText("Share of usage by model")}</h4>
      <div className="limit-segments" aria-hidden="true">
        {group.shares.map((s, i) => (
          <span key={i} style={{ width: s.percent + '%' }} />
        ))}
      </div>
      {group.shares.map((s, i) => (
        <div key={i} className="limit-share">
          <span aria-hidden="true" />
          <span>{s.model}</span>
          <span>{s.percent}%</span>
        </div>
      ))}
    </div>
  )
}

export function ProviderDetails({
  group,
  mode,
  now,
}: {
  group: ProviderLimits
  mode: 'preview' | 'single'
  now: number
}) {
  const direction = useUsageDirection()
  const detailed = mode === 'single'
  return (
    <section className="limit-provider">
      <h4>
        <ProviderMark brand={providerMark(group.slug)} size={16} />
        {name(group)}
      </h4>
      {group.notes.map((note, i) => (
        <div className="limit-note" key={i}>
          {note.label}
          {note.resetsAt != null && <div>{uiText("Resets")} {resetDate.format(note.resetsAt)}</div>}
        </div>
      ))}
      {group.windows.map((w, i) => {
        const reset = w.resetsAt != null ? 'Resets ' + resetDate.format(w.resetsAt) : ''
        const reading = allowance(w.left, group.precision, direction)
        const detail = direction === 'used' ? w.usedDetail ?? w.detail : w.detail
        return (
          <div className="limit-window" key={i} data-tone={tone(group, w.left)}>
            <span className="limit-label">{windowName(w)}</span>
            <progress value={reading.fill} max={100} aria-label={w.label + (direction === 'used' ? ' used' : ' remaining')}
              aria-valuetext={reading.text} title={reading.text} />
            {w.resetsAt != null && (
              <time title={reset} aria-label={reset} dateTime={new Date(w.resetsAt).toISOString()}>
                {timeLeft(w.resetsAt, now)}
              </time>
            )}
            <strong>{reading.text}</strong>
            {detailed && (detail || reset) && (
              <div className="limit-meta">{[detail, reset].filter(Boolean).join(' · ')}</div>
            )}
          </div>
        )
      })}
      {detailed && <ModelShares group={group} />}
    </section>
  )
}

export type PinnedMeter = {
  triggerKey: string
  sourceKey: string
  button: HTMLButtonElement | null
}

function useLiveClock(active: boolean) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    let clock: number | undefined
    const sync = () => {
      window.clearInterval(clock)
      if (windowHidden()) return
      setNow(Date.now())
      clock = window.setInterval(() => setNow(Date.now()), 60_000)
    }
    onVisibilityChange(sync)
    sync()
    return () => {
      offVisibilityChange(sync)
      window.clearInterval(clock)
    }
  }, [active])
  return now
}

export function PinnedUsageDialog({
  id,
  host,
  pinned,
  accounts,
  source,
  loading,
  reload,
  onClose,
  closeRef,
}: {
  id: string
  host: HTMLElement
  pinned: PinnedMeter | null
  accounts: Account[]
  source: ProviderLimits
  loading: boolean
  reload: () => void
  onClose: () => void
  closeRef: MutableRefObject<() => void>
}) {
  const direction = useUsageDirection()
  const popup = useRef<HTMLDivElement>(null)
  const focused = useRef<HTMLElement | null>(null)
  const now = useLiveClock(!!pinned)

  function close() {
    if (popup.current?.matches(':popover-open')) popup.current.hidePopover()
    const target =
      (pinned?.button?.isConnected ? pinned.button : null) ??
      host.querySelector<HTMLButtonElement>('.limit-meter')
    onClose()
    target?.focus({ preventScroll: true })
  }
  closeRef.current = close

  useLayoutEffect(() => {
    const el = popup.current
    if (!el) return
    if (!pinned) {
      if (el.matches(':popover-open')) el.hidePopover()
      return
    }
    if (!el.matches(':popover-open')) el.showPopover()
    // Start the reveal at the chosen mark on either edge of the window.
    const anchor =
      (pinned.button?.isConnected ? pinned.button : null) ??
      host.querySelector<HTMLButtonElement>('.limit-meter')
    if (anchor) {
      const button = anchor.getBoundingClientRect()
      el.style.setProperty('--unfold-x', button.left + button.width / 2 - el.offsetLeft + 'px')
      el.style.setProperty('--unfold-y', button.top + button.height / 2 - el.offsetTop + 'px')
    }
    const target = el.querySelector<HTMLElement>('[data-source]') ?? el.querySelector('button')
    target?.focus({ preventScroll: true })
  }, [pinned, host])

  useLayoutEffect(() => {
    // A timed reset can remove the focused allowance while the popover stays open.
    if (pinned && focused.current?.isConnected === false && document.activeElement === document.body)
      popup.current?.querySelector<HTMLButtonElement>('header .icon-button')?.focus({ preventScroll: true })
  })

  return createPortal(
    <div
      className="limit-detail"
      id={id}
      popover="auto"
      role="dialog"
      aria-label={usageTitle(direction)}
      ref={popup}
      onFocus={(e) => {
        focused.current = e.target
      }}
      onBeforeToggle={(e) => {
        if (e.newState === 'closed') onClose()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          close()
        }
      }}
      onBlur={(e) => {
        if (
          e.relatedTarget &&
          e.relatedTarget !== pinned?.button &&
          !e.currentTarget.contains(e.relatedTarget)
        )
          popup.current?.hidePopover()
      }}
    >
      {pinned && (
        <UsageOverview
          accounts={accounts}
          source={source}
          now={now}
          reload={reload}
          loading={loading}
          close={close}
        />
      )}
    </div>,
    host,
  )
}

export function UsageMeter({
  triggerKey,
  sourceKey,
  host,
  groups,
  pinnedId,
  isPinned,
  onPin,
  onClosePinned,
}: {
  triggerKey: string
  sourceKey: string
  host: HTMLElement | null
  groups: ProviderLimits[]
  pinnedId: string
  isPinned: boolean
  onPin: (pinned: PinnedMeter) => void
  onClosePinned: () => void
}) {
  const previewId = useId()
  const direction = useUsageDirection()
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const timer = useRef<number>(undefined)
  const [previewing, setPreviewing] = useState(false)
  const now = useLiveClock(previewing)
  const single = groups.length === 1
  const title = single ? name(groups[0]) : 'Usage for ' + groups.length + ' providers'
  const cancel = () => window.clearTimeout(timer.current)
  useEffect(() => cancel, [])
  useLayoutEffect(() => {
    const el = popup.current
    if (!el) return
    if (previewing && !isPinned) {
      if (!el.matches(':popover-open')) el.showPopover()
    } else if (el.matches(':popover-open')) {
      el.hidePopover()
    }
  }, [previewing, isPinned])
  function preview() {
    cancel()
    if (previewing || isPinned) return
    timer.current = window.setTimeout(() => {
      const blocked = Array.from(
        document.querySelectorAll(':popover-open,dialog[open],[role="menu"]'),
      ).some((el) => !el.contains(trigger.current))
      if (!blocked) setPreviewing(true)
    }, 250)
  }
  function leave() {
    cancel()
    if (!previewing) return
    timer.current = window.setTimeout(() => {
      if (!trigger.current?.matches(':hover') && !popup.current?.matches(':hover'))
        popup.current?.hidePopover()
    }, 120)
  }
  return (
    <>
      <button
        type="button"
        className="limit-meter"
        ref={trigger}
        data-preview={(previewing && !isPinned) || undefined}
        popoverTarget={isPinned ? pinnedId : previewId}
        aria-haspopup="dialog"
        aria-expanded={previewing || isPinned}
        aria-label={single ? summary(groups[0], direction) : title}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse') preview()
        }}
        onPointerLeave={leave}
        onClick={(e) => {
          // Promote an existing preview instead of letting the native trigger dismiss it.
          e.preventDefault()
          cancel()
          if (isPinned) {
            onClosePinned()
          } else {
            if (popup.current?.matches(':popover-open')) popup.current.hidePopover()
            setPreviewing(false)
            onPin({ triggerKey, sourceKey, button: trigger.current })
          }
        }}
      >
        <span className="limit-mark"><Rings groups={groups} /></span>
      </button>
      {/* Keep open popovers outside the moving buttons when a refresh reorders the stack. */}
      {host &&
        createPortal(
          <div
            className="limit-detail"
            data-preview=""
            id={previewId}
            popover="auto"
            role="dialog"
            aria-label={title}
            ref={popup}
            onPointerEnter={cancel}
            onPointerLeave={leave}
            onBeforeToggle={(e) => {
              if (e.newState === 'closed') {
                cancel()
                setPreviewing(false)
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                cancel()
                popup.current?.hidePopover()
                trigger.current?.focus({ preventScroll: true })
              }
            }}
          >
            {previewing && !isPinned && (
              <>
                <header><h3>{uiText("Usage")}</h3></header>
                <div className="limit-providers">
                  {groups.map((group, i) => (
                    <ProviderDetails key={i} group={group} mode="preview" now={now} />
                  ))}
                </div>
              </>
            )}
          </div>,
          host,
        )}
    </>
  )
}
