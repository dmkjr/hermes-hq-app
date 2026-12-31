import { cancelQueued, editKept, keptItem, resumeQueue, sayError } from '../outbox'
import { errorWords } from '../shared/errorWords'
import { uiText } from '../shared/localization'
import type { Message } from '../shared/types'
import { discardFailed, editFailed, send, useHQ } from '../store'

/** The one thing said about sending to a Bot that HQ runs itself: this did not go out. Its words are still here. */
export function NotSent({
  m,
  chatKey,
  missing,
  edited,
}: {
  m: Message
  chatKey: string
  missing: boolean
  edited: () => void
}) {
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  // One that never left this computer is stored apart from the chat.
  const kept = () => keptItem(m.id)
  function retry() {
    const item = kept()
    void (item ? resumeQueue(item) : send(undefined, false, m.id, chatKey)).catch(sayError)
  }
  async function edit() {
    const item = kept()
    if (item ? await editKept(item) : editFailed(m.id, chatKey)) edited()
  }
  return (
    <NotSentActions
      title={m.result}
      missing={missing}
      readOnly={readOnly}
      retry={retry}
      edit={() => void edit().catch(sayError)}
      dismiss={() => {
        const item = kept()
        if (item) void cancelQueued(item).catch(sayError)
        else discardFailed(m.id, chatKey)
      }}
    />
  )
}

/** Also under a message in a linked chat with one of these Bots. */
export function NotSentActions({
  title,
  missing,
  readOnly,
  retry,
  edit,
  dismiss,
}: {
  title?: string
  missing: boolean
  readOnly: boolean
  retry: () => void
  edit: () => void
  dismiss: () => void
}) {
  return (
    <div className="delivery">
      <span role="alert" title={title && errorWords(title)}>
        {uiText('Not sent')}
      </span>
      {missing ? (
        <span>{uiText('Edit to replace missing files.')}</span>
      ) : (
        <button disabled={readOnly} onClick={retry}>
          {uiText('Try Again')}
        </button>
      )}
      <button onClick={edit}>{uiText('Edit')}</button>
      <button onClick={dismiss}>{uiText('Dismiss')}</button>
    </div>
  )
}
