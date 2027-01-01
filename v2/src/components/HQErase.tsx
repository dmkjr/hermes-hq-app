import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { errorText } from '../shared/identity'
import { uiText } from '../shared/localization'
import { useHQ } from '../store'
import { Row, Section, Toggle } from './ui'

/** Shown inside setup after removal from Gateways. The system asks for the final confirmation in the main process. */
export function HQErase({ busy, wait, fail, erased }: {
  busy: boolean; wait(value: boolean): void; fail(message: string): void; erased(): void
}) {
  const [open, expand] = useState(false)
  const [folders, files] = useState(false)
  const [skills, include] = useState(false)
  const locked = useHQ(s => !!s.host?.readOnly)
  const disabled = busy || locked
  const botLabel = uiText('Move default Bot folders to the Trash')
  const skillLabel = uiText('Move HQ skills to the Trash')
  const remove = async () => {
    if (disabled) return
    wait(true)
    fail('')
    try {
      const result = await window.hq.call('hqHost', { action: 'erase', folders, skills })
      if (result.erased) erased()
    } catch (error) {
      fail(errorText(error))
    } finally {
      wait(false)
    }
  }
  return (
    <Section>
      <Row icon={Trash2} className="danger" action={disabled ? undefined : () => expand(!open)}
        detail={uiText('Permanently delete saved Bots, chats, schedules, tasks, settings, keys and paired phones from this Mac.')}>
        {uiText('Delete saved Bot data…')}
      </Row>
      {open && <>
        <Row detail={uiText('Only unshared folders in HQ/Bots belonging to saved Bots. Custom and linked folders stay where they are.')}
          right={<Toggle label={botLabel} on={folders} disabled={disabled} change={files} />}>
          {botLabel}
        </Row>
        <Row detail={uiText('Includes all files in each skill folder in HQ/Skills. Original skills from other apps stay where they are.')}
          right={<Toggle label={skillLabel} on={skills} disabled={disabled} change={include} />}>
          {skillLabel}
        </Row>
        <Row right={<button type="button" className="secondary danger" disabled={disabled} onClick={() => void remove()}>
          {uiText('Review deletion…')}
        </button>}>{uiText('Check the details before confirming.')}</Row>
      </>}
    </Section>
  )
}
