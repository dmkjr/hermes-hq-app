import { AsyncLocalStorage } from 'node:async_hooks'
import { record, string } from '../src/shared/identity'
import { taskCalendar } from '../src/shared/taskSchedule'
import { customRepeat, validPageId, normalizePage, repeatRules, taskPreferences } from '../src/shared/taskActions'
import { normalizeTask, normalizeTaskList, serializeTaskFields, type TaskList, type TaskOps } from '../src/shared/tasks'
import { GatewayHttpError, type GatewayBytes, type GatewayHttp } from './gatewayHttp'
import type { Profiles } from './profiles'
import type { StoreChatLink } from './taskChat'
import type { ReminderRow } from './macTasks'
import { pageNames } from './taskPageNames'
import { taskChange as validateTaskChange } from './taskChanges'
import type { StoreDocument, StoreDocumentResponse } from './taskDocuments'

export class TasksDisabled extends Error {
  constructor(readonly rev: number) { super('Tasks is turned off in HQ.') }
}

const base = '/api/plugins/hermes-hq-push'
const seg = (id: string) => encodeURIComponent(id)
const maxBatchConcurrency = 4

async function runBounded<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
  strictSmall = false,
) {
  let index = 0
  let firstError: unknown
  let failed = false
  // Small selections (<= 3 items) execute serially so a conflict stops strictly at the first failure.
  const count = strictSmall && items.length <= 3 ? Math.min(1, items.length) : Math.min(limit, items.length)
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (!failed) {
        const i = index++
        if (i >= items.length) break
        try {
          await worker(items[i])
        } catch (error) {
          if (!failed) {
            failed = true
            firstError = error
          }
          break
        }
      }
    }),
  )
  if (failed) throw firstError
}

function translateTaskError(error: unknown): never {
  if (error instanceof GatewayHttpError) {
    if (error.status === 409) throw Error('This task or goal changed in HQ. Refresh and review it before saving.')
    if (error.status === 404) throw new GatewayHttpError(404, 'This task or goal is no longer available. Refresh the list.')
  }
  throw error
}

export function remoteTasks(
  http: GatewayHttp,
  profiles: Pick<Profiles, 'known'>,
  owner: (profile: string) => string | undefined,
  bytes?: GatewayBytes,
  availability?: (available: boolean) => void,
) {
  // Carry the original owner through the write queue, including follow-up
  // reads and scheduler reconciliation after a multi-step change.
  const transaction = new AsyncLocalStorage<string>()
  let denied = false
  let generation = 0
  let snapshot: { identity: string; list: TaskList; pages: boolean } | undefined
  let reading: { identity: string; generation: number; result: Promise<TaskList> } | undefined
  function invalidate() {
    generation++
    snapshot = undefined
  }
  function publish(available: boolean) {
    denied = !available
    if (denied) invalidate()
    availability?.(available)
  }
  function failure(error: unknown, root: boolean): never {
    if (error instanceof GatewayHttpError &&
        (error.status === 401 || error.status === 403 || (root && error.status === 404))) publish(false)
    translateTaskError(error)
  }

  let queue: Promise<unknown> = Promise.resolve()
  const serialized = <T>(fn: () => Promise<T>): Promise<T> => {
    const identity = owner('default')
    const work = queue.catch(() => {}).then(async () => {
      if (!identity || identity !== ensureOwner('default')) throw Error('The connection changed. Reopen Tasks.')
      if (denied) throw Error('Tasks is unavailable on this gateway.')
      invalidate()
      try {
        return await transaction.run(identity, fn)
      } finally {
        invalidate()
      }
    })
    queue = work
    return work
  }

  function ensureOwner(profile: string) {
    if (!profiles.known(profile)) throw Error('Choose an existing Bot.')
    const id = owner('default')
    if (transaction.getStore() && id !== transaction.getStore()) throw Error('The connection changed. Reopen Tasks.')
    if (!id) throw Error('Reconnect to this gateway before opening Tasks.')
    return id
  }

  async function request(
    profile: string,
    path: string,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'GET',
    body?: unknown,
    timeout?: number,
    query?: Record<string, string>,
  ) {
    const identity = ensureOwner(profile)
    const current = () => owner('default') === identity && profiles.known(profile) &&
      (method === 'GET' || !denied)
    const check = () => {
      if (!current())
        throw Error('The connection changed. Refresh Tasks and try again.')
    }
    try {
      const answer = await http({
        profile: 'default',
        path: base + path,
        method,
        body,
        timeout,
        includeDefaultProfile: true,
        current, query,
      })
      check()
      if (path === '/tasks' && method === 'GET' && (answer.enabled === false || record(answer.settings).enabled === false)) {
        publish(false)
        throw new TasksDisabled(typeof answer.rev === 'number' ? answer.rev : 0)
      }
      return answer
    } catch (error) {
      check()
      failure(error, path === '/tasks' || path === '/tasks/settings')
    }
  }

  function validatedFields(input: unknown) {
    const fields = serializeTaskFields(input)
    if (fields.bot && !profiles.known(fields.bot)) throw Error('Choose an existing Bot.')
    return fields
  }

  // Read provenance from HQ, never from the renderer. A schedule edit
  // carries the named calendar with the exact revision it will produce.
  async function schedule(profile: string, fields: ReturnType<typeof validatedFields>, timezone?: string,
                          ref?: { id: string; rev: number }, snapshot?: Record<string, unknown>) {
    if (!('due' in fields || 'repeat' in fields || fields.who === 'bot')) return {}
    const custom = fields.repeat && customRepeat.test(fields.repeat)
    if (!custom && !timezone) return {}
    const raw = snapshot ?? (ref || custom ? await request(profile, '/tasks') : {})
    if (custom && raw.custom_repeat !== true) throw Error('Update HQ to use this repeat interval.')
    const task = ref && Array.isArray(raw.tasks) ? raw.tasks.map(record).find(t => t.id === ref.id) : undefined
    if (ref && (!task || task.rev !== ref.rev)) throw Error('This task changed in HQ. Refresh and review it before saving.')
    const source = task ? { ...record(task.source) } : { kind:'app' } as Record<string,unknown>
    const prior = record(source.hq_recurrence)
    delete source.hq_recurrence
    const due = 'due' in fields ? fields.due : string(task?.due)
    const repeat = 'repeat' in fields ? fields.repeat : string(task?.repeat)
    if (repeat && due?.includes('T') && (fields.who ?? task?.who) !== 'bot') {
      for (const zone of ('due' in fields ? [timezone, prior.zone] : [prior.zone, timezone])) {
        if (typeof zone !== 'string' || !zone || zone.length > 100) continue
        try {
          const calendar = taskCalendar('en-US', zone)
          if (calendar.day(due) + 'T' + calendar.time(due) !== due.slice(0,16)) continue
          source.hq_recurrence = { due, repeat, zone: calendar.timezone, rev: (ref?.rev ?? 0) + 1 }
          break
        } catch { /* An unverified offset cannot establish a named calendar. */ }
      }
    }
    return source.hq_recurrence || Object.keys(prior).length ? { source } : {}
  }

  async function loadList(profile: string, warning?: string): Promise<TaskList> {
    const identity = ensureOwner(profile)
    const tick = generation
    if (transaction.getStore()) return fetchList(profile, identity, tick, warning)
    if (reading?.identity !== identity || reading.generation !== tick) {
      const result = fetchList(profile, identity, tick).finally(() => {
        if (reading?.result === result) reading = undefined
      })
      reading = { identity, generation: tick, result }
    }
    const list = await reading.result
    if (tick !== generation || ensureOwner(profile) !== identity) throw Error('The connection changed. Refresh Tasks.')
    return list
  }

  async function fetchList(profile: string, identity: string, tick: number, warning?: string) {
    const check = () => {
      if (tick !== generation || ensureOwner(profile) !== identity) throw Error('The connection changed. Refresh Tasks.')
    }
    const prior = snapshot?.identity === identity && !transaction.getStore() ? snapshot.list : undefined
    const raw = await request(profile, '/tasks', 'GET', undefined, undefined, prior && { since: String(prior.rev) })
    check()
    if (raw.unchanged === true) {
      if (!prior || prior.rev !== raw.rev) throw Error('Tasks changed in HQ. Refresh Tasks.')
      return prior
    }
    if (!Array.isArray(raw.tasks) || (prior && Number(raw.rev) < prior.rev)) throw Error('Refresh Tasks to try again.')
    const data: Record<string, unknown> = {
      ...raw,
      repeats: Array.isArray(raw.repeats) ? raw.repeats : [...repeatRules],
    }
    if (raw.ideas && !Array.isArray(raw.suggestions)) {
      try {
        const ideasPage = await request(profile, '/tasks/ideas')
        data.available_sources = ideasPage.available_sources
        if (Array.isArray(ideasPage.ideas)) data.suggestions = ideasPage.ideas
      } catch (error) {
        if (denied) throw error
        data.warning = warning || 'Couldn’t load suggestions. Refresh Tasks to try again.'
      }
    }
    if (warning && !data.warning) data.warning = warning
    check()
    const list = normalizeTaskList(data)
    if (new Set(list.tasks.map(t => t.id)).size !== list.tasks.length) throw Error('Refresh Tasks to try again.')
    if (!transaction.getStore() && Number.isSafeInteger(raw.rev) && !data.warning)
      snapshot = { identity, list, pages: raw.pages === true }
    publish(true)
    return list
  }

  async function reconcilePrep(profile: string, bots: (string | null | undefined)[]) {
    const unique = [...new Set(bots.filter((b): b is string => !!b && profiles.known(b)))]
    await runBounded(unique, maxBatchConcurrency, async (bot) => {
      await request(profile, `/tasks/prep-job/${seg(bot)}`, 'POST', {}, 30_000).catch(() => {})
    })
  }

  const ops: { [K in keyof TaskOps]: (q: TaskOps[K][0]) => Promise<TaskOps[K][1]> } = {
    tasks: ({ profile }) => loadList(profile),

    taskReminders: async ({ profile, previews }) => {
      const list = await loadList(profile)
      if (list.enabled === false) return []
      return list.tasks
        .filter((t) => t.due && t.who !== 'bot' && t.status !== 'done')
        .sort((a, b) => (a.due ?? '').localeCompare(b.due ?? ''))
        .map((t) => ({ id: t.id, title: previews ? t.title : '', due: t.due, alert: t.alert }))
    },

    taskPage: async ({ profile, id, names }) => {
      if (!validPageId(id)) throw Error('Select a task or goal.')
      const list = await loadList(profile)
      if (id.startsWith('goal:')) {
        const goal = list.goals?.find(g => g.id === id.slice(5))
        if (!goal || list.settings?.goals === false) throw Error('This goal is no longer available.')
        const page = normalizePage({ summary: goal.stands, next: goal.next })
        if (bytes) {
          const identity = ensureOwner(profile)
          const current = () => !denied && ensureOwner(profile) === identity
          const html = await bytes({ profile: 'default', includeDefaultProfile: true, current,
            path: base + '/goals/' + seg(goal.id) + '/page', query: { names: JSON.stringify(pageNames(names, id => profiles.known(id))) } }, 2 * 1024 * 1024)
            .catch(error => {
              if (!current()) throw Error('The connection changed. Reopen this goal.')
              // An add-on that draws no pages still has the lead's words.
              if (error instanceof GatewayHttpError && error.status === 404) return
              return failure(error, false)
            })
          if (!current()) throw Error('The connection changed. Reopen this goal.')
          return html ? { ...page, html: html.toString('utf8') } : page
        }
        return page
      }
      const task = list.tasks.find((t) => t.id === id)
      if (!task) throw Error('This task is no longer available.')
      const summary = normalizePage(task.page ?? {})
      if (!bytes || !snapshot?.pages || snapshot.list !== list) return summary
      const identity = ensureOwner(profile)
      const current = () => !denied && owner('default') === identity && snapshot?.list === list
      const html = await bytes({ profile: 'default', includeDefaultProfile: true, current,
        path: base + '/tasks/' + seg(id) + '/page',
        query: { names: JSON.stringify(pageNames(names, id => profiles.known(id))) } }, 2 * 1024 * 1024).catch(error => {
          if (!current()) throw Error('The connection changed. Reopen this task.')
          return failure(error, false)
        })
      if (!current()) throw Error('The connection changed. Reopen this task.')
      return { ...summary, remotePage: html.toString('utf8') }
    },

    taskListCreate: ({ profile, rev, name }) =>
      serialized(async () => {
        const clean = typeof name === 'string' ? name.trim() : ''
        if (!clean || clean.length > 60) throw Error('Enter a list name up to 60 characters.')
        if (!Number.isSafeInteger(rev) || rev < 0) throw Error('Refresh Tasks before adding a list.')
        const list = await loadList(profile)
        if (list.rev !== rev) throw Error('Tasks changed in HQ. Refresh before changing a list.')
        const existing = list.sections ?? []
        if (existing.some((s) => s.name.toLowerCase() === clean.toLowerCase()))
          throw Error('Choose a different list name.')
        const next = [...existing.map(({ checked_at, ...section }) => section), { id: '', name: clean }]
        const answer = await request(profile, '/tasks/sections', 'PUT', { sections: next })
        const rows = Array.isArray(answer.sections) ? answer.sections.map(record) : []
        const created = rows.find((s) => string(s.name).toLowerCase() === clean.toLowerCase())
        if (!created || !string(created.id)) throw Error('Refresh Tasks to confirm the new list.')
        return { id: string(created.id), name: string(created.name) }
      }),

    taskCreate: ({ profile, fields, timezone }) =>
      serialized(async () => {
        const clean = validatedFields(fields)
        if (!clean.title || clean.status || clean.keep_open || clean.keep)
          throw Error('Enter a title for the new task.')
        if (clean.who === 'me' && clean.steps)
          clean.steps = clean.steps.map((s) => ({ ...s, who: 'me' as const }))
        const created = await request(profile, '/tasks', 'POST', { ...clean, source: { kind: 'app' }, ...await schedule(profile,clean,timezone) })
        return normalizeTask(created)
      }),

    taskUpdate: ({ profile, id, rev, fields, timezone }) =>
      serialized(async () => {
        if (typeof id !== 'string' || !id || id.length > 128 || !Number.isSafeInteger(rev) || rev < 0)
          throw Error('Refresh the task before making changes.')
        const { keep, ...clean } = validatedFields(fields)
        // Keep sends the revision alone. The gateway notes the task as touched.
        if (keep) return normalizeTask(await request(profile, `/tasks/${seg(id)}`, 'PATCH', { rev }))
        const previous = 'who' in clean || 'bot' in clean
          ? (await loadList(profile)).tasks.find(t => t.id === id && t.rev === rev) : undefined
        if (('who' in clean || 'bot' in clean) && !previous) throw Error('This task changed in HQ. Refresh Tasks.')
        const personal = (clean.who ?? previous?.who) === 'me'
        const assigned = personal ? null : 'bot' in clean ? clean.bot : previous?.bot
        const reassigned = previous && (assigned !== previous.bot || personal !== (previous.who === 'me'))
        const anchor = {
          ...await schedule(profile,clean,timezone,{id,rev}),
          ...(personal && { bot: null, prep: false,
            steps: (clean.steps ?? previous?.steps)?.map(step => ({ ...step, who: 'me' })) }),
          ...(reassigned && previous.chat && { chat: null }),
        }
        const updated = normalizeTask(await request(profile, `/tasks/${seg(id)}`, 'PATCH', { rev, ...clean, ...anchor }))
        if ('due' in clean || 'status' in clean || 'who' in clean || 'bot' in clean)
          await reconcilePrep(profile, [previous?.bot, updated.bot])
        return updated
      }),

    taskChange: ({ profile, change: raw, timezone }) =>
      serialized(async () => {
        const change = validateTaskChange(raw, (bot) => profiles.known(bot))
        if (change.kind === 'preferences') {
          const current = taskPreferences(await request(profile, '/tasks/settings'))
          for (const key of Object.keys(change.fields) as (keyof typeof change.fields)[]) {
            if (JSON.stringify(current[key]) !== JSON.stringify(change.before[key]))
              throw Error('Settings changed in HQ. Refresh and review them before saving.')
          }
          await request(profile, '/tasks/settings', 'PUT', change.fields)
          return loadList(profile)
        }
        if (change.kind === 'goal') {
          if (change.task) {
            await request(profile, `/goals/${seg(change.task.id)}`, 'PATCH', {
              rev: change.task.rev,
              ...change.fields,
            })
          } else {
            await request(profile, '/goals', 'POST', change.fields)
          }
          return loadList(profile)
        }
        if (change.kind === 'goalAnswer') {
          await request(profile, `/goals/${seg(change.task.id)}`, 'PATCH', { rev: change.task.rev, ...change.fields })
          return loadList(profile)
        }
        if (change.kind === 'deleteGoal') {
          try {
            await request(profile, `/goals/${seg(change.id)}`, 'DELETE')
          } catch (error) {
            // Already deleted on another device. The fresh list below confirms it.
            if (!(error instanceof GatewayHttpError && error.status === 404)) throw error
          }
          const list = await loadList(profile)
          if (list.goals?.some((g) => g.id === change.id)) throw Error('Update the HQ Tasks add-on to delete goals.')
          return list
        }
        if (change.kind === 'section') {
          const list = await loadList(profile)
          if (list.rev !== change.rev) throw Error('Tasks changed in HQ. Refresh before changing a list.')
          const sections = [...(list.sections ?? [])]
          const index = sections.findIndex((s) => s.id === change.section.id)
          if (index < 0) throw Error('This list no longer exists.')
          if (change.remove) sections.splice(index, 1)
          else {
            if (sections.some((s, i) => i !== index && s.name.toLowerCase() === change.section.name.toLowerCase()))
              throw Error('Choose a different list name.')
            sections[index] = { ...sections[index], ...change.section }
          }
          await request(profile, '/tasks/sections', 'PUT', { sections: sections.map(({ checked_at, ...section }) => section) })
          return loadList(profile)
        }
        if (change.kind === 'sectionOrder') {
          const list = await loadList(profile)
          const known = new Map((list.sections ?? []).map((s) => [s.id, s]))
          if (list.rev !== change.rev || known.size !== change.ids.length || change.ids.some((id) => !known.has(id)))
            throw Error('Tasks changed in HQ. Refresh before changing a list.')
          await request(profile, '/tasks/sections', 'PUT', { sections: change.ids.map((id) => {
            const { checked_at, ...section } = known.get(id)!
            return section
          }) })
          return loadList(profile)
        }
        if (change.kind === 'delete' || change.kind === 'batch') {
          const snapshot = await request(profile, '/tasks')
          const list = normalizeTaskList(snapshot)
          const byId = new Map(list.tasks.map((t) => [t.id, t]))
          for (const item of change.items) {
            const task = byId.get(item.id)
            if (!task || task.rev !== item.rev)
              throw Error('A task changed in HQ. Refresh Tasks and review the selection.')
          }
          const touched: (string | null | undefined)[] = []
          let saved = 0
          try {
            if (change.kind === 'batch') {
              await runBounded(change.items, maxBatchConcurrency, async (item) => {
                const task = byId.get(item.id)!
                const anchor = await schedule(profile, item.fields, timezone, item, snapshot)
                await request(profile, `/tasks/${seg(item.id)}`, 'PATCH', { rev: item.rev, ...item.fields, ...anchor })
                saved++
                if (task.prep) touched.push(task.bot)
              }, true)
            } else {
              await runBounded(change.items, maxBatchConcurrency, async (item) => {
                const task = byId.get(item.id)!
                await request(profile, `/tasks/${seg(item.id)}`, 'DELETE')
                saved++
                if (task.prep) touched.push(task.bot)
              }, true)
            }
            await reconcilePrep(profile, touched)
            return await loadList(profile)
          } catch (error) {
            if (saved) throw Error('Some changes were saved. Refresh Tasks before making more changes.')
            throw error
          }
        }
        if (change.kind === 'promote') {
          const list = await loadList(profile)
          const task = list.tasks.find((t) => t.id === change.task.id)
          if (!task || task.rev !== change.task.rev)
            throw Error('A task changed in HQ. Refresh Tasks and review the selection.')
          const step = task.steps?.find((s) => s.id === change.step && !s.done)
          if (!step) throw Error('Select an open step.')
          const created: Record<string, unknown> = {
            title: step.title,
            section: task.section ?? null,
            goal: task.goal ?? null,
            milestone: task.milestone ?? null,
            source: { kind: 'app' },
          }
          if (step.who === 'bot') {
            if (!task.bot) throw Error('Choose a Bot before promoting its step.')
            created.who = 'bot'
            created.bot = task.bot
          }
          await request(profile, '/tasks', 'POST', created)
          await request(profile, `/tasks/${seg(task.id)}`, 'PATCH', {
            rev: task.rev,
            steps: (task.steps ?? []).filter((s) => s.id !== step.id),
          })
          return loadList(profile)
        }
        if (change.kind === 'prepare') {
          const list = await loadList(profile)
          const task = list.tasks.find((t) => t.id === change.task.id)
          if (!task || task.rev !== change.task.rev || !task.bot || task.who === 'me' || task.status === 'done')
            throw Error('Choose an open task with a Bot.')
          await request(profile, `/tasks/${seg(task.id)}`, 'PATCH', { rev: task.rev, prep: change.enabled })
          await reconcilePrep(profile, [task.bot])
          return loadList(profile)
        }
        if (change.kind === 'idea') {
          if (change.action === 'dismiss') {
            await request(profile, `/tasks/ideas/${seg(change.id)}/dismiss`, 'POST', {})
            return loadList(profile)
          }
          const result = await request(profile, `/tasks/ideas/${seg(change.id)}/add`, 'POST', {
            start: change.action === 'start',
          })
          return loadList(profile, result.already ? 'This task was already open. No duplicate was added.' : undefined)
        }
        if (change.kind === 'offer') {
          const { id, kind, ...answer } = change
          await request(profile, `/tasks/offers/${seg(id)}`, 'POST', answer)
          return loadList(profile)
        }
        throw Error('Unsupported task operation.')
      }),
  }

  const chatLink = (req: StoreChatLink) =>
    serialized(async () => {
      const updated = await request(req.profile, `/tasks/${seg(req.id)}`, 'PATCH', {
        rev: req.rev,
        chat: { profile: req.bot, session_id: req.session_id },
      })
      return normalizeTask(updated)
    })

  const documentStore = (req: StoreDocument): Promise<StoreDocumentResponse> =>
    serialized(async () => {
      const list = await loadList(req.profile)
      const task = list.tasks.find((t) => t.id === req.id)
      if (!task || task.rev !== req.rev || (req.action !== 'preview' && task.status === 'done'))
        throw Error('This task changed in HQ. Refresh and review it first.')
      if (req.action === 'preview') {
        const entry = task.made?.find((m) => m.id === req.item)
        if (!entry || entry.kind !== 'file') throw Error('Select a file on this task.')
        return { remote: true }
      }
      if (req.action === 'detach') {
        if (!task.made?.some(item => item.id === req.item)) throw Error('Select a current task attachment.')
        await request(req.profile, `/tasks/${seg(req.id)}/made/${seg(req.item)}`, 'DELETE')
      } else if (req.action === 'link') {
        await request(req.profile, `/tasks/${seg(req.id)}/attach`, 'POST', {
          kind: 'link',
          url: req.url,
          title: req.title,
        })
      } else if (req.action === 'file') {
        await request(
          req.profile,
          `/tasks/${seg(req.id)}/attach`,
          'POST',
          { kind: 'file', name: req.name, data: req.data },
          120_000,
        )
      }
      return { list: await loadList(req.profile) }
    })

  // The iPhone's import, one task at a time: a reminder already on this gateway is never copied twice,
  // so a second try after a lost connection only adds what is missing.
  const reminders = async (rows?: ReminderRow[]) => {
    const read = async () => {
      const raw = await request('default', '/tasks')
      if (!Array.isArray(raw.tasks)) throw Error('Refresh Tasks to try again.')
      const known = raw.tasks.map(item => record(record(item).source))
        .filter(source => source.kind === 'reminders').map(source => string(source.reminder_id)).filter(Boolean)
      return {
        raw,
        known: [...new Set(known)].sort(),
        repeats: Array.isArray(raw.repeats)
          ? raw.repeats.filter((key): key is string => typeof key === 'string') : [...repeatRules] as string[],
      }
    }
    if (!rows) {
      const { known, repeats } = await read()
      return { known, repeats, added: 0 }
    }
    return serialized(async () => {
      if (!Array.isArray(rows) || rows.length < 1 || rows.length > 50) throw Error('Review the selected reminders again.')
      const { raw, known, repeats } = await read()
      const seen = new Set(known)
      const pending: { id: string; clean: ReturnType<typeof validatedFields> }[] = []
      for (const { id, fields } of rows) {
        if (!id || id.length > 200 || !fields.title || (fields.repeat && !repeats.includes(fields.repeat)))
          throw Error('Review these reminders again.')
        if (seen.has(id)) continue
        seen.add(id)
        pending.push({
          id,
          clean: validatedFields({
            title: fields.title,
            ...(fields.notes && { notes: fields.notes }),
            ...(fields.due && { due: fields.due }),
            ...(fields.repeat && { repeat: fields.repeat }),
          }),
        })
      }
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
      let added = 0
      try {
        await runBounded(pending, maxBatchConcurrency, async ({ id, clean }) => {
          // A timed repeat keeps the calendar it was made in, as any task added here does.
          const calendar = record((await schedule('default', clean, tz, undefined, raw)).source)
          await request('default', '/tasks', 'POST', { ...clean, who: 'me', prep: false,
            source: { ...calendar, kind: 'reminders', reminder_id: id } })
          added++
        }, true)
      } catch (error) {
        if (!added) throw error
        throw Error('Imported ' + added + ' of ' + rows.length + '. Review the rest and try again. ' +
          (error instanceof Error ? error.message : ''))
      }
      return { known: [], repeats, added }
    })
  }

  return {
    ops, chatLink, documentStore, invalidate, reminders,
    // Read the gateway directly. The outbox can flush pending edits on a normal workspace read.
    async readSnapshot() {
      try { return await loadList('default') }
      catch (error) {
        if (error instanceof TasksDisabled) return { rev: error.rev, enabled: false, tasks: [] }
        throw error
      }
    },
    async probe() {
      const tick = generation
      try {
        const settings = await request('default', '/tasks/settings')
        if (tick === generation && typeof settings.enabled === 'boolean') publish(settings.enabled)
      } catch {
        // A transient outage must leave the encrypted offline list reachable.
        // Definite denials and missing endpoints are handled by request().
      }
    },
    async attachment(q: { profile: string; id: string; rev: number; item: string }) {
      const list = await loadList(q.profile)
      const task = list.tasks.find(t => t.id === q.id && t.rev === q.rev)
      const items = task?.made?.filter(row => row.id === q.item) ?? []
      const file = items[0]
      const profile = file?.by === 'you' ? 'default' : task?.chat?.profile || task?.bot || q.profile
      if (!task || items.length !== 1 || file.kind !== 'file' || !profiles.known(profile))
        throw Error('Refresh Tasks and select an available file.')
      return { profile, path: file.ref, sid: file.by === 'you' ? '' : task.chat?.session_id ?? '' }
    },
  }
}
