import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { isHQ } from '../shared/availability'
import { get, send, useHQ } from '../store'
import type { VoiceRecord } from '../shared/voiceRecord'
import type { Bot, Receipt } from '../shared/types'
import { copy } from './ui'

export function VoiceRecordReview({
  record,
  bot,
  chat,
  session,
  ready,
  thenOpen,
  done,
}: {
  record: VoiceRecord
  bot: Bot
  chat: string
  session?: string
  ready: boolean
  thenOpen?: string
  done: () => void
}) {
  const submitting = useRef(false)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const title = useHQ((s) => s.threads[chat]?.title)
  async function deliver() {
    const s = get()
    const thread = s.threads[chat]
    if (submitting.current || !ready) return
    if (
      !thread ||
      s.key !== chat ||
      thread.profile !== bot.id ||
      thread.sid !== session ||
      s.status !== 'online' ||
      s.gatewayOpen ||
      s.workspace ||
      s.modal !== 'voice' ||
      s.host?.readOnly ||
      thread.readonly ||
      thread.archived ||
      (!isHQ(s.host) &&
        (thread.running ||
          thread.held ||
          thread.submitting ||
          thread.queued.length > 0 ||
          thread.prompts.length > 0)) ||
      thread.branch ||
      thread.loading ||
      thread.cachedAt ||
      thread.error ||
      !s.bots.some((b) => b.id === bot.id && !b.gatewayReadOnly && !b.hidden && !b.members)
    ) {
      fail('The original conversation is unavailable. Copy the transcript to keep it.')
      return
    }
    submitting.current = true
    wait(true)
    const request: { id: string; receipt?: Receipt } = { id: crypto.randomUUID() }
    try {
      // A separate submission leaves the typed draft, attachments, links
      // and reply target alone. Only this deliberate click can send it.
      await send(record.text, false, undefined, chat, false, request)
      const { receipt } = request
      const now = get()
      if (!receipt || receipt.status === 'unknown' || (session && receipt.sid !== session)) {
        fail('Delivery is unconfirmed. Check the original conversation before trying again.')
        return
      }
      if (now.key === chat && now.threads[chat]?.sid === receipt.sid && now.modal === 'voice') done()
    } catch {
      fail('Check the original chat for the delivery status. You can still copy the transcript.')
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <div className="live-call-details">
        <h2>{record.title}</h2>
        <p>
          Send this transcript as a message to {bot.name}
          {title ? ' in “' + title + '”' : ' in this chat'}. The message asks the Bot to keep it for context
          without taking action. Model charges may apply.
        </p>
        {thenOpen && <p>After review, open the receiving chat with {thenOpen}.</p>}
        <p className="voice-record-words">{record.words}</p>
        <details>
          <summary>
            <ChevronDown size={15} />
            Review exact message
          </summary>
          <p>{record.text}</p>
        </details>
        <button className="secondary" onClick={() => void copy(record.title + '\n\n' + record.words)}>
          Copy transcript
        </button>
        {error ? (
          <p role="alert">{errorWords(error)}</p>
        ) : (
          !ready &&
          !busy && (
            <p role="status">
              Reconnect and finish pending actions in the original conversation before sending.
            </p>
          )
        )}
      </div>
      <div className="live-choice">
        <button className="secondary" disabled={busy} onClick={done}>
          {error ? uiText("Close") : uiText("Discard")}
        </button>
        <button className="primary" disabled={!ready || busy || !!error} onClick={() => void deliver()}>
          {busy ? uiText("Sending…") : 'Send transcript'}
        </button>
      </div>
    </>
  )
}
