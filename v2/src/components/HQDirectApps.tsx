import { useEffect, useState } from 'react'
import { directApps, type DirectAccount, type DirectChange } from '../shared/hqDirect'
import { uiText } from '../shared/localization'
import type { Bot } from '../shared/types'
import { useAction } from './agent/Workspace'
import { Feedback, Row, Section, Toggle, useResource } from './ui'

export const directMatches = (query: string) => Object.values(directApps).some(name => name.toLowerCase().includes(query.toLowerCase().trim()))

export function HQDirectApps({ bot, locked, query, refresh }: { bot: Bot; locked: boolean; query: string; refresh: number }) {
  const state = useResource(async () => (await window.hq.call('hqHost', { action: 'directStatus', agentId: bot.id })).direct, [bot.id, refresh], true)
  const action = useAction()
  const [removing, remove] = useState('')
  const status = state.value?.agentId === bot.id ? state.value : undefined
  const pending = !!status?.accounts.some((entry) => entry.pending)
  const { reload } = state
  useEffect(() => {
    const focus = () => reload()
    window.addEventListener('focus', focus)
    const timer = pending ? window.setInterval(reload, 1600) : undefined
    return () => { window.removeEventListener('focus', focus); window.clearInterval(timer) }
  }, [pending, reload])
  const accounts = status?.accounts.filter((a) => directApps[a.slug].toLowerCase().includes(query.toLowerCase().trim()))
  if (!state.error && !accounts?.length) return null
  const disabled = locked || action.busy || !!state.error
  function change(account: DirectAccount, mode: DirectChange['mode']) {
    if (disabled) return
    remove('')
    void action.run(async () => {
      const { direct } = await window.hq.call('hqHost', { action: 'directChange', agentId: bot.id, mode,
        slug: account.slug, revision: account.revision })
      state.reloadWith(direct)
    }).finally(reload)
  }
  return (
    <Section title={uiText('Sign in directly')}>
      {state.error && <Feedback {...state} />}
      {action.feedback}
      {accounts?.map((account) => {
        const name = directApps[account.slug]
        const key = bot.id + ':' + account.slug + ':' + account.revision
        const linked = account.mode !== 'off'
        const disconnect = removing === key
        const detail = account.failed ? uiText('Sign-in did not finish. Try connecting again.')
          : account.pending ? uiText('Finish signing in on this computer.')
            : !linked ? uiText('No project key needed. Starts with read-only access.')
              : disconnect ? uiText('Remove access for this Bot?')
                : account.mode === 'read' ? uiText('Read only')
                  : status?.autoApprove ? uiText('Changes are auto-approved.') : uiText('Ask before changes')
        return (
          <div key={key}>
            <Row detail={detail} right={
              <button type="button" className="secondary" disabled={disabled}
                data-app={!linked && !account.pending ? 'direct-' + account.slug : undefined}
                aria-label={uiText(account.pending || disconnect ? 'Cancel' : linked ? 'Disconnect %@' : 'Sign in to %@').replace('%@', name)}
                onClick={() => account.pending ? change(account, 'cancel') : linked ? remove(disconnect ? '' : key) : change(account, 'connect')}>
                {uiText(account.pending || disconnect ? 'Cancel' : linked ? 'Disconnect' : 'Sign in')}
              </button>}>{name}</Row>
            {linked && (disconnect ?
              <Row right={<button type="button" className="secondary" disabled={disabled} onClick={() => change(account, 'off')}>
                {uiText('Remove access')}</button>}>{bot.name}</Row> :
              <Row detail={status?.autoApprove ? uiText('This Bot auto-approves requests.') : undefined}
                right={<Toggle label={uiText('Allow changes in %@').replace('%@', name)} disabled={disabled} on={account.mode === 'write'}
                  change={(on) => change(account, on ? 'write' : 'read')} />}>{uiText('Allow changes in %@').replace('%@', name)}</Row>)}
          </div>
        )
      })}
      {accounts?.length ? <p className="hint">{uiText('Only %@ can use these connections. Results go to its model.').replace('%@', () => bot.name)}</p> : null}
    </Section>
  )
}
