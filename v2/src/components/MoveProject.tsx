import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { useState } from 'react'
import { flushSync } from 'react-dom'
import { FolderPlus, House } from 'lucide-react'
import { errorText, record, storedId } from '../shared/identity'
import { stringList } from '../shared/sync'
import { projectDirectory, projectKey } from '../shared/projectChats'
import { sessionOrderKey } from '../shared/sessionVisibility'
import { homeProject, projectLabel } from '../shared/sessionProjects'
import { isHQ, isRemote } from '../shared/availability'
import { projectNameLimit } from '../shared/hqProjects'
import type { Bot } from '../shared/types'
import { get, pref, toast, useHQ } from '../store'
import { moveListedChat, type SessionRow } from '../sessionActions'
import { ProjectLook } from './SessionMarks'
import { NewProjectLook, saveNewLook } from './ProjectIconPicker'
import { projectsChanged, useSavedProjects } from './SavedProjects'
import { useDirectory } from './sessionDirectory'
import { GatewayFolderPicker } from './GatewayFolderPicker'
import { Dialog, Feedback, Row, Section } from './ui'

// `id` is missing until this Bot has its own copy of the project.
type Destination = { key?: string; label: string; name: string; id?: string; folder?: string }

// `to` is the project a chat was dropped on. It goes straight to the question.
export function MoveProject({
  bot,
  row,
  to,
  close,
}: {
  bot: Bot
  row: SessionRow
  to?: string
  close: () => void
}) {
  const { profiles } = useDirectory()
  const list = useSavedProjects(profiles.includes(bot.id) ? profiles : [bot.id, ...profiles], true)
  const [chosen, choose] = useState<Destination>()
  const [creating, create] = useState(false)
  const [name, type] = useState('')
  const [look, dress] = useState<Record<string, unknown>>({})
  const [folder, pick] = useState<string>()
  const remote = useHQ((s) => isRemote(s.host))
  // A project of HQ's own Bots is a name. It has no folder, and a chat can leave it again.
  const hq = useHQ((s) => isHQ(s.host))
  const [browsing, show] = useState(false)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const sid = storedId(row)
  const cwd =
    useHQ((s) => Object.values(s.threads).find((t) => t.profile === bot.id && t.sid === sid)?.cwd) ||
    row.cwd ||
    row.workspace ||
    ''
  const current = list.find(bot.id, { ...row, cwd })
  const from = list.all.find((project) => project.key === current)
  const options = list.projects.flatMap((project): (Destination & { key: string })[] => {
    if (project.key === current) return []
    const own = project.holders.find((holder) => holder.profile === bot.id && holder.item.primary_path)
    // Another Bot's project can be added here only when it names a folder.
    const saved = own ?? project.holders.find((holder) => projectDirectory(holder.item))
    if (!saved) return []
    return [
      {
        key: project.key,
        label: projectLabel(project),
        name: saved.item.name,
        id: own?.item.id,
        folder: own?.item.primary_path ?? projectDirectory(saved.item),
      },
    ]
  })
  const target = chosen ?? (to ? options.find((item) => item.key === to) : undefined)
  const none: Destination = { key: homeProject, label: uiText('Home'), name: '', id: '' }
  const mine = options.filter((item) => item.id),
    others = options.filter((item) => !item.id)
  const pinned =
    !!from &&
    !!sid &&
    stringList(record(get().prefs.sessionPrefs.projectPins)[from.key]).includes(
      sessionOrderKey(bot.id, row.id),
    )
  const back = () => {
    fail('')
    choose(undefined)
  }
  async function browse() {
    fail('')
    if (remote) return show(true)
    try {
      const picked = await window.hq.call('pick', { folder: true })
      if (picked[0]?.path) pick(picked[0].path)
    } catch (e) {
      fail(errorText(e))
    }
  }
  async function move() {
    if (!target || busy) return
    wait(true)
    fail('')
    let ready = target
    if (ready.id === undefined) {
      try {
        const item = await window.hq.call('createProject', {
          profile: bot.id,
          name: ready.name,
          ...(ready.folder ? { folder: ready.folder } : {}),
        })
        saveNewLook(projectKey(item, bot.id), !target.key ? look : {})
        ready = {
          ...ready,
          key: projectKey(item, bot.id),
          id: item.id,
          name: item.name,
          folder: item.primary_path ?? undefined,
        }
        // A retry must reuse this project instead of creating a second one.
        choose(ready)
        projectsChanged()
      } catch (e) {
        fail(uiText('Couldn’t create project.') + ' ' + uiText(errorText(e)))
        return wait(false)
      }
    }
    try {
      if (!hq && !ready.folder) throw Error('Choose a project with a working folder.')
      const moved = await moveListedChat(
        bot.id,
        row,
        { id: ready.id!, name: ready.name, path: ready.folder ?? '' },
        false,
      )
      if (!moved) throw Error('Refresh the list and try again.')
      if (pinned) {
        const p = get().prefs.sessionPrefs
        const pins = record(p.projectPins)
        const own = sessionOrderKey(bot.id, row.id)
        pref({
          sessionPrefs: {
            ...p,
            projectPins: { ...pins, [from!.key]: stringList(pins[from!.key]).filter((id) => id !== own) },
          },
        })
      }
      // A notice opened over a dialog leaves with it.
      flushSync(close)
      toast(uiText('Moved to') + ' ' + ready.label)
    } catch (e) {
      fail(uiText('Couldn’t move chat.') + ' ' + uiText(errorText(e)))
      wait(false)
    }
  }
  const leave = () => {
    if (!busy) close()
  }
  if (target)
    return (
      <Dialog
        header
        onClose={leave}
        label={uiText('Move to') + ' ' + target.label + '?'}
        footer={
          <>
            <button className="secondary" disabled={busy} onClick={to ? close : back}>
              {uiText(to ? 'Cancel' : 'Back')}
            </button>
            <button className="primary" data-focus disabled={busy} onClick={() => void move()}>
              {busy ? uiText('Moving…') : uiText('Move chat')}
            </button>
          </>
        }
      >
        <div className="dialog-body move-project">
          <strong>{row.title || uiText('Untitled chat')}</strong>
          <dl>
            <dt>{uiText('From')}</dt>
            <dd>{hq ? (from?.name ?? uiText('Home')) : cwd || uiText('Home')}</dd>
            <dt>{uiText('To')}</dt>
            <dd>{hq ? target.label : target.folder || uiText('A new folder in Projects')}</dd>
          </dl>
          <p>
            {hq ? (
              uiText('Only its place in your lists changes.')
            ) : (
              <>
                {bot.name}{' '}
                {uiText(
                  'will use the new folder for future work. The chat keeps its history, and existing files stay where they are.',
                )}
              </>
            )}
          </p>
          {!hq && !target.id && !!target.key && (
            <p>
              {uiText('This also adds the project for')} {bot.name}.
            </p>
          )}
          {pinned && <p>{uiText('The pin in the original project will be removed.')}</p>}
          {error && (
            <p role="alert" className="error">
              {errorWords(error)}
            </p>
          )}
        </div>
      </Dialog>
    )
  if (creating) {
    const next = () => {
      if (name.trim()) {
        fail('')
        choose({ label: name.trim(), name: name.trim(), folder })
      }
    }
    return (
      <Dialog
        header
        onClose={close}
        label={uiText('New project')}
        footer={
          <>
            <button
              className="secondary"
              onClick={() => {
                fail('')
                create(false)
              }}
            >
              {uiText('Back')}
            </button>
            <button className="primary" disabled={!name.trim()} onClick={next}>
              {uiText('Continue')}
            </button>
          </>
        }
      >
        <div className="dialog-body move-project">
          <input
            className="field"
            data-focus
            aria-label={uiText('Project name')}
            placeholder={uiText('Project name')}
            value={name}
            maxLength={hq ? projectNameLimit : 96}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) next()
            }}
          />
          <Section>
            {!hq && (
              <Row
                icon={FolderPlus}
                detail={folder ?? uiText('Leave blank to make a folder for this project.')}
                action={() => void browse()}
              >
                {uiText('Choose folder…')}
              </Row>
            )}
            <NewProjectLook name={name} draft={{ look, change: dress }} />
          </Section>
          {error && (
            <p role="alert" className="error">
              {errorWords(error)}
            </p>
          )}
          {browsing && (
            <GatewayFolderPicker
              profile={bot.id}
              from={folder}
              close={() => show(false)}
              choose={(page) => {
                pick(page.path)
                if (!name.trim() && page.path !== '/') type(page.name.slice(0, 96))
              }}
            />
          )}
        </div>
      </Dialog>
    )
  }
  const option = (item: Destination & { key: string }) => (
    <Row
      key={item.key}
      leading={<ProjectLook id={item.key} />}
      detail={hq ? undefined : item.folder}
      action={() => {
        fail('')
        choose(item)
      }}
    >
      {item.label}
    </Row>
  )
  return (
    <Dialog header onClose={close} label={uiText('Move to project')}>
      <div className="dialog-body move-list">
        <Section title={row.title || uiText('Untitled chat')}>
          <Feedback
            loading={list.loading}
            error={list.failures.length ? uiText('Some Bots couldn’t load projects.') : undefined}
            reload={list.reload}
          />
          {mine.map(option)}
          {hq && from && (
            <Row
              leading={<House size={20} className="muted" />}
              detail={uiText('No project')}
              action={() => {
                fail('')
                choose(none)
              }}
            >
              {uiText('Home')}
            </Row>
          )}
          {list.ready && !options.length && !hq && <Row>{uiText('No other projects with a folder.')}</Row>}
        </Section>
        {others.length > 0 && <Section title={uiText('From other Bots')}>{others.map(option)}</Section>}
        <Section>
          <Row icon={FolderPlus} action={() => create(true)}>
            {uiText('New project…')}
          </Row>
        </Section>
      </div>
    </Dialog>
  )
}
