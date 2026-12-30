import { computerWords } from '../../computerText'
import { folderName } from '../../shared/folderPath'
import { useSessionChanges } from '../../sessionChanges'
import { uiText } from '../../shared/localization'
import { windowHidden, onVisibilityChange, offVisibilityChange } from '../../windowVisibility'
import { startVisibleInterval } from '../../useVisibleInterval'
import { inboxPage } from '../../shared/inbox'
import {ordinaryChat} from '../../shared/sessionVisibility'
import { useState, useEffect, useMemo, useRef } from 'react'
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Check,
  Folder,
  FolderMinus,
  FolderPlus,
  Inbox as Tray,
  MessageSquare,
  PenLine,
  Plus,
  Star,
  X,
} from 'lucide-react'
import {markDelivery} from '../../deliveries'
import { get, navigate, pref, selectBot, toast, useHQ,openDelivery } from '../../store'
import { matchWords } from '../../shared/agent'
import {alertsOn} from '../../shared/notifications'
import { isRemote } from '../../shared/availability'
import { millis } from '../../shared/identity'
import { projectPage } from '../../sessionPage'
import { projectKey } from '../../shared/projectChats'
import { automaticFolder } from '../../shared/projectFolder'
import { projectHolders, type SavedProject } from '../../shared/sessionProjects'
import { stringList } from '../../shared/sync'
import { ProjectOptions } from '../ProjectOptions'
import { GatewayFolderPicker } from '../GatewayFolderPicker'
import { DIRECTORY_CONCURRENCY, collect, fetchProjectsList, invalidateSessionCache, readProjectsSwr, useDirectory, useGatewayScope, writeProjectsSwr } from '../sessionDirectory'
import { archiveProject, EditProject } from '../SavedProjects'
import { ProjectLook } from '../SessionMarks'
import { NewProjectLook, saveNewLook } from '../ProjectIconPicker'
import { Face, faceSize } from '../Face'
import { navigationIcons } from '../NavigationIcon'
import type { ProjectInfo } from '../../../vendor/hermes/gateway-contract.generated'
import type { FeatureProps } from './AgentHub'
import { Button, Feedback, Row, Section, Spinner, Toggle, useResource } from '../ui'
import { AgentSearch } from './Config'
import { ProjectBots } from './ProjectBots'
import { Refresh, useAction } from './Workspace'

export function Inbox({ bot, leave, openJobs }: FeatureProps & { openJobs?: () => void }) {
  const profile = bot.id
  const list = useResource(async () => inboxPage(await window.hq.rpc(profile, 'inbox.list', { limit: 200 }), profile), [profile])
  const readOnly=useHQ(s=>s.host?.readOnly)
  const alerts = useHQ((s) => !!s.prefs.inboxAlerts[profile])
  const enabled = useHQ((s) => alertsOn(s.prefs,profile,'inbox') && !bot.hidden)
  const [unread, only] = useState(false)
  useEffect(() => {
    let timer: number | undefined
    let dirty = false
    let lastFocus = Date.now()
    // Focus and visibility can arrive together just after opening Inbox.
    const schedule = (delay: number) => {
      window.clearTimeout(timer)
      if (windowHidden()) {
        dirty = true
        return
      }
      dirty = false
      timer = window.setTimeout(list.reload, delay)
    }
    const onFocus = () => {
      if (windowHidden()) return
      if (!dirty && Date.now() - lastFocus < 15_000) return
      lastFocus = Date.now()
      schedule(150)
    }
    const onVisible = () => {
      if (windowHidden()) {
        window.clearTimeout(timer)
        timer = undefined
        return
      }
      if (dirty || Date.now() - lastFocus >= 15_000) {
        lastFocus = Date.now()
        schedule(150)
      }
    }
    const stopPoll = startVisibleInterval(() => schedule(150), 30000, { runOnVisible: false })
    window.addEventListener('focus', onFocus)
    onVisibilityChange(onVisible)
    const stop = window.hq.listen((ev) => {
      if (ev.kind === 'refresh' && ev.profile === profile && ev.jobs) {
        schedule(700)
      }
    })
    return () => {
      stop()
      stopPoll()
      window.removeEventListener('focus', onFocus)
      offVisibilityChange(onVisible)
      window.clearTimeout(timer)
    }
  }, [profile])
  const action = useAction()
  const rows = list.value?.items.filter((r) => !unread || r.unread)
  return (
    <>
      <div className="agent-actions">
        <small>{uiText("Results from your scheduled jobs")}</small>
        <button className="secondary" onClick={openJobs || (() => leave(() => navigate('jobs', profile)))}>
          {uiText("Manage jobs")}
        </button>
        <Refresh label={uiText("inbox")} refresh={list.reload} />
      </div>
      <Row
        detail={
          !enabled
            ? 'Paused while notifications are off or this Bot is muted or hidden.'
            : computerWords('On this Mac while HQ is open in the background.')
        }
        right={
          <Toggle
            label={uiText("Inbox notifications")}
            on={alerts}
            change={(on) => {
              const inboxAlerts = { ...get().prefs.inboxAlerts }
              if (on) inboxAlerts[profile] = Date.now()
              else delete inboxAlerts[profile]
              pref({ inboxAlerts })
            }}
          />
        }
      >
        {uiText("Inbox notifications")}
      </Row>
      <Feedback {...list} />
      {action.feedback}
      {list.value && (
        <div className="agent-pills">
          <button aria-pressed={!unread} onClick={() => only(false)}>
            {uiText("All deliveries")}
          </button>
          <button aria-pressed={unread} onClick={() => only(true)}>
            Unread ({list.value.unread_count})
          </button>
        </div>
      )}
      {rows && !rows.length && (
        <div className="agent-empty">
          <Tray size={24} />
          {unread ? uiText("You’re caught up.") : uiText("No jobs have delivered results here yet.")}
        </div>
      )}
      {rows?.map((row) => (
        <div className="inbox-row" key={row.session_id}>
          <button
            className="inbox-item"
            disabled={action.busy}
            onClick={() =>
              leave(()=>void openDelivery(profile,row.session_id,row.unread))
            }
          >
            <span>
              {row.unread && <span className="edit-mark" />}
              {row.job_name || uiText("Job")}
            </span>
            <small>{row.preview || uiText("Open conversation")}</small>
            <small>{row.running ? uiText("Running now") : new Date(millis(row.delivered_at)).toLocaleString()}</small>
          </button>
          <button
            className="secondary"
            disabled={readOnly||action.busy}
            onClick={()=>void action.run(async()=>{
              try{await markDelivery(profile,row.session_id,row.unread)}
              finally{list.reload()}
            })}
          >
            {row.unread ? uiText("Mark read") : uiText("Mark unread")}
          </button>
        </div>
      ))}
    </>
  )
}

function ProjectDetails({ bot, item, open }: { bot: FeatureProps['bot']; item: ProjectInfo; open: (sid: string) => void }) {
  const id = item.id
  const profile = bot.id
  const faces = useHQ(s => s.prefs.sessionFaces !== false)
  const [limit, more] = useState(24)
  const result = useResource(
    () => projectPage(profile, id, limit),
    [id, profile, limit],
  )
  const p = result.value?.project
  const sessions = useMemo(() => result.value?.chats.filter(ordinaryChat) ?? [], [result.value])
  return (
    <>
      {!item.archived && <ProjectOptions item={item} profile={profile} folders={p?.repos?.flatMap(repo => repo.path ? [repo.path] : []) ?? []} />}
      <Section title={uiText("Project conversations")}>
        <Feedback {...result} />
        {result.value && !sessions.length && <Row>{uiText("No conversations in this project yet.")}</Row>}
        {sessions.map((s) => (
          <Row
            icon={MessageSquare}
            leading={faces ? <Face bot={bot} size={faceSize.inline} still /> : undefined}
            key={s.id}
            detail={s.preview?.slice(0, 130) || s.model}
            action={() => open(s.id)}
          >
            {s.title || uiText("Untitled chat")}
          </Row>
        ))}
        {result.value?.more && limit < 500 && <Row action={() => more((n) => n + 50)}>{uiText("Show more")}</Row>}
      </Section>
    </>
  )
}
type Edit = { name: string; description: string; paths: string[]; look?: Record<string, unknown>; id?: string }
export function Projects({ bot, leave, go, protect,query:initialProject }: FeatureProps) {
  const profile = bot.id
  const owner = useGatewayScope()
  const remote = useHQ((s) => isRemote(s.host))
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  const [picking, pick] = useState(false)
  const forceList = useRef(false)
  const list = useResource(async () => {
    const force = forceList.current
    forceList.current = false
    const res = await fetchProjectsList(owner, profile, force)
    writeProjectsSwr(owner, profile, res)
    return res
  }, [owner, profile], true)
  const swrFallback = useMemo(() => {
    if (list.value) return undefined
    const cached = readProjectsSwr(owner)?.[profile]
    return cached ? { projects: cached.projects, active_id: cached.active_id ?? undefined } : undefined
  }, [owner, profile, list.value])
  const listValue = list.value ?? swrFallback
  const reloadProjects = () => {
    forceList.current = true
    invalidateSessionCache({ scope: owner, profile, domain: 'projects' })
    useSessionChanges.setState(s => ({ projects: (s.projects ?? 0) + 1 }))
    list.reload()
  }
  const [selected, show] = useState(initialProject?.startsWith('view:')?initialProject.slice(5):'')
  const [draft, edit] = useState<Edit|undefined>(initialProject==='new'?{name:'',description:'',paths:[]}:undefined)
  useEffect(() => {
    if (draft && (draft.name || draft.description || draft.paths.length || Object.values(draft.look ?? {}).some(value => value !== undefined))) protect('project')
    return () => protect()
  }, [draft, protect])
  const [query, type] = useState('')
  const [archived, archive] = useState(false)
  const { profiles } = useDirectory()
  const [removing, removeProject] = useState<{ project: SavedProject; missed: string[] }>()
  // The iPhone keeps archived projects in the synced list. Hermes’ own switch
  // still counts here for a project archived by an earlier version.
  const archivedKeys = useHQ((s) => s.prefs.sessionPrefs.archivedProjects)
  const isArchived = useMemo(() => {
    const keys = new Set(stringList(archivedKeys))
    return (p: ProjectInfo) => !!p.archived || keys.has(projectKey(p, profile))
  }, [archivedKeys, profile])
  const [remove, confirm] = useState('')
  const action = useAction()
  const current = listValue?.projects.find((p) => p.id === selected)
  const rows = useMemo(
    () =>
      listValue?.projects.filter(
        (p) =>
          isArchived(p) === archived &&
          matchWords([p.name, p.slug, p.description, p.primary_path].join(' '), query),
      ),
    [listValue, archived, query, isArchived],
  )
  function save() {
    if (!draft || !draft.name.trim()) return
    const { name, description, id, paths, look } = draft
    void action.run(async () => {
      const before = id ? list.value?.projects.find((p) => p.id === id) : undefined
      // The new name goes to every Bot that has this project, as on iPhone. This Bot's own copy comes last, so a
      // refusal elsewhere leaves the old name here to try again from.
      if (before && before.name !== name.trim()) await renameCopies(projectKey(before, profile), name.trim())
      const response = id
        ? await window.hq.rpc(profile, 'projects.update', {
            id,
            name: name.trim(),
            description: description.trim(),
          })
        : paths.length ? await window.hq.rpc(profile, 'projects.create', {
            name: name.trim(),
            description: description.trim(),
            folders: paths,
            use: false,
          })
          // A project holds chats by folder, so without one HQ makes it, as the iPhone does.
          : { project: await window.hq.call('createProject', { profile, name: name.trim(), description: description.trim() }) }
      if (!response.project) throw new Error('Hermes could not verify this project.')
      if (!id && look) saveNewLook(projectKey(response.project, profile), look)
      edit(undefined)
      show(response.project.id)
      type('')
      archive(false)
      reloadProjects()
    })
  }
  async function renameCopies(key: string, name: string) {
    const { lists, missed } = await copies(key)
    for (const { profile: other, item } of lists)
      if (other !== profile) await window.hq.rpc(other, 'projects.update', { id: item.id, name })
    if (missed.length) toast(uiText('Some Bots couldn’t load projects.') + ' ' + missed.map((other) => '@' + other).join(', '))
  }
  // Every Bot's own copy of a project, and the Bots that did not answer.
  async function copies(key: string) {
    const found = await collect(profiles, (other) => fetchProjectsList(owner, other, true), undefined, undefined, { concurrency: DIRECTORY_CONCURRENCY })
    return { lists: projectHolders(key, new Map([...found.results].map(([other, value]) => [other, value.projects]))),
      missed: found.failures.filter((other) => other !== profile) }
  }
  function folders() {
    if (remote) return pick(true)
    void action.run(async () => {
      const picked = await window.hq.call('pick', { folder: true, showHidden: true })
      await add(picked.flatMap((f) => (f.path ? [f.path] : [])))
    })
  }
  async function add(paths: string[], name = '') {
      if (draft) edit({ ...draft, name: draft.name.trim() ? draft.name : name, paths: [...new Set([...draft.paths, ...paths])] })
      else if (selected && paths.length) {
        try {
          for (const path of paths)
            await window.hq.rpc(profile, 'projects.add_folder', { id: selected, path })
        } finally {
          reloadProjects()
        }
      }
  }
  function view(p?: ProjectInfo) {
    show(p?.id || '')
    confirm('')
    action.reset()
    edit(undefined)
  }
  const active = current?.id === listValue?.active_id
  const hidden = !!current && isArchived(current)
  function setArchived(item: ProjectInfo, on: boolean) {
    archiveProject(projectKey(item, profile), item.name, on)
    archive(on)
    view()
  }
  // The project leaves every Bot that has it, so find them all before asking.
  function askRemove(item: ProjectInfo) {
    void action.run(async () => {
      const key = projectKey(item, profile)
      const { lists: others, missed } = await copies(key)
      const holders = others.some((holder) => holder.profile === profile && holder.item.id === item.id) ? others : [{ profile, item }, ...others]
      removeProject({ project: { key, name: item.name, holders }, missed })
    })
  }
  return (
    <>
      <div className="agent-actions">
        {selected || draft ? (
          <button className="secondary" data-page-back onClick={() => (draft ? edit(undefined) : view())}>
            <ArrowLeft size={14} />
            {uiText("Back")}
          </button>
        ) : (
          <small>Multi-folder workspaces for {bot.name}</small>
        )}
        <span className="spacer" />
        <Refresh label={uiText("projects")} refresh={reloadProjects} />
        {!draft && !selected && (
          <button className="primary" onClick={() => edit({ name: '', description: '', paths: [] })}>
            <Plus size={15} />
            {uiText("New project")}
          </button>
        )}
      </div>
      <Feedback {...list} />
      {action.feedback}
      {removing && (
        <EditProject edit={{ kind: 'remove', ...removing }} close={() => removeProject(undefined)}
          removed={() => { view(); reloadProjects() }} />
      )}
      {picking && (
        <GatewayFolderPicker profile={profile} from={draft?.paths.at(-1)} close={() => pick(false)}
          choose={(page) => void action.run(() => add([page.path], page.path === '/' ? '' : page.name.slice(0, 96)))} />
      )}
      {draft ? (
        <div className="agent-form">
          <h3>{draft.id ? uiText("Edit project") : uiText("New project")}</h3>
          <input
            className="field"
            autoFocus
            aria-label={uiText("Project name")}
            value={draft.name}
            placeholder={uiText("Project name")}
            maxLength={96}
            onChange={(e) => edit({ ...draft, name: e.target.value })}
          />
          <textarea
            className="field"
            aria-label={uiText("Project description")}
            placeholder={uiText("Description (optional)")}
            value={draft.description}
            onChange={(e) => edit({ ...draft, description: e.target.value })}
          />
          {!draft.id &&
            draft.paths.map((path) => (
              <Row
                key={path}
                icon={Folder}
                right={
                  <Button
                    plain
                    icon={X}
                    label={'Remove ' + path}
                    onClick={() => edit({ ...draft, paths: draft.paths.filter((p) => p !== path) })}
                  />
                }
              >
                {path}
              </Row>
            ))}
          {!draft.id && !draft.paths.length && (
            <Row icon={Folder} detail={uiText("A project holds the chats in its folder on the gateway computer. Choose none to make a new one.")}>
              {draft.name.trim() ? automaticFolder(draft.name.trim()) : uiText("Folder (optional)")}
            </Row>
          )}
          {!draft.id && <NewProjectLook name={draft.name} draft={{ look: draft.look ?? {}, change: (look) => edit({ ...draft, look }) }} />}
          <div className="agent-actions">
            {!draft.id && (
              <button className="secondary" onClick={folders} disabled={action.busy}>
                <FolderPlus size={14} />
                {uiText("Choose folders")}
              </button>
            )}
            <button className="primary" disabled={action.busy || !draft.name.trim()} onClick={save}>
              {action.busy ? <Spinner /> : draft.id ? uiText("Save project") : uiText("Create project")}
            </button>
          </div>
        </div>
      ) : current ? (
        <>
          <Section title={uiText("Workspace")}>
            <Row
              leading={<ProjectLook id={projectKey(current, profile)} />}
              detail={current.description || current.slug}
              right={
                <Button
                  icon={PenLine}
                  label={uiText("Edit project")}
                  plain
                  onClick={() =>
                    edit({
                      id: current.id,
                      name: current.name,
                      description: current.description || '',
                      paths: [],
                    })
                  }
                />
              }
            >
              {current.name}
            </Row>
            {!hidden && (
              <Row
                action={() =>
                  void action.run(async () => {
                    await window.hq.rpc(profile, 'projects.set_active', { id: active ? null : current.id })
                    reloadProjects()
                  })
                }
                right={active ? <Check size={15} /> : undefined}
              >
                {active ? uiText("Clear active project") : uiText("Set active project")}
              </Row>
            )}
            <Row
              icon={hidden ? ArchiveRestore : Archive}
              action={() => {
                if (!current.archived) return setArchived(current, !hidden)
                void action.run(async () => {
                  await window.hq.rpc(profile, 'projects.archive', { id: current.id, restore: true })
                  setArchived(current, false)
                  reloadProjects()
                })
              }}
            >
              {hidden ? uiText("Restore project") : uiText("Archive project")}
            </Row>
            {!readOnly && (
              <Row icon={FolderMinus} action={() => askRemove(current)}>
                {uiText("Remove saved project…")}
              </Row>
            )}
          </Section>
          <Section
            title={uiText("Folders")}
            action={
              <button onClick={folders} disabled={action.busy || (remote && readOnly)}>
                <Plus size={14} />
                {uiText("Add folder")}
              </button>
            }
          >
            {current.folders?.map((f) => (
              <Row
                key={f.path}
                detail={f.path}
                right={
                  remove === f.path ? (
                    <div className="agent-actions">
                      <button onClick={() => confirm('')} className="secondary">
                        {uiText("Cancel")}
                      </button>
                      <button
                        className="primary"
                        disabled={action.busy}
                        onClick={() =>
                          void action.run(async () => {
                            await window.hq.rpc(profile, 'projects.remove_folder', {
                              id: current.id,
                              path: f.path,
                            })
                            confirm('')
                            reloadProjects()
                          })
                        }
                      >
                        {uiText("Unlink")}
                      </button>
                    </div>
                  ) : (
                    <>
                      <Button
                        icon={Star}
                        size={15}
                        plain
                        label={f.is_primary ? uiText("Primary folder") : uiText("Make primary")}
                        disabled={!!f.is_primary || action.busy}
                        onClick={() =>
                          void action.run(async () => {
                            await window.hq.rpc(profile, 'projects.set_primary', {
                              id: current.id,
                              path: f.path,
                            })
                            reloadProjects()
                          })
                        }
                      />
                      <Button
                        icon={X}
                        plain
                        size={15}
                        label={uiText("Unlink folder")}
                        disabled={action.busy}
                        onClick={() => confirm(f.path)}
                      />
                    </>
                  )
                }
              >
                {f.label || folderName(f.path)}
                {f.is_primary ? ' · Primary' : ''}
              </Row>
            ))}
            {!current.folders?.length && <Row>{uiText("No folders linked yet.")}</Row>}
          </Section>
          {remove && <p className="agent-copy">{uiText("Unlinking a folder leaves the files on disk.")}</p>}
          <ProjectBots project={current} bot={bot} changed={(stays) => {
            if (!stays) view()
            invalidateSessionCache({ scope: owner, domain: 'projects' })
            reloadProjects()
          }} />
          <ProjectDetails
            key={JSON.stringify([profile, current.id, projectKey(current, profile)])}
            item={current}
            bot={bot}
            open={(sid) => leave(() => void selectBot(profile, sid))}
          />
        </>
      ) : (
        listValue && (
          <>
            <AgentSearch label={uiText("Search projects")} value={query} change={type} />
            <div className="directory-list">
              <div className="scope-summary">
                <small>{rows?.length} {uiText("projects")}</small>
                <button aria-pressed={archived} onClick={() => archive(!archived)}>
                  {archived ? uiText("Show current") : uiText("View archived")}
                </button>
              </div>
              <Section className="project-directory">
                {rows?.map((p) => (
                  <Row
                    key={p.id}
                    leading={<ProjectLook id={projectKey(p, profile)} />}
                    detail={p.primary_path || p.description || p.slug}
                    action={() => view(p)}
                  >
                    {p.name}
                    {listValue?.active_id === p.id ? ' · Active' : ''}
                  </Row>
                ))}
              </Section>
              {!rows?.length && (
                <p className="agent-empty">
                  {query
                    ? uiText("No matching projects.")
                    : archived
                      ? uiText("No archived projects.")
                      : uiText("Create a project to group folders and conversations.")}
                </p>
              )}
              {!remote && (
                <Section>
                  <Row leading={<navigationIcons.workspace className="setting-mark" size={20} />} action={() => go('settings', '#workspace')}>{uiText("Workspace and terminal settings")}</Row>
                  <Row icon={navigationIcons.terminal} action={() => go('console', 'project')}>{uiText("Project commands")}</Row>
                </Section>
              )}
            </div>
          </>
        )
      )}
    </>
  )
}
