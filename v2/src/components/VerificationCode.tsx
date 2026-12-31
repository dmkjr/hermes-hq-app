import { useState } from 'react'
import { KeyRound, X } from 'lucide-react'
import { uiText } from '../shared/localization'
import type { Message } from '../shared/types'
import { codeRequest } from '../shared/verificationCode'
import { isHQ, isOpenClaw } from '../shared/availability'
import { send, toast, useHQ } from '../store'
import { threadMeta } from '../threadViews'
import { Button } from './ui'

// Rows keep their identity between updates, so each reply is read once.
const checked = new WeakMap<Message, boolean>()
const turnCounts = new WeakMap<Message[], number>()
const latest = (rows: Message[] = []) =>
  rows.findLast((row) => row.role === 'user' || row.role === 'assistant')
function userTurns(rows?: Message[]) {
  if (!rows?.length) return 0
  let count = turnCounts.get(rows)
  if (count === undefined) {
    count = 0
    for (const r of rows) if (r.role === 'user') count++
    turnCounts.set(rows, count)
  }
  return count
}
function asks(row?: Message) {
  if (!row) return false
  let result = checked.get(row)
  if (result === undefined) checked.set(row, (result = codeRequest([row]) !== undefined))
  return result
}

/** A field for the sign-in code the Bot's newest message asks for. The draft below it stays as it is. */
export function VerificationCode({ chatKey }: { chatKey: string }) {
  const row = useHQ((s) => {
    const last = latest(s.threads[chatKey]?.rows)
    return asks(last) ? last : undefined
  })
  // How many messages of yours came before it. A repeated request after a wrong code is a new one.
  const turn = useHQ((s) => (row ? userTurns(s.threads[chatKey]?.rows) : 0))
  const ready = useHQ((s) => {
    const t = threadMeta(s)[chatKey]
    return (
      s.status === 'online' &&
      !s.host?.readOnly &&
      !!t?.sid &&
      !t.prompts.length &&
      !t.readonly &&
      !t.archived &&
      !t.cachedAt &&
      !t.error &&
      !t.loading &&
      (!t.submitting || isHQ(s.host)) &&
      !(t.running && isOpenClaw(s.host) && !isHQ(s.host))
    )
  })
  const [code, type] = useState('')
  const [closed, close] = useState<{ id: string; text: string; turn: number }>()
  // A streamed reply gets its saved ID when it ends. Its words say it is the same request.
  if (!row || !ready || closed?.id === row.id || (closed?.turn === turn && row.text.startsWith(closed.text)))
    return null
  function submit() {
    const text = code.trim()
    if (!text || !row) return
    type('')
    close({ id: row.id, text: row.text, turn })
    void send(text, false, undefined, chatKey, false, { id: crypto.randomUUID() }).catch(toast)
  }
  return (
    <form
      className="verification-code"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <KeyRound size={16} aria-hidden />
      <input
        value={code}
        aria-label={uiText('Verification code')}
        placeholder={uiText('Verification code')}
        autoComplete="one-time-code"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={200}
        onChange={(e) => type(e.target.value)}
      />
      <button
        type="submit"
        className="link"
        aria-label={uiText('Send Verification Code')}
        disabled={!code.trim()}
      >
        {uiText('Send')}
      </button>
      <Button
        plain
        type="button"
        icon={X}
        size={14}
        label={uiText('Dismiss Verification Code')}
        onClick={() => {
          type('')
          close({ id: row.id, text: row.text, turn })
        }}
      />
    </form>
  )
}
