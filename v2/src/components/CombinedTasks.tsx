import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { createPortal } from 'react-dom'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Circle, CircleCheck, RefreshCw } from 'lucide-react'
import type { TaskSourceRow, TaskSourceSnapshot } from '../shared/combinedTasks'
import type { TaskList } from '../shared/tasks'
import { taskCalendar } from '../shared/taskSchedule'
import { taskGroups, type TaskView } from '../shared/taskViews'
import { errorText } from '../shared/identity'
import { useHQ } from '../store'
import { offVisibilityChange, onVisibilityChange, windowHidden } from '../windowVisibility'
import { TaskNavigation, viewTitle } from './TaskNavigation'
import { TaskRowCopy } from './TaskRowCopy'
import { useToday } from './useToday'
import { Button, Section, useMedia } from './ui'
import './tasks.css'
import './combinedTasks.css'

const status = {
  offline: 'Offline', unavailable: 'Gateway unavailable · Refresh task sources', disabled: 'Tasks is off',
  unsupported: 'Tasks is not supported on this gateway',
  denied: 'Sign in again or request access', addon: 'Install or update the HQ add-on', busy: 'Waiting for other gateways',
}
const listKey = (owner: string, id: string) => JSON.stringify([owner, id])
export function CombinedTasks({ source, titleSlot }: { source: string; titleSlot: HTMLSpanElement | null }) {
  const [sources, setSources] = useState<TaskSourceRow[]>([])
  const [snapshots, setSnapshots] = useState<Record<string, TaskSourceSnapshot>>({})
  const [error, fail] = useState('')
  const [query, search] = useState('')
  const [view, select] = useState<TaskView>('today')
  const [opening, setOpening] = useState('')
  const generation = useRef(0)
  const wide = useMedia('(min-width: 840px)')
  const language = useHQ(s => s.prefs.language)
  const zone = useHQ(s => s.prefs.timezone)
  const today = useToday(zone)
  const dates = useMemo(() => taskCalendar(language, zone), [language, zone, today])
  const read = useCallback(async (row: TaskSourceRow, tick: number, clearExisting = false) => {
    if (clearExisting) {
      setSnapshots(prior => { const next = { ...prior }; delete next[row.token]; return next })
    }
    const result = await window.hq.call('combinedTaskRead', { token: row.token }).catch(() => ({ state: 'unavailable' as const }))
    if (generation.current === tick) setSnapshots(prior => ({ ...prior, [row.token]: result }))
  }, [])
  const refresh = useCallback(async () => {
    const tick = ++generation.current
    fail('')
    try {
      const rows = await window.hq.call('combinedTaskSources', undefined)
      if (tick !== generation.current) return
      const visible = source === 'combined' ? rows : rows.filter(row => row.id === source)
      setSources(visible)
      const validTokens = new Set(visible.map(r => r.token))
      // SWR: keep existing snapshots painted while revalidating; prune only removed sources.
      setSnapshots(prior => {
        let pruned = false
        const next: Record<string, TaskSourceSnapshot> = {}
        for (const [k, v] of Object.entries(prior)) {
          if (validTokens.has(k)) next[k] = v
          else pruned = true
        }
        return pruned ? next : prior
      })
      if (!visible.length) fail('This gateway is no longer available. Choose another task source.')
      // Cap concurrent gateway reads to 3 workers.
      const queue = [...visible]
      const workers = Math.min(3, queue.length)
      await Promise.all(
        Array.from({ length: workers }, async () => {
          while (queue.length && generation.current === tick) {
            const row = queue.shift()!
            await read(row, tick, false)
          }
        }),
      )
    } catch (error) { if (tick === generation.current) fail(errorText(error)) }
  }, [source, read])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let dirty = false
    const schedule = (delay = 300) => {
      if (windowHidden()) {
        dirty = true
        return
      }
      dirty = false
      clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        if (!windowHidden()) void refresh()
        else dirty = true
      }, delay)
    }
    if (!windowHidden()) void refresh()
    else dirty = true
    const stop = window.hq.listen(event => { if (event.kind === 'combinedTasksChanged') schedule(300) })
    const onVisible = () => {
      if (windowHidden()) {
        clearTimeout(timer)
        timer = undefined
        return
      }
      if (dirty) schedule(150)
      else schedule(300)
    }
    onVisibilityChange(onVisible)
    return () => {
      generation.current++
      clearTimeout(timer)
      stop()
      offVisibilityChange(onVisible)
      void window.hq.call('combinedTaskClose', undefined).catch(() => {})
    }
  }, [refresh])
  const navigation: TaskList = { rev: 0, tasks: [], sections: sources.flatMap(row => {
    const snapshot = snapshots[row.token]
    return snapshot?.state === 'online' ? (snapshot.list.sections ?? []).map(section => ({
      ...section, id: listKey(row.id, section.id), name: section.name + ' · ' + row.name,
    })) : []
  }) }
  const selectedList = view.startsWith('list:') ? navigation.sections?.find(section => 'list:' + section.id === view) : undefined
  const heading = selectedList?.name ?? viewTitle(view) ?? 'Choose a list'
  const online = sources.filter(row => snapshots[row.token]?.state === 'online').length
  const nav = <TaskNavigation list={navigation} dates={dates} active={view} busy={false} pending={false} heading={wide ? undefined : heading}
    switchView={select} launch={() => {}} />
  return <div className="combined-tasks">
    {titleSlot && createPortal(<>{wide ? <span>{heading}</span> : nav}
      <Button plain icon={RefreshCw} label={uiText("Refresh combined tasks")} onClick={() => void refresh()} /></>, titleSlot)}
    <div className="combined-tasks-controls">
      <p role="status">{online} of {sources.length} gateways · Read only</p>
      <input type="search" aria-label={uiText("Search combined tasks")} placeholder={uiText("Search tasks")} value={query} onChange={e => search(e.target.value)} />
    </div>
    {error && <p role="alert">{errorWords(error)}</p>}
    <div className="tasks-layout">
      {wide && nav}
      <div className="combined-tasks-results">
        {!sources.length && !error && <p role="status">{uiText("Loading task sources…")}</p>}
        {sources.map(row => {
          const snapshot = snapshots[row.token]
          const list = snapshot?.state === 'online' ? snapshot.list : undefined
          const localList = list?.sections?.find(section => 'list:' + listKey(row.id, section.id) === view)
          const groups = list ? taskGroups(list, localList ? `list:${localList.id}` : view.startsWith('list:') ? 'all' : view,
            query, dates, id => id) : []
          const filteredOut = view.startsWith('list:') && !localList
          return <section className="combined-task-source" key={row.token} aria-label={'Tasks on ' + row.name}>
            <h3>{row.name}</h3>
            {!snapshot || snapshot.state !== 'online' ? <div className="combined-task-status" role="status">
              <span>{snapshot ? status[snapshot.state] : 'Loading tasks…'}</span>
              {snapshot && <button onClick={() => void (snapshot.state === 'unavailable' ? refresh() : read(row, generation.current, true))}>{uiText("Retry")}</button>}
            </div> : filteredOut ? null : groups.length ? groups.map((group, index) => <Section key={index} title={group.label}>
              {group.rows.map(task => <div key={task.id} className={'task-row' + (task.status === 'done' ? ' completed' : '')}>
                <span className="combined-task-state" aria-label={task.status === 'done' ? uiText("Completed") : 'Not completed'}>
                  {task.status === 'done' ? <CircleCheck size={20} /> : <Circle size={20} />}
                </span>
                <button data-task={listKey(row.id, task.id)} disabled={!!opening} onClick={async () => {
                  setOpening(row.token); fail('')
                  try { await window.hq.call('combinedTaskOpen', { token: row.token, id: task.id, rev: task.rev }) }
                  catch (error) { fail(errorText(error)); await read(row, generation.current) }
                  finally { setOpening('') }
                }}>
                  <TaskRowCopy task={task} description={[
                    row.name, task.who !== 'me' && task.bot && (task.who === 'together' ? 'With ' : '') + task.bot,
                    list?.sections?.find(section => section.id === task.section)?.name,
                    task.repeat, ...(task.tags?.map(tag => '#' + tag) ?? []),
                  ].filter(Boolean).join(' · ')} />
                  {task.due && <small className="task-due">{dates.label(task.due)}</small>}
                </button>
              </div>)}
              {(group.more ?? 0) > 0 && group.view && <button onClick={() => select(('list:' + listKey(row.id, group.view!.slice(5))) as TaskView)}>{uiText("Show")} {group.more} {uiText("more")}</button>}
            </Section>) : <p className="combined-task-status">{uiText("No tasks in this view")}</p>}
          </section>
        })}
      </div>
    </div>
  </div>
}
