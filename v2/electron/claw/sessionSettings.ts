import { record } from '../../src/shared/identity'
import { at, checklist, parts, pick, rows, selected, text, type Data } from './fields'
import { catalog, modelPair } from './models'
import { row, type Page } from './page'
import { agentOf, keyOf, sessionTitle } from './sessions'
import {
  archived,
  busy,
  catalog as sessionCatalog,
  current,
  identityOf,
  invalidateSessionIndex,
  revision,
} from './sessionCatalog'

const fallbackThinkingLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const
const knownThinkingLevels = new Set([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'adaptive',
  'persistent',
])
const options = [
  ['thinkingLevel', 'Thinking', fallbackThinkingLevels],
  ['fastMode', 'Fast mode', ['auto', false, true, 'ultrafast']],
  ['verboseLevel', 'Verbose output', ['off', 'on', 'full']],
  ['reasoningLevel', 'Show reasoning', ['off', 'on', 'stream']],
  ['responseUsage', 'Usage footer', ['off', 'tokens', 'full']],
] as const
const name = (v: unknown) =>
  v == null
    ? 'Default'
    : v === true
      ? 'On'
      : v === false
        ? 'Off'
        : v === 'xhigh'
          ? 'Extra high'
          : text(v).replace(/^./, (s) => s.toUpperCase())

function parseThinkingLevels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const levels: string[] = []
  for (const item of raw) {
    const rawId = text(record(item).id ?? item).trim().toLowerCase()
    const level = rawId === 'none' ? 'off' : rawId
    if (knownThinkingLevels.has(level) && !levels.includes(level)) levels.push(level)
  }
  return levels
}

async function thinkingChoicesFor(p: Page, s: Data): Promise<readonly string[]> {
  const inline = parseThinkingLevels(s.thinkingLevels ?? s.thinkingOptions)
  if (inline.length) return inline
  const selectedModel = modelPair(s.model, s.modelProvider ?? s.provider)
  if (!selectedModel.model || !p.can('models.list')) return fallbackThinkingLevels
  try {
    const data = await p.optional('models.list', {
      agentId: agentOf(s),
      sessionKey: keyOf(s),
      includeDetails: true,
    })
    if (!data) return fallbackThinkingLevels
    const providers = catalog(data, selectedModel).providers ?? []
    const matched = selectedModel.provider
      ? providers.find((group) => group.slug === selectedModel.provider)?.capabilities?.[selectedModel.model]
      : providers
          .map((group) => group.capabilities?.[selectedModel.model])
          .filter((cap): cap is NonNullable<typeof cap> => !!cap)
          .reduce<NonNullable<(typeof providers)[number]['capabilities']>[string] | undefined>(
            (acc, cap, _, all) => (all.length === 1 ? cap : acc),
            undefined,
          )
    const advertised = parseThinkingLevels(matched?.reasoning_efforts)
    return advertised.length ? advertised : fallbackThinkingLevels
  } catch {
    return fallbackThinkingLevels
  }
}

export async function sessionSettings(p: Page, s: Data) {
  const key = keyOf(s)
  const thinkingChoices = await thinkingChoicesFor(p, s)
  p.group(
    'Session settings',
    options.map(([field, title, defaultChoices]) => {
      const choices = field === 'thinkingLevel' ? thinkingChoices : defaultChoices
      const grant = field === 'fastMode' || field === 'thinkingLevel' ? 'write' : 'admin'
      const list: unknown[] = [null, ...choices]
      if (s[field] != null && !list.includes(s[field])) list.push(s[field])
      const initial = String(list.indexOf(s[field] ?? null))
      return row(
        title,
        name(s[field]),
        !busy(p, s) &&
          !s.readOnly &&
          p.edit(
            'Change ' + title.toLowerCase(),
            'sessions.patch',
            [
              pick(
                'value',
                title,
                list.map((d, i) => [String(i), name(d)]),
                initial,
              ),
            ],
            'Change ' +
              title.toLowerCase() +
              ' for ' +
              sessionTitle(s) +
              '. Default uses the gateway setting.',
            async (v) => {
              const fresh = await current(p, key, s, true)
              if ((fresh[field] ?? null) !== (s[field] ?? null))
                throw Error('This setting changed. Review its latest value.')
              const result = await p.call(
                'sessions.patch',
                { ...revision(s), [field]: list[Number(v.value)] },
                grant,
              )
              if (keyOf(result) && keyOf(result) !== key)
                throw Error('The gateway returned another conversation.')
              invalidateSessionIndex(p, key)
              p.wire.changedSession?.(key, 'metadata')
              return title + ' updated.'
            },
            { grant },
          ),
      )
    }),
  )
}
export function bulkAction(
  p: Page,
  items: Data[],
  agentId: string | undefined,
  offset: number,
  restore: boolean,
  main: string,
) {
  const choices = items.filter(
    (s) =>
      archived(s) === restore &&
      !busy(p, s) &&
      !s.readOnly &&
      keyOf(s) !== 'agent:' + agentOf(s) + ':' + main,
  )
  if (!choices.length || !p.can('sessions.patchMany', 'write')) return
  const field = checklist(
    'sessions',
    'Choose up to 100 sessions',
    choices.map((d) => ({ label: sessionTitle(d), detail: keyOf(d), group: '@' + agentOf(d) })),
  )
  const action = restore ? 'Restore sessions' : 'Archive sessions'
  return p.edit(
    action,
    'sessions.patchMany',
    [field],
    action + ' across devices. The main conversation and running sessions are excluded.',
    async (v) => {
      const targets = selected(field, v.sessions).map((i) => choices[i])
      const latest = (await sessionCatalog(p, agentId, offset)).items
      for (const target of targets) {
        const matches = latest.filter((s) => keyOf(s) === keyOf(target))
        if (
          matches.length !== 1 ||
          identityOf(matches[0]) !== identityOf(target) ||
          archived(matches[0]) !== restore ||
          matches[0].readOnly ||
          busy(p, matches[0])
        )
          throw Error('The selection changed. Review the latest sessions.')
      }
      const result = await p.call(
        'sessions.patchMany',
        {
          targets: targets.map((d) => ({
            key: keyOf(d),
            ...(text(d.sessionId) ? { expectedSessionId: d.sessionId } : {}),
          })),
          patch: { archived: !restore },
        },
        'write',
        35000,
      )
      const outcomes = rows(result.outcomes)
      const outcomesByKey = new Map<string, Data[]>()
      for (const item of outcomes) {
        const k = text(item.key)
        if (!k) continue
        const bucket = outcomesByKey.get(k) ?? []
        bucket.push(item)
        outcomesByKey.set(k, bucket)
      }
      const changedKeys: string[] = []
      const failures: string[] = []
      for (const d of targets) {
        const k = keyOf(d)
        const entries = outcomesByKey.get(k) ?? []
        if (entries.length === 1 && entries[0].ok === true) changedKeys.push(k)
        else failures.push(parts(sessionTitle(d), at(entries[0], 'error', 'message')))
      }
      if (changedKeys.length) {
        invalidateSessionIndex(p)
        if (p.wire.changedSessions) p.wire.changedSessions(changedKeys, 'metadata')
        else for (const k of changedKeys) p.wire.changedSession?.(k, 'metadata')
      }
      return parts(
        targets.length - failures.length + ' of ' + targets.length + ' confirmed',
        failures.length ? 'Check ' + failures.join(', ') : '',
      )
    },
    {
      grant: 'write',
      validate: (v) => {
        if (selected(field, v.sessions).length > 100) throw Error('Choose up to 100 sessions at a time.')
      },
    },
  )
}
