import { uiText } from '../shared/localization'
import { memo, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ChevronDown, Wrench } from 'lucide-react'
import { errorText } from '../shared/identity'
import { toolPhrase } from '../shared/tool-phrase'
import type { Message, Thread } from '../shared/types'
import { earlier, get, loadChat, pref, useHQ } from '../store'
import { Feedback, Row, Section, Spinner, Toggle } from './ui'
import { stepExit } from '../shared/stepOutput'
import { toolRows } from './utilityIndex'
import { ToolStatus } from './Message'

import { StepCapture } from './DisplayHistory'
import { ScreenSteps } from './ScreenSteps'
import { StepResult, ToolValue } from './ToolOutput'

const Step = memo(function Step({ call, date }: { call: Message; date: Intl.DateTimeFormat }) {
  const [open, expand] = useState(false)
  const action = call.pending ? toolPhrase(call) : undefined
  const title = action && action !== 'using a tool' ? action[0].toUpperCase() + action.slice(1) : call.text
  const duration = call.durationSeconds
  const exit = call.pending ? undefined : stepExit(call)
  const status = call.pending
    ? 'Running'
    : call.outcomeUnknown
      ? uiText('Outcome unknown')
      : exit !== undefined
        ? uiText('Exit %d').replace('%d', String(exit))
        : call.stopped
          ? 'Stopped'
          : call.toolFailed
            ? 'Failed'
            : call.outcomeUnavailable
              ? 'Result unavailable'
              : ''
  const detail = [
    status,
    call.progress,
    call.time ? date.format(call.time) : '',
    duration != null ? (duration < 1 ? Math.round(duration * 1000) + ' ms' : duration.toFixed(1) + ' s') : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <details className="tool-step" onToggle={(e) => expand(e.currentTarget.open)}>
      <summary className="row">
        <ToolStatus call={call} size={16} />
        <span className="row-body">
          <span>{uiText(title)}</span>
          {detail && <small>{detail}</small>}
        </span>
        <ChevronDown size={15} />
      </summary>
      {open && (
        <div className="tool-details">
          {call.outcomeUnknown && (
            <small role="status">
              {uiText('It may have gone through. Check the app before trying again.')}
            </small>
          )}
          {call.outputWarning && <small role="status">{call.outputWarning}</small>}
          {call.name && call.name !== title && <code>{call.name}</code>}
          {call.screenCapture && <StepCapture token={call.screenCapture} />}
          <ScreenSteps call={call} />
          {call.args && <ToolValue key={call.id + '-input'} label="Input" value={call.args} />}
          {call.result || call.outputToken || call.partialOutput ? (
            <StepResult call={call} />
          ) : (
            <small>
              {call.pending
                ? uiText('Waiting for output…')
                : call.outcomeUnavailable
                  ? uiText('The gateway omitted the result. Check the original before trying again.')
                  : uiText('No output was recorded for this step.')}
            </small>
          )}
        </div>
      )}
    </details>
  )
})

export function ToolCalls({ t }: { t: Thread }) {
  const { showSteps, language, timezone } = useHQ(
    useShallow((s) => ({
      showSteps: s.prefs.showSteps,
      language: s.prefs.language,
      timezone: s.prefs.timezone,
    })),
  )
  const [busy, loading] = useState(false)
  const [error, fail] = useState('')
  const date = useMemo(
    () =>
      new Intl.DateTimeFormat(language || undefined, {
        timeZone: timezone || undefined,
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }),
    [language, timezone],
  )
  // The transcript preference only controls inline groups. Keep this view available independently.
  const selectCalls = useMemo(() => {
    let previous: Message[] = []
    return (rows: Message[]) => (previous = toolRows(rows, previous))
  }, [])
  const calls = useMemo(() => selectCalls(t.rows), [selectCalls, t.rows])
  const steps = useMemo(
    () => calls.map((call) => <Step key={call.id} call={call} date={date} />),
    [calls, date],
  )
  async function more() {
    loading(true)
    fail('')
    try {
      await earlier(get().key)
    } catch (e) {
      fail(errorText(e))
    } finally {
      loading(false)
    }
  }
  return (
    <div className="tool-calls">
      <Section>
        <Row
          right={
            <Toggle
              label={uiText('Show steps in all chats')}
              on={showSteps}
              change={(on) => pref({ showSteps: on })}
            />
          }
        >
          {uiText('Show steps in all chats')}
        </Row>
      </Section>
      <Feedback loading={!!t.loading} error={t.error} reload={() => void loadChat(get().key)} />
      {calls.length ? (
        <Section title={uiText('Steps')} action={<small>{calls.length}</small>}>
          {steps}
        </Section>
      ) : (
        !t.loading &&
        !t.error && (
          <div className="library-empty" role="status">
            <Wrench size={28} />
            <h3>{uiText('No tool calls')}</h3>
            <p>
              {t.next
                ? uiText('No steps in the loaded messages.')
                : uiText('Tool calls from this conversation will appear here.')}
            </p>
          </div>
        )
      )}
      {error && <Feedback loading={false} error={error} reload={more} />}
      {t.next && !error && (
        <button className="earlier" disabled={busy || t.loading} onClick={() => void more()}>
          {busy ? <Spinner /> : uiText('Load earlier messages')}
        </button>
      )}
    </div>
  )
}
