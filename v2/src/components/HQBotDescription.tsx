import { useId, useState } from 'react'
import { botText, canDescribe, describeBot, descriptionLimit, type BotOutline } from '../shared/hqBotDescription'
import { uiText } from '../shared/localization'
import { Field } from './GatewaySignIn'
import { Dialog } from './ui'

/** A private scratchpad inside New Bot. Only Use draft may change the parent form. */
export function HQBotDescription({ disabled, replacing, apply }: {
  disabled?: boolean
  replacing: boolean
  apply: (fields: { name: string; instructions: string }) => void
}) {
  const id = useId()
  const [open, show] = useState(false)
  const [description, write] = useState('')
  const [draft, edit] = useState<BotOutline>()
  const [reviewing, review] = useState(false)
  const title = uiText('Describe your Bot')
  const fields = draft && botText(draft)
  const close = () => show(false)
  return (
    <>
      <button type="button" className="link setup-link" aria-haspopup="dialog" disabled={disabled} onClick={() => show(true)}>
        {title}
      </button>
      {open && (reviewing && draft ? (
        <Dialog key="review" header label={uiText('Review Bot draft')} className="gateways-dialog" onClose={close}
          footer={<>
            <button type="button" className="secondary" onClick={() => review(false)}>{uiText('Back')}</button>
            <button type="button" className="primary" disabled={disabled || !fields} onClick={() => {
              if (!fields || disabled) return
              apply(fields)
              review(false)
              close()
            }}>{uiText('Use draft')}</button>
          </>}>
          <div className="dialog-body">
            {replacing && <p>{uiText('Using this draft replaces the name and instructions in the form.')}</p>}
            <Field label={uiText('Name')} value={draft.name} maxLength={80} data-focus
              change={(name) => edit({ ...draft, name })} />
            <label className="field-label" htmlFor={id}>{uiText('Purpose')}</label>
            <textarea className="field" id={id} value={draft.purpose}
              onChange={(e) => edit({ ...draft, purpose: e.target.value })} />
            <label className="field-label" htmlFor={id + '-instructions'}>{uiText('Instructions')}</label>
            <textarea className="field" id={id + '-instructions'} rows={6} value={draft.instructions}
              onChange={(e) => edit({ ...draft, instructions: e.target.value })} />
            <p className="hint" role="status">{uiText(fields
              ? 'The purpose goes at the start of the instructions. You can still edit both before creating the Bot.'
              : 'Enter a name and keep the purpose and instructions together between 1 and 20,000 characters.')}</p>
          </div>
        </Dialog>
      ) : (
        <Dialog key="describe" header label={title} className="gateways-dialog" onClose={close}
          footer={<>
            <button type="button" className="secondary" onClick={close}>{uiText('Cancel')}</button>
            <button type="button" className="primary"
              disabled={disabled || !canDescribe(description)}
              onClick={() => {
                edit(draft ?? describeBot(description))
                review(true)
              }}>{uiText('Review draft')}</button>
          </>}>
          <div className="dialog-body">
            <label className="field-label" htmlFor={id}>{uiText('What should this Bot help with?')}</label>
            <textarea className="field" id={id} rows={5} value={description} data-focus
              placeholder={uiText('Turn my meeting notes into a list of decisions and next steps. Keep it short.')}
              onChange={(e) => { write(e.target.value); edit(undefined) }} />
            {description.length > descriptionLimit && <p className="error" role="alert">{uiText('Keep the description to 2,000 characters or fewer.')}</p>}
            <p className="hint">{uiText('HQ drafts on this device without sending a message or using a model.')}</p>
          </div>
        </Dialog>
      ))}
    </>
  )
}
