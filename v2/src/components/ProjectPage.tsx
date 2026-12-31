import { absoluteFolder, wholeDisk } from '../shared/folderPath'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUpDown,
  Bot as BotIcon,
  ChevronDown,
  ChevronRight,
  CodeXml,
  House,
  FolderOpen,
  GitBranch,
  Info,
  Settings,
} from 'lucide-react'
import { language, uiText } from '../shared/localization'
import { stageLabel, stages, stageTitle, type CodingHealth, type Stage } from '../shared/codingPipeline'
import {
  activityFilters,
  projectSort,
  projectSorts,
  type Activity,
  type ProjectFilter,
  type projectPage,
} from '../shared/projectPage'
import { homeProject, projectLabel, type SavedProject } from '../shared/sessionProjects'
import { projectDirectory } from '../shared/projectChats'
import { madeUpFolder } from '../shared/hqProjects'
import { errorText, record, string } from '../shared/identity'
import type { Bot, FolderGrant } from '../shared/types'
import { get, toast, useHQ } from '../store'
import { gatewayScope } from '../sessionReads'
import { folderNote, recheckPulls, usePulls } from '../pullRequests'
import { FolderBrowser } from './FolderBrowser'
import { ProjectReview } from './ProjectReview'
import { ProjectLook } from './SessionMarks'
import { saveView } from './SessionView'
import { projectBotChoice } from './sessionDirectory'
import { Dialog, menuGroups, Section, ViewMenu, type Action } from './ui'

export const isCoding = (prefs: Record<string, unknown>, key: string) =>
  record(prefs.codingProjects)[key] === true

/** Turning it on also links the project's own folder when it is a repository, so its marks appear at once. */
export function setCodingProject(key: string, on: boolean, profile: string) {
  saveView({ codingProjects: { ...record(get().prefs.sessionPrefs.codingProjects), [key]: on } })
  const note = folderNote(gatewayScope(get().host, get().gatewayTabs?.id), key)
  usePulls.setState((s) => ({ notRepository: s.notRepository.filter((item) => item !== note) }))
  if (!on || !absoluteFolder(key) || wholeDisk(key) || get().host?.readOnly) return
  void window.hq.call('projectAutoLink', { profile, project: key }).then(
    (result) => {
      if (result === 'notRepository' && isCoding(get().prefs.sessionPrefs, key))
        usePulls.setState((s) => ({ notRepository: [...s.notRepository, note] }))
      if (result === 'linked') recheckPulls()
    },
    () => {
      /* The project page reports a link it could not check, with Try again. */
    },
  )
}

export function ProjectFiles({ source, close }: { source: FolderGrant; close: () => void }) {
  return (
    <Dialog header className="project-browse" label={uiText('Project files')} onClose={close}>
      <div className="workspace-files">
        <FolderBrowser source={source} back={close} />
      </div>
    </Dialog>
  )
}

/** Bots a new chat here can start with. Another Bot gets a shared folder's project with its first chat. */
export function projectBots(project: Pick<SavedProject, 'key' | 'holders'>, bots: Bot[], saved: string) {
  const holders = new Set(project.holders.map((holder) => holder.profile))
  const eligible = bots.filter((bot) => absoluteFolder(project.key) || holders.has(bot.id))
  const choice =
    saved && eligible.some((bot) => bot.id === saved)
      ? saved
      : projectBotChoice(saved, holders, project.holders[0]?.profile ?? 'ask')
  return { eligible, choice }
}

/** What only an open project's menu offers, before the actions it shares with the lists. */
export function useProjectPageMenu(
  project: SavedProject | undefined,
  bots: Bot[],
  repositories: boolean,
  home?: () => void,
) {
  const [folder, browse] = useState<FolderGrant>()
  const [repository, link] = useState(false)
  const online = useHQ((s) => s.status === 'online')
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  const key = project?.key ?? ''
  const shown = useRef(key)
  shown.current = key
  useEffect(
    () => () => {
      shown.current = ''
    },
    [],
  )
  useEffect(() => {
    browse(undefined)
    link(false)
  }, [key])
  const holder = (choice: string) =>
    project?.holders.find((item) => item.profile === choice) ??
    project?.holders.find((item) => bots.some((bot) => bot.id === item.profile))
  async function files(profile: string, projectId: string) {
    try {
      const grant = await window.hq.call('folderOpen', { profile, projectId })
      if (!grant) return
      if (shown.current === key) browse(grant)
      else await window.hq.call('folderClose', { grant: grant.grant })
    } catch (error) {
      toast(errorText(error))
    }
  }
  const sortAction = (key: string): Action => {
    const sort = projectSort(record(get().prefs.sessionPrefs.projectSorts)[key])
    return {
      label: uiText('Sort'),
      icon: ArrowUpDown,
      sub: projectSorts.map(([id, label]) => ({
        label: uiText(label),
        choice: 'radio' as const,
        checked: sort === id,
        action: () =>
          saveView({ projectSorts: { ...record(get().prefs.sessionPrefs.projectSorts), [key]: id } }),
      })),
    }
  }
  function actions(): Action[] {
    if (home)
      return [sortAction(homeProject), { label: uiText('Home settings…'), icon: Settings, action: home }]
    if (!project) return []
    const prefs = get().prefs.sessionPrefs
    const { eligible, choice } = projectBots(project, bots, string(record(prefs.projectBots)[key]))
    const owner = holder(choice),
      coding = isCoding(prefs, key)
    return menuGroups([
      ...(owner && projectDirectory(owner.item) && !madeUpFolder(key)
        ? [
            {
              label: uiText('Project files'),
              icon: FolderOpen,
              disabled: !online,
              action: () => void files(owner.profile, owner.item.id),
            },
          ]
        : []),
      sortAction(key),
      ...(eligible.length > 1
        ? [
            {
              label: uiText('Default Bot'),
              icon: BotIcon,
              sub: [...eligible.map((bot) => [bot.id, bot.name]), ['ask', uiText('Ask every time')]].map(
                ([id, label]) => ({
                  label,
                  choice: 'radio' as const,
                  checked: choice === id,
                  action: () =>
                    saveView({ projectBots: { ...record(get().prefs.sessionPrefs.projectBots), [key]: id } }),
                }),
              ),
            },
          ]
        : []),
      ...(owner && !madeUpFolder(key)
        ? [
            {
              label: uiText('Coding project'),
              icon: CodeXml,
              choice: 'checkbox' as const,
              checked: coding,
              action: () => setCodingProject(key, !coding, owner.profile),
            },
          ]
        : []),
      ...(coding && repositories && !madeUpFolder(key) && absoluteFolder(key) && !wholeDisk(key)
        ? [{ label: uiText('Repository…'), icon: GitBranch, disabled: !online, action: () => link(true) }]
        : []),
    ])
  }
  const reviewer = holder('')
  const view = (
    <>
      {folder && <ProjectFiles source={folder} close={() => browse(undefined)} />}
      {repository && project && reviewer && (
        <ProjectReview
          project={key}
          profile={reviewer.profile}
          close={() => link(false)}
          folders={project.holders.flatMap((item) => (item.item.folders ?? []).map((entry) => entry.path))}
        />
      )}
    </>
  )
  return { actions, view, openRepository: () => link(true), readOnly }
}

/** The project's name opens the others, so going from one to the next skips the list. */
export function ProjectSwitcher({
  current,
  projects,
  open,
}: {
  current: SavedProject
  projects: SavedProject[]
  open: (key: string) => void
}) {
  if (!projects.some((project) => project.key !== current.key))
    return (
      <span className="ellipsis" title={current.name}>
        {current.name}
      </span>
    )
  return (
    <ViewMenu
      as="span"
      label={uiText('Switch project')}
      title={current.name}
      items={projects.map((project) => ({
        label: projectLabel(project),
        choice: 'radio' as const,
        checked: project.key === current.key,
        leading: project.key === homeProject ? <House size={18} /> : <ProjectLook id={project.key} />,
        action: () => {
          if (project.key !== current.key) open(project.key)
        },
      }))}
    />
  )
}

/** Narrows the page to one Bot's chats. Shown only while there is a choice. */
export function ProjectBotFilter({
  bots,
  chosen,
  pick,
}: {
  bots: Pick<Bot, 'id' | 'name'>[]
  chosen?: Pick<Bot, 'id' | 'name'>
  pick: (id?: string) => void
}) {
  if (bots.length < 2 && !chosen) return null
  return (
    <div className="project-status">
      <ViewMenu
        as="span"
        label={uiText('Filter chats by Bot')}
        title={chosen ? uiText('%@ only').replace('%@', () => chosen.name) : uiText('All Bots')}
        items={[
          { label: uiText('All Bots'), choice: 'radio', checked: !chosen, action: () => pick(undefined) },
          ...bots.map((bot, index) => ({
            label: bot.name,
            choice: 'radio' as const,
            checked: chosen?.id === bot.id,
            divider: !index,
            action: () => pick(bot.id),
          })),
        ]}
      />
    </div>
  )
}

type Counts = ReturnType<typeof projectPage>['counts']
// “New” is also a command elsewhere, so its translation is the word for an unread chat.
const activityLabel = (label: string) =>
  label === 'New' && language !== 'en' ? uiText('Unread') : uiText(label)
export const sectionLabel = activityLabel

/** The number of open chats doubles as the status filter. A coding project shows its four stages instead. */
export function ProjectStatusBar({
  coding,
  counts,
  filter,
  pick,
}: {
  coding: boolean
  counts: Counts
  filter?: ProjectFilter
  pick: (filter?: ProjectFilter) => void
}) {
  if (coding) {
    const chosen = filter && 'stage' in filter ? filter.stage : undefined
    return (
      <div className="segment-strip project-stages" role="group" aria-label={uiText('Filter chats by stage')}>
        {stages.map((stage: Stage) => {
          const count = counts.stages[stage],
            picked = chosen === stage
          const label = `${uiText(stageTitle[stage])}, ${count} ${uiText(count === 1 ? 'chat' : 'chats')}`
          return (
            <button
              key={stage}
              type="button"
              aria-pressed={picked}
              aria-label={label}
              title={label}
              data-stage={stage}
              disabled={!count && !picked}
              onClick={() => pick(picked ? undefined : { stage })}
            >
              <b>{count}</b> {uiText(stageLabel[stage])}
            </button>
          )
        })}
      </div>
    )
  }
  const chosen = filter && 'activity' in filter ? filter.activity : undefined
  const total = `${counts.open} ${uiText(counts.open === 1 ? 'open chat' : 'open chats')}`
  const choice = (id: Activity) =>
    `${activityLabel(activityFilters.find(([item]) => item === id)![1])} (${counts.activity[id]})`
  if (!chosen && !Object.values(counts.activity).some(Boolean))
    return counts.open ? <p className="project-status">{total}</p> : null
  return (
    <div className="project-status">
      <ViewMenu
        as="span"
        label={uiText('Filter chats by status')}
        title={chosen ? choice(chosen) : total}
        items={[
          ...(chosen ? [{ label: uiText('Show all chats'), action: () => pick(undefined) }] : []),
          ...activityFilters.map(([id], index) => ({
            label: choice(id),
            choice: 'radio' as const,
            checked: chosen === id,
            divider: !!chosen && !index,
            disabled: !counts.activity[id] && chosen !== id,
            action: () => pick(chosen === id ? undefined : { activity: id }),
          })),
        ]}
      />
    </div>
  )
}

/** One quiet line, only while pull request tracking needs setup or failed. */
export function CodingNote({
  health,
  readOnly,
  retry,
  repository,
}: {
  health: CodingHealth
  readOnly: boolean
  retry: () => void
  repository: () => void
}) {
  const action =
    health.kind === 'unavailable'
      ? { label: 'Retry', run: retry }
      : health.kind === 'link' && !readOnly
        ? { label: 'Link…', run: repository }
        : health.kind === 'unmatched'
          ? { label: 'Repository…', run: repository }
          : undefined
  return (
    <div className="coding-note" role="status">
      <Info size={14} aria-hidden="true" />
      <span>
        {uiText(health.message)}
        {health.name && ' ' + health.name + '.'}
      </span>
      {action && (
        <button type="button" className="link" onClick={action.run}>
          {uiText(action.label)}
        </button>
      )}
    </div>
  )
}

/** A section of the project page. Done on a coding project starts closed to its count. */
export function ProjectChats({
  title,
  count,
  folds,
  open,
  show,
  children,
}: {
  title: string
  count: number
  folds: boolean
  open: boolean
  show: (open: boolean) => void
  children: ReactNode
}) {
  const shown = open || !folds
  return (
    <Section
      className="project-threads"
      title={
        folds ? (
          <button type="button" className="claw-fold" aria-expanded={open} onClick={() => show(!open)}>
            {open ? (
              <ChevronDown size={13} aria-hidden="true" />
            ) : (
              <ChevronRight size={13} aria-hidden="true" />
            )}
            <span>{title}</span>
            {!open && <small>{count}</small>}
          </button>
        ) : (
          title || undefined
        )
      }
    >
      {shown && children}
    </Section>
  )
}
