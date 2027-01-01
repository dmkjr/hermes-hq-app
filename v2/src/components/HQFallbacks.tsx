import { ArrowDown, ArrowUp, ListOrdered, X } from 'lucide-react'
import { useState } from 'react'
import { fallbackHelp, fallbackReview, maxFallbacks, type FallbackModel, type FallbackSettings } from '../shared/hqFallbacks'
import { errorText } from '../shared/identity'
import { uiText } from '../shared/localization'
import { toast } from '../store'
import { Field } from './GatewaySignIn'
import { Button, Dialog, Feedback, Row, Section, Select, Spinner, Toggle, useResource } from './ui'

const label = (model?: FallbackModel) => model
  ? model.recipient + (model.local ? '' : ' · ' + uiText('Remote')) : uiText('Unavailable')

export function HQFallbackRow({ profile, disabled, dirty }: { profile: string; disabled: boolean; dirty: boolean }) {
  const [open, show] = useState(false)
  return <>
    <Row icon={ListOrdered} action={dirty || disabled ? undefined : () => show(true)}
      detail={dirty ? uiText('Save your changes first.') : uiText('Choose which models can answer when the default is unavailable.')}>
      {uiText('Fallback models')}
    </Row>
    {open && <FallbackEditor profile={profile} disabled={disabled} close={() => show(false)} />}
  </>
}

function FallbackEditor({ profile, disabled, close }: { profile: string; disabled: boolean; close: () => void }) {
  const result = useResource(async () => (await window.hq.call('hqHost', { action: 'fallbacks', profile })).fallbacks!, [profile])
  const [draft, edit] = useState<Pick<FallbackSettings, 'order' | 'localOnly'>>()
  const [query, search] = useState('')
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const saved = result.value
  const { order, localOnly } = draft ?? saved ?? { order: [], localOnly: false }
  const available = saved?.models.filter(m => !localOnly || m.local) ?? []
  const find = (id: string) => available.find(m => m.id === id)
  const remaining = available.filter(model => !order.includes(model.id))
  const options = remaining.filter(m => (m.recipient + ' ' + m.id).toLowerCase().includes(query.trim().toLowerCase()))
  const changed = !!saved && (saved.stale || saved.localOnly !== localOnly || JSON.stringify(saved.order) !== JSON.stringify(order))
  const ready = !disabled && !busy && changed && order.every(find)
  const update = (order: string[]) => edit({ order, localOnly })
  const move = (from: number, to: number) => {
    const next = [...order]
    next.splice(to, 0, ...next.splice(from, 1))
    update(next)
  }
  async function save() {
    if (!saved || !ready) return
    wait(true)
    fail('')
    try {
      await window.hq.call('hqHost', {
        action: 'saveFallbacks', profile,
        change: { revision: saved.revision, localOnly, choices: order.map(id => ({ id, stamp: find(id)!.stamp })) },
      })
      toast(uiText('Fallback models saved.'))
      close()
    } catch (e) {
      fail(errorText(e))
      wait(false)
    }
  }
  return <Dialog header label={uiText('Fallback models')} className="gateways-dialog hq-fallbacks"
    onClose={() => !busy && close()} footer={<>
      <button className="secondary" disabled={busy} onClick={close}>{uiText('Cancel')}</button>
      <button className="primary" disabled={!ready} onClick={() => void save()}>{busy ? <Spinner /> : uiText('Save')}</button>
    </>}>
    <div className="dialog-body">
      <Feedback {...result} />
      {saved && <>
        <h3><bdi>{saved.botName}</bdi></h3>
        <p className="hint">{uiText(saved.supported ? fallbackHelp : 'Choose an API or model server as the default to use fallback models.')}</p>
        {saved.supported && <Section>
          <Row detail={<bdi>{saved.primary}</bdi>}>{uiText('Default model')}</Row>
          <Row right={<Toggle label={uiText('Local fallbacks only')} on={localOnly} disabled={disabled || busy || saved.requireLocal}
            change={on => edit({ localOnly: on, order: order.filter(id => !on || find(id)?.local) })} />}>
            {uiText('Local fallbacks only')}
          </Row>
        </Section>}
        {saved.stale && <p role="alert" className="hint">{uiText('Some choices changed or are unavailable. Review the list before saving.')}</p>}
        <Section title={uiText('Try in order')}>
          {order.length === 0 && <Row>{uiText('Off')}</Row>}
          {order.map((id, index) => <Row key={id} className="gateway-description"
            detail={<bdi>{label(find(id))}</bdi>}
            right={<>
              <Button plain icon={ArrowUp} label={uiText('Move up') + ' · ' + id} disabled={disabled || busy || index === 0} onClick={() => move(index, index - 1)} />
              <Button plain icon={ArrowDown} label={uiText('Move down') + ' · ' + id} disabled={disabled || busy || index === order.length - 1} onClick={() => move(index, index + 1)} />
              <Button plain icon={X} label={uiText('Remove') + ' · ' + id} disabled={disabled || busy} onClick={() => update(order.filter(item => item !== id))} />
            </>}>{index + 1}. <bdi>{id}</bdi></Row>)}
        </Section>
        {saved.supported && order.length < maxFallbacks && (remaining.length ? <>
          {remaining.length > 30 && <Field label={uiText('Find a model')} type="search" required={false} value={query} change={search} disabled={busy} />}
          <Section>
            <Row right={<Select label={uiText('Add model')} disabled={disabled || busy || !options.length}
              value="" change={id => { if (id) update([...order, id]); search('') }}
              options={[['', uiText(options.length ? 'Choose a model' : 'No matches')], ...options.map(m => [m.id, m.id + ' · ' + label(m)] as [string, string])]} />}>
              {uiText('Add model')}
            </Row>
          </Section>
        </> : <p className="hint">{uiText('No other models are available. Check Models & keys.')}</p>)}
        {order.length > 0 && <>
          <p className="hint">{uiText(fallbackReview)}</p>
          <button type="button" className="link" disabled={disabled || busy} onClick={() => update([])}>{uiText('Turn off and clear list')}</button>
        </>}
        {error && <Feedback loading={false} error={error} />}
        <p><button type="button" className="link" disabled={busy} onClick={() => { fail(''); edit(undefined); search(''); result.reload() }}>
          {uiText('Reload')}
        </button></p>
      </>}
    </div>
  </Dialog>
}
