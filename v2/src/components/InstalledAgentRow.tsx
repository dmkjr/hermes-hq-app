import { Terminal } from 'lucide-react'
import { useState } from 'react'
import type { InstalledAgentStatus } from '../shared/hqHost'
import { uiText } from '../shared/localization'
import { useAction } from './agent/Workspace'
import { Dialog, Feedback, Row, Section, Select, useResource } from './ui'

export function InstalledAgentRow({ profile, disabled }: { profile: string; disabled: boolean }) {
  const [open, show] = useState(false)
  return <>
    <Row icon={Terminal} action={disabled ? undefined : () => show(true)}
      detail={uiText('Review a brief before sending it to a program on this computer.')}>
      {uiText('Installed agent')}
    </Row>
    {open && <Editor key={profile} profile={profile} disabled={disabled} close={() => show(false)} />}
  </>
}

function Editor({ profile, disabled, close }: { profile: string; disabled: boolean; close(): void }) {
  const state = useResource(async () => (await window.hq.call('hqHost', { action: 'installedAgent', profile })).installedAgent, [profile])
  const [argument, setArgument] = useState<InstalledAgentStatus['argument']>()
  const action = useAction()
  const current = state.value
  const locked = disabled || action.busy || !!state.error
  const change = (argument: InstalledAgentStatus['argument'] | null) => {
    if (!current || locked) return
    void action.run(async () => {
      const updated = await window.hq.call('hqHost', { action: 'setInstalledAgent', profile, revision: current.revision, argument })
      state.reloadWith(updated.installedAgent)
      setArgument(undefined)
    })
  }
  return <Dialog header label={uiText('Installed agent')} className="gateways-dialog"
    onClose={() => !action.busy && close()} footer={<button className="primary" disabled={action.busy} onClick={close}>{uiText('Done')}</button>}>
    <div className="dialog-body">
      <Feedback {...state} />
      {action.feedback}
      <p className="hint">{uiText('Choose a trusted ACP program. It runs in the Bot’s folder with your computer account and can change files, store requests and charge its own account.')}</p>
      <p className="hint">{uiText('Ask your Bot to consult the agent in chat. HQ sends only the brief you approve. Every handoff needs your approval.')}</p>
      {current && <Section>
        {current.name && <Row detail={<bdi>{current.name} {current.argument}</bdi>} right={
          <button className="secondary" disabled={locked} onClick={() => change(null)}>{uiText('Disconnect')}</button>
        }>{uiText('Installed agent')}</Row>}
        {current.available ? <>
          <Row right={<Select label={uiText('Launch argument')} disabled={locked} value={argument ?? current.argument}
            options={[[ '', uiText('None') ], ['acp', 'acp'], ['--acp', '--acp']]}
            change={value => setArgument(value as InstalledAgentStatus['argument'])} />}>{uiText('Launch argument')}</Row>
          <Row action={locked ? undefined : () => change(argument ?? current.argument)}>{uiText('Choose a trusted ACP executable')}</Row>
        </> : <Row>{uiText('Installed agents require Full access and no Bot or shared spending limit.')}</Row>}
      </Section>}
    </div>
  </Dialog>
}
