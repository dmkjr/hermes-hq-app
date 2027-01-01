import { FolderInput } from 'lucide-react'
import {
  canImport, hermesAccess, hermesEmpty, hermesHistory, hermesHistoryDetail, hermesLabels, hermesNotice, hermesSelection, hermesSkipped,
  type HermesProfiles, type HermesReview, type HermesSelection,
} from '../shared/hermesImport'
import { errorText } from '../shared/identity'
import { uiText } from '../shared/localization'
import { Row, Section, Select, Spinner, Toggle } from './ui'

export type HermesDraft = {
  name: string
  list?: HermesProfiles
  ticket?: string
  review?: HermesReview
  selection?: HermesSelection
  loading?: boolean
}
export const readyToImport = (draft: HermesDraft) =>
  !!(!draft.loading && draft.review && draft.selection && canImport(draft.review, draft.selection))

export function HermesImportPanel({ draft, change, disabled, fail }: {
  draft?: HermesDraft
  change: (draft?: HermesDraft) => void
  disabled: boolean
  fail: (message: string) => void
}) {
  const { list, ticket, review, selection, loading } = draft ?? {}
  const busy = disabled || !!loading
  async function load(source?: HermesProfiles, id?: string, history = false) {
    if (busy) return
    fail('')
    let next = draft
    change({ name: '', ...draft, loading: true })
    try {
      if (!source) {
        source = (await window.hq.call('hqHost', { action: 'chooseHermes' })).hermesProfiles
        if (!source) return
        id = source.profiles[0]?.ticket
      }
      const profile = source.profiles.find(p => p.ticket === id)
      if (!profile) return
      const same = ticket === id
      next = { name: same ? draft!.name : profile.main ? 'Hermes' : profile.name, list: source, ticket: profile.ticket }
      const { hermesReview } = await window.hq.call('hqHost', { action: 'reviewHermes', ticket: profile.ticket, history })
      if (!hermesReview) throw Error('Choose the Hermes profile again and review what to copy.')
      const pick = hermesSelection(hermesReview)
      if (same && selection) for (const key of Object.keys(hermesLabels) as (keyof typeof hermesLabels)[]) pick[key] &&= selection[key]
      next = { ...next, review: hermesReview, selection: pick }
    } catch (error) {
      fail(errorText(error))
    } finally {
      change(next)
    }
  }
  if (!draft) return (
    <button type="button" disabled={disabled} className="link" onClick={() => { fail(''); change({ name: '' }) }}>
      {uiText('Import from Hermes')}
    </button>
  )
  return (
    <>
      <Section title={uiText('Import from Hermes')} action={
        <button type="button" className="link" disabled={busy} onClick={() => { fail(''); change() }}>{uiText('Start blank')}</button>
      }>
        <Row icon={FolderInput} detail={uiText('Choose .hermes or a folder inside .hermes/profiles.')}
          className="gateway-description" right={
            <button type="button" className="link" disabled={busy} data-focus onClick={() => void load()}>{uiText('Choose…')}</button>
          }>{uiText('Hermes folder')}</Row>
        {list && <Row right={<Select label={uiText('Hermes profile')} value={ticket ?? ''} disabled={busy}
          options={list.profiles.map(p => [p.ticket, p.main ? uiText('Default') : p.name])}
          change={id => void load(list, id)} />}>{uiText('Hermes profile')}</Row>}
        {list && <Row detail={uiText(hermesHistoryDetail)} className="gateway-description"
          right={<Toggle label={uiText(hermesHistory)} disabled={busy} on={!!selection?.history}
            change={on => void load(list, ticket, on)} />}>{uiText(hermesHistory)}</Row>}
      </Section>
      <p className="hint">{uiText(hermesNotice)}</p>
      {list?.skipped && <p className="hint">{uiText(hermesSkipped)}</p>}
      {loading && <p role="status"><Spinner /> {uiText('Checking the profile…')}</p>}
      {list && !loading && (
        <Section title={uiText('Review import')} action={
          <button type="button" className="link" disabled={busy} onClick={() => void load(list, ticket, selection?.history)}>{uiText('Review again')}</button>
        }>
          {review && selection && (Object.keys(hermesLabels) as (keyof typeof hermesLabels)[]).map(key => {
            const label = uiText(hermesLabels[key])
            const items = review[key]
            const count = typeof items === 'number' ? items : items.length
            const detail = !count ? uiText('None') : typeof items === 'number' ? uiText('%@ characters').replace('%@', String(count)) : items.join(' · ')
            return <Row key={key} className="gateway-description" detail={detail} right={
              <Toggle label={label} disabled={busy || !count} on={selection[key]}
                change={on => change({ ...draft, selection: { ...selection, [key]: on } })} />
            }>{label}</Row>
          })}
          {review?.history && <Row>{uiText('Chats')} · {review.chats} · {uiText('Messages')} · {review.messages}</Row>}
        </Section>
      )}
      {review && !loading && <div role="status">
        {review.warnings.map(w => <p className="hint" key={w}>{uiText(w)}</p>)}
        {!readyToImport(draft) && <p className="hint">{uiText(hermesEmpty)}</p>}
      </div>}
      <p className="hint">{uiText(hermesAccess)}</p>
    </>
  )
}
