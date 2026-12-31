import { absoluteFolder, folderName } from '../shared/folderPath'
import { hasProjects, isHQ } from '../shared/availability'
import { madeUpFolder, projectNameLimit, shownFolder } from '../shared/hqProjects'
import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { useCallback, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  Archive,
  ArchiveRestore,
  ArrowUpDown,
  BellOff,
  Ellipsis,
  FolderMinus,
  MessageSquarePlus,
  Pencil,
  Settings,
  SquarePen,
  Star,
  ArrowDown,
  ArrowUp,
  Palette,
} from 'lucide-react'
import { errorText, record, string } from '../shared/identity'
import { stringList } from '../shared/sync'
import {
  homeProject,
  movedOrder,
  projectFinder,
  projectGroups,
  projectLabel,
  projectStartBot,
  savedProjects,
  type ProjectGroup,
  type SavedProject,
} from '../shared/sessionProjects'
import type { Bot } from '../shared/types'
import { get, modal, openAgent, pref, startDraft, toast, toggle, useHQ } from '../store'
import { useSessionChanges } from '../sessionChanges'
import { invalidateSessionCache } from '../sessionReads'
import { HomeSettings } from './ProjectOptions'
import { ProjectIconPicker } from './ProjectIconPicker'
import { ProjectOrder } from './ProjectOrder'
import { ProjectStart } from './ProjectStart'
import { ProjectLook } from './SessionMarks'
import type { SessionRow } from '../sessionActions'
import { saveView, type SessionProjects } from './SessionView'
import {
  PROJECTS_TTL_MS,
  fetchProjectsList,
  projectBotChoice,
  useDirectory,
  useGatewayScope,
  useProfileResults,
} from './sessionDirectory'
import { anchor, Button, Dialog, Menu, menuGroups, type Action, type MenuPoint } from './ui'

// One list of saved projects for grouping, filters and moves. It shares the
// Projects tab's cache, so switching views does not ask every Bot again.
export function useSavedProjects(profiles: string[], enabled: boolean) {
  const owner = useGatewayScope()
  const membership = useHQ((s) => s.prefs.projectMembership)
  const signature = JSON.stringify([owner, profiles])
  const load = useCallback(
    (profile: string, _signal: AbortSignal, force: boolean) => fetchProjectsList(owner, profile, force),
    [owner],
  )
  const revision = useSessionChanges((s) => s.projects ?? 0)
  const list = useProfileResults(profiles, load, [signature], [revision], enabled, {
    id: 'projects.list',
    domain: 'projects',
    ttlMs: PROJECTS_TTL_MS,
  })
  const all = useMemo(
    () =>
      savedProjects(
        profiles,
        new Map([...(list.value?.results ?? [])].map(([profile, value]) => [profile, value.projects])),
      ),
    [list.value, signature],
  )
  // An archived project still owns its chats, but no list, filter or move offers it.
  const archived = useHQ((s) => s.prefs.sessionPrefs.archivedProjects)
  const projects = useMemo(() => {
    const hidden = new Set(stringList(archived))
    return hidden.size ? all.filter((project) => !hidden.has(project.key)) : all
  }, [all, archived])
  const find = useMemo(() => projectFinder(all, membership), [all, membership])
  return {
    projects,
    all,
    find,
    loading: enabled && list.pending && !list.value,
    ready: !!list.value,
    failures: list.value?.failures ?? [],
    reload: list.reload,
  }
}
export type SavedProjectList = ReturnType<typeof useSavedProjects>

export function projectsChanged() {
  invalidateSessionCache({ domain: 'projects' })
  useSessionChanges.setState((s) => ({ projects: (s.projects ?? 0) + 1, version: s.version + 1 }))
}

const looks = (key: string) => (key === homeProject ? undefined : <ProjectLook id={key} />)

// The project is only created. Turning it on as a filter would show an empty list.
export function newProjectAction(bots: Bot[], picked?: string): Action {
  const create = (profile: string) => () => openAgent('projects', 'new', profile)
  const disabled = !!get().host?.readOnly || !bots.length
  // A project of HQ's own Bots is there for all of them, so there is no Bot to choose.
  if (isHQ(get().host))
    return { label: uiText('New project…'), divider: true, disabled, action: () => modal('newProject') }
  const bot = bots.find((item) => item.id === picked) ?? (bots.length === 1 ? bots[0] : undefined)
  return {
    label: uiText('New project…'),
    divider: true,
    disabled,
    ...(bot
      ? { action: create(bot.id) }
      : { sub: bots.map((item) => ({ label: item.name, action: create(item.id) })) }),
  }
}

export function projectFilter(
  list: SavedProjectList,
  chosen: string[],
  change: (next: string[]) => void,
  create: Action,
): Action {
  const known = new Set(list.projects.map((project) => project.key))
  const row = (key: string, label: string) => ({
    label,
    leading: looks(key),
    choice: 'checkbox' as const,
    checked: chosen.includes(key),
    action: () => change(toggle(chosen, key)),
  })
  return {
    label: uiText('Project filter'),
    sub: list.loading
      ? [{ label: uiText('Loading projects…'), disabled: true }]
      : [
          ...list.projects.map((project) => row(project.key, projectLabel(project))),
          ...(list.projects.length ? [row(homeProject, uiText('Home'))] : []),
          // A project removed elsewhere can still be cleared here.
          ...chosen
            .filter((key) => key !== homeProject && !known.has(key))
            .map((key) => row(key, madeUpFolder(key) ? uiText('Deleted project') : folderName(key))),
          ...(list.failures.length
            ? [{ label: uiText('Some Bots couldn’t load projects.'), disabled: true }]
            : []),
          { ...create, divider: list.projects.length > 0 || chosen.length > 0 },
        ],
  }
}

type GroupRow = {
  time: number
  waiting?: boolean
  attention?: boolean
  busy?: boolean
  unread?: boolean
  row: { running: boolean; unread?: boolean }
}
export function groupSummary(
  rows: GroupRow[],
  suffix: string | undefined,
  updated: (time: number) => string,
) {
  if (rows.some((row) => row.waiting || row.attention)) return uiText('Waiting for you')
  const running = rows.filter((row) => row.busy || row.row.running).length
  if (running) return running + ' ' + uiText('running')
  const unread = rows.filter((row) => row.unread || row.row.unread).length
  if (unread) return unread + ' ' + uiText('unread')
  if (suffix) return suffix
  if (!rows.length) return uiText('No chats yet')
  const latest = Math.max(...rows.map((row) => row.time))
  return latest > 0 ? uiText('Updated') + ' ' + updated(latest) : ''
}

export function ProjectGroupTitle({
  group,
  summary,
}: {
  group: Pick<ProjectGroup<unknown>, 'key' | 'project' | 'waiting'>
  summary: string
}) {
  const muted = useHQ((s) => record(s.prefs.sessionPrefs.projectNotify)[group.key] === 'mute')
  return (
    <span className="project-group" data-project-group={group.key}>
      {looks(group.key)}
      <span className="project-group-name ellipsis" title={shownFolder(group.key) ? group.key : undefined}>
        {group.project?.name ?? uiText('Home')}
      </span>
      {muted && <BellOff size={13} role="img" aria-label={uiText('Project muted')} />}
      {summary && <small className={group.waiting ? 'needs-you' : undefined}>{summary}</small>}
    </span>
  )
}

// `missed` names Bots whose projects could not be read, so their copy would stay.
type Edit = { kind: 'icon' | 'rename' | 'remove' | 'settings'; project: SavedProject; missed?: string[] }
export function EditProject({
  edit,
  close,
  removed,
}: {
  edit: Edit
  close: () => void
  removed?: (key: string) => void
}) {
  const { project, kind, missed = [] } = edit
  // One project for every Bot, kept once.
  const single = madeUpFolder(project.key)
  const [name, type] = useState(project.name)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  if (kind === 'icon') return <ProjectIconPicker id={project.key} name={project.name} close={close} />
  if (kind === 'settings') return <HomeSettings id={project.key} project close={close} />
  const rename = kind === 'rename'
  const ready = !busy && (!rename || (!!name.trim() && name.trim() !== project.name.trim()))
  async function save() {
    if (!ready) return
    wait(true)
    fail('')
    try {
      for (const { profile, item } of single ? project.holders.slice(0, 1) : project.holders) {
        if (rename) await window.hq.rpc(profile, 'projects.update', { id: item.id, name: name.trim() })
        else await window.hq.rpc(profile, 'projects.delete', { id: item.id })
      }
      flushSync(close)
      if (!rename) {
        toast(uiText('Removed') + ' ' + project.name)
        removed?.(project.key)
      }
    } catch (e) {
      fail(
        uiText(rename ? 'Couldn’t rename project.' : 'Couldn’t remove saved project.') +
          ' ' +
          errorWords(errorText(e)),
      )
      wait(false)
    } finally {
      // One Bot may have accepted the change before another refused it.
      projectsChanged()
    }
  }
  return (
    <Dialog
      header
      onClose={() => {
        if (!busy) close()
      }}
      label={rename ? uiText('Rename project') : uiText('Remove saved project?')}
      footer={
        <>
          <button className="secondary" disabled={busy} onClick={close}>
            {uiText('Cancel')}
          </button>
          <button
            className={rename ? 'primary' : 'secondary danger'}
            disabled={!ready}
            onClick={() => void save()}
          >
            {rename ? uiText('Save') : uiText('Remove saved project')}
          </button>
        </>
      }
    >
      <div className="dialog-body">
        {rename ? (
          <input
            className="field"
            data-focus
            aria-label={uiText('Project name')}
            value={name}
            maxLength={single ? projectNameLimit : 96}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void save()
            }}
          />
        ) : (
          <>
            <strong>{project.name}</strong>
            {shownFolder(project.key) && <p className="project-path">{project.key}</p>}
            {missed.length > 0 && (
              <p role="status">
                {uiText('Some Bots couldn’t load projects.')} {missed.map((id) => '@' + id).join(', ')}
              </p>
            )}
            {!single && project.holders.length > 1 && <p>{uiText('It is removed for every Bot that has it.')}</p>}
            <p>
              {uiText(
                single
                  ? 'Its chats are kept. They will show under Home instead.'
                  : 'Its chats and its folder are kept. Chats still in the folder will show under Home instead.',
              )}
            </p>
          </>
        )}
        {error && (
          <p role="alert" className="error">
            {errorWords(error)}
          </p>
        )}
      </div>
    </Dialog>
  )
}

export function archiveProject(key: string, name: string, on: boolean) {
  const { sessionPrefs, sessionFilters } = get().prefs
  const keys = stringList(sessionPrefs.archivedProjects).filter((item) => item !== key)
  saveView({ archivedProjects: on ? [...keys, key] : keys })
  // Filtering by a project that left the list would show nothing.
  const chosen = stringList(sessionFilters?.projects)
  if (on && chosen.includes(key))
    pref({
      sessionFilters: {
        states: [],
        folders: [],
        ...sessionFilters,
        projects: chosen.filter((item) => item !== key),
      },
    })
  toast(uiText(on ? 'Archived' : 'Unarchived') + ' ' + name)
}

type Target = {
  key: string
  project?: SavedProject
  favorite: boolean
  // Projects in the order on screen, and the ones this one can trade places with.
  shown: string[]
  lane: string[]
  times: ReadonlyMap<string, number>
}

// One menu for a project wherever it is listed: the Projects tab, a group's
// heading and the project's own page.
// `extra` holds what only an open project offers. `gone` runs when a project was archived or removed here.
export function useProjectGroupActions(
  bots: Bot[],
  workspace: boolean,
  projects: SavedProject[],
  gone?: (key: string) => void,
  missed?: () => string[],
) {
  const [menu, open] = useState<{ at: MenuPoint; target: Target; extra?: Action[] }>()
  const [edit, change] = useState<Edit>()
  const [starting, ask] = useState<{ project: SavedProject; adding?: string }>()
  const [ordering, order] = useState<ReadonlyMap<string, number>>()
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  const recording = useHQ((s) => !!s.recording)
  const holdersOf = (project: SavedProject) =>
    project.holders.filter((holder) => bots.some((bot) => bot.id === holder.profile))
  const start = (project: SavedProject, profile: string) => {
    const holder = holdersOf(project).find((item) => item.profile === profile)
    if (holder)
      startDraft(profile, '', { id: holder.item.id, name: holder.item.name, key: project.key }, workspace)
  }
  // The project's Bot answers at once. Without one, or when that Bot does not
  // have the project yet, the Bot list opens.
  // `picked` is the one Bot the list or the page is narrowed to.
  function startChat(project: SavedProject, picked?: string) {
    const own = holdersOf(project).map((holder) => holder.profile)
    const bot =
      picked && (own.includes(picked) || absoluteFolder(project.key))
        ? picked
        : projectStartBot(
            string(record(get().prefs.sessionPrefs.projectBots)[project.key]),
            own,
            absoluteFolder(project.key) ? bots.map((item) => item.id) : own,
          )
    if (bot && own.includes(bot)) start(project, bot)
    else ask({ project, adding: bot })
  }
  function items({ key, project, favorite, shown, lane, times }: Target, extra: Action[] = []): Action[] {
    const p = get().prefs.sessionPrefs
    const archived = stringList(p.archivedProjects).includes(key)
    const holders = project ? holdersOf(project) : []
    const move = (offset: number): Action => {
      const index = lane.indexOf(key)
      return {
        label: offset < 0 ? uiText('Move up') : uiText('Move down'),
        icon: offset < 0 ? ArrowUp : ArrowDown,
        disabled: index + offset < 0 || index + offset >= lane.length,
        action: () =>
          saveView({
            projectOrder: movedOrder(
              stringList(get().prefs.sessionPrefs.projectOrder),
              shown,
              lane,
              key,
              offset,
            ),
          }),
      }
    }
    const newChat = (project: SavedProject): Action[] => {
      // A chat started in an archived project would leave the list at once.
      const disabled = readOnly || recording || archived || !holders.length
      if (workspace)
        return [
          { label: uiText('New chat'), icon: SquarePen, disabled, action: () => startChat(project) },
          ...(bots.length > 1
            ? [
                {
                  label: uiText('New chat with…'),
                  icon: MessageSquarePlus,
                  disabled,
                  action: () => ask({ project }),
                },
              ]
            : []),
        ]
      const choice = projectBotChoice(
        string(record(p.projectBots)[key]),
        new Set(holders.map((holder) => holder.profile)),
        holders[0]?.profile ?? 'ask',
      )
      return [
        {
          label: uiText('New chat'),
          icon: SquarePen,
          disabled,
          ...(choice === 'ask' && holders.length > 1
            ? {
                sub: holders.map((holder) => ({
                  label: bots.find((bot) => bot.id === holder.profile)!.name,
                  action: () => start(project, holder.profile),
                })),
              }
            : { action: () => start(project, choice === 'ask' ? holders[0]?.profile : choice) }),
        },
      ]
    }
    return menuGroups(
      project ? newChat(project) : [],
      extra,
      archived
        ? []
        : [
            {
              label: favorite ? uiText('Unfavorite') : uiText('Favorite'),
              icon: Star,
              action: () =>
                saveView({
                  favoriteProjects: toggle(stringList(get().prefs.sessionPrefs.favoriteProjects), key),
                }),
            },
            ...(lane.length > 1 ? [move(-1), move(1)] : []),
            ...(projects.length > 1
              ? [{ label: uiText('Reorder projects…'), icon: ArrowUpDown, action: () => order(times) }]
              : []),
          ],
      project
        ? [
            {
              label: uiText('Icon and color…'),
              icon: Palette,
              action: () => change({ kind: 'icon', project }),
            },
            {
              label: uiText('Project settings…'),
              icon: Settings,
              disabled: !holders.length,
              action: () =>
                madeUpFolder(key)
                  ? change({ kind: 'settings', project })
                  : openAgent('projects', 'view:' + holders[0].item.id, holders[0].profile),
            },
            {
              label: uiText('Rename project…'),
              icon: Pencil,
              disabled: readOnly,
              action: () => change({ kind: 'rename', project }),
            },
          ]
        : [],
      project
        ? [
            {
              label: archived ? uiText('Unarchive project') : uiText('Archive project'),
              icon: archived ? ArchiveRestore : Archive,
              action: () => {
                archiveProject(key, project.name, !archived)
                if (!archived) gone?.(key)
              },
            },
            {
              label: uiText('Remove saved project…'),
              icon: FolderMinus,
              danger: true,
              disabled: readOnly,
              action: () => change({ kind: 'remove', project, missed: missed?.() }),
            },
          ]
        : [],
    )
  }
  const show = (at: MenuPoint, target: Target, extra?: Action[]) =>
    open(menu ? undefined : { at, target, extra })
  // Favorites and waiting projects keep their place above the rest. Reorder
  // only among the projects that share it.
  const action = (group: ProjectGroup<unknown>, groups: ProjectGroup<unknown>[]) => (
    <>
      <small>{group.entries.length}</small>
      <Button
        plain
        size={15}
        icon={Ellipsis}
        aria-haspopup="menu"
        label={uiText('Project actions') + ': ' + (group.project?.name ?? uiText('Home'))}
        onClick={(e) => show(anchor(e, false, true), projectTarget(group, groups))}
      />
    </>
  )
  const view = (
    <>
      {menu && <Menu at={menu.at} items={items(menu.target, menu.extra)} close={() => open(undefined)} />}
      {edit && <EditProject edit={edit} close={() => change(undefined)} removed={gone} />}
      {starting && <ProjectStart {...starting} bots={bots} close={() => ask(undefined)} />}
      {ordering && (
        <ProjectOrder
          close={() => order(undefined)}
          projects={[
            ...projects.map((project) => ({ key: project.key, name: projectLabel(project) })),
            { key: homeProject, name: uiText('Home') },
          ].map((item) => ({ ...item, time: ordering.get(item.key) ?? 0 }))}
        />
      )}
    </>
  )
  return { action, show, startChat, reorder: order, view }
}

export function projectTarget(
  group: Omit<ProjectGroup<unknown>, 'entries'>,
  groups: Omit<ProjectGroup<unknown>, 'entries'>[],
): Target {
  return {
    key: group.key,
    project: group.project,
    favorite: group.favorite,
    shown: groups.map((item) => item.key),
    lane: groups
      .filter((item) => item.favorite === group.favorite && item.waiting === group.waiting)
      .map((item) => item.key),
    times: new Map(groups.map((item) => [item.key, item.time])),
  }
}

type ProjectEntry = GroupRow & { bot?: { id: string }; row: SessionRow; main?: boolean; isMain?: boolean }
// Grouping and filtering use the same mapping, so a chat is never listed
// under one project and filtered as another. Projects load when first needed.
export function useSessionProjects<T extends ProjectEntry>(
  bots: Bot[],
  {
    visible,
    workspace,
    picked,
  }: {
    visible: boolean
    workspace: boolean
    picked?: string
  },
) {
  const claw = useHQ((s) => !hasProjects(s.host))
  const p = useHQ((s) => s.prefs.sessionPrefs)
  const grouping = useHQ((s) => !s.prefs.flatSessions) && p.groupBy === 'project' && !claw
  const saved = useHQ((s) => s.prefs.sessionFilters?.projects)
  const chosen = useMemo(() => (claw ? [] : stringList(saved)), [claw, saved])
  const [open, opened] = useState(false)
  const roster = useDirectory()
  const archived = useMemo(
    () => new Set(claw ? [] : stringList(p.archivedProjects)),
    [claw, p.archivedProjects],
  )
  const list = useSavedProjects(
    roster.profiles,
    visible && !claw && (open || grouping || chosen.length > 0 || archived.size > 0),
  )
  const actions = useProjectGroupActions(
    roster.bots,
    workspace,
    list.projects,
    undefined,
    () => list.failures,
  )
  const drawn = useRef<ProjectGroup<T>[]>([])
  const { find, projects, loading } = list
  const keyOf = useCallback((entry: T) => find(entry.bot?.id ?? picked ?? '', entry.row), [find, picked])
  // Chats of an archived project leave the list with it. Search still finds
  // them, and a Bot's main chat always stays.
  const current = useCallback(
    (entries: T[]) =>
      archived.size && list.ready
        ? entries.filter((entry) => entry.main || entry.isMain || !archived.has(keyOf(entry)))
        : entries,
    [archived, keyOf, list.ready],
  )
  const groups = (entries: T[], empty: boolean): ProjectGroup<T>[] =>
    (drawn.current = projectGroups(
      entries,
      (entry) => {
        const key = keyOf(entry)
        return archived.has(key) ? homeProject : key
      },
      projects,
      {
        order: stringList(p.projectOrder),
        favorites: stringList(p.favoriteProjects),
        empty,
      },
    ).filter(
      (group) =>
        group.entries.length || !picked || group.project?.holders.some((holder) => holder.profile === picked),
    ))
  const filters: SessionProjects<T> | undefined = claw
    ? undefined
    : {
        chosen,
        loading,
        keyOf,
        opened,
        reorder:
          grouping && projects.length > 1
            ? () => actions.reorder(new Map(drawn.current.map((group) => [group.key, group.time])))
            : undefined,
        filter: projectFilter(
          list,
          chosen,
          (next) =>
            pref({
              sessionFilters: { states: [], folders: [], ...get().prefs.sessionFilters, projects: next },
            }),
          newProjectAction(bots, picked),
        ),
      }
  return {
    ...list,
    ...actions,
    keyOf,
    filters,
    grouping,
    groups,
    current,
    active: grouping || chosen.length > 0,
  }
}
