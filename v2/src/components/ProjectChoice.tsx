import { isHQ } from '../shared/availability'
import { madeUpFolder, shownFolder } from '../shared/hqProjects'
import { useCallback, useMemo, useState } from 'react'
import { Folder, FolderPlus, Search } from 'lucide-react'
import { uiText } from '../shared/localization'
import { millis } from '../shared/identity'
import { projectKey } from '../shared/projectChats'
import { stringList } from '../shared/sync'
import {
  folderDraft,
  matchesChoice,
  newChatChoices,
  shownChoices,
  type NewChatChoice,
} from '../shared/newChatChoices'
import { homeProject } from '../shared/sessionProjects'
import type { Thread } from '../shared/types'
import { newChatProjects, noProject, noteNewChatProject } from '../newChatProjects'
import { changeSessionDraft, get, modal, openAgent, toast, useHQ } from '../store'
import { useSavedProjects } from './SavedProjects'
import { ProjectLook } from './SessionMarks'
import { fetchSessionsPage, useDirectory, useGatewayScope } from './sessionDirectory'
import { Dialog, Feedback, Menu, Row, Section, useResource, type Action, type MenuPoint } from './ui'

// The project a new chat starts in. A Bot's own projects and folders come first; another Bot's change the recipient.
function useChoices(thread: Thread) {
  const { profile, draftProject } = thread
  const key = useHQ((s) => s.key)
  const hq = useHQ((s) => isHQ(s.host))
  const owner = useGatewayScope()
  const { profiles } = useDirectory()
  const asked = useMemo(() => [profile, ...profiles.filter((id) => id !== profile)], [profile, profiles])
  const list = { ...useSavedProjects(asked, true), profiles: asked }
  const saved = useHQ((s) => s.prefs.sessionPrefs.favoriteProjects)
  const archived = useHQ((s) => s.prefs.sessionPrefs.archivedProjects)
  const favorites = useMemo(() => stringList(saved), [saved])
  // An older Hermes cannot list them. Its projects still work.
  const folders = useResource(
    async () =>
      hq
        ? []
        : (
        await Promise.all(
          list.profiles.map((id) =>
            window.hq.call('foundFolders', { profile: id }).then(
              (found) => found.map((folder) => ({ ...folder, profile: id })),
              () => [],
            ),
          ),
        )
      ).flat(),
    [owner, list.profiles.join('\0')],
  )
  const chats = useResource(
    () =>
      fetchSessionsPage(owner, profile, 'stored').then(
        (page) => page.sessions,
        () => [],
      ),
    [owner, profile],
  )
  const { projects, find } = list
  const value = useMemo(() => {
    const hidden = new Set(stringList(archived))
    const all = newChatChoices(
      projects,
      (folders.value ?? []).filter((folder) => !hidden.has(folder.path)),
      favorites,
    )
    const mine = all.filter((choice) => choice.holders.some((holder) => holder.profile === profile))
    const { recent, last } = newChatProjects(profile)
    const newest = [...(chats.value ?? [])]
      .sort((a, b) => millis(b.last_active_at ?? b.started_at) - millis(a.last_active_at ?? a.started_at))
      .map((row) => {
        const project = find(profile, row)
        return project === homeProject && !madeUpFolder(row.cwd) ? row.cwd || project : project
      })
    return {
      mine,
      others: all.filter((choice) => !mine.includes(choice)),
      last,
      ...shownChoices(
        mine.map((choice) => choice.key),
        [...favorites, ...recent, ...newest],
      ),
    }
  }, [projects, find, folders.value, chats.value, favorites, archived, profile])
  const choose = useCallback(
    (choice?: NewChatChoice) => {
      const holder = choice && (choice.holders.find((item) => item.profile === profile) ?? choice.holders[0])
      if (choice && !holder) return
      changeSessionDraft(
        key,
        holder?.profile ?? profile,
        choice && {
          id: holder!.id,
          name: holder!.name,
          key: choice.key,
          ...(choice.folder && { folder: true }),
        },
      )
      // It can be refused, to keep a draft or its files.
      const now = get().threads[get().key]
      if (now?.profile === (holder?.profile ?? profile) && now.draftProject?.id === holder?.id)
        noteNewChatProject(now.profile, choice?.key ?? noProject)
    },
    [key, profile],
  )
  const picked = (choice: NewChatChoice) =>
    choice.holders.some((holder) => holder.profile === profile && holder.id === draftProject?.id)
  return { ...value, choose, picked, list, settled: !list.loading && !folders.loading && !chats.loading }
}

export function ProjectMenu({
  thread,
  at,
  close,
  all,
}: {
  thread: Thread
  at: MenuPoint
  close: () => void
  all: () => void
}) {
  const { mine, others, keys, more, last, choose, picked, list, settled } = useChoices(thread)
  const shown = keys.flatMap((key) => mine.find((choice) => choice.key === key) ?? [])
  const row = (choice: NewChatChoice): Action => ({
    label: choice.label,
    detail: shownFolder(choice.key) ? choice.key : undefined,
    leading: choice.folder ? <Folder size={18} /> : <ProjectLook id={choice.key} />,
    hint: last === choice.key ? uiText('Last Used') : undefined,
    choice: 'radio',
    checked: picked(choice),
    action: () => choose(choice),
  })
  const folders = shown.filter((choice) => choice.folder)
  const items: Action[] = [
    {
      label: uiText('No project'),
      icon: Folder,
      choice: 'radio',
      checked: !thread.draftProject,
      action: () => choose(),
    },
    ...shown.filter((choice) => !choice.folder).map(row),
    ...(list.loading ? [{ label: uiText('Loading projects…'), disabled: true }] : []),
    ...(list.failures.includes(thread.profile)
      ? [{ label: uiText('Couldn’t load projects. Reopen to retry.'), disabled: true }]
      : []),
    ...(folders.length
      ? [{ label: uiText('In a Folder'), disabled: true, divider: true }, ...folders.map(row)]
      : []),
    ...(more || others.length
      ? [
          {
            label: uiText(
              [...mine, ...others].some((choice) => choice.folder)
                ? 'All projects and folders…'
                : 'All projects…',
            ),
            icon: Search,
            divider: true,
            hint: String(mine.length + others.length),
            action: all,
          },
        ]
      : []),
    {
      label: uiText('New project'),
      icon: FolderPlus,
      divider: !(more || others.length),
      action: () =>
        isHQ(get().host) ? modal('newProject', 'draft') : openAgent('projects', 'new', thread.profile),
    },
  ]
  // The menu opens upward from its button, so it is placed again once the list has its full height.
  return <Menu key={String(settled)} at={at} items={items} close={close} />
}

export function ProjectDialog({ thread, close }: { thread: Thread; close: () => void }) {
  const { mine, others, last, choose, picked, list } = useChoices(thread)
  const bots = useHQ((s) => s.bots)
  const [query, type] = useState('')
  const name = (profile: string) => bots.find((bot) => bot.id === profile)?.name ?? profile
  const mixed = [...mine, ...others].some((choice) => choice.folder)
  const found = (choices: NewChatChoice[]) => choices.filter((choice) => matchesChoice(choice, query.trim()))
  const saved = found(mine.filter((choice) => !choice.folder)),
    folders = found(mine.filter((choice) => choice.folder)),
    other = found(others)
  const pick = (choice: NewChatChoice) => {
    close()
    choose(choice)
  }
  const row = (choice: NewChatChoice, bot?: string) => (
    <Row
      key={choice.key}
      action={() => pick(choice)}
      current={picked(choice)}
      leading={choice.folder ? <Folder size={18} /> : <ProjectLook id={choice.key} />}
      detail={
        [bot && uiText('With %@').replace('%@', () => bot), shownFolder(choice.key) && choice.key]
          .filter(Boolean)
          .join(' · ') || undefined
      }
      right={last === choice.key ? <small>{uiText('Last Used')}</small> : <></>}
    >
      {choice.label}
    </Row>
  )
  const first = [...saved, ...folders, ...other][0]
  const words = uiText(mixed ? 'Search projects and folders' : 'Search projects')
  return (
    <Dialog header onClose={close} label={uiText('Choose a project')}>
      <div className="dialog-body move-list">
        <label className="search-field">
          <Search size={16} />
          <input
            type="search"
            data-focus
            aria-label={words}
            placeholder={words}
            value={query}
            maxLength={200}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && first) {
                e.preventDefault()
                pick(first)
              }
            }}
          />
        </label>
        <Feedback
          loading={list.loading}
          error={list.failures.length ? uiText('Some Bots couldn’t load projects.') : undefined}
          reload={list.reload}
        />
        {saved.length > 0 && (
          <Section title={mixed || other.length ? uiText('Projects') : undefined}>
            {saved.map((choice) => row(choice))}
          </Section>
        )}
        {folders.length > 0 && (
          <Section title={uiText('Folders')}>{folders.map((choice) => row(choice))}</Section>
        )}
        {other.length > 0 && (
          <Section title={uiText('From other Bots')}>
            {other.map((choice) => row(choice, name(choice.holders[0].profile)))}
          </Section>
        )}
        {!first && !list.loading && <p>{uiText(mixed ? 'Nothing matches.' : 'No projects match.')}</p>}
        {(saved.length > 0 || folders.length > 0) && (
          <p>{uiText('Starts the chat with %@.').replace('%@', () => name(thread.profile))}</p>
        )}
      </div>
    </Dialog>
  )
}

// The project stays when the new Bot has it too. A Bot is never given a project just by being chosen.
export async function changeDraftBot(key: string, profile: string) {
  const project = get().threads[key]?.draftProject
  if (!project?.key) return changeSessionDraft(key, profile)
  const { key: folder } = project
  const next = await (
    project.folder
      ? window.hq.call('foundFolders', { profile }).then((folders) => {
          const found = folders.find((item) => item.path === folder)
          return found && { id: folderDraft(found.path), name: found.name, key: found.path, folder: true }
        })
      : window.hq.rpc(profile, 'projects.list', {}).then(({ projects }) => {
          const found = projects.find((item) => !item.archived && projectKey(item, profile) === folder)
          return found && { id: found.id, name: found.name, key: folder }
        })
  ).catch(() => {
    toast(uiText('Some Bots couldn’t load projects.'))
    return undefined
  })
  if (get().key === key) changeSessionDraft(key, profile, next)
}
