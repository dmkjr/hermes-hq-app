import { HQWorkflows } from '../HQWorkflows'
import { isHQ } from '../../shared/availability'
import { uiText } from '../../shared/localization'
import { errorWords } from '../../shared/errorWords'
import { allowance } from '../../shared/allowance'
import { useUsageDirection } from '../useUsage'
import { usageSource } from '../../gatewayUsage'
import { windowHidden } from '../../windowVisibility'
import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ChevronRight, Copy, Ellipsis, ExternalLink, Inbox, Pause, Play, RefreshCw, Search } from 'lucide-react'
import { get, set, useHQ } from '../../store'
import { errorText } from '../../shared/identity'
import { wordsText } from '../../shared/clawWords'
import {
  clawTools,
  addValue,
  completions,
  fieldShown,
  suggestions,
  type ClawAction,
  type ClawInput,
  type ClawPanel,
  type ClawReview,
  type ClawRow,
  type ClawTool,
  type ClawField,
} from '../../shared/clawTools'
import type { FeatureProps } from './AgentHub'
import { anchor, copy, Button, Menu, Row, Section, Select, Spinner, Toggle, type MenuPoint } from '../ui'
import { ClawBoard } from './ClawBoard'
import { ClawDashboard } from './ClawDashboard'
import { ClawToolFeed } from './ClawToolFeed'
import { ClawDreamScene } from './ClawDreamScene'
import { Countdown, OrderField } from './ClawFields'
import { ClawHead } from './ClawHead'
import { Face } from '../Face'
import { ClawLog } from './ClawLog'
import { ReportChart, ReportTable } from './ClawReport'
import { ScheduleField } from './ClawSchedule'
import { ClawPing } from './ClawPing'
import { ClawProviderWindows } from './ClawProviderWindows'
import './clawPanel.css'
const LivePanel = lazy(() => import('./ClawLivePanel'))

function CheckList({
  field,
  value,
  change,
}: {
  field: ClawField
  value: string
  change: (v: string) => void
}) {
  const [filter, find] = useState('')
  const chosen = new Set<number>()
  try {
    const parsed: unknown = JSON.parse(value || '[]')
    if (Array.isArray(parsed)) {
      for (const n of parsed) if (typeof n === 'number' && Number.isInteger(n)) chosen.add(n)
    }
  } catch {
    /* Fall back to empty selection on malformed draft JSON. */
  }
  const items = field.choices || []
  const groups = new Map<string, number[]>()
  for (const [i, item] of items.entries()) {
    if (
      filter &&
      ![item.label, item.detail, item.group].join(' ').toLowerCase().includes(filter.toLowerCase().trim())
    )
      continue
    const key = item.group || ''
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(i)
  }
  const adjust = (indices: number[], on: boolean) => {
    const next = new Set(chosen)
    for (const i of indices)
      if (on) next.add(i)
      else next.delete(i)
    change(JSON.stringify([...next]))
  }
  const visible = [...groups.values()].flat()
  return (
    <>
      <Row>
        <span className="field-label">
          {field.label} · {chosen.size} of {items.length} {uiText("selected")}
        </span>
        {items.length > 6 && (
          <input
            type="search"
            className="field"
            aria-label={uiText("Filter choices")}
            placeholder={uiText("Filter choices")}
            value={filter}
            onChange={(e) => find(e.target.value)}
          />
        )}
        <div className="claw-actions">
          <button
            type="button"
            className="secondary"
            onClick={() => adjust(visible, true)}
            disabled={!visible.length}
          >
            {filter ? 'Select results' : 'Select all'}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => adjust(visible, false)}
            disabled={!visible.length}
          >
            {filter ? 'Clear results' : 'Clear all'}
          </button>
        </div>
      </Row>
      {[...groups.entries()].map(([group, indices]) => (
        <div key={group} className="claw-choice-group">
          {group && (
            <Row>
              <label className="claw-choice">
                <input
                  type="checkbox"
                  checked={indices.every((i) => chosen.has(i))}
                  ref={(el) => {
                    if (el)
                      el.indeterminate =
                        indices.some((i) => chosen.has(i)) && !indices.every((i) => chosen.has(i))
                  }}
                  onChange={(e) => adjust(indices, e.target.checked)}
                />
                <strong>{group}</strong>
              </label>
            </Row>
          )}
          {indices.map((i) => (
            <Row key={i} detail={items[i].detail}>
              <label className="claw-choice">
                <input
                  type="checkbox"
                  checked={chosen.has(i)}
                  onChange={(e) => adjust([i], e.target.checked)}
                />
                {items[i].label}
              </label>
            </Row>
          ))}
        </div>
      ))}
      {!visible.length && <Row>{uiText("No matching items")}</Row>}
    </>
  )
}
function SessionBars({ bars }: { bars: NonNullable<ClawRow['bars']> }) {
  const [selected, pick] = useState(bars.length - 1)
  const index = Math.min(selected, bars.length - 1)
  const max = Math.max(1, ...bars.map((d) => d.value))
  const current = bars[index]
  if (!current) return null
  const value = current.label + ' · ' + current.value + (current.value === 1 ? ' session' : ' sessions')
  return (
    <div className="claw-bars">
      <div aria-hidden="true">
        {bars.map((d, i) => (
          <i
            key={i}
            data-current={i === index ? 'true' : undefined}
            style={{ height: Math.max(3, (100 * d.value) / max) + '%' }}
          />
        ))}
      </div>
      <input
        aria-label={uiText("Sessions by time")}
        aria-valuetext={value}
        type="range"
        min={0}
        max={bars.length - 1}
        step={1}
        value={index}
        onChange={(e) => pick(e.target.valueAsNumber)}
        onPointerMove={(e) => {
          if (e.pointerType !== 'mouse') return
          const r = e.currentTarget.getBoundingClientRect()
          if (r.width <= 0) return
          pick(
            Math.max(
              0,
              Math.min(bars.length - 1, Math.floor(((e.clientX - r.left) / r.width) * bars.length)),
            ),
          )
        }}
      />
      <span>{value}</span>
    </div>
  )
}
function Patch({ value }: { value: string }) {
  const lines = value.split('\n')
  return (
    <pre className="claw-text claw-patch" tabIndex={0}>
      {lines.length > 5000
        ? value
        : lines.map((line, i) => (
            <span key={i} data-change={line[0]}>
              {line}
              {i + 1 < lines.length ? '\n' : ''}
            </span>
          ))}
    </pre>
  )
}
function FilePreview({ value }: { value: string }) {
  return (
    <div className="claw-text claw-markdown markdown" tabIndex={0}>
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ children }) => <>{children}</>,
          img: ({ alt }) => <>{alt || uiText("Image")}</>,
        }}
      >
        {value}
      </Markdown>
    </div>
  )
}
function Field({
  field,
  value,
  zone = '',
  change,
  preview,
  onTogglePreview,
}: {
  field: ClawField
  value: string
  zone?: string
  change: (v: string) => void
  preview: boolean
  onTogglePreview: () => void
}) {
  const { kind } = field
  const label = uiText(field.label)
  const help = field.help && uiText(field.help)
  if (kind === 'schedule') return <ScheduleField field={field} value={value} zone={zone} change={change} />
  if (kind === 'checklist') return <CheckList field={field} value={value} change={change} />
  if (kind === 'order') return <OrderField field={field} value={value} change={change} />
  if (kind === 'toggle')
    return (
      <Row
        detail={help}
        right={<Toggle label={label} on={value === 'true'} change={(v) => change(String(v))} />}
      >
        {label}
      </Row>
    )
  if (kind === 'select')
    return (
      <Row
        detail={help}
        right={<Select label={label} value={value} options={(field.options || []).map(([id, name]) => [
          id,
          field.ours === true || (Array.isArray(field.ours) && field.ours.includes(id)) ? uiText(name) : name,
        ])} change={change} />}
      >
        {label}
      </Row>
    )
  const offered = field.suggest ? suggestions(field.suggest, value) : completions(field.complete, value)
  const props = {
    'aria-label': label,
    className: 'field',
    autoComplete: 'off',
    maxLength: field.limit || 2048,
    value,
    required: !field.optional,
    onChange: (ev: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change(ev.target.value),
  }
  return (
    <Row detail={help}>
      <label>
        <span className="field-label">
          {label}
          {field.optional ? " " + uiText("(optional)") : ''}
        </span>
        {kind === 'long' ? (
          <textarea
            {...props}
            data-field={field.markdown ? field.key : undefined}
            spellCheck={!field.private}
            className={field.private ? 'field private-entry' : 'field'}
            hidden={preview}
            rows={field.markdown ? 14 : 5}
          />
        ) : (
          <input
            {...props}
            step={kind === 'number' ? 'any' : undefined}
            type={kind === 'secret' ? 'password' : kind === 'number' ? 'number' : 'text'}
          />
        )}
      </label>
      {offered.length > 0 && (
        <div className="claw-suggest" role="group" aria-label={uiText('Suggestions')}>
          <small className="muted">{uiText('Suggestions')}</small>
          {offered.map((name) => (
            <button
              key={name}
              type="button"
              className="secondary"
              aria-label={field.suggest ? uiText('Add label %@').replace('%@', () => name) : undefined}
              onClick={() => change(field.suggest ? addValue(value, name) : name)}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      {field.markdown && (
        <div className="claw-actions">
          <button
            type="button"
            className="secondary"
            aria-pressed={preview}
            onClick={onTogglePreview}
          >
            {preview ? 'Write' : 'Preview Markdown'}
          </button>
        </div>
      )}
      {preview && <FilePreview value={value} />}
    </Row>
  )
}
const rowDetail = (entry: ClawRow) =>
  entry.words ? wordsText(entry.words) : entry.ours && entry.detail ? uiText(entry.detail) : entry.detail
const tones = { good: 'Working', idle: 'Offline', wait: 'Needs you', bad: 'Problem' }
const Tone = ({ tone }: { tone: NonNullable<ClawRow['tone']> }) => (
  <i className="claw-tone" data-tone={tone} role="img" aria-label={uiText(tones[tone])} />
)
// Deleting stays one step away, behind the row's More button.
function Tucked({ title, actions, begin }: { title: string; actions: ClawAction[]; begin: (a: ClawAction) => void }) {
  const [at, show] = useState<MenuPoint>()
  return (
    <>
      <Button
        plain
        icon={Ellipsis}
        label={uiText('More for') + ' ' + title}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onClick={(e) => show(at ? undefined : anchor(e, false, true))}
      />
      {at && (
        <Menu
          at={at}
          close={() => show(undefined)}
          items={actions.map((a) => ({ label: uiText(a.label), danger: a.danger, action: () => begin(a) }))}
        />
      )}
    </>
  )
}
export function ControlUiButton({ profile, failed }: { profile: string; failed: (message: string) => void }) {
  // HQ's own Bots have no other window to open.
  const hq = useHQ((s) => isHQ(s.host))
  if (hq) return null
  return (
    <button
      type="button"
      className="secondary"
      onClick={() =>
        void window.hq
          .call('clawTool', { profile, action: 'controlUi' })
          .catch((e) => failed(errorText(e)))
      }
    >
      <ExternalLink size={14} />
      {uiText('Open in OpenClaw')}
    </button>
  )
}
const defaults = (control: ClawAction) =>
  Object.fromEntries(control.fields.map((field) => [field.key, field.initial || '']))
type Props = {
  section: ClawTool
  sessionKey?: string
  profile: string
  lock: (state: boolean) => void
  // Open another section of this gateway.
  go?: (section: ClawTool) => void
  protect: FeatureProps['protect']
  // Chooses another section, beside this page's own controls.
  picker?: ReactNode
}
export function ClawPanelView({ section, profile, sessionKey, lock, protect, go, picker }: Props) {
  const mac = useHQ((s) => s.host?.platform === 'darwin')
  const bots = useHQ((s) => s.bots)
  const [panel, display] = useState<ClawPanel>()
  const [busy, wait] = useState(true)
  const [error, fail] = useState('')
  const [stopping, stop] = useState(false)
  // A confirmed change is on its way, so there is nothing left to lose. It may itself open another page.
  const [confirming, sending] = useState(false)
  const [paused, pause] = useState(false)
  const [filter, find] = useState('')
  const [control, choose] = useState<ClawAction>()
  const [values, fill] = useState<Record<string, string>>({})
  const [previews, setPreviews] = useState<Record<string, boolean>>({})
  const [review, show] = useState<ClawReview>()
  const [progress, report] = useState('')
  const [notice, notify] = useState('')
  // Counts the reads a person asked for, not the ones on a timer.
  const [reads, countRead] = useState(0)
  const mounted = useRef(0)
  const reqSeq = useRef(0)
  const inFlight = useRef(0)
  const livePage = useRef<string | undefined>(undefined)
  const pendingRelease = useRef<{ page: string; profile: string } | undefined>(undefined)
  const ref = useRef<HTMLDivElement>(null)
  const frame = useRef<string>(undefined)
  const passive = useRef(false)
  const title = panel?.title || clawTools[section]
  const editing = !!control || !!review
  const close = (page: string, targetProfile = profile) =>
    void window.hq.call('clawTool', { profile: targetProfile, page, action: 'close' }).catch(() => {})
  const reset = () => {
    choose(undefined)
    show(undefined)
    fill({})
    setPreviews({})
  }
  async function run(input: ClawInput, background = false, epoch = mounted.current) {
    if (epoch !== mounted.current || inFlight.current !== 0) return
    const reqId = ++reqSeq.current
    inFlight.current = reqId
    stop(false)
    report('')
    passive.current = background
    wait(true)
    sending(input.action === 'confirm')
    fail('')
    notify('')
    try {
      const result = await window.hq.call('clawTool', input)
      if (epoch !== mounted.current) {
        if (result.panel) close(result.panel.id, input.profile)
        return
      }
      if (result.panel) {
        const nextPanel = result.panel
        if (!background) countRead((n) => n + 1)
        display((prev) => (background ? { ...nextPanel, notice: prev?.notice } : nextPanel))
        frame.current = nextPanel.id
        livePage.current = nextPanel.live ? nextPanel.id : undefined
        if (input.action !== 'refresh') {
          find('')
          pause(false)
        }
        reset()
      } else if (result.review) show(result.review)
      else if (result.notice) {
        notify(result.notice)
        display(undefined)
        frame.current = undefined
        livePage.current = undefined
        reset()
      }
    } catch (e) {
      if (epoch !== mounted.current) return
      if (input.action === 'confirm') {
        if (control && !control.fields.some((f) => f.private || f.kind === 'secret')) show(undefined)
        else reset()
      }
      // A live view has ended. Unlock the sections and offer to reopen this one.
      if (input.action === 'back')
        display((prev) => {
          if (!prev?.live) return prev
          frame.current = undefined
          livePage.current = undefined
          return undefined
        })
      fail(errorText(e))
    } finally {
      if (inFlight.current === reqId) inFlight.current = 0
      if (epoch === mounted.current) {
        const release = pendingRelease.current
        pendingRelease.current = undefined
        if (release && release.page === livePage.current) {
          void run({ profile: release.profile, action: 'back', page: release.page }, false, epoch)
          return
        }
        wait(false)
        sending(false)
      }
    }
  }
  useEffect(
    () =>
      window.hq.listen((event) => {
        if (event.kind === 'clawProgress' && event.profile === profile && inFlight.current !== 0)
          report(event.detail)
      }),
    [profile],
  )
  const start = () => run({ action: 'page', section, profile, sessionKey })
  useEffect(() => {
    const epoch = ++mounted.current
    const currentProfile = profile
    frame.current = undefined
    livePage.current = undefined
    inFlight.current = 0
    pendingRelease.current = undefined
    display(undefined)
    reset()
    fail('')
    notify('')
    find('')
    pause(false)
    void run({ action: 'page', section, profile: currentProfile, sessionKey }, false, epoch)
    return () => {
      mounted.current++
      const openPage = frame.current
      frame.current = undefined
      livePage.current = undefined
      inFlight.current = 0
      pendingRelease.current = undefined
      if (openPage) close(openPage, currentProfile)
    }
  }, [profile, section, sessionKey])
  useLayoutEffect(() => {
    lock(editing || busy || !!panel?.live)
    protect(editing && !confirming ? 'setting edit' : undefined)
    return () => {
      protect()
      lock(false)
    }
  }, [editing, confirming, busy, lock, protect, panel?.live])
  useEffect(() => {
    if (!panel?.live) return
    const targetPage = panel.id
    const targetProfile = profile
    return window.hq.listen((event) => {
      if (event.kind !== 'releaseTools') return
      if (inFlight.current !== 0) {
        pendingRelease.current = { profile: targetProfile, page: targetPage }
        return
      }
      void run({ profile: targetProfile, action: 'back', page: targetPage })
    })
  }, [panel?.id, panel?.live, profile])
  useEffect(() => {
    if (paused || busy || editing || error || !panel?.refreshAfter) return
    function refresh() {
      if (
        panel &&
        !windowHidden() &&
        !ref.current?.querySelector('input:focus,textarea:focus,select:focus,.claw-lanes:focus-within') &&
        !window.getSelection()?.toString()
      )
        void run({ profile, page: panel.id, action: 'refresh' }, true)
    }
    let pending: number | undefined
    const unsubscribe = window.hq.listen((event) => {
      if (
        event.kind !== 'clawChange' ||
        event.page !== panel.id ||
        event.profile !== profile ||
        pending !== undefined
      )
        return
      pending = window.setTimeout(() => {
        pending = undefined
        refresh()
      }, 500)
    })
    const timer = window.setInterval(refresh, Math.max(1500, panel.refreshAfter))
    return () => {
      unsubscribe()
      window.clearInterval(timer)
      window.clearTimeout(pending)
    }
  }, [panel, profile, paused, busy, editing, error])
  useEffect(() => {
    if (passive.current && !editing) return
    if (!editing && !panel) return
    if (ref.current && !busy) {
      const scroll = ref.current.closest<HTMLElement>('.agent-scroll')
      if (scroll) scroll.scrollTop = 0
      else ref.current.scrollIntoView({ block: 'start' })
      if (editing)
        // The page’s own controls come first in the document. Start in the form or the review.
        ref.current
          .querySelector<HTMLElement>(':scope > fieldset ' + (review ? 'button:not(:disabled)' : ':is(input,textarea,select,button)'))
          ?.focus()
    }
  }, [control, review, panel?.id, busy])
  function submit(action: ClawAction, values: Record<string, string>) {
    if (panel)
      void run({ action: action.edit ? 'review' : 'visit', profile, page: panel.id, id: action.id, values })
  }
  function begin(action: ClawAction) {
    fail('')
    const values = defaults(action)
    if (action.fields.length) {
      choose(action)
      fill(values)
    } else submit(action, values)
  }
  const starting = useHQ((s) => s.startForm === 'agent')
  useEffect(() => () => { if (get().startForm === 'agent') set({ startForm: undefined }) }, [])
  useEffect(() => {
    if (!starting || section !== 'agentManager' || !panel || busy) return
    set({ startForm: undefined })
    const create = panel.groups.flatMap((group) => group.rows).flatMap((row) => row.actions ?? [])
      .find((action) => action.edit && action.label === 'Create agent')
    // Without management access the list itself says what this connection can do.
    if (create && !editing) begin(create)
  }, [starting, section, panel, busy])
  function cancel() {
    if (review && panel)
      void window.hq
        .call('clawTool', { profile, page: panel.id, action: 'cancel', token: review.token })
        .catch(() => {})
    if (review && control) show(undefined)
    else reset()
    fail('')
  }
  const { botsById, duplicateBotNames } = useMemo(() => {
    const byId = new Map<string, (typeof bots)[number]>()
    const counts = new Map<string, number>()
    const dups = new Set<string>()
    for (const b of bots) {
      byId.set(b.id, b)
      const count = (counts.get(b.name) ?? 0) + 1
      counts.set(b.name, count)
      if (count > 1) dups.add(b.name)
    }
    return { botsById: byId, duplicateBotNames: dups }
  }, [bots])
  // The gateway names a bot by its ID. Say its name, unless two bots share one or the row is titled with it.
  const called = useCallback(
    (value: string | undefined, title = '') =>
      value?.replace(/(^| · )@([a-z0-9][\w-]*)(?= · |$)/gi, (all, gap: string, id: string) => {
        const name = botsById.get(id)?.name
        return !name || name === title || duplicateBotNames.has(name) ? all : gap + name
      }),
    [botsById, duplicateBotNames],
  )
  // On Gateway status the headings and these lists are HQ's own words. Other rows can be names from the gateway.
  const heading = (label: string) => section === 'status' ? uiText(label) : called(label) ?? label
  const mine = (group: string) => section !== 'status' ? undefined
    : group === 'Warnings' ? 'detail' : ['Gateway activity', 'Connection details'].includes(group) ? 'title' : undefined
  function item(entry: ClawRow & { allowanceFill?: number }, i: number, own?: 'title' | 'detail') {
    const tucked = (entry.actions || []).filter((a) => a.tucked)
    const actions = (entry.actions || []).filter((a) => !a.tucked)
    const target = go && entry.open
    const primary =
      actions.length === 1 &&
      !tucked.length &&
      !entry.diagnostics &&
      !entry.body &&
      !entry.bars &&
      !entry.audio &&
      !entry.copy &&
      !actions[0].edit &&
      !actions[0].here
        ? actions[0]
        : undefined
    const buttons = primary ? [] : actions
    // Beside the row's own name a switch needs only its verb. Its full name stays for VoiceOver.
    const shown = (a: ClawAction) => {
      const verb = /^(Enable|Disable|Manage|Edit) (.+)$/.exec(a.label)
      return uiText(verb && verb[2] === entry.title ? verb[1] : a.label)
    }
    // One or two short choices sit at the end of a plain row. Anything longer goes under it.
    const inline =
      buttons.length > 0 &&
      buttons.length <= 2 &&
      buttons.reduce((n, a) => n + shown(a).length, 0) <= 26 &&
      !target && !entry.diagnostics && !entry.controlUi && !entry.ask && !entry.body &&
      !entry.table && !entry.chart && !entry.bars && !entry.audio
    const choices = buttons.map((a) => (
      <button
        key={a.id}
        aria-label={shown(a) === uiText(a.label) ? undefined : uiText(a.label)}
        title={a.here && a.hint ? uiText(a.hint) : a.hint}
        className={a.main ? 'primary' : 'secondary' + (a.danger ? ' danger' : '')}
        onClick={() => begin(a)}
      >
        {shown(a)}
      </button>
    ))
    const bot = entry.bot ? botsById.get(entry.bot) : undefined
    const acts = !!(entry.diagnostics || target || primary)
    const chip = entry.status && (
      <span className="claw-chip" data-tone={entry.status.tone}>{uiText(entry.status.label)}</span>
    )
    return (
      <div key={i} className={'claw-item' + (entry.ask ? ' claw-ask' : '')}>
        <Row
          className={inline ? 'claw-inline' : undefined}
          leading={bot || entry.emoji || entry.tone ? (
            <>
              {bot ? <Face bot={bot} size={28} /> : entry.emoji && <span className="claw-emoji" aria-hidden="true">{entry.emoji}</span>}
              {entry.tone && <Tone tone={entry.tone} />}
            </>
          ) : undefined}
          right={tucked.length || entry.copy || chip || inline ? (
            <>
              {chip}
              {inline && choices}
              {entry.copy && (
                <Button
                  plain
                  icon={Copy}
                  size={16}
                  label={entry.copy.text === entry.title
                    ? uiText(entry.copy.label) + ': ' + entry.title
                    : uiText(entry.copy.label)}
                  onClick={() => void copy(entry.copy!.text)}
                />
              )}
              {tucked.length > 0 && <Tucked title={entry.title} actions={tucked} begin={begin} />}
              {acts && <ChevronRight className="muted" size={16} aria-hidden="true" />}
            </>
          ) : undefined}
          detail={
            entry.until ? (
              <>
                {entry.detail && <>{called(rowDetail(entry), entry.title)}<br /></>}
                <Countdown until={entry.until} />
              </>
            ) : (
              <>
                {own === 'detail' && entry.detail ? uiText(entry.detail) : called(rowDetail(entry), entry.title)}
                {entry.meter !== undefined && <progress className="claw-allowance" data-tone={entry.meter >= 90 ? 'bad' : entry.meter >= 75 ? 'wait' : undefined} value={entry.meter} max={100} aria-hidden="true" />}
                {entry.allowanceFill !== undefined && <progress className="claw-allowance" value={entry.allowanceFill} max={100} aria-hidden="true" />}
              </>
            )
          }
          action={
            entry.diagnostics
              ? () => void copy(entry.diagnostics!)
              : target
                ? () => go(target)
                : primary
                  ? () => begin(primary)
                  : undefined
          }
        >
          {entry.ours || own === 'title' ? uiText(entry.title) : called(entry.title)}
        </Row>
        {entry.diff && entry.body ? (
          <Patch value={entry.body} />
        ) : entry.markdown && entry.body ? (
          <FilePreview value={entry.body} />
        ) : (
          entry.body && (entry.fold ? (
            <details className="claw-raw">
              <summary>{uiText('Show details')}</summary>
              <div className="claw-text" tabIndex={0}>
                {entry.body}
              </div>
            </details>
          ) : (
            <div className="claw-text" tabIndex={0}>
              {entry.body}
            </div>
          ))
        )}
        {entry.table && <ReportTable table={entry.table} />}
        {entry.chart && <ReportChart chart={entry.chart} title={entry.title} />}
        {entry.bars?.length ? <SessionBars bars={entry.bars} /> : null}
        {entry.audio && (
          <audio aria-label={uiText("Speech preview")} controls src={'data:audio/mpeg;base64,' + entry.audio} />
        )}
        {((!inline && choices.length > 0) || entry.controlUi) && (
          <div className="claw-actions">
            {entry.controlUi && <ControlUiButton profile={profile} failed={fail} />}
            {!inline && choices}
          </div>
        )}
      </div>
    )
  }
  const query = filter.trim().toLowerCase()
  const direction = useUsageDirection()
  const providerWindows = useHQ((s) => usageSource(s.host) === 'status')
  const groups = useMemo(
    () =>
      panel?.groups
        .map((group) => ({
          ...group,
          rows: group.rows
            .map((entry) =>
              entry.allowanceLeft == null
                ? entry
                : {
                    ...entry,
                    words: undefined,
                    detail: allowance(
                      entry.allowanceLeft,
                      Number.isInteger(entry.allowanceLeft) ? 0 : 1,
                      direction,
                    ).text,
                    allowanceFill: allowance(entry.allowanceLeft, 0, direction).fill,
                  },
            )
            .filter(
              (entry) =>
                !query ||
                [
                  group.title,
                  entry.title,
                  called(entry.title),
                  entry.detail,
                  called(rowDetail(entry)),
                  entry.status && uiText(entry.status.label),
                  entry.body,
                  ...(entry.actions || []).map((a) => a.label),
                ]
                  .join(' ')
                  .toLowerCase()
                  .includes(query),
            ),
        }))
        .filter((group) => group.rows.length || group.lane),
    [panel?.groups, direction, query, called],
  )
  const lanes = useMemo(() => groups?.filter((g) => g.lane) ?? [], [groups])
  // Each provider's windows, where the gateway's own plan limits would be. They say the same and more, so only one shows.
  const windowsAt = section === 'status' && !panel?.back && !query
    ? ['Plan limits', 'Gateway activity', 'Gateway host', 'Connection', 'Activity', 'Channel summary', 'Connection details'].map((title) => groups?.find((g) => g.title === title)).find(Boolean)
    : undefined
  return (
    <div className="claw-panel" ref={ref}>
      <ClawHead
        section={section}
        picker={picker}
        back={panel?.back && !editing ? {
          label: panel.back,
          title,
          disabled: busy,
          action: () => void run({ profile, page: panel.id, action: 'back' }),
        } : undefined}
        status={panel && uiText(
          panel.access !== 'Management access' ? panel.access : paused ? 'Updates paused' : panel.refreshAfter ? 'Updates on its own' : '',
        )}
      >
        {section === 'schedules' && isHQ(get().host) && !editing && !panel?.back && <HQWorkflows profile={profile} />}
        {panel && !editing && (
          <>
            {panel.refreshAfter && (
              <Button
                plain
                icon={paused ? Play : Pause}
                size={15}
                label={uiText(paused ? 'Resume updates' : 'Pause updates')}
                disabled={busy}
                onClick={() => pause(!paused)}
              />
            )}
            {!panel.live && (
              <Button
                plain
                icon={RefreshCw}
                size={15}
                label={uiText(isHQ(get().host) ? "Refresh" : "Refresh OpenClaw view")}
                disabled={busy}
                onClick={() => void run({ profile, page: panel.id, action: 'refresh' })}
              />
            )}
          </>
        )}
      </ClawHead>
      {busy && !passive.current && <div className={'claw-loading' + (panel ? '' : ' claw-first')}><Spinner /></div>}
      {busy && progress && (
        <p className="agent-note" role="status">
          {progress}
        </p>
      )}
      {busy && review?.stoppable && panel && (
        <button
          className="secondary"
          disabled={stopping}
          onClick={() => {
            stop(true)
            void window.hq.call('clawTool', { profile, action: 'stop', page: panel.id }).catch((e) => {
              fail(errorText(e))
              stop(false)
            })
          }}
        >
          {stopping ? 'Stopping after this batch…' : 'Stop after this batch'}
        </button>
      )}
      {error && (
        <div className="agent-banner danger" role="alert">
          {errorWords(error)}
        </div>
      )}
      {(notice || (panel?.notice && !editing && !panel.live)) && (
        <p className="agent-note" role="status">
          {uiText(notice || panel?.notice || '')}
        </p>
      )}
      {!panel && !busy && (
        <button className="secondary" onClick={start}>
          {uiText("Reopen")} {clawTools[section]}
        </button>
      )}
      {panel && (
        <fieldset disabled={busy}>
          {panel.dashboard && (
            <ClawDashboard
              key={panel.dashboard.key}
              panel={panel}
              profile={profile}
              hidden={editing}
              begin={begin}
              row={item}
            />
          )}
          {panel.feed && (
            <ClawToolFeed
              key={panel.feed.id}
              feed={panel.feed}
              hidden={editing}
              inspect={(action, runId) => submit(action, { runId })}
            />
          )}
          {panel.scene && <ClawDreamScene scene={panel.scene} profile={profile} hidden={editing} />}
          {panel.log && (
            <ClawLog
              key={panel.log.key}
              log={panel.log}
              profile={profile}
              paused={paused}
              hidden={editing}
              save={submit}
            />
          )}
          {panel.live ? (
            <Suspense fallback={<Spinner />}>
              <LivePanel key={panel.id} page={panel.id} view={panel.live} profile={profile} />
            </Suspense>
          ) : review ? (
            <>
              <Section title={'Review · ' + review.heading}>
                <Row detail={uiText(review.explanation)}>
                  {title} · @{profile}
                </Row>
                {review.items.map(([label, value], i) => (
                  <Row key={i} detail={<span className="claw-value">{value}</span>}>
                    {label}
                  </Row>
                ))}
                {review.sensitive && (
                  <Row>{mac ? 'Requires approval on this Mac.' : 'Requires approval on this computer.'}</Row>
                )}
              </Section>
              <div className="claw-actions">
                <button className="secondary" onClick={cancel}>
                  {control ? 'Back to edit' : uiText("Cancel")}
                </button>
                <button
                  className={review.danger ? 'secondary danger' : 'primary'}
                  onClick={() =>
                    void run({ profile, action: 'confirm', page: panel.id, token: review.token })
                  }
                >
                  {uiText(review.heading)}
                </button>
              </div>
            </>
          ) : control ? (
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault()
                const form = e.currentTarget
                const hiddenInvalid = [...form.querySelectorAll<HTMLTextAreaElement>('textarea[data-field]')]
                  .filter((el) => el.hidden && !el.validity.valid)
                  .map((el) => el.dataset.field!)
                if (hiddenInvalid.length) {
                  setPreviews((prev) => ({
                    ...prev,
                    ...Object.fromEntries(hiddenInvalid.map((k) => [k, false])),
                  }))
                  requestAnimationFrame(() => form.reportValidity())
                  return
                }
                if (!form.reportValidity()) return
                submit(control, values)
              }}
            >
              <Section title={uiText(control.label)}>
                {control.hint && <Row>{uiText(control.hint)}</Row>}
                {control.fields.filter((field) => fieldShown(field, control.fields, values)).map((field) => (
                  <Field
                    key={field.key}
                    field={field}
                    value={values[field.key]}
                    zone={values.tz}
                    preview={!!previews[field.key]}
                    onTogglePreview={() =>
                      setPreviews((prev) => ({ ...prev, [field.key]: !prev[field.key] }))
                    }
                    change={(v) =>
                      fill({
                        ...values,
                        ...Object.fromEntries((field.clears ?? []).map((key) => [key, ''])),
                        [field.key]: v,
                      })
                    }
                  />
                ))}
              </Section>
              <div className="claw-actions">
                <button type="button" className="secondary" onClick={cancel}>
                  {uiText("Cancel")}
                </button>
                <button className="primary" type="submit">
                  {control.edit ? uiText("Review changes") : uiText(control.label)}
                </button>
              </div>
            </form>
          ) : panel.dashboard || panel.log ? null : (
            <>
              {panel.access === 'Chat access' && (
                <p className="agent-note">
                  For administrative changes, sign in again from Gateways and request management access.
                </p>
              )}
              {(filter || panel.groups.reduce((n, g) => n + g.rows.length, 0) > 7) && (
                <label className="search-field">
                  <Search size={15} />
                  <input
                    type="search"
                    aria-label={uiText("Filter results")}
                    placeholder={uiText('Filter this page')}
                    value={filter}
                    onChange={(e) => find(e.target.value)}
                  />
                </label>
              )}
              {groups
                ?.filter((g) => !g.lane)
                .map((group, i) => (
                  <Fragment key={i}>
                    {windowsAt === group && <ClawProviderWindows profile={profile} reads={reads} />}
                    {!(windowsAt && group.title === 'Plan limits' && providerWindows) && <Section title={group.rows[0]?.title === group.title ? undefined : group.ours ? uiText(group.title) : heading(group.title)}>
                      {group.rows.map((entry, i) => item(entry, i, mine(group.title)))}
                    </Section>}
                  </Fragment>
                ))}
              {lanes.length > 0 && (
                <ClawBoard
                  key={lanes[0].lane?.scope}
                  groups={lanes}
                  busy={busy}
                  begin={begin}
                  move={(action, target) => submit(action, { target })}
                />
              )}
              {section === 'status' && !panel.back && !query && <ClawPing profile={profile} />}
              {!groups?.length && (panel.empty && !query ? (
                <div className="claw-empty">
                  <Inbox size={24} aria-hidden="true" />
                  <strong>{uiText(panel.empty.title)}</strong>
                  {panel.empty.detail && <p>{uiText(panel.empty.detail)}</p>}
                </div>
              ) : <p className="agent-note">{uiText("No matching records")}</p>)}
            </>
          )}
        </fieldset>
      )}
    </div>
  )
}
