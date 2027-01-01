import { record, string } from './identity'
import type { HostInfo } from './types'

/** What the Bots that HQ runs can do in chats and with tiles. Read from their greeting, so an older version offers none of it. */
export function hqCan(features: unknown): NonNullable<HostInfo['hqCan']> {
  const names = (value: unknown) => new Set((Array.isArray(value) ? value : []).map(string))
  const methods = names(record(features).methods)
  const extras = names(record(features).extras)
  return {
    projects: methods.has('projects.list'),
    rewind: methods.has('chat.rewind'),
    branch: methods.has('sessions.branch'),
    files: methods.has('hq.files.list'),
    usage: methods.has('hq.usage.get'),
    tasks: methods.has('tasks.list'),
    thinking: extras.has('thinking'),
    tiles: methods.has('hq.sync.save'),
  }
}
