import { useState } from 'react'
import { uiText } from '../shared/localization'
import { Dialog, Row } from './ui'

/** Guidance only. Only the person at the other computer can set it up or authorize a device. */
export function HQDedicated() {
  const [open, show] = useState(false)
  const title = uiText('Run Bots while you’re away')
  const close = () => show(false)
  return (
    <>
      <Row settingFocus="Run Bots while you’re away" action={() => show(true)}
        detail={uiText('Use a dedicated Mac or Linux server for chats and schedules when your laptop is off.')}>
        {title}
      </Row>
      {open && (
        <Dialog header label={title} onClose={close}
          footer={<button type="button" className="primary" data-focus onClick={close}>{uiText('Done')}</button>}>
          <div className="dialog-body">
            <p>{uiText('Use a computer you control that stays awake. On a dedicated Mac, start HQ at login and pair your devices in Settings → Phones.')}</p>
            <p>{uiText('For a Mac or Linux server without a desktop, follow docs/hq-service.md in the HQ source. Run the service under a separate account and use Tailscale on both devices.')}</p>
            <p>{uiText('To move existing Bots, pause their jobs and choose Settings → Backup & recovery → Back up Bots. Restore the encrypted backup on the empty computer.')}</p>
            <p>{uiText('Reconnect providers and pair each device again. Test a chat before resuming jobs on one computer only. The two copies won’t sync.')}</p>
          </div>
        </Dialog>
      )}
    </>
  )
}
