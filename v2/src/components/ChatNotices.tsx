import { uiText } from '../shared/localization'
import { useContext, useEffect, useState } from 'react'
import { ChevronDown, X } from 'lucide-react'
import type { Chunk } from '../shared/chat-steps'
import type { Thread } from '../shared/types'
import { openBrowser, update, useHQ } from '../store'
import { Button } from './ui'
import { Bubble, ChatBubbleContext, ToolGroup } from './Message'
import { ResultCards } from './ResultCards'
import { LockedChat } from './LockedChat'
import { PreviewRow, usePreviews } from './PreviewSuggestions'

const activityTimeFormats = new Map<string, Intl.DateTimeFormat>()
function activityTimeFormat(language: string, timeZone: string) {
  const id = `${language}|${timeZone}`
  let fmt = activityTimeFormats.get(id)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(language || undefined, {
      timeZone: timeZone || undefined,
      hour: 'numeric',
      minute: '2-digit',
    })
    activityTimeFormats.set(id, fmt)
  }
  return fmt
}

function ActivityGroupView({
  group,
  chatKey,
  inThread,
  language,
  zone,
  find,
}: {
  group: Chunk
  chatKey: string
  inThread?: boolean
  language: string
  zone: string
  find: boolean
}) {
  const [open, setOpen] = useState(false)
  const date = activityTimeFormat(language, zone)
  const items = group.activity ?? []
  const lightweight = items.length <= 3 && items.every((item) => !item.cards && !item.tools)
  return (
    <details
      className="chat-update activity-group"
      data-mid={group.id}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        <ChevronDown size={14} />
        {group.title}
      </summary>
      {(open || find || lightweight) && (
        <div>
          {group.activity?.map((g) => {
            const at = g.message?.time || g.tools?.[0]?.time || g.source?.time
            return (
              <div key={g.id} className="activity-member">
                {at ? <time dateTime={new Date(at).toISOString()}>{date.format(at)}</time> : null}
                <div>
                  {g.cards && g.source ? (
                    <ResultCards chatKey={chatKey} cards={g.cards} source={g.source} />
                  ) : g.tools ? (
                    <ToolGroup rows={g.tools} notes={g.notes} />
                  ) : (
                    g.message && (
                      <Bubble
                        m={g.message.author ? { ...g.message, update: undefined } : g.message}
                        chatKey={inThread ? chatKey : undefined}
                        join={false}
                        focus={false}
                      />
                    )
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </details>
  )
}

function StandaloneActivityGroup({ group, chatKey, inThread }: { group: Chunk; chatKey: string; inThread?: boolean }) {
  const language = useHQ((s) => s.prefs.language)
  const zone = useHQ((s) => s.prefs.timezone)
  const find = useHQ((s) => !!s.find)
  return (
    <ActivityGroupView
      group={group}
      chatKey={chatKey}
      inThread={inThread}
      language={language || ''}
      zone={zone || ''}
      find={find}
    />
  )
}

export function ActivityGroup({ group, chatKey, inThread }: { group: Chunk; chatKey: string; inThread?: boolean }) {
  const ctx = useContext(ChatBubbleContext)
  if (ctx && (!inThread || ctx.key === chatKey)) {
    return (
      <ActivityGroupView
        group={group}
        chatKey={chatKey}
        inThread={inThread}
        language={ctx.language}
        zone={ctx.tz}
        find={ctx.find}
      />
    )
  }
  return <StandaloneActivityGroup group={group} chatKey={chatKey} inThread={inThread} />
}

export function ChatNotices({ thread, chatKey }: { thread: Thread; chatKey: string }) {
  const notices = thread.attention
  const [now, tick] = useState(Date.now)
  const visible = notices?.filter((n) => !n.until || n.until > now) ?? []
  const next = Math.min(...visible.map((n) => n.until ?? Infinity))
  useEffect(() => {
    if (!Number.isFinite(next)) return
    const timer = setTimeout(() => tick(Date.now()), Math.max(0, next - Date.now() + 1))
    return () => clearTimeout(timer)
  }, [next])
  const page = thread.suggestedPage
  const pages = usePreviews(thread)
  const locked = thread.locked !== undefined
  if (!visible.length && !page && !pages.length && !locked) return null
  return (
    <div className="chat-notices">
      {locked && <LockedChat thread={thread} chatKey={chatKey} />}
      {pages
        .filter((item) => item.target !== page?.url)
        .map((item) => (
          <PreviewRow key={item.target} item={item} thread={thread} chatKey={chatKey} />
        ))}
      {page && (
        <div role="status">
          <span className="ellipsis" title={page.url}>
            {[page.label, new URL(page.url).host].filter(Boolean).join(' · ')}
          </span>
          <button
            className="pill small"
            onClick={() => {
              update(chatKey, { suggestedPage: undefined })
              void openBrowser(page.url)
            }}
          >
            {uiText('Open page')}
          </button>
          <Button
            label={uiText('Dismiss page suggestion')}
            plain
            icon={X}
            size={14}
            onClick={() => update(chatKey, { suggestedPage: undefined })}
          />
        </div>
      )}
      {visible.map((n) => (
        <div key={n.key} role={n.level === 'error' ? 'alert' : 'status'}>
          {n.detail ? (
            <details>
              <summary>{n.text}</summary>
              <p>{n.detail}</p>
            </details>
          ) : (
            <span>{n.text}</span>
          )}
          <Button
            label={uiText('Dismiss notice')}
            plain
            icon={X}
            size={14}
            onClick={() =>
              update(chatKey, (old) => ({ ...old, attention: old.attention?.filter((item) => item.key !== n.key) }))
            }
          />
        </div>
      ))}
    </div>
  )
}
