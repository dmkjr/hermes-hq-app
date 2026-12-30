import { useEffect, useState } from 'react'
import { ChevronRight, Clock3, Hourglass, Play } from 'lucide-react'
import { canOpenWork } from '../shared/availability'
import { cardLine, cardRunning, indexCards, type ChatCard } from '../shared/kanbanCards'
import { get, navigate, set, useHQ } from '../store'
import { offVisibilityChange, onVisibilityChange, windowHidden } from '../windowVisibility'
import { useVisibleInterval } from '../useVisibleInterval'
import { watchActivity } from './activityReads'
import { useChatVisibility } from './useChatVisibility'
import './helpers.css'

export const KANBAN_STARTUP_DELAY_MS = 2500

// The Kanban store is shared across profiles. One reader feeds the open chat and Sessions,
// independently of message generation (a card must never enable Stop or queue a message).
export function useKanbanCards() {
  const enabled = useHQ((s) => s.status === 'online' && canOpenWork(s.host, 'board'))
  const covered = useHQ((s) => !!s.workspace && s.workspace.page !== 'sessions')
  const profile = useHQ((s) => s.bots.find((b) => !b.members && !b.hidden)?.id)
  useEffect(() => {
    if (!enabled || !profile) {
      if (get().chatCards.cards.length) set({ chatCards: indexCards([]) })
      return
    }
    if (covered) return
    let watching = ''
    function watch(boards: string[]) {
      const key = boards.join(',')
      if (key === watching) return
      watching = key
      void window.hq.call('watchBoard', { cards: boards }).catch(() => {})
    }
    const reader = watchActivity(
      () => !windowHidden() && get().status === 'online',
      () => window.hq.call('agentChatCards', { profile }),
      (rows) => {
        const next = indexCards(rows)
        if (JSON.stringify(get().chatCards.cards) !== JSON.stringify(next.cards)) set({ chatCards: next })
        watch([...new Set(next.cards.map((card) => card.board))].sort())
        return next.running.size > 0 ? 20_000 : next.cards.length > 0 ? 45_000 : 60_000
      },
      () => true,
      KANBAN_STARTUP_DELAY_MS,
    )
    const stop = window.hq.listen((event) => {
      if (event.kind === 'awake' || event.kind === 'boardChanged') reader.refresh()
    })
    function visibility() {
      if (windowHidden()) watch([])
      else reader.refresh()
    }
    onVisibilityChange(visibility)
    return () => {
      offVisibilityChange(visibility)
      stop()
      reader.stop()
      watch([])
    }
  }, [enabled, covered, profile])
}

export function CardList({ cards, profile, threadKey }: {
  cards: ChatCard[]
  profile: string
  threadKey: string
}) {
  const bots = useHQ((s) => s.bots)
  const recording = useHQ((s) => !!s.recording)
  const [now, tick] = useState(Date.now)
  const { visible } = useChatVisibility(threadKey)
  const running = cards.some(cardRunning)
  useVisibleInterval(() => tick(Date.now()), visible && running ? 1000 : null, {
    runOnVisible: true,
    runImmediately: true,
  })
  return (
    <div className="helpers">
      {cards.map((card) => {
        const who = card.assignee || ''
        const name = bots.find((b) => b.id.toLowerCase() === who.toLowerCase())?.name || who
        const active = cardRunning(card)
        const Mark = active ? Play : card.waitingOn ? Hourglass : Clock3
        return (
          <button className="helper-row" key={card.board + '/' + card.id} disabled={recording}
            onClick={() => {
              set({ quickBoardTarget: { profile, board: card.board, card: card.id } })
              navigate('board', profile)
            }}>
            <span className={'helper-mark' + (active ? ' running' : '')}><Mark size={16} /></span>
            <span>
              <strong>{card.title || card.id}</strong>
              <small>{cardLine(card, name, now)}</small>
            </span>
            <ChevronRight size={14} />
          </button>
        )
      })}
    </div>
  )
}
