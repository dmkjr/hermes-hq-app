import { useMemo, useState } from 'react'
import { uiText } from '../../shared/localization'
import type { ClawField } from '../../shared/clawTools'
import {
  cleanDays,
  compose,
  customHint,
  dayNames,
  frequencies,
  frequencyOf,
  minuteChoices,
  nextRun,
  onceInput,
  onceValue,
  scheduleKind,
  scheduleSummary,
  skipNote,
  switchTo,
  timeFields,
  type Frequency,
  type TimeFields,
} from '../../shared/clawSchedule'
import { isHQ } from '../../shared/availability'
import { scheduleWords } from '../../shared/hqSetup'
import { useHQ } from '../../store'
import { Row, Select } from '../ui'

const two = (n: number) => String(n).padStart(2, '0')
const clock = (hour: number, minute: number) =>
  new Date(2001, 0, 1, hour, minute).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
function firstRun(value: string, zone: string) {
  const at = frequencyOf(value) === 'once' ? Date.parse(value) : zone && nextRun(value, zone)
  return at
    ? new Date(at).toLocaleString(undefined, {
        weekday: 'long',
        dateStyle: undefined,
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : ''
}
/** The iPhone's schedule choices over the expression the gateway keeps. */
export function ScheduleField({
  field,
  value,
  zone,
  change,
}: {
  field: ClawField
  value: string
  zone: string
  change: (value: string) => void
}) {
  const hq = useHQ((s) => isHQ(s.host))
  const [frequency, choose] = useState<Frequency>(() => frequencyOf(value))
  const [typed, type] = useState<string>()
  const time = timeFields(value)
  const set = (next: Partial<TimeFields>) => change(compose(frequency, { ...time, ...next }))
  const timed = ['daily', 'weekdays', 'weekly', 'monthly'].includes(frequency)
  const first = useMemo(() => firstRun(value, zone), [value, zone])
  const summary = scheduleSummary(value, uiText, clock)
  const skip = skipNote(value, uiText)
  return (
    <>
      <Row
        right={
          <Select
            label={uiText('Frequency')}
            value={frequency}
            options={frequencies.map(([id, name]) => [id, uiText(name)])}
            change={(id) => {
              const next = id as Frequency
              choose(next)
              change(switchTo(next, value))
            }}
          />
        }
      >
        {uiText(field.label)}
      </Row>
      {frequency === 'weekly' && (
        <Row>
          <span className="field-label">{uiText('Days')}</span>
          <div className="agent-pills claw-days" role="group" aria-label={uiText('Days')}>
            {[1, 2, 3, 4, 5, 6, 0].map((day) => {
              const on = time.weekdays.includes(day)
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={on}
                  aria-label={uiText(dayNames[day])}
                  // A weekly job keeps at least one day.
                  disabled={on && time.weekdays.length === 1}
                  onClick={() =>
                    set({
                      weekdays: cleanDays(
                        on ? time.weekdays.filter((d) => d !== day) : [...time.weekdays, day],
                      ),
                    })
                  }
                >
                  {uiText(dayNames[day].slice(0, 3))}
                </button>
              )
            })}
          </div>
        </Row>
      )}
      {frequency === 'monthly' && (
        <Row
          right={
            <Select
              label={uiText('Day of the month')}
              value={String(time.day)}
              options={Array.from({ length: 31 }, (_, i) => String(i + 1))}
              change={(day) => set({ day: Number(day) })}
            />
          }
        >
          {uiText('Day of the month')}
        </Row>
      )}
      {frequency === 'hourly' && (
        <Row
          right={
            <Select
              label={uiText('Minutes past the hour')}
              value={String(time.minute)}
              options={minuteChoices(time.minute).map((m) => [String(m), ':' + two(m)])}
              change={(minute) => set({ minute: Number(minute) })}
            />
          }
        >
          {uiText('Minutes past the hour')}
        </Row>
      )}
      {timed && (
        <Row>
          <label>
            <span className="field-label">{uiText('Time')}</span>
            <input
              className="field"
              type="time"
              required
              value={two(time.hour) + ':' + two(time.minute)}
              onChange={(e) => {
                const [hour, minute] = e.target.value.split(':').map(Number)
                if (e.target.value) set({ hour, minute })
              }}
            />
          </label>
        </Row>
      )}
      {frequency === 'once' && (
        <Row>
          <label>
            <span className="field-label">{uiText('Date and time')}</span>
            <input
              className="field"
              type="datetime-local"
              required
              min="2000-01-01T00:00"
              max="9999-12-31T23:59"
              value={typed ?? onceInput(value)}
              onChange={(e) => {
                // Typing a year passes through dates such as year 2. Keep those as typed.
                const text = e.target.value
                type(text)
                change(/^[2-9]\d{3}-/.test(text) ? onceValue(text) : '')
              }}
              onBlur={() => type(undefined)}
            />
          </label>
        </Row>
      )}
      {frequency === 'custom' && (
        <Row detail={uiText(customHint)}>
          <label>
            <span className="field-label">{uiText('Expression')}</span>
            <input
              className="field"
              aria-label={uiText(field.label)}
              autoComplete="off"
              spellCheck={false}
              required
              maxLength={field.limit || 2048}
              placeholder={field.placeholder}
              value={value}
              onChange={(e) => change(e.target.value)}
            />
          </label>
        </Row>
      )}
      {(summary || first || skip) && (
        <Row
          detail={[
            first && uiText(field.saved ? 'Next run' : 'First run') + ' · ' + first,
            skip,
            !zone && scheduleKind(value) === 'cron' && uiText(hq ? 'Times follow the clock on this Mac.' : 'Times follow the clock on the gateway.'),
          ]
            .filter(Boolean)
            .join(' · ')}
        >
          {summary || uiText('Once')}
        </Row>
      )}
      {hq && <Row className="schedule-when" detail={uiText(scheduleWords)}>{uiText('When it can run')}</Row>}
    </>
  )
}
