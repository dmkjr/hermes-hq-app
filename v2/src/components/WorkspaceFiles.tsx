import { uiText } from '../shared/localization'
import { onReturn, useFirstMatch } from './useFirstMatch'
import { PageActionField } from './PageActionField'
import { noteList } from '../moreDetails'
import { conversationFrame, threadMeta } from '../threadViews'
import { useShallow } from 'zustand/react/shallow'
import { placeTone } from '../icons/catalog'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  File,
  FileImage,
  FileText,
  Film,
  Folder,
  FolderOpen,
  Search,
  X,
  RefreshCw,
  Link,
  LayoutGrid,
  List,
} from 'lucide-react'
import { errorText, keyFor } from '../shared/identity'
import { PinnedFiles, usePins } from './ArtifactPins'
import { useArtifactMenu } from './artifactMenu'
import { generatedSource } from '../shared/generatedVideo'
import { DIRECTORY_CONCURRENCY } from '../sessionReads'
import { fileLinks } from '../shared/messages'
import { isPicture } from '../shared/pictures'
import {
  pagePreview,
  groupArtifacts,
  type ArtifactResult,
  type ArtifactRecord,
  type ArtifactSource,
} from '../shared/artifacts'
import { useUtilityIndex } from './useUtilityIndex'
import type { Hit } from './utilityIndex'
import type { Attachment, Bot, Thread, FolderGrant } from '../shared/types'
import { get, set, earlier, loadChat, showFile, useHQ } from '../store'
import { formatBytes } from './Message'
import { Button, Feedback, keyboardContext, Row, Section, Select, Spinner } from './ui'
import { ReviewChanges } from './ReviewChanges'
import { BrowseFolder, FolderBrowser } from './FolderBrowser'
import { ArtifactThumb, hasThumb } from './ArtifactThumb'
import { forgetGone, markGone, useGone } from '../artifactGone'
import './workspace-files.css'

const icons = {
  Documents: FileText,
  Images: FileImage,
  Media: Film,
  Folders: Folder,
  Links: Link,
  Other: File,
}
function kind(file: Attachment): keyof typeof icons {
  if (file.mime === 'text/uri-list') return 'Links'
  if (file.mime === 'inode/directory') return 'Folders'
  if (isPicture(file)) return 'Images'
  if (/^(video|audio)\//.test(file.mime)) return 'Media'
  if (/^text\/|^application\/(pdf|json)/.test(file.mime) || /\.(docx?|xlsx?|pptx?|rtf)$/i.test(file.name))
    return 'Documents'
  return 'Other'
}

function useIndex(profiles: string[], force: number, offline: boolean) {
  const id = JSON.stringify(profiles)
  const [progress, update] = useState<{
    id: string
    results: ArtifactResult[]
    pending: number
    errors: string[]
  }>({ id: '', results: [], pending: 0, errors: [] })
  useEffect(() => {
    let active = true
    const results = new Map<string, ArtifactResult>(),
      errors: string[] = []
    let pending = profiles.length
    const draw = () => {
      if (active) update({ id, pending, results: [...results.values()], errors: [...errors] })
    }
    draw()
    if (!profiles.length)
      return () => {
        active = false
      }
    const width = Math.min(profiles.length, DIRECTORY_CONCURRENCY)
    const runPool = async (task: (profile: string) => Promise<void>) => {
      const waiting = [...profiles]
      const worker = async () => {
        while (active && waiting.length) {
          const profile = waiting.shift()!
          await task(profile)
        }
      }
      await Promise.all(Array.from({ length: width }, worker))
    }
    void (async () => {
      // Phase 1: surface all cached indexes before any profile waits on network scans.
      await runPool(async (profile) => {
        try {
          const cache = await window.hq.call('artifactList', { profile, cacheOnly: true })
          if (!active) return
          if (cache.items.length) {
            results.set(profile, cache)
            draw()
          }
        } catch {
          /* Network pass below reports profile errors. */
        }
      })
      if (!active) return
      if (offline) {
        pending = 0
        draw()
        return
      }
      // Phase 2: refresh from the gateway with bounded concurrency.
      await runPool(async (profile) => {
        try {
          const found = await window.hq.call('artifactList', { profile, force: force > 0 })
          if (!active) return
          results.set(profile, found)
          if (found.warning) errors.push(profile + ' · ' + found.warning)
          if (found.failed)
            errors.push(
              profile +
                ' · ' +
                found.failed +
                (found.failed === 1 ? ' chat could not load.' : ' chats could not load.'),
            )
        } catch (e) {
          if (active) errors.push(profile + ' · ' + errorText(e))
        }
        pending--
        draw()
      })
    })()
    return () => {
      active = false
    }
  }, [id, force, offline])
  return progress.id === id ? progress : { id, results: [], errors: [], pending: profiles.length }
}

// A loaded thread may have only the last history page. Prefer the complete
// scan for counts but retain a new attachment that arrived during the scan.
function combine(
  index: ArtifactResult[],
  profiles: Set<string>,
  chats: ArtifactSource[],
  hits: Hit[][],
  bot: Bot,
) {
  const records = new Map<string, ArtifactRecord>()
  const recordKey = (row: ArtifactRecord) =>
    JSON.stringify([row.profile, row.sid, row.file.path || row.file.id])
  for (const group of index)
    for (const item of group.items) {
      if (bot.members || !profiles.has(group.profile) || item.profile !== group.profile || !item.file.path)
        continue
      const ref = { profile: item.profile, sid: item.sid, path: item.file.path }
      records.set(recordKey(item), { ...item, file: { ...item.file, indexed: ref } })
    }
  chats.forEach((source, i) => {
    const local = new Map<string, ArtifactRecord>()
    for (const { message, files } of hits[i])
      for (const file of files) {
        if (bot.members && (!file.roomFile || 'room:' + file.roomFile.room_id !== bot.id)) continue
        const path = file.path || file.id
        const previous = local.get(path)
        const time = message.time || source.time
        const count = (previous?.count ?? 0) + 1
        if (previous && previous.time > time) {
          previous.count = count
          continue
        }
        const author = message.author || (message.role === 'user' ? 'You' : bot.members ? bot.name : '')
        local.set(path, { ...source, file, author, time, count, link: file.mime === 'text/uri-list' })
      }
    for (const item of local.values()) {
      const key = recordKey(item)
      const previous = records.get(key)
      records.set(
        key,
        previous
          ? {
              ...previous,
              title: source.title,
              time: Math.max(item.time, previous.time),
              count: Math.max(previous.count, item.count),
            }
          : item,
      )
    }
  })
  return groupArtifacts([...records.values()])
}

export default function WorkspaceFiles({ bot, t }: { bot: Bot; t: Thread }) {
  const threads = useHQ(threadMeta)
  const key = useHQ((s) => s.key)
  const [showHidden, reveal] = useState(false)
  const { language, timezone, hiddenArtifacts } = useHQ(
    useShallow((s) => ({
      language: s.prefs.language,
      timezone: s.prefs.timezone,
      hiddenArtifacts: s.prefs.hiddenArtifacts,
    })),
  )
  const [folder, choose] = useState<FolderGrant>()
  const granted = useHQ((s) => s.quickFolder)
  useEffect(() => {
    if (granted && granted.profile === bot.id) {
      choose(granted)
      set({ quickFolder: undefined })
    }
  }, [granted, bot.id])
  const filesView = useHQ((s) => s.filesView)
  const reviewing = filesView?.page === 'changes' && !bot.members
  useEffect(() => {
    if (filesView && !get().quickFolder) choose(undefined)
  }, [filesView])
  // Coming back to Files later starts at the library again.
  useEffect(() => () => set({ filesView: undefined }), [])
  const [scope, setScope] = useState('all')
  const [days, period] = useState('all')
  const [force, refresh] = useState(0)
  const [grid, layout] = useState(false)
  const [limit, extend] = useState(100)
  const offline = useHQ((s) => s.status === 'offline')
  const bots = useHQ((s) => s.bots)
  const [type, setType] = useState('all')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [opening, setOpening] = useState('')
  const request = useRef(0)
  useEffect(
    () => () => {
      request.current++
    },
    [],
  )
  const date = useMemo(
    () =>
      new Intl.DateTimeFormat(language || undefined, {
        timeZone: timezone || undefined,
        dateStyle: 'medium',
      }),
    [language, timezone],
  )
  const active = t.profile === bot.id && conversationFrame(threads[key]) === conversationFrame(t)
  const owners = useMemo(
    () => new Map(bots.filter((b) => (!b.members && !b.hidden) || b.id === bot.id).map((b) => [b.id, b])),
    [bot.id, bots],
  )
  const profiles = useMemo(
    () => new Set(scope === 'account' && !bot.members ? [...owners.keys()] : [bot.id]),
    [owners, scope, bot],
  )
  const browsingFolder = !bot.members && (folder?.profile === bot.id || granted?.profile === bot.id)
  const index = useIndex(
    browsingFolder || bot.members || scope === 'current' ? [] : [...profiles],
    force,
    offline,
  )
  const current = active && scope === 'current'
  const loaded = useMemo(
    () =>
      browsingFolder
        ? []
        : Object.entries(threads).filter(
            ([id, thread]) => profiles.has(thread.profile) && !thread.archived && (!current || id === key),
          ),
    [threads, profiles, current, key, browsingFolder],
  )
  const pages = useMemo(() => loaded.map(([, thread]) => thread.rows), [loaded])
  const { hits, loading: indexing } = useUtilityIndex(bot.members ? 'room' : 'artifacts', pages)
  // Metadata can change without a new message or vice versa. Keep the merge
  // stable across stream and draft updates with no new artifacts.
  const sources = useMemo(() => {
    let previous: ArtifactSource[] = []
    return (items: typeof loaded, activeKey?: string) => {
      const next = items.map(([id, thread]) => ({
        profile: thread.profile,
        sid: thread.sid || thread.storedId || '',
        time: 0,
        title:
          id === activeKey
            ? 'Current chat'
            : id === keyFor(thread.profile)
              ? 'Main chat'
              : thread.title || 'Untitled chat',
      }))
      if (
        previous.length !== next.length ||
        next.some(
          ({ profile, sid, title }, i) =>
            profile !== previous[i].profile || sid !== previous[i].sid || title !== previous[i].title,
        )
      )
        previous = next
      return previous
    }
  }, [])
  const metadata = useMemo(() => sources(loaded, active ? key : undefined), [sources, loaded, active, key])
  const files = useMemo(
    () => combine(index.results, profiles, metadata, hits, bot),
    [index.results, profiles, metadata, hits, bot],
  )
  const q = query.trim().toLocaleLowerCase()
  const page = useRef<HTMLDivElement>(null)
  const openFirst = useFirstMatch(page, folder || reviewing ? '' : query, 'button.row,.media-shelf button')
  const hiddenSet = useMemo(() => new Set(hiddenArtifacts), [hiddenArtifacts])
  // More repeats the size of the Bot's whole library, not of one chat or a list still loading.
  useEffect(() => {
    if (!bot.members && !browsingFolder && scope === 'all' && !index.pending && !indexing)
      noteList({ artifacts: files.filter((row) => !hiddenSet.has(row.identity)).length })
  }, [files, hiddenSet, bot.members, browsingFolder, scope, index.pending, indexing])
  const hidden = useMemo(() => files.filter((row) => hiddenSet.has(row.identity)), [files, hiddenSet])
  const matches = useMemo(() => {
    const cutoff = days === 'all' ? 0 : Date.now() - Number(days) * 86400000
    return files.filter(
      ({ file, title, author, profile, identity, time, sources }) =>
        hiddenSet.has(identity) === showHidden &&
        time >= cutoff &&
        (type === 'all' || type === kind(file)) &&
        (!grid || ['Images', 'Media'].includes(kind(file)) || (!!file.path && pagePreview(file.path))) &&
        (!q ||
          [file.name, title, author, owners.get(profile)?.name, ...sources.map((s) => s.title)].some((v) =>
            v?.toLocaleLowerCase().includes(q),
          )),
    )
  }, [files, days, hiddenSet, showHidden, type, grid, q, owners])
  const lost = useGone((s) => s.gone)
  const missing = (row: (typeof matches)[number]) => !!row.file.missing || lost.has(row.identity)
  const [available, unavailable] = useMemo(
    () => [matches.filter((row) => !missing(row)), matches.filter(missing)],
    [matches, lost],
  )
  const [unfolded, unfold] = useState(false)
  const filtered = !!q || type !== 'all' || days !== 'all' || grid
  // The file as the main process will accept it, or nothing when another click replaced this one.
  async function resolve(row: (typeof matches)[number]) {
    const { profile, sid } = row
    let { file } = row
    const ticket = ++request.current
    setOpening('')
    // Tool output and plain paths open through the saved index, which checks
    // the chat itself. A new file may not be in it yet.
    if (
      file.path &&
      !file.indexed &&
      !file.roomFile &&
      file.mime !== 'text/uri-list' &&
      sid &&
      !bot.members
    ) {
      const path = file.path,
        name = path.replace(/^(?:\.\/)+/, '')
      const find = (items: ArtifactRecord[] = []) => {
        const here = items.filter((item) => item.sid === sid)
        const exact = here.find((item) => item.file.path === path)
        if (exact || /^(?:\/|~\/|\.\.\/|[A-Za-z]:)/.test(name)) return exact
        const named = here.filter((item) => item.file.path!.endsWith('/' + name))
        return named.length === 1 ? named[0] : undefined
      }
      let found = find(index.results.find((result) => result.profile === profile)?.items)
      // The main process already allows attachments, links and generated images.
      const direct = loaded.some(
        ([, thread]) =>
          thread.profile === profile &&
          (thread.sid || thread.storedId) === sid &&
          thread.rows.some(
            (m) =>
              generatedSource(m) === path ||
              (m.role !== 'tool' && [...(m.files ?? []), ...fileLinks(m.text)].some((f) => f.path === path)),
          ),
      )
      if (!found && !direct) {
        const { key, workspace, modal, gatewayOpen } = get()
        setOpening(file.name)
        try {
          found = find((await window.hq.call('artifactList', { profile })).items)
        } catch {
          /* The viewer explains why the file cannot open. */
        }
        // Leaving the page, another click or a newer dialog cancels this one.
        if (ticket !== request.current) return
        setOpening('')
        const now = get()
        if (
          now.key !== key ||
          now.workspace !== workspace ||
          now.modal !== modal ||
          now.gatewayOpen !== gatewayOpen
        )
          return
      }
      if (found) file = { ...file, indexed: { profile, sid, path: found.file.path! } }
    }
    return file
  }
  async function open(row: (typeof matches)[number]) {
    const { profile, sid, identity, sources } = row
    const file = await resolve(row)
    if (file) showFile(file, { profile, sid, identity, sources })
  }
  const board = usePins(bot.id).value
  const context = useArtifactMenu(board)
  const menu = (event: React.MouseEvent<HTMLElement>, row: (typeof matches)[number]) =>
    context.show(event, {
      ...row,
      gone: missing(row),
      open: () => void open(row),
      resolve: () => resolve(row),
    })
  const line = (row: (typeof matches)[number]) => {
    const { file, time, title, author, count, identity, profile } = row
    const owner = owners.get(profile)?.name || profile
    const gone = missing(row)
    return (
      <Row
        key={identity}
        className={gone ? 'unavailable-file' : ''}
        leading={
          !gone && hasThumb(file) ? (
            <ArtifactThumb
              file={file}
              profile={profile}
              sid={row.sid}
              time={time}
              icon={icons[kind(file)]}
              size={17}
              revision={force}
              gone={() => markGone(identity)}
            />
          ) : undefined
        }
        icon={icons[kind(file)]}
        action={file.cached || file.missing ? undefined : () => open(row)}
        onContextMenu={(e) => menu(e, row)}
        detail={
          <span className="ellipsis">
            {[
              (file.cached || gone) && 'Preview unavailable',
              scope === 'account' && author && owner !== author && owner,
              author || owner,
              count > 1 && count + ' mentions',
              !bot.members && scope !== 'current' && title,
              file.bytes > 0 && formatBytes(file.bytes),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        }
        right={time > 0 ? <small>{date.format(time)}</small> : undefined}
      >
        <span className="ellipsis" title={file.name}>
          {file.name}
        </span>
      </Row>
    )
  }
  useEffect(() => extend(100), [q, scope, days, type, grid, showHidden])
  useEffect(() => {
    if (scope === 'current' && !active) setScope('all')
  }, [scope, active])

  async function more() {
    setBusy(true)
    setError('')
    try {
      await earlier(key)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  if (folder && !bot.members && folder.profile === bot.id)
    return (
      <div className="workspace-files">
        <FolderBrowser
          source={folder}
          back={() => {
            choose(undefined)
            set({ filesView: undefined })
          }}
        />
      </div>
    )
  if (reviewing)
    return (
      <div className="workspace-files">
        <ReviewChanges key={filesView.at} profile={bot.id} sid={active ? t.sid : undefined} choose={choose} />
      </div>
    )
  return (
    <div className="workspace-files" ref={page}>
      <div className="file-filters">
        <label className="search-field">
          <Search size={16} />
          <input
            type="search"
            aria-label={uiText('Search files')}
            placeholder={uiText('Search files')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onReturn(openFirst)}
          />
          {query && (
            <Button label={uiText('Clear search')} icon={X} plain size={15} onClick={() => setQuery('')} />
          )}
        </label>
        {!bot.members && (
          <Select
            label={uiText('File scope')}
            value={scope}
            change={setScope}
            options={[
              ['all', uiText('All chats')],
              ['account', uiText('All Bots')],
              ...(active ? [['current', 'Current chat'] as [string, string]] : []),
            ]}
          />
        )}
        <Select
          label={uiText('File type')}
          value={type}
          change={(value) => {
            setType(value)
            if (!['all', 'Images', 'Media'].includes(value)) layout(false)
          }}
          options={[['all', uiText('All types')], ...Object.keys(icons)]}
        />
        <Select
          label={uiText('File date')}
          value={days}
          change={period}
          options={[
            ['all', uiText('Any date')],
            ['1', uiText('Last 24 hours')],
            ['7', uiText('Last 7 days')],
            ['30', uiText('Last 30 days')],
            ['365', uiText('Last year')],
          ]}
        />
        <Button
          plain
          icon={grid ? List : LayoutGrid}
          label={grid ? uiText('Show file list') : uiText('Show media gallery')}
          onClick={() => {
            if (!grid && !['all', 'Images', 'Media'].includes(type)) setType('all')
            layout(!grid)
          }}
        />
        {!bot.members && scope !== 'current' && (
          <Button
            plain
            data-page-refresh
            label={uiText('Refresh file index')}
            icon={RefreshCw}
            disabled={offline || !!index.pending}
            onClick={() => {
              forgetGone()
              refresh((v) => v + 1)
            }}
          />
        )}
        {!bot.members && <BrowseFolder profile={bot.id} sid={active ? t.sid : undefined} choose={choose} />}
      </div>
      {opening && (
        <p role="status" className="hint">
          Finding {opening}…
        </p>
      )}
      {indexing && (
        <p role="status" className="hint">
          {uiText('Checking loaded messages…')}
        </p>
      )}
      {index.pending > 0 && (
        <p role="status" className="hint">
          {uiText('Checking saved chats…')}{' '}
          {profiles.size > 1 && (
            <>
              {profiles.size - index.pending} of {profiles.size} {uiText('Bots')}
            </>
          )}
        </p>
      )}
      {offline && index.results.length > 0 && (
        <p className="hint">{uiText('Offline · Showing the last saved index.')}</p>
      )}
      {index.errors.length > 0 && (
        <div className="hint" role="alert">
          {index.errors.join(' · ')}
        </div>
      )}
      {(!!hidden.length || showHidden) && (
        <button className="earlier" onClick={() => reveal(!showHidden)}>
          {showHidden ? uiText('Show visible files') : 'Hidden files (' + hidden.length + ')'}
        </button>
      )}
      {active && <Feedback loading={!!t.loading} error={t.error} reload={() => void loadChat(key)} />}
      {!bot.members && !showHidden && !grid && days === 'all' && scope === 'all' && (
        <PinnedFiles profile={bot.id} query={q} type={type} kind={kind} menu={context.show} />
      )}
      {matches.length > 0 ? (
        <>
          {!available.length ? null : grid ? (
            <div className="media-shelf" role="group" aria-label={uiText('Media gallery')}>
              {available.slice(0, limit).map((row) => {
                return (
                  <button
                    key={row.identity}
                    aria-disabled={row.file.cached || undefined}
                    onKeyDown={keyboardContext}
                    onContextMenu={(e) => menu(e, row)}
                    onClick={() => {
                      if (!row.file.cached) void open(row)
                    }}
                  >
                    <ArtifactThumb
                      file={row.file}
                      profile={row.profile}
                      sid={row.sid}
                      time={row.time}
                      icon={icons[kind(row.file)]}
                      size={32}
                      revision={force}
                      gone={() => markGone(row.identity)}
                    />
                    <span className="ellipsis">{row.file.name}</span>
                    <small className="ellipsis">
                      {owners.get(row.profile)?.name} · {row.time ? date.format(row.time) : row.title}
                    </small>
                  </button>
                )
              })}
            </div>
          ) : (
            <Section
              title={
                <span role="status">{available.length === 1 ? '1 file' : available.length + ' files'}</span>
              }
              action={<span>{uiText('Newest first')}</span>}
            >
              {available.slice(0, limit).map(line)}
            </Section>
          )}
          {available.length > limit && (
            <button className="earlier" onClick={() => extend((v) => v + 100)}>
              {uiText('Show more files')}
            </button>
          )}
          {!!unavailable.length && (
            <Section
              title={
                <button
                  className="files-unavailable"
                  aria-expanded={unfolded}
                  onClick={() => unfold(!unfolded)}
                >
                  {unfolded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  {uiText('Unavailable')} ({unavailable.length})
                </button>
              }
            >
              {unfolded && unavailable.map(line)}
            </Section>
          )}
        </>
      ) : (
        !indexing &&
        !index.pending &&
        !(active && (t.loading || t.error)) && (
          <div className="library-empty" role="status">
            <FolderOpen size={30} data-hq-tone={placeTone('files')} />
            <h3>{filtered ? uiText('No matching files') : uiText('No files yet')}</h3>
            <p>
              {filtered
                ? uiText('Try another file name or file type.')
                : bot.members
                  ? 'Files shared in this group will appear here.'
                  : scope === 'current'
                    ? 'Files shared in this conversation will appear here.'
                    : scope === 'account'
                      ? 'Files shared in your saved chats will appear here.'
                      : 'Files from chats with ' + bot.name + ' will appear here.'}
            </p>
            {filtered && (
              <button
                className="secondary"
                onClick={() => {
                  setQuery('')
                  setType('all')
                  period('all')
                  layout(false)
                }}
              >
                {uiText('Clear filters')}
              </button>
            )}
          </div>
        )
      )}
      {active &&
        scope === 'current' &&
        t.next &&
        (error ? (
          <Feedback loading={false} error={error} reload={more} />
        ) : (
          <button className="earlier" disabled={busy || t.loading} onClick={() => void more()}>
            {busy ? <Spinner /> : uiText('Load earlier messages in this chat')}
          </button>
        ))}
      {context.node}
      <PageActionField page="artifacts" query={query} search={setQuery} first={openFirst} />
    </div>
  )
}
