import { useId, useState } from 'react'
import type { HQBudget, HQPrice, HQSpending as Report, HQSpendingChange } from '../../shared/hqSpending'
import { errorText } from '../../shared/identity'
import { uiText } from '../../shared/localization'
import { useHQ } from '../../store'
import { Field } from '../GatewaySignIn'
import { Dialog, Feedback, Row, Section, Select, Spinner } from '../ui'
import { amount, compact } from './UsageChart'

const usd = (value: number) => value.toLocaleString(undefined, {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6,
})
const fill = (key: string, ...values: string[]) => uiText(key).replace(/%@/g, () => values.shift() ?? '')
const line = (n: number, limit: number | null) => limit === null ? usd(n) : fill('%@ of %@', usd(n), usd(limit))
const limited = (scope: HQBudget) => scope.daily !== null || scope.monthly !== null
const text = (n?: number | null) => n == null ? '' : String(n)
const titles = { limits: 'Spending limits', price: 'Model prices', review: 'Review missing usage' }
type Edit = keyof typeof titles

function Limits({ scope, title, review }: { scope: HQBudget; title: string; review?: () => void }) {
  const reached = (scope.daily !== null && scope.today >= scope.daily) || (scope.monthly !== null && scope.month >= scope.monthly)
  return <>
    <Row detail={[fill('Today · %@', line(scope.today, scope.daily)), fill('This month · %@', line(scope.month, scope.monthly))].join('  ·  ')}
      right={reached && <span role="status">{uiText('Limit reached')}</span>}>
      {title}
    </Row>
    {scope.review && <Row detail={uiText('Requests are paused until you review missing usage or the limit resets.')}
      action={review}>{uiText('Review missing usage')}</Row>}
  </>
}

/** Global prices are edited here on the computer. Scope comes from the filter on the existing Usage page. */
export function HQSpending({ report, name, reload }: { report: Report; name: string; reload: () => void }) {
  const [editing, edit] = useState<{ kind: Edit; scope: HQBudget; revision: number }>()
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  const { scope, shared, estimated, reported, priced, unknown } = report
  const open = (kind: Edit, target = scope) => () => edit({ kind, scope: target, revision: report.revision })
  const detail = [
    priced && fill('%@ reported · %@ estimated', usd(reported), usd(estimated)),
    unknown && fill('Requests without a price or count · %@', amount(unknown)),
    fill('%@ tokens including deleted chats and summaries', compact(report.input + report.output)),
  ].filter(Boolean).join('  ·  ')
  return (
    <Section title={uiText('Spending in USD')} action={!readOnly && <>
      <button className="secondary" onClick={open('price')}>{uiText('Model prices')}</button>
      <button className="secondary" onClick={open('limits')}>{uiText('Spending limits')}</button>
    </>}>
      <Row detail={detail} right={priced > 0 && <strong>{usd(reported + estimated)}</strong>}>
        {priced ? uiText('Known spending for this period') : uiText('No priced usage for this period')}
      </Row>
      {(limited(scope) || priced > 0) && <Limits scope={scope} title={name} review={readOnly ? undefined : open('review')} />}
      {shared && <Limits scope={shared} title={uiText('Shared spending')} review={readOnly ? undefined : open('review', shared)} />}
      {editing && <Editor {...editing} name={editing.scope.agentId ? name : uiText('Shared spending')} report={report} readOnly={readOnly}
        close={() => edit(undefined)} reload={reload} />}
    </Section>
  )
}

function Editor({ kind, scope, revision, name, report, readOnly, close, reload }: {
  kind: Edit; scope: HQBudget; revision: number; name: string; report: Report; readOnly: boolean; close(): void; reload(): void
}) {
  const form = useId()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [daily, day] = useState(text(scope.daily))
  const [monthly, month] = useState(text(scope.monthly))
  const models = report.models.filter((one) => !!one.model)
  const [model, choose] = useState(models.find((one) => !one.price)?.model ?? models[0]?.model ?? '')
  const [custom, type] = useState('')
  const picked = models.find((one) => one.model === model)
  const [input, setInput] = useState(text(picked?.price?.input))
  const [output, setOutput] = useState(text(picked?.price?.output))
  const [cached, setCached] = useState(text(picked?.price?.cached))
  const select = (value: string) => {
    const price = models.find((one) => one.model === value)?.price
    choose(value)
    setInput(text(price?.input))
    setOutput(text(price?.output))
    setCached(text(price?.cached))
  }
  const apply = async (change: HQSpendingChange) => {
    if (readOnly || busy) return
    wait(true)
    fail('')
    try {
      await window.hq.call('hqHost', { action: 'saveSpending', revision, change })
      close()
      reload()
    } catch (e) {
      fail(errorText(e))
      wait(false)
    }
  }
  const submit = () => {
    if (kind === 'price') {
      const price: HQPrice = { input: Number(input), output: Number(output), ...(cached ? { cached: Number(cached) } : {}) }
      return apply({ kind, model: model || custom.trim(), price })
    }
    const { agentId } = scope
    if (kind === 'review') return apply({ kind, agentId, through: scope.review! })
    return apply({ kind, agentId, daily: daily ? Number(daily) : null, monthly: monthly ? Number(monthly) : null })
  }
  const numeric = { type: 'number', min: 0, max: 1_000_000, step: 'any', disabled: busy }
  return (
    <Dialog header label={uiText(titles[kind])} onClose={() => !busy && close()} footer={<>
      {kind === 'price' && picked?.price && <button className="secondary" disabled={busy || readOnly}
        onClick={() => void apply({ kind, model, price: null })}>{uiText('Remove price')}</button>}
      <button className="secondary" disabled={busy} onClick={close}>{uiText('Cancel')}</button>
      <button className="primary" type="submit" form={form} disabled={busy || readOnly}>
        {busy ? <Spinner /> : uiText(kind === 'review' ? 'Continue without counts' : 'Save')}
      </button>
    </>}>
      <div className="dialog-body">
        <form id={form} onSubmit={(e) => { e.preventDefault(); void submit() }}>
          {kind !== 'price' && <h3>{name}</h3>}
          {kind === 'review' && <p className="agent-note" role="alert">
            {uiText('Check your provider’s bill first. Missing charges will stay out of the total and you could exceed your limits.')}
          </p>}
          {kind === 'limits' && <>
            <Field {...numeric} data-focus label={uiText('Daily limit (USD)')} min={0.01} value={daily} change={day} required={false} />
            <Field {...numeric} label={uiText('Monthly limit (USD)')} min={0.01} value={monthly} change={month} required={false} />
            <p className="agent-note">{uiText('Leave a limit blank to turn it off. Limits reset at local midnight or on the first of the month.')}</p>
            <p className="agent-note">{uiText('Set prices for each model first. Limits pause new requests, including schedules. A request or app reply already in progress can exceed a limit.')}</p>
          </>}
          {kind === 'price' && <>
            <Row right={<Select label={uiText('Model')} value={model} change={select} disabled={busy}
              options={[...models.map((one) => one.model), ['', uiText('Another model')]]} />}>{uiText('Model')}</Row>
            {!model && <Field label={uiText('Provider ID/model ID')} value={custom} change={type} maxLength={400} disabled={busy} />}
            {picked && !!picked.priced && <p className="agent-note">{fill('%@ reported · %@ estimated', usd(picked.reported), usd(picked.estimated))}</p>}
            <p className="agent-note">{uiText('USD per million tokens for every Bot. Enter 0 for a free model. Cached input uses the input price unless you set it below.')}</p>
            <Field {...numeric} data-focus label={uiText('Input price')} value={input} change={setInput} />
            <Field {...numeric} label={uiText('Output price')} value={output} change={setOutput} />
            <Field {...numeric} label={uiText('Cached input price')} value={cached} change={setCached} required={false} />
            <p className="agent-note">{uiText('HQ uses reported charges first. Prices fill gaps in past usage and estimate new requests. Earlier estimates stay the same.')}</p>
          </>}
        </form>
        <Feedback loading={false} error={error} />
      </div>
    </Dialog>
  )
}
