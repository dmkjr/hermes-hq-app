// Deliberately narrow. No arbitrary dates guessed from prose, commands from tool output or model-supplied paths.
const minute = 60_000
const day = 1440 * minute
const intent = /^(?:(?:please|can you|could you|will you)\s+)?(?:remind me|check (?:back|in)(?: with me)?|follow up(?: with me)?|i(?:['’]ll| will| need to| have to| must| plan to| promised to))\s+|^(?:请|請)?(?:提醒我|我要|我需要|我会|我會)/i
const promise = /^i(?:['’]ll| will) (?:remind you|check (?:back|in)(?: with you)?|follow up(?: with you)?|revisit)\s+|^我(?:会|會)(?:提醒你|跟进|跟進)/i
const unsafe = /[\r\n\x00-\x1f<>\x60{}@\\/]|https?:|\b(?:password|passcode|token|secret|credential|api[-_ ]?key|bearer|private key|if|unless|maybe|might|don['’]t|won['’]t|not|never)\b|(?:密码|密碼|密钥|金鑰|不要|不用)|\d{6}|[a-z0-9_-]{24}/i
const watch = /^(?:(?:please |can you |could you )?(?:watch|monitor|keep an eye on) (?:the file )?|(?:请|請)?(?:监控|監控|留意))([\p{L}\p{N}][\p{L}\p{N}_-]{0,60}\.(?:txt|md|csv|json|log|tsv|yaml|yml))(?: for changes|的变化|的變化)?[.!?。！？]?$/iu
const timing = /\bin (\d{1,4}|an?|one) (minutes?|mins?|hours?|hrs?|days?)\b|(\d{1,4})(分钟|分鐘|小时|小時|天)[后後]|\b(today|tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{4}-\d\d-\d\d)\b(?: (morning|afternoon|evening))?(?: (?:at )?(\d{1,2})(?::(\d\d))?\s*(am|pm)?\b)?|\b(?:at|by) (\d{1,2})(?::(\d\d))?\s*(am|pm)?\b|(明天|今天)(早上|上午|下午|晚上)?(?:(\d{1,2})[点點](?:(\d{1,2})分)?)?/gi
const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

function time(match: RegExpMatchArray, now: number) {
  const [, n, units, amount, unit, date, part, h, m, ap, hour, minutes, meridiem, cn, period, hh, mm] = match
  if (n || amount) {
    const value = Number(amount ?? n.replace(/^(an?|one)$/i, '1'))
    return now + value * (/^m|分/i.test(units ?? unit) ? minute : /^h|小/i.test(units ?? unit) ? 60 * minute : day)
  }
  const at = new Date(now)
  const named = (date ?? cn ?? '').toLowerCase()
  const weekday = weekdays.indexOf(named)
  if (weekday >= 0) at.setDate(at.getDate() + ((weekday + 7 - at.getDay()) % 7 || 7))
  else if (/^tomorrow|明天/.test(named)) at.setDate(at.getDate() + 1)
  else if (/^\d/.test(named)) {
    const [year, month, day] = named.split('-').map(Number)
    at.setFullYear(year, month - 1, day)
    if (at.getMonth() !== month - 1 || at.getDate() !== day) return
  }
  const when = (part ?? period ?? named).toLowerCase()
  let hours = Number(h ?? hour ?? hh ?? (/afternoon|下午/.test(when) ? 14 : /tonight|evening|晚上/.test(when) ? 19 : 9))
  const mins = Number(m ?? minutes ?? mm ?? 0)
  const marker = ap ?? meridiem
  if (hours > 23 || mins > 59 || (marker && (hours < 1 || hours > 12))) return
  if (marker) hours = hours % 12 + (marker.toLowerCase() === 'pm' ? 12 : 0)
  else if (hh && /下午|晚上/.test(when) && hours < 12) hours += 12
  else if ((hour || h) && !minutes && !m && hours <= 12) return // “at 5” could mean either half of the day
  at.setHours(hours, mins, 0, 0)
  if (!named && +at <= now) at.setDate(at.getDate() + 1)
  if (at.getHours() === hours) return +at
}

export type Commitment = { title: string; due: number; file?: string }
export function commitment(message: string, answer: string, now: number): Commitment | undefined {
  const user = message.trim()
  if (!user || user.length > 300 || unsafe.test(user) || /^(?:done|cancel|stop|never mind|no need|forget|don['’]t|已完成|取消|停止)/i.test(user)) return
  const file = watch.exec(user)?.[1]
  if (file && /^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(file)) return
  if (file) return { file, title: file, due: now + 7 * day }
  const direct = intent.test(user)
  const source = direct ? user : answer.trim()
  if (!direct && (!promise.test(source) || source.length > 300 || unsafe.test(source))) return
  const body = source.replace(direct ? intent : promise, '')
  const times = Array.from(body.matchAll(timing))
  if (times.length !== 1 || /\b(?:every|daily|weekly|next|last|ago|utc|gmt|[epcm][ds]t)\b/i.test(body)) return
  const due = time(times[0], now)
  if (!due || due <= now || due - now > 30 * day) return
  const title = body.replace(times[0][0], ' ').replace(/\s+/g, ' ').trim()
    .replace(/^[,， ]*(?:(?:about|on|to) )?/i, '').replace(/(?:\s+by)?[ .,，?!。！？]*$/i, '')
  if (title.length > 100 || !/^[\p{L}\p{N}][\p{L}\p{N} ,.，'’()-]+$/u.test(title)) return
  return { title, due }
}

/** A plain “done” only makes sense when there is just one open commitment here. */
export function resolved(message: string, titles: string[]) {
  const text = message.trim().toLowerCase().replace(/[.!。！]+$/, '')
  if (/^(?:cancel (?:all )?(?:reminders|check-ins)|stop (?:all )?(?:reminders|watching)|取消所有提醒)$/.test(text)) return titles
  if (/^(?:done|all done|i did it|it['’]s done|never mind|nevermind|cancel (?:that|the reminder)|don['’]t remind me|已完成|取消提醒)$/.test(text))
    return titles.length === 1 ? titles : []
  if (!/^(?:i (?:already |have )?(?:finished|sent|called|filed|completed|paid|submitted|reviewed)|cancel|stop watching|forget|done with|已完成|取消|停止监控|停止監控)/.test(text)) return []
  const words = new Set(text.match(/[\p{L}\p{N}]+/gu))
  return titles.filter((title) => {
    const topic = title.toLowerCase().replace(/^(?:send|call|file|complete|pay|submit|review) /, '').replace(/\b(?:a|an|the|my|to|for)\b/g, ' ')
    const parts = topic.match(/[\p{L}\p{N}]+/gu)
    return text.includes(title.toLowerCase()) || (parts && parts.every((word) => words.has(word)))
  })
}
