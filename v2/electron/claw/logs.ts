import { onThisComputer } from '../../src/shared/computer'
import { createHash } from 'node:crypto'
import { record } from '../../src/shared/identity'
import type { ClawLogEntry } from '../../src/shared/clawTools'
import type { ClawWord } from '../../src/shared/clawWords'
import { logBuffer, logLevel, logLevels, matchingLog, textLevel } from '../../src/shared/clawLog'
import { pretty, safe, scrub, strings, text, textField, type Values } from './fields'
import type { Page } from './page'
import { save } from './transfers'

const plain = (line: string) => line.replace(/\x1b\[[\x20-\x3f]*[\x40-\x7e]/g, '')
export function parseLog(line: string, id: number): ClawLogEntry {
  const clean = plain(line)
  try {
    const parsed: unknown = JSON.parse(clean)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const scrubbed = scrub(parsed)
      const data = record(scrubbed)
      const meta = record(data._meta)
      const said = ['0', '1', '2', '3']
        .map((k) => (data[k] && typeof data[k] === 'object' ? JSON.stringify(data[k]) : plain(text(data[k]))))
        .filter(Boolean)
        .join(' ')
      const raw = safe(JSON.stringify(scrubbed), 16000)
      return {
        id,
        at: safe(text(data.time) || text(meta.date) || text(data.ts), 64),
        level: logLevel(text(meta.logLevelName) || text(data.level)),
        source: safe(text(meta.name) || text(data.subsystem) || text(data.module), 200),
        text: safe(said || text(data.msg) || text(data.message), 4096) || raw.slice(0, 4096),
        raw,
      }
    }
  } catch {
    /* A plain line. */
  }
  const words = safe(clean, 4096)
  return { id, at: '', level: textLevel(clean), source: '', text: words }
}
const chosenLevels = (v: Values) => v.levels.split(',').map((level) => level.trim())
export function gatewayLog() {
  let file = '',
    epoch = '',
    warning: ClawWord | undefined,
    cursor: number | undefined,
    next = 0,
    entries: ClawLogEntry[] = [],
    sentStamp = ''
  return async (p: Page) => {
    const epochChanged = p.wire.epoch !== epoch
    if (epochChanged) {
      epoch = p.wire.epoch
      file = ''
      warning = undefined
      cursor = undefined
      entries = []
      sentStamp = ''
    }
    const result = await p.call('logs.tail', {
      limit: 500,
      maxBytes: 250000,
      ...(cursor !== undefined ? { cursor } : {}),
    })
    const name = text(result.file)
    const fresh = result.reset === true || file !== name || cursor === undefined
    const skipped = Number(result.skippedBytes) || 0
    if (fresh) {
      entries = []
      warning = undefined
    }
    if (skipped > 0) warning = ['Log stream truncated (%@ bytes skipped).', String(skipped)]
    else if (result.truncated === true) warning = ['Log response truncated; showing newest lines.']
    file = name
    cursor = typeof result.cursor === 'number' ? result.cursor : undefined
    const added = strings(result.lines)
    if (added.length) {
      entries = entries.concat(added.map((line) => parseLog(line, next++))).slice(-logBuffer)
    }
    // The iPhone's live tail.
    p.refreshAfter = 2000
    const warningText = warning ? (Array.isArray(warning) ? warning.join('\x1f') : warning) : ''
    const stamp = `${epoch}\0${file}\0${next}\0${entries.length}\0${warningText}`
    if (p.canSkipUnchanged && !fresh && !epochChanged && !added.length && stamp === sentStamp) {
      p.unchanged = true
      return
    }
    sentStamp = stamp
    const held = entries
    const chosen = (v: Values) => matchingLog(held, v.query, chosenLevels(v))
    p.log = {
      key:
        'gateway:' +
        createHash('sha256')
          .update(p.host.gateway?.() ?? '')
          .digest('hex')
          .slice(0, 16),
      kind: 'gateway',
      file: safe(file) || undefined,
      warning,
      entries: held,
      save:
        p.host.save && p.writable()
          ? p.edit(
              'Export log',
              'logs.tail',
              [
                { ...textField('query', 'Search logs', '', true) },
                { ...textField('levels', 'Levels', logLevels.join(', '), true) },
              ],
              onThisComputer(
                'Save the log lines you are looking at to a file on this Mac. Secrets are removed.',
                process.platform,
              ),
              async (v) =>
                save(
                  p,
                  'openclaw-gateway',
                  Buffer.from(
                    chosen(v)
                      .map((e) => e.raw ?? e.text)
                      .join('\n') + '\n',
                  ),
                  'log',
                ),
              {
                grant: 'read',
                validate: (v) => {
                  if (!chosen(v).length) throw Error('No matching log entries')
                },
                summarize: (v) => [['Lines', String(chosen(v).length)]],
              },
            )
          : undefined,
    }
  }
}
const formattedEventEntries = new WeakMap<object, ClawLogEntry>()
export function eventLog(p: Page) {
  p.refreshAfter = 5000
  const events = p.wire.recentEvents?.() ?? []
  const stamp = `${p.wire.epoch}:${events.length}:${events[0]?.id ?? -1}:${events.at(-1)?.id ?? -1}`
  if (p.canSkipUnchanged && p.visit.get('eventLogStamp') === stamp) {
    p.unchanged = true
    return
  }
  p.visit.set('eventLogStamp', stamp)
  p.log = {
    // Event numbers start over with a new connection, and so does what was cleared.
    key: 'events:' + p.wire.epoch,
    kind: 'events',
    entries: events
      .map((e): ClawLogEntry => {
        let entry = formattedEventEntries.get(e)
        if (!entry) {
          const compact = JSON.stringify(e.payload ?? {})
          entry = {
            id: e.id,
            at: new Date(e.at).toISOString(),
            source: safe(e.name),
            text: safe(compact.length > 220 ? compact.slice(0, 220) + '…' : compact),
            raw: pretty(e.payload ?? {}).slice(0, 32000),
          }
          formattedEventEntries.set(e, entry)
        }
        return entry
      })
      .reverse(),
  }
}
