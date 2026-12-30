import { pageNames } from './taskPageNames'
import { reviewedDelivery } from './reviewedDelivery'
import { execFile } from 'node:child_process'
import { readFileSync, realpathSync, existsSync, readdirSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { record, toBot } from '../src/shared/identity'
import type { AgentOps } from '../src/shared/agent'
import { normalizeTask, normalizeTaskList, serializeTaskFields } from '../src/shared/tasks'
import { validPageId, normalizePage } from '../src/shared/taskActions'
import { taskChange } from './taskChanges'
import type { Profiles } from './profiles'
import { localCommand, localSource, validProfile } from './connection'
import { samePath } from './samePath'

const source = readFileSync(
  join(typeof __dirname === 'string' ? __dirname : resolve('electron'), 'agent.py'),
  'utf8',
)
const missing =
  'This feature needs the local Hermes Agent source installation and a matching profile on this ' +
  (process.platform === 'darwin' ? 'Mac.' : 'computer.')

export function localRoster(profiles: Profiles) {
  const install = localSource()
  profiles.local.clear()
  if (!install || profiles.rows.size || (process.env.HQ_BOT_HERMES && !process.env.HERMES_HOME)) return []
  const base = realpathSync(resolve(process.env.HERMES_HOME || install.base))
  const folder = join(base, 'profiles')
  const names = ['default']
  if (existsSync(folder) && samePath(realpathSync(folder), folder)) {
    names.push(
      ...readdirSync(folder, { withFileTypes: true })
        .filter(
          (item) =>
            item.isDirectory() &&
            item.name !== 'default' &&
            validProfile(item.name) &&
            existsSync(join(folder, item.name, 'config.yaml')),
        )
        .map((item) => item.name)
        .sort(),
    )
  }
  return names.map((name) => {
    const path = name === 'default' ? base : join(folder, name)
    profiles.local.set(name, path)
    return toBot({ name, path })
  })
}

// Windows limits a command line to 32,767 characters, which this helper exceeds,
// and its Python reads pipes in the local code page unless told otherwise.
const stdinLoader =
  'import sys; n = int(sys.stdin.buffer.readline()); exec(compile(sys.stdin.buffer.read(n), "hq_helper", "exec"))'

export function pythonHelper(code: string, args: string[], payload: string, platform = process.platform) {
  // Linux rejects a single argument over 128 KiB, which the helper exceeds, and
  // Windows limits the whole command line. macOS can still take it as one argument.
  if (platform === 'darwin') return { args: ['-I', '-c', code, ...args], input: payload }
  return {
    args: ['-I', '-X', 'utf8', '-c', stdinLoader, ...args],
    input: Buffer.byteLength(code) + '\n' + code + payload,
  }
}

export function localProfile(profiles: Profiles, name: string) {
  const path = profiles.rows.size ? profiles.rows.get(name)?.path : profiles.local.get(name)
  const install = localSource()
  if (!validProfile(name) || !path || !install) throw new Error(missing)
  const base = resolve(process.env.HERMES_HOME || install.base)
  const expected = name === 'default' ? base : join(base, 'profiles', name)
  try {
    // No directory, home or executable is supplied by the renderer. A CLI override
    // pointing at another machine must never fall through to this computer's profiles.
    const home = realpathSync(expected)
    if (
      !samePath(home, realpathSync(path)) ||
      !samePath(home, join(realpathSync(base), name === 'default' ? '' : 'profiles/' + name))
    ) {
      throw new Error(missing)
    }
    return { ...install, home, base }
  } catch {
    throw new Error(missing)
  }
}

export async function localProfileAsync(profiles: Profiles, name: string) {
  const path = profiles.rows.size ? profiles.rows.get(name)?.path : profiles.local.get(name)
  const install = localSource()
  if (!validProfile(name) || !path || !install) throw new Error(missing)
  const base = resolve(process.env.HERMES_HOME || install.base)
  const expected = name === 'default' ? base : join(base, 'profiles', name)
  try {
    const [home, actualPath, realBase] = await Promise.all([
      realpath(expected),
      realpath(path),
      realpath(base),
    ])
    if (
      !samePath(home, actualPath) ||
      !samePath(home, join(realBase, name === 'default' ? '' : 'profiles/' + name))
    ) {
      throw new Error(missing)
    }
    return { ...install, home, base }
  } catch {
    throw new Error(missing)
  }
}

const MAX_LOCAL_HELPER_PROCS = 3
let activeLocalHelpers = 0
const helperWaiters: (() => void)[] = []

/** Shared bounded concurrency semaphore (<= 3) for local Python helper subprocesses. */
export async function withLocalHelperSlot<T>(work: () => Promise<T>): Promise<T> {
  if (activeLocalHelpers >= MAX_LOCAL_HELPER_PROCS) {
    await new Promise<void>((resolveWait) => helperWaiters.push(resolveWait))
  } else {
    activeLocalHelpers++
  }
  try {
    return await work()
  } finally {
    const next = helperWaiters.shift()
    if (next) next()
    else activeLocalHelpers = Math.max(0, activeLocalHelpers - 1)
  }
}

type LocalOperations = AgentOps & {
  taskChatLink: [import('./taskChat').StoreChatLink, unknown]
  taskDocument: [import('./taskDocuments').StoreDocument,import('./taskDocuments').StoreDocumentResponse]
  taskImport: [{ profile: string; rows?: import('./macTasks').ReminderRow[]; timezone?: string }, Awaited<ReturnType<import('./macTasks').ReminderStore>>]
}
export function chatLinkStore(profiles: Profiles) {
  return async (request:import('./taskChat').StoreChatLink) =>
    normalizeTask(await call(profiles,'taskChatLink',{...request,profile:'default'}))
}
export function documentStore(profiles:Profiles) {
  return (request:import('./taskDocuments').StoreDocument) => call(profiles, 'taskDocument',request)
}
export function reminderStore(profiles: Profiles): import('./macTasks').ReminderStore {
  return (rows) => call(profiles, 'taskImport', { profile:'default', rows,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })
}
async function call<M extends keyof LocalOperations>(
  profiles: Profiles,
  op: M,
  request: LocalOperations[M][0],
): Promise<LocalOperations[M][1]> {
  const { python, root, home } = await localProfileAsync(profiles, request.profile)
  const { cwd, env } = localCommand()
  const payload = JSON.stringify(request)
  const attachment = op === 'taskDocument' ||
    op === 'agentTask' &&
    'change' in request &&
    request.change &&
    'action' in request.change &&
    request.change.action === 'attach'
  if (Buffer.byteLength(payload) > (attachment ? 35 : 1) * 1024 * 1024)
    throw new Error('This change is too large.')
  // Activate the installed packages first. The helper pins HERMES_HOME before
  // importing config or any feature, independent of the CLI's sticky profile.
  delete (env as NodeJS.ProcessEnv).HERMES_HOME
  // Hermes loads every messaging adapter and the plugin catalog. A channel
  // edit reads the catalog again to verify the result.
  let timeout = 42_000
  if (op === 'agentChannels') timeout = 'edit' in request && request.edit ? 180_000 : 90_000
  if (op === 'agentDelivery') timeout = 150_000
  if (op === 'agentRun') timeout = 180_000
  if (op === 'agentCardEstimate') timeout = 75_000
  const helper = pythonHelper(source, [root, home, op], payload)
  return withLocalHelperSlot(
    () =>
      new Promise((done, fail) => {
        const child = execFile(
          python,
          helper.args,
          {
            env,
            cwd,
            timeout,
            maxBuffer: (op === 'agentCardEvidence' ? 35 : 6) * 1024 * 1024,
            windowsHide: true,
          },
          (error, stdout) => {
            if (error) {
              fail(
                new Error(
                  error.killed
                    ? 'Hermes timed out. Refresh before trying again.'
                    : 'Could not run the installed Hermes helper.',
                ),
              )
              return
            }
            try {
              const result = JSON.parse(stdout)
              if (!result.ok) fail(new Error(result.reason || 'Hermes could not complete the request.'))
              else done(result.value)
            } catch {
              fail(new Error('Hermes returned an unreadable result.'))
            }
          },
        )
        child.stdin?.on('error', () => {})
        child.stdin?.end(helper.input)
      }),
  )
}

export function agentOperations(profiles: Profiles) {
  type Routes = { [K in keyof AgentOps]: (q: AgentOps[K][0]) => Promise<AgentOps[K][1]> }
  const writes = new Map<string, Promise<unknown>>()
  const readFlights = new Map<string, { generation: number; promise: Promise<unknown> }>()
  let writeGeneration = 0
  // A confirmation is valid only for the exact command the engine just challenged.
  const approvals = new Map<string, { line: string; expires: number }>()
  function bumpGeneration() {
    writeGeneration++
    readFlights.clear()
  }
  function readSingleflight<M extends keyof AgentOps>(op: M, q: AgentOps[M][0]): Promise<AgentOps[M][1]> {
    const generation = writeGeneration
    const key = JSON.stringify([generation, op, q])
    const existing = readFlights.get(key)
    if (existing && existing.generation === writeGeneration) return existing.promise as Promise<AgentOps[M][1]>
    const promise = call(profiles, op, q).finally(() => {
      if (readFlights.get(key)?.promise === promise) readFlights.delete(key)
    })
    readFlights.set(key, { generation, promise })
    return promise
  }
  function taskHome(profile: string) {
    if (!profiles.known(profile)) throw new Error('Choose an existing Bot.')
    // Like the native app, all Bots on this gateway use the primary HQ store.
    return 'default'
  }
  function taskTimezone(value: unknown) {
    // An empty preference follows this device. Older callers that supply no
    // calendar cannot establish which time zone owns a fixed offset.
    if (value === undefined) return
    const message = 'Choose a valid time zone before updating Tasks.'
    if (typeof value !== 'string' || value.length > 100) throw Error(message)
    try {
      return new Intl.DateTimeFormat('en-US', { timeZone: value || undefined }).resolvedOptions().timeZone
    } catch {
      throw Error(message)
    }
  }
  function taskFields(input: unknown) {
    const fields = serializeTaskFields(input)
    if (fields.bot && !profiles.known(fields.bot)) throw new Error('Choose an existing Bot.')
    return fields
  }
  function serialized<M extends keyof AgentOps>(op: M, q: AgentOps[M][0]) {
    // Kanban state is shared by all Bots on this Mac.
    const key = op === 'agentBoard' || op === 'agentTask' ? ':kanban' : q.profile
    bumpGeneration()
    const prior = writes.get(key) ?? Promise.resolve()
    const work = prior
      .catch(() => {})
      .then(() => {
        bumpGeneration()
        return call(profiles, op, q)
      })
    writes.set(key, work)
    return work.finally(() => {
      bumpGeneration()
      if (writes.get(key) === work) writes.delete(key)
    })
  }
  return {
    tasks: async (q) => normalizeTaskList(await readSingleflight('tasks', { profile: taskHome(q.profile) })),
    taskReminders: ({ profile, previews }) =>
      readSingleflight('taskReminders', { profile: taskHome(profile), previews: previews === true }),
    taskChange: async ({ profile, change, timezone }) =>
      normalizeTaskList(
        await serialized('taskChange', {
          profile: taskHome(profile),
          change: taskChange(change, (id) => profiles.known(id)),
          timezone: taskTimezone(timezone),
        }),
      ),
    taskPage: async ({ profile, id, names }) => {
      if (!validPageId(id))
        throw new Error('Select a task.')
      const page = await readSingleflight('taskPage', { profile: taskHome(profile), id,
        names: pageNames(names, id => profiles.known(id)) })
      const drawn = id.startsWith('goal:') ? undefined : record(page).remotePage
      return { ...normalizePage(page), ...(typeof drawn === 'string' && drawn && { remotePage: drawn }) }
    },
    taskListCreate: async ({ profile, name, rev }) => {
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 60)
        throw new Error('Enter a list name up to 60 characters.')
      if (!Number.isSafeInteger(rev) || rev < 0) throw new Error('Refresh Tasks before adding a list.')
      return serialized('taskListCreate', { profile: taskHome(profile), name: name.trim(), rev })
    },
    taskCreate: async (q) => {
      const fields = taskFields(q.fields)
      if (!fields.title || fields.status || fields.keep_open || fields.keep)
        throw new Error('Enter a title for the new task.')
      return normalizeTask(
        await serialized('taskCreate', {
          profile: taskHome(q.profile), fields, timezone: taskTimezone(q.timezone),
        }),
      )
    },
    taskUpdate: async ({ profile, id, rev, fields, timezone }) => {
      if (typeof id !== 'string' || !id || id.length > 128 || !Number.isSafeInteger(rev) || rev < 0)
        throw new Error('Refresh the task before making changes.')
      return normalizeTask(
        await serialized('taskUpdate', {
          profile: taskHome(profile), id, rev, fields: taskFields(fields), timezone: taskTimezone(timezone),
        }),
      )
    },
    agentUsage: (q) => readSingleflight('agentUsage', q),
    agentLogs: (q) => readSingleflight('agentLogs', q),
    agentPairing: (q) => serialized('agentPairing', q),
    agentWebhooks: (q) => serialized('agentWebhooks', q),
    agentAdvanced: (q) => {
      if (
        q.key === 'gateway.profile_routes' &&
        q.edit?.action === 'list' &&
        q.edit.entries.some((entry) => typeof entry !== 'number' && !profiles.known(String(entry.profile)))
      ) {
        return Promise.reject(new Error('Choose an existing Bot for each messaging route.'))
      }
      return serialized('agentAdvanced', q)
    },
    agentKeys: (q) => serialized('agentKeys', q),
    agentDelivery: reviewedDelivery((q) => serialized('agentDelivery', q)),
    agentChannels: (q) => serialized('agentChannels', q),
    agentConfig: (q) => readSingleflight('agentConfig', q),
    agentUpdate: (q) => serialized('agentUpdate', q),
    agentMemory: (q) => serialized('agentMemory', q),
    agentCommands: (q) => readSingleflight('agentCommands', q),
    agentRun: async (q) => {
      const approval = approvals.get(q.profile)
      approvals.delete(q.profile)
      if (q.confirmed && (!approval || approval.line !== q.line || Date.now() > approval.expires))
        throw new Error('Review this command again before confirming.')
      const result = (await serialized('agentRun', q)) as AgentOps['agentRun'][1]
      if (result.status === 'confirm_required')
        approvals.set(q.profile, { line: q.line, expires: Date.now() + 120000 })
      return result
    },
    agentChatCards: (q) => readSingleflight('agentChatCards', { profile: q.profile }),
    agentTask: (q) => {
      if (q.change?.action === 'assign' && q.change.assignee && !profiles.known(q.change.assignee)) {
        return Promise.reject(new Error('Choose an existing Bot.'))
      }
      if (!q.change && !writes.has(':kanban')) return readSingleflight('agentTask', q)
      return serialized('agentTask', q) as Promise<AgentOps['agentTask'][1]>
    },
    agentCardEstimate: (q) => call(profiles, 'agentCardEstimate', q),
    agentCardEvidence: (q) => readSingleflight('agentCardEvidence', q),
    agentBoard: (q) => {
      if (q.create?.assignee && !profiles.known(q.create.assignee))
        return Promise.reject(new Error('Choose an existing Bot.'))
      if (!q.create && !q.newBoard && !q.manage && !writes.has(':kanban')) return readSingleflight('agentBoard', q)
      return serialized('agentBoard', q)
    },
  } satisfies Routes
}
