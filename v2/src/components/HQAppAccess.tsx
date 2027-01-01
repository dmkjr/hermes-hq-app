import { useState } from 'react'
import { uiText } from '../shared/localization'
import type { Bot, Ops } from '../shared/types'
import { Face } from './Face'
import { useAction } from './agent/Workspace'
import { Feedback, Row, Section, Select, Toggle, useResource } from './ui'

type Detail = NonNullable<Ops['composio'][1]['details']>
const fill = (text: string, value: string) => uiText(text).replace('%@', () => value)
export const appApprovalDetail = 'Unless you turn on auto-approval for a Bot, HQ always asks you first before it changes data, sends a message or makes a purchase. Read-only access still prevents changes.'

export function HQAppAccess({ details, bots, disabled, change, revoke, name }: {
  details: Detail
  bots: Bot[]
  disabled: boolean
  change: (profile: string, id: string, mode: 'ask' | 'read' | 'off') => void
  revoke: (profile: string) => void
  name: (a: Detail['accounts'][number]) => string
}) {
  const targets = details.app.noAuth
    ? [{ id: '@app', label: details.app.name }]
    : details.accounts.filter((a) => a.status === 'ACTIVE').map((a) => ({ id: a.id, label: name(a) }))
  const [chosen, choose] = useState('')
  const account = targets.find((a) => a.id === chosen) ?? targets[0]
  if (!account || !details.permissions) return null
  return (
    <Section title={uiText('Bot access')}>
      {targets.length > 1
        ? <Row right={<Select label={uiText('Account')} options={targets.map(({ id, label }) => [id, label])}
            value={account.id} change={choose} disabled={disabled} />}>{uiText('Account')}</Row>
        : <Row detail={uiText(details.app.noAuth ? 'Access applies only to this app.' : 'Access applies only to this account.')}>{account.label}</Row>}
      {bots.map((bot) => {
        const grant = details.permissions?.find((g) => g.agentId === bot.id)
        const mode = grant?.accounts.find((a) => a.id === account.id)?.mode
        if (!grant || !mode) return null
        if (grant.all) return (
          <Row key={bot.id} leading={<Face bot={bot} size={28} still />}
            detail={uiText('All Composio apps. Turn this off before choosing accounts.') + (grant.autoApprove ? ' ' + uiText('Changes are auto-approved.') : '')}
            right={<Toggle label={fill('Composio apps for %@', bot.name)} on disabled={disabled} change={() => revoke(bot.id)} />}>
            {bot.name}
          </Row>
        )
        return (
          <div key={bot.id}>
            <Row leading={<Face bot={bot} size={28} still />}
              detail={mode === 'read' ? uiText('Read only') : mode === 'ask'
                ? uiText(grant.autoApprove ? 'Changes are auto-approved.' : 'Ask before changes')
                : grant.autoApprove ? uiText('This Bot auto-approves requests.') : undefined}
              right={<Toggle label={fill('Composio apps for %@', bot.name)} on={mode !== 'off'} disabled={disabled}
                change={(on) => change(bot.id, account.id, on ? 'ask' : 'off')} />}>{bot.name}</Row>
            <Row right={<Toggle label={fill('Read only for %@', bot.name)} on={mode === 'read'} disabled={disabled}
              change={(on) => change(bot.id, account.id, on ? 'read' : 'ask')} />}>{uiText('Read only')}</Row>
          </div>
        )
      })}
    </Section>
  )
}

/** The current Bot gets only the requested local read tool. No project key or network account is needed. */
export function HQMacApps({ bot, locked, query }: { bot: Bot; locked: boolean; query: string }) {
  const result = useResource(() => window.hq.call('composio', { action: 'macApps', profile: bot.id }), [bot.id], true)
  const change = useAction()
  const grant = result.value?.local?.grants.find((g) => g.agentId === bot.id)
  const google = result.value?.google
  const busy = locked || result.loading || change.busy || !!result.error
  const search = query.trim().toLowerCase()
  const providers = (['gmail', 'drive'] as const).filter((kind) =>
    uiText(kind === 'gmail' ? 'Gmail in Apple Mail' : 'Google Drive for desktop').toLowerCase().includes(search))
  const kinds = (['calendar', 'reminders'] as const).filter((kind) =>
    uiText(kind === 'calendar' ? 'Calendar' : 'Reminders').toLowerCase().includes(search))
  if (!result.error && (!grant || !kinds.length) && (!google || !providers.length)) return null
  return (
    <Section title={uiText('On this Mac')}>
      {result.error && <Feedback {...result} />}
      {change.feedback}
      {google && providers.map((kind) => {
        const label = uiText(kind === 'gmail' ? 'Gmail in Apple Mail' : 'Google Drive for desktop')
        const detail = google[kind] || uiText(kind === 'gmail' ? 'Choose one Gmail inbox in Mail.' : 'Choose one folder in Google Drive.')
        return <Row key={kind} detail={detail} right={<Toggle label={label} on={!!google[kind]} disabled={busy}
          change={(on) => void change.run(async () => {
            await window.hq.call('composio', { action: 'googleAccess', kind, on, profile: bot.id, revision: google.revision })
          }).finally(result.reload)} />}>{label}</Row>
      })}
      {google && providers.length > 0 && <p className="hint">{fill('Read only for %@. Results go to the Bot’s model. No API key needed.', bot.name)}</p>}
      {grant && kinds.map((kind) => {
        const label = uiText(kind === 'calendar' ? 'Calendar' : 'Reminders')
        return <Row key={kind} right={<Toggle label={label} on={grant[kind]} disabled={busy}
          change={(on) => void change.run(async () => {
            await window.hq.call('composio', { action: 'macAccess', kind, on, profile: bot.id, revision: result.value!.local!.revision })
          }).finally(result.reload)} />}>{label}</Row>
      })}
      {grant && kinds.length > 0 && <p className="hint">{fill('Let %@ read all calendars or reminder lists on this Mac without a key. Results go to the Bot’s model.', bot.name)}</p>}
    </Section>
  )
}
