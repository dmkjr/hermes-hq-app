import { customRepeat } from '../../src/shared/taskActions'
import { offsetDate, taskCalendar } from '../../src/shared/taskSchedule'

// When a repeating task is due next. Days are counted on the calendar, so a week across a clock change is still a week.

/** What a repeat keeps, so that a short month or a skipped hour does not move every day after it. */
export type Anchor = { zone?: string; day?: number; clock?: string }

const calendarIn = (zone: string, now?: number) => {
  try {
    return taskCalendar('en-US', zone, now === undefined ? undefined : new Date(now))
  } catch {
    return
  }
}
/** The named zone in which this moment has the time that is written on it. */
export function zoneOf(due: string, ...zones: (string | undefined)[]) {
  if (due.length === 10) return
  return zones.find((zone) => {
    const calendar = zone && zone.length <= 100 && calendarIn(zone)
    return calendar && calendar.day(due) + 'T' + calendar.time(due) === due.slice(0, 16)
  })
}
/** A date some months later. A short month has its last day in place of a later one. */
function months(date: string, count: number, day: number) {
  const end = new Date(date)
  end.setUTCMonth(end.getUTCMonth() + count + 1, 0)
  end.setUTCDate(Math.min(day, end.getUTCDate()))
  return end.toISOString().slice(0, 10)
}
function step(date: string, rule: string, day: number) {
  const custom = customRepeat.exec(rule)
  const count = custom ? Number(custom[2]) : 1
  const unit = custom?.[3] ?? ({ weekly: 'week', monthly: 'month', yearly: 'year' } as Record<string, string>)[rule] ?? 'day'
  if (rule === 'weekdays') {
    const weekday = new Date(date).getUTCDay()
    return offsetDate(date, weekday === 5 ? 3 : weekday === 6 ? 2 : 1)
  }
  if (unit === 'month' || unit === 'year') return months(date, count * (unit === 'year' ? 12 : 1), day)
  return offsetDate(date, count * (unit === 'week' ? 7 : 1))
}

/** The first time after both the one that was just done and today. */
export function nextDue(due: string | null, rule: string, anchor: Anchor, now: number, local: string): { due: string } & Anchor {
  const zone = due ? zoneOf(due, anchor.zone, local) : local
  const today = calendarIn(zone ?? local, now)!.today
  const start = due?.slice(0, 10) ?? today
  const after = rule.startsWith('after:')
  // What counts from the day it was done has no day of the month of its own.
  const day = after ? Number(today.slice(8)) : (anchor.day ?? Number(start.slice(8)))
  let date = step(after ? today : start, rule, day)
  // A task nobody touched for years: daily ones take a few thousand steps.
  for (let i = 0; date <= today && i < 50_000; i++) date = step(date, rule, day)
  if (!due || due.length === 10) return { due: date, day }
  const clock = anchor.clock ?? due.slice(11, 16)
  const offset = /(?:Z|[+-]\d\d:\d\d)$/.exec(due)?.[0] ?? 'Z'
  const same = date + 'T' + clock + ':00' + offset
  if (!zone) return { due: same, day, clock }
  const calendar = calendarIn(zone)!
  // In the hour that comes twice, the one the person had.
  if (calendar.day(same) === date && calendar.time(same) === clock) return { due: same, zone, day, clock }
  try {
    return { due: calendar.stamp(date, clock), zone, day, clock }
  } catch {
    // An hour the clocks skip.
    const later = String((Number(clock.slice(0, 2)) + 1) % 24).padStart(2, '0') + clock.slice(2)
    return { due: calendar.stamp(date, later), zone, day, clock }
  }
}
