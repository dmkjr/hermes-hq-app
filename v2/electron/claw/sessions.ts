import { record, string } from '../../src/shared/identity'
import { ordinaryChat } from '../../src/shared/sessionVisibility'
import { label, rows, safe, text, type Data } from './fields'
import type { Page } from './page'
export function sessionSource(row: Data, sid: string) {
  const channel = text(row.channel || row.lastChannel || record(row.origin).provider).toLowerCase()
  const kind = text(row.kind).toLowerCase()
  if (
    /(^|:)cron(:|_)/i.test(sid) ||
    kind === 'cron' ||
    text(row.createdVia).toLowerCase() === 'cron' ||
    row.hasAutomation === true ||
    text(row.source).toLowerCase() === 'cron' ||
    /^cron_/i.test(string(row.sessionId))
  )
    return 'cron'
  if (sid.toLowerCase().includes(':subagent:')) return 'subagent'
  for (const tag of [kind, text(row.source).toLowerCase(), text(row.createdVia).toLowerCase()]) {
    if (!ordinaryChat({source: tag})) return tag
  }
  return !channel || ['webchat', 'ui', 'gateway'].includes(channel) ? 'OpenClaw' : channel
}
export function sessionOf(key: string, agent: string) {
  return (
    key.length <= 512 &&
    key.startsWith('agent:' + agent + ':') &&
    key.length > agent.length + 7 &&
    !/[\u0000-\u001f\u007f]/.test(key) &&
    key.trim() === key
  )
}
export async function chats(p: Page, limit = 40): Promise<[string, string][]> {
  const choices = new Map<string, string>()
  await p.part('Conversations', async () => {
    const response = await p.optional('sessions.list', {
      rowMode: 'compact',
      limit,
      includeDerivedTitles: true,
      agentId: p.profile,
    })
    for (const session of rows(response?.sessions)) {
      const key = label(session, 'key', 'sessionKey')
      if (
        !sessionOf(key, p.profile) ||
        (session.agentId && session.agentId !== p.profile) ||
        safe(key) !== key ||
        !ordinaryChat({ source: sessionSource(session, key), id: key })
      )
        continue
      const title = label(session, 'customName', 'label', 'displayName', 'derivedTitle', 'title')
      choices.set(key, title || keyName(key))
    }
  })
  return [...choices]
}

export const keyOf = (d: Data) => label(d, 'key', 'sessionKey')
// The main conversation has no title of its own. Its key is not one.
const keyName = (key: string) => (/^agent:[^:]+:main$/.test(key) ? 'Bot Chat' : key)
export const agentOf = (d: Data) => text(d.agentId) || /^agent:([^:]+):/.exec(keyOf(d))?.[1] || ''
export const sessionTitle = (d: Data) =>
  label(d, 'customName', 'label', 'derivedTitle', 'displayName', 'subject', 'title') || keyName(keyOf(d))
export const isConversation = (d: Data) =>
  !!keyOf(d) && ordinaryChat({ source: sessionSource(d, keyOf(d)), id: keyOf(d) })
export function people(data: Data): [string, string][] {
  const items = new Map<string, string>()
  for (const person of rows(data.people)) {
    const id = text(record(person.identity).id) || label(person, 'profileId', 'id')
    if (id && safe(id) === id && !items.has(id)) items.set(id, label(person, 'label', 'displayName') || id)
  }
  return [...items]
}
export function openChat(p: Page, d: Data, method = 'sessions.list') {
  const agent = agentOf(d),
    key = keyOf(d)
  if (!p.host.chat || !agent || !sessionOf(key, agent)) return
  // Looking at a chat changes nothing, so there is nothing to review first.
  if (p.host.hq) return p.can(method) && p.here('Open conversation', () => p.host.chat!(agent, key))
  return p.edit(
    'Open conversation',
    method,
    [],
    'Open ' + sessionTitle(d) + ' with @' + agent + '.',
    async () => {
      p.host.chat!(agent, key)
      return 'Conversation opened.'
    },
    { grant: 'write' },
  )
}
