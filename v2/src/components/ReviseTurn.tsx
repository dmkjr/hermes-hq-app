import { uiText } from '../shared/localization'
import { useState } from 'react'
import { get, reviseTurn, useHQ } from '../store'
import { errorText } from '../shared/identity'
import { short } from '../shared/messages'
import { turnBlocker, turnBoundary, type TurnAction } from '../shared/sessionTurns'
import { Dialog } from './ui'
import './sessions.css'

const labels = { edit: 'Edit and resend', regenerate: 'Regenerate reply', rewind: 'Rewind chat' }

/** What happens to a chat of one of HQ's own Bots, and what does not. */
function ownHint(action: TurnAction, count: number) {
  return [
    count > 1
      ? uiText('This message and everything after it will be removed from the chat.')
      : uiText('This message will be removed from the chat.'),
    action === 'edit'
      ? uiText('Your edited message will be sent in its place.')
      : action === 'regenerate'
        ? uiText('The same message will be sent again.')
        : uiText('Its text goes back into the message box.'),
    uiText('Files and other changes the Bot made stay as they are.'),
  ].join(' ')
}

export function ReviseTurn({
  threadKey,
  mid,
  action,
  close,
}: {
  threadKey: string
  mid: string
  action: TurnAction
  close: () => void
}) {
  const [expected] = useState(() => get().threads[threadKey])
  const thread = useHQ((s) => s.threads[threadKey])
  const own = !!useHQ((s) => s.host?.hqCan?.rewind)
  const boundary = expected && turnBoundary(expected, mid, action, own)
  // The same request again, after an answer that got lost, never sends the message twice.
  const [request, newRequest] = useState(() => crypto.randomUUID())
  const [text, edit] = useState(boundary?.target.text ?? '')
  const [busy, working] = useState(false)
  const [error, fail] = useState('')
  const blocked =
    !thread ||
    !boundary ||
    thread.sid !== expected.sid ||
    thread.revision !== expected.revision ||
    thread.generation !== expected.generation
      ? 'This conversation changed. Refresh it and review the turn again.'
      : turnBlocker(thread, own ? action : undefined)
  const submit = async () => {
    if (busy || blocked) return
    working(true)
    fail('')
    try {
      await reviseTurn(threadKey, mid, action, text, expected, undefined, request)
      close()
    } catch (e) {
      fail(errorText(e))
      working(false)
    }
  }
  return (
    <Dialog
      label={labels[action]}
      header
      className="turn-editor"
      onClose={() => {
        if (!busy) close()
      }}
      footer={
        <>
          <button className="secondary" disabled={busy} onClick={close}>
            {uiText("Cancel")}
          </button>
          <button
            className="primary"
            disabled={busy || !!blocked || (action === 'edit' && !text.trim() && !(own && boundary?.target.files?.length))}
            onClick={() => void submit()}
          >
            {busy ? uiText("Updating…") : labels[action]}
          </button>
        </>
      }
    >
      <div className="dialog-body">
        {boundary && (
          <>
            {action === 'edit' ? (
              <textarea
                className="field"
                aria-label={uiText("Edit message")}
                rows={5}
                data-focus
                value={text}
                disabled={busy}
                onChange={(e) => {
                  edit(e.target.value)
                  newRequest(crypto.randomUUID())
                }}
              />
            ) : (
              <p>{short(boundary.target.text || 'Message with attachments', 240)}</p>
            )}
            {own ? <p className="hint">{ownHint(action, boundary.count)}</p> : <p className="hint">
              {uiText("Hermes will permanently remove")}{' '}
              {boundary.count === 1
                ? 'this request'
                : 'this request and everything after it (' + boundary.count + ' messages)'}
              .
              {action === 'edit'
                ? " " + uiText("Your edited message will be sent in its place.")
                : action === 'regenerate'
                  ? " " + uiText("The same request will be sent again.")
                  : ''}{' '}
              {uiText("This won’t undo actions already taken by tools.")}
            </p>}
          </>
        )}
        {!busy && (error || blocked) && (
          <p className="error" role="alert">
            {error || blocked}
          </p>
        )}
      </div>
    </Dialog>
  )
}
