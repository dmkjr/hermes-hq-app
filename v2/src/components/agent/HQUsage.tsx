import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { HQUsage as Usage } from '../../shared/hqHost'
import { modelBadgeName } from '../../shared/header-model'
import { uiText } from '../../shared/localization'
import type { Bot } from '../../shared/types'
import { useHQ } from '../../store'
import { Button, Feedback, Row, Section, Select, useResource } from '../ui'
import { amount, compact, date, UsageChart } from './UsageChart'
import { HQSpending } from './HQSpending'
import './gatewayUsage.css'

type Count = { input: number; output: number; messages: number }
type Metric = 'tokens' | 'replies'

const tokens = (one: Count) => one.input + one.output
const say = (key: string, ...values: string[]) => values.reduce((text, value) => text.replace('%@', () => value), uiText(key))
const replies = (n: number, format = amount) => (n === 1 ? uiText('1 reply') : say('%@ replies', format(n)))
const tokenCount = (n: number, format = amount) => (n === 1 ? uiText('1 token') : say('%@ tokens', format(n)))
const activity = (day: Count) => [tokenCount(tokens(day)), replies(day.messages)].join(' · ')

function Totals({ data }: { data: Usage }) {
  const { total, daily, days } = data
  const peak = daily.reduce((best, day) => (tokens(day) > tokens(best) ? day : best))
  return (
    <dl className="usage-summary">
      <div>
        <dt>{uiText('Tokens')}</dt>
        <dd title={amount(tokens(total))}>
          {compact(tokens(total))}
          <small>{say('%@ in · %@ out', compact(total.input), compact(total.output))}</small>
        </dd>
      </div>
      <div>
        <dt>{uiText('Replies')}</dt>
        <dd title={amount(total.messages)}>
          {compact(total.messages)}
          <small>{say('%@ per day', (total.messages / days).toLocaleString(undefined, { maximumFractionDigits: 1 }))}</small>
        </dd>
      </div>
      <div>
        <dt>{uiText('Chats')}</dt>
        <dd>{compact(total.chats)}</dd>
      </div>
      <div>
        <dt>{uiText('Busiest day')}</dt>
        <dd>
          {date(peak.day)}
          <small>{tokenCount(tokens(peak), compact)}</small>
        </dd>
      </div>
    </dl>
  )
}

function Daily({ rows }: { rows: Usage['daily'] }) {
  const [metric, choose] = useState<Metric>('tokens')
  const byTokens = metric === 'tokens'
  return (
    <Section
      title={uiText('Daily activity')}
      action={
        <Select
          label={uiText('Daily metric')}
          value={metric}
          options={[['tokens', uiText('Tokens')], ['replies', uiText('Replies')]]}
          change={(next) => choose(next as Metric)}
        />
      }
    >
      <UsageChart
        name={uiText(byTokens ? 'Daily tokens' : 'Daily replies')}
        legend={byTokens ? [uiText('Input'), uiText('Output')] : undefined}
        points={rows.map((day) => ({
          key: day.day,
          label: date(day.day),
          description: date(day.day, true) + ' · ' + activity(day),
          parts: byTokens ? [day.input, day.output] : [day.messages],
        }))}
      />
    </Section>
  )
}

function Shares({ title, items }: { title: string; items: { id: string; name: string; used: Count }[] }) {
  const all = items.reduce((sum, { used }) => sum + tokens(used), 0) || 1
  const most = Math.max(...items.map(({ used }) => tokens(used))) || 1
  return (
    <Section title={title}>
      {items.map(({ id, name, used }) => (
        <div className="usage-category" key={id}>
          <div>
            <span>{name}</span>
            <span title={amount(tokens(used))}>{tokenCount(tokens(used), compact)}</span>
          </div>
          <div className="usage-track" aria-hidden="true">
            <i style={{ width: (tokens(used) * 100) / most + '%' }} />
          </div>
          <small>
            {(tokens(used) / all).toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 1 })} · {replies(used.messages)}
          </small>
        </div>
      ))}
    </Section>
  )
}

/** The saved chat report and the separate spending ledger of the Bots HQ runs. */
export function HQUsage({ profile }: { profile: string }) {
  const bots = useHQ((s) => s.bots)
  const own = bots.filter((bot: Bot) => !bot.members)
  const [days, period] = useState(30)
  const [chosen, choose] = useState('')
  // One that was deleted while this was open.
  const bot = own.some((one) => one.id === chosen) ? chosen : ''
  const report = useResource(() => window.hq.call('hqUsage', { profile, days, ...(bot ? { bot } : {}) }), [profile, days, bot])
  // The last report stays while the next one loads, unless it is about other Bots.
  const [last, keep] = useState<{ bot: string; data: Usage }>()
  useEffect(() => {
    if (report.value) keep({ bot, data: report.value })
  }, [report.value])
  const data = report.value ?? (last?.bot === bot ? last.data : undefined)
  const nameOf = (id: string) => own.find((one) => one.id === id)?.name ?? id
  return (
    <div className="gateway-report">
      <Section
        title={uiText('Tokens your Bots used')}
        action={
          <>
            {(own.length > 1 || data?.spending) && (
              <Select
                label={uiText('Bot')}
                value={bot}
                options={[['', uiText(own.length > 1 ? 'All Bots' : 'Shared spending')], ...own.map((one): [string, string] => [one.id, one.name])]}
                change={choose}
              />
            )}
            <Select
              label={uiText('Reporting period')}
              value={String(days)}
              options={[7, 30, 90].map((n) => [String(n), say('%@ days', String(n))])}
              change={(next) => period(Number(next))}
            />
          </>
        }
      >
        <Row
          detail={uiText('Counted from the replies saved on this Mac. A deleted chat no longer counts, and neither does a reply that came without a count.')}
          right={<Button plain icon={RefreshCw} label={uiText('Refresh usage')} disabled={report.loading} onClick={report.reload} />}
        >
          {say('Last %@ days', String(data?.days ?? days))}
        </Row>
        <Feedback {...report} />
      </Section>
      {data?.spending && data.spending.scope.agentId === bot && (
        <HQSpending key={bot} name={bot ? nameOf(bot) : uiText('Shared spending')} report={data.spending} reload={report.reload} />
      )}
      {data && !data.total.messages && !data.spending?.priced && !data.spending?.unknown &&
        <p className="settings-note">{uiText('No usage recorded for this period.')}</p>}
      {data && !!data.total.messages && (
        <>
          <Totals data={data} />
          <Daily key={data.days} rows={data.daily} />
          <div className="usage-split">
            <Shares
              title={uiText('Models')}
              items={data.models.map(({ model, name, ...used }) => ({
                id: model, used, name: !model ? uiText('Unknown model') : model.endsWith('/' + name) ? modelBadgeName(name) : name,
              }))}
            />
            {data.bots.length > 1 && (
              <Shares title={uiText('Bots')} items={data.bots.map(({ agentId, ...used }) => ({ id: agentId, name: nameOf(agentId), used }))} />
            )}
          </div>
        </>
      )}
    </div>
  )
}
