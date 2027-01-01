import type { CanonicalSnapshot } from '../vendor/hermes/gateway-contract.generated'
import { record, string } from '../src/shared/identity'
import type { FilePreview } from '../src/shared/types'
import type { HQTask, TaskList } from '../src/shared/tasks'
import { GatewayHttpError, type GatewayHttp } from './gatewayHttp'
import { HostError, type Fields } from './hqHost/types'
import { remoteTasks } from './remoteTasks'

// The Tasks page talks to the list of a gateway. This gives it the list of HQ's own Bots in the same words, so there is one
// page and one set of rules for both. The list belongs to all these Bots, and `default` stands for it.

const base = '/api/plugins/hermes-hq-push'
const statuses: Record<string, number> = { CONFLICT: 409, NOT_FOUND: 404, INVALID_REQUEST: 422 }

type Chat = {
  hasProfile(profile: string): boolean
  tasks(method: string, params?: Fields): Promise<Fields>
  startTaskChat(profile: string, id: string, title: string): Promise<{ sid: string; messages: number }>
}

export const taskProfiles = (chat: Pick<Chat, 'hasProfile'>) => ({
  known: (profile: string) => profile === 'default' || chat.hasProfile(profile),
})

/** Answers what the page asks a gateway. */
export function taskHttp(chat: Chat, off: (value: boolean) => void = () => {}): GatewayHttp {
  const ask = async ({ path, method = 'GET', body, query }: Parameters<GatewayHttp>[0]): Promise<Fields> => {
    if (!path.startsWith(base + '/tasks')) throw new HostError('NOT_FOUND', 'These Bots don’t have this.')
    const [id, part, item] = path.slice((base + '/tasks').length).split('/').slice(1).map(decodeURIComponent)
    // Bots here have no goals, and do no work on a task before they are asked.
    const { prep: _prep, goal: _goal, milestone: _milestone, ...fields } = record(body)
    /** Turned off, the list stays reachable here, because this is where it is turned on again. */
    const open = (settings: unknown) => ({ ...record(settings), enabled: true })
    if (!id && method === 'GET') {
      const list = await chat.tasks('tasks.list', query?.since ? { since: Number(query.since) } : {})
      if (list.unchanged === true) return list
      off(record(list.settings).enabled === false)
      return { ...list, settings: open(list.settings) }
    }
    if (!id && method === 'POST') return chat.tasks('tasks.create', { fields })
    if (id === 'settings') {
      return method === 'PUT' ? chat.tasks('tasks.settings.set', { fields }) : chat.tasks('tasks.settings.get')
    }
    if (id === 'sections' && method === 'PUT') return chat.tasks('tasks.sections.set', { sections: fields.sections })
    if (id === 'prep-job') return {}
    if (id && !part && method === 'PATCH') {
      const { rev, ...rest } = fields
      return chat.tasks('tasks.update', { id, rev, fields: rest })
    }
    if (id && !part && method === 'DELETE') return chat.tasks('tasks.delete', { id })
    if (id && part === 'attach' && method === 'POST') return chat.tasks('tasks.attach', { ...fields, id })
    if (id && part === 'made' && item && method === 'DELETE') return chat.tasks('tasks.detach', { id, item })
    throw new HostError('NOT_FOUND', 'These Bots don’t have this.')
  }
  return async (request) => {
    try {
      return await ask(request)
    } catch (error) {
      if (error instanceof HostError && error.code !== 'CONNECTION_LOST')
        throw statuses[error.code] ? new GatewayHttpError(statuses[error.code], error.message) : error
      throw new GatewayHttpError(0, 'These Bots are not ready yet. Try again in a moment.')
    }
  }
}

/** The list of HQ's own Bots, with the operations the Tasks page uses for any gateway. */
export function hqTasks(chat: Chat, owner: (profile: string) => string | undefined, availability?: (available: boolean) => void) {
  let off = false
  const remote = remoteTasks(taskHttp(chat, (value) => (off = value)), taskProfiles(chat), owner, undefined, availability)
  const shown = (list: TaskList): TaskList =>
    off ? { ...list, enabled: false, ...(list.settings && { settings: { ...list.settings, enabled: false } }) } : list
  const { tasks, taskChange } = remote.ops
  return {
    ...remote,
    ops: {
      ...remote.ops,
      tasks: async (q: Parameters<typeof tasks>[0]) => shown(await tasks(q)),
      taskChange: async (q: Parameters<typeof taskChange>[0]) => shown(await taskChange(q)),
    },
    readSnapshot: async () => shown(await remote.readSnapshot()),
    /** Here, turned off is not the same as missing: the page says so and can turn it on. */
    probe: () => remote.readSnapshot().then(() => {}, () => {}),
    /** The task's own chat, still empty and in no list. */
    async createChat(profile: string, q: { title: string; request_id: string }, verify: () => void): Promise<CanonicalSnapshot> {
      const { sid, messages } = await chat.startTaskChat(profile, q.request_id, q.title)
      verify()
      return { session_id: sid, stored_session_id: sid, message_count: messages } as CanonicalSnapshot
    },
    /** What the page shows of a file on a task. */
    async preview(
      { id, rev, item }: { id: string; rev: number; item: string },
      place: (id: string, item: string) => { path: string; name: string; folder: string },
      inspect: (path: string, folder: string) => Promise<FilePreview>,
    ): Promise<FilePreview> {
      const task: HQTask | undefined = (await tasks({ profile: 'default' })).tasks.find((one) => one.id === id && one.rev === rev)
      if (!task) throw Error('Refresh Tasks and select an available file.')
      const { path, name, folder } = place(id, item)
      const preview = await inspect(path, folder)
      // A Bot can swap its file while it is read.
      if (place(id, item).path !== path) throw Error('Reopen the current attachment.')
      return { ...preview, name: string(name) || preview.name }
    },
  }
}
