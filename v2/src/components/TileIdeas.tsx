import { uiText } from '../shared/localization'
import {
  ChartColumn,
  Calendar,
  Mail,
  CloudSun,
  ListChecks,
  CalendarCheck,
  Target,
  CircleDollarSign,
  TrendingUp,
  MessageSquare,
  GitPullRequest,
  Server,
  Plane,
  Users,
  Activity,
  Newspaper,
  Hourglass,
  Quote,
  ChevronDown,
} from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { isHQ } from '../shared/availability'
import { get } from '../store'
import { ideaTones } from '../icons/catalog'
import type { Bot } from '../shared/types'

// Keep the wording, keywords and tie order aligned with TileIdeaMatcher on iOS.
const catalog = [
  {
    words: 'Revenue this week, with a chart by day',
    Icon: ChartColumn,
    tone: ideaTones['chart.bar.fill'],
    keywords: ['revenue', 'sales', 'stripe', 'finance', 'billing', 'business', 'money', 'metrics'],
  },
  {
    words: 'Today’s calendar and the next meeting',
    Icon: Calendar,
    tone: ideaTones.calendar,
    keywords: ['calendar', 'schedule', 'meeting', 'assistant', 'agenda', 'google', 'outlook'],
  },
  {
    words: 'Unread emails I can select to trash or file',
    format: 'email' as const,
    Icon: Mail,
    tone: ideaTones['envelope.badge'],
    keywords: ['mail', 'email', 'gmail', 'inbox', 'outlook', 'assistant'],
  },
  {
    words: 'Weather here for the next 12 hours',
    Icon: CloudSun,
    tone: ideaTones['cloud.sun.fill'],
    keywords: ['weather', 'home', 'daily', 'assistant', 'morning'],
  },
  {
    words: 'My open tasks, due soonest first',
    Icon: ListChecks,
    tone: ideaTones.checklist,
    keywords: ['task', 'todo', 'kanban', 'project', 'linear', 'jira', 'assistant'],
  },
  {
    words: 'Jobs that ran today, and any that failed',
    Icon: CalendarCheck,
    tone: ideaTones['clock.badge.checkmark'],
    keywords: ['ops', 'devops', 'job', 'cron', 'monitor', 'infra', 'hermes'],
  },
  {
    words: 'Deals closing this month and their total',
    Icon: Target,
    tone: ideaTones.target,
    keywords: ['sales', 'crm', 'hubspot', 'deal', 'revenue', 'finance'],
  },
  {
    words: 'Spending this month against last month',
    Icon: CircleDollarSign,
    tone: ideaTones['dollarsign.circle'],
    keywords: ['finance', 'budget', 'spend', 'expense', 'money', 'bank'],
  },
  {
    words: 'My stocks and crypto, today’s change',
    Icon: TrendingUp,
    tone: ideaTones['chart.line.uptrend.xyaxis'],
    keywords: ['finance', 'stock', 'crypto', 'market', 'portfolio', 'trading'],
  },
  {
    words: 'Messages that mention me in Slack',
    Icon: MessageSquare,
    tone: ideaTones['bubble.left.and.exclamationmark.bubble.right'],
    keywords: ['slack', 'discord', 'chat', 'comms', 'team'],
  },
  {
    words: 'GitHub pull requests waiting on me',
    Icon: GitPullRequest,
    tone: ideaTones['arrow.triangle.pull'],
    keywords: ['github', 'git', 'code', 'dev', 'engineer', 'pr', 'repo', 'coding'],
  },
  {
    words: 'Website and server status',
    Icon: Server,
    tone: ideaTones['server.rack'],
    keywords: ['ops', 'devops', 'server', 'infra', 'uptime', 'site', 'cloud', 'monitor'],
  },
  {
    words: 'My next trip: flights, hotel and times',
    Icon: Plane,
    tone: ideaTones.airplane,
    keywords: ['travel', 'flight', 'trip', 'calendar', 'mail', 'assistant'],
  },
  {
    words: 'Birthdays and follow-ups due this week',
    Icon: Users,
    tone: ideaTones['person.2'],
    keywords: ['crm', 'contact', 'people', 'calendar', 'assistant', 'social'],
  },
  {
    words: 'Steps, sleep and workouts this week',
    Icon: Activity,
    tone: ideaTones['figure.run'],
    keywords: ['health', 'fitness', 'workout', 'sleep', 'meal', 'nutrition', 'whoop', 'oura'],
  },
  {
    words: 'Top headlines in my industry today',
    Icon: Newspaper,
    tone: ideaTones.newspaper,
    keywords: ['news', 'research', 'brief', 'digest', 'media', 'web'],
  },
  {
    words: 'A countdown to a date that matters',
    Icon: Hourglass,
    tone: ideaTones.hourglass,
    keywords: ['launch', 'event', 'calendar', 'goal', 'milestone'],
  },
  {
    words: 'Quote or word of the day',
    Icon: Quote,
    tone: ideaTones['quote.bubble'],
    keywords: ['daily', 'quote', 'journal', 'morning'],
  },
]

export function TileIdeas({ bot, choose }: { bot: Bot; choose: (text: string, format?: 'email') => void }) {
  const [expanded, expand] = useState(false)
  const next = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (expanded) next.current?.focus()
  }, [expanded])
  const signals = [bot.name, bot.id, bot.description].join(' ').toLowerCase()
  // A list of emails to sort needs a format that only Hermes' Bots are taught.
  const ideas = catalog
    .filter((idea) => !idea.format || !isHQ(get().host))
    .map(({ keywords, ...idea }) => ({
      ...idea,
      fit: keywords.some((word) => signals.includes(word)),
    }))
    .sort((a, b) => Number(b.fit) - Number(a.fit))

  return (
    <>
      <span className="field-label">{uiText("Ideas")}</span>
      <div className="tile-ideas" aria-label={uiText("Tile ideas")} role="group">
        {(expanded ? ideas : ideas.slice(0, 6)).map(({ words, Icon, tone, fit, format }, index) => (
          <button ref={index === 6 ? next : undefined} key={words} onClick={() => choose(words, format)}>
            <Icon size={16} data-hq-tone={tone} />
            {words}
            {fit && <span title={uiText("Matches this Bot’s role")}>{uiText("Fit")}</span>}
          </button>
        ))}
        {!expanded && (
          <button className="tile-more-ideas" onClick={() => expand(true)}>
            <ChevronDown size={16} />
            More Ideas
          </button>
        )}
      </div>
    </>
  )
}
