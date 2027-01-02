import { uiText } from '../shared/localization'
import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { waitClock, waitingText } from '../shared/chat-steps'
import { networkWait } from '../shared/providerActivity'
import type { Bot, Message, Thread } from '../shared/types'
import { useHQ } from '../store'
import { offVisibilityChange, onVisibilityChange, windowHidden } from '../windowVisibility'
import { ToolGroup } from './Message'

const LIVE_TOOL_CAP = 12

function useElapsed(since?: number) {
  const [start] = useState(Date.now)
  const from = since ?? start
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    const sync = () => {
      if (timer !== undefined) {
        clearInterval(timer)
        timer = undefined
      }
      if (windowHidden()) return
      setNow(Date.now())
      timer = setInterval(() => setNow(Date.now()), 1000)
    }
    onVisibilityChange(sync)
    sync()
    return () => {
      offVisibilityChange(sync)
      if (timer !== undefined) clearInterval(timer)
    }
  }, [])
  return Math.max(0, Math.floor((now - from) / 1000))
}

type Props = { bot: Bot; t: Thread; calls: Message[]; onOpen?: () => void }

export function TypingRow({ bot, t, calls, onOpen }: Props) {
  if ((!t.running && !t.compacting) || t.streamId || t.prompts.length) return null
  return <Waiting key={t.turn?.id} bot={bot} t={t} calls={calls} onOpen={onOpen} />
}

export function TypingContent({
  name,
  calls = [],
  label,
  title,
  since,
}: {
  name: string
  calls?: Message[]
  label?: string
  title?: string
  since?: number
}) {
  const seconds = useElapsed(since)
  const clock = waitClock(seconds)
  return (
    <>
      <span className="typing-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span className="ellipsis" title={title}>
        {label || waitingText(name, calls, seconds)}
      </span>
      {clock && (
        <span className="typing-clock" aria-hidden="true">
          · {clock}
        </span>
      )}
    </>
  )
}

function Waiting({ bot, t, calls, onOpen }: Props) {
  const layout = useHQ((s) => s.prefs.toolLayout)
  const [showAll, setShowAll] = useState(false)
  const label =
    t.activity === 'Stopping…'
      ? t.activity
      : bot.members
        ? 'Thinking…'
        : t.compacting
          ? 'Summarizing earlier messages…'
          : t.waitingReason === networkWait
            ? uiText(networkWait)
            : t.waitingReason
  // ChatAnnouncements owns live updates. Keep the current step available on demand.
  const content = (
    <TypingContent
      name={bot.name}
      calls={calls}
      label={label}
      title={t.waitingReason}
      since={t.turn?.since}
    />
  )
  if (!calls.length) return <div className="working-indicator">{content}</div>
  if (layout === 'rows' || layout === 'bubbles') {
    const hidden = showAll ? 0 : Math.max(0, calls.length - LIVE_TOOL_CAP)
    const visible = hidden ? calls.slice(-LIVE_TOOL_CAP) : calls
    return (
      <div className={'live-tool-list ' + layout}>
        {hidden > 0 && (
          <button type="button" className="reveal-steps" onClick={() => setShowAll(true)}>
            {uiText('Show')} {hidden} {hidden === 1 ? 'earlier step' : 'earlier steps'}
          </button>
        )}
        {visible.map((m) => (
          <ToolGroup key={m.id} row={m} live />
        ))}
        {onOpen ? (
          <button type="button" className="working-indicator" title={uiText('View tool calls')} onClick={onOpen}>
            {content}
            <ChevronRight size={14} />
          </button>
        ) : (
          <div className="working-indicator">{content}</div>
        )}
      </div>
    )
  }
  // A thread occupies the inspector. Keep its steps in that same conversation.
  if (!onOpen) return <ToolGroup rows={calls} indicator={content} />
  return (
    <button type="button" className="working-indicator" title={uiText('View tool calls')} onClick={onOpen}>
      {content}
      <ChevronRight size={14} aria-hidden="true" />
    </button>
  )
}
