import { isHQ } from '../shared/availability'
import { thisComputer } from '../shared/computer'
import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { FileText, Folder, FolderOpen, GitCompare, Link2, RefreshCw, Users } from 'lucide-react'
import {
  everyoneRank,
  mentionEdit,
  mentionTrigger,
  pendingReference,
  referenceMime,
  safeMentionPath,
  starters,
  type ReferenceChoice,
  type ReferencePath,
  type ReferencePreview,
} from '../shared/composerReferences'
import { draftURL, shortLink, uniqueLinks } from '../shared/draftLinks'
import { isRemote } from '../shared/availability'
import { chatFileLimitMessage, maxChatFiles } from '../shared/attachmentLimit'
import type { Attachment, Bot, FolderGrant, Thread } from '../shared/types'
import { addFiles, get, setDraft, toast, update, useHQ } from '../store'
import { Face } from './Face'
import { Dialog } from './ui'
import { suggestionScope, type DraftRevision } from '../composerSuggestions'

type Row = { label: string; detail: string; icon?: typeof Folder; bot?: Bot; choose: () => void }
type Review = {
  scope: string
  file: Attachment
  preview?: ReferencePreview
  error?: string
  attach?: () => void
}
const closeFolder = (grant: FolderGrant) =>
  void window.hq.call('folderClose', { grant: grant.grant }).catch(() => {})
const detail = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^Error: /, '')
const part = (path: string) => path.slice(path.lastIndexOf('/') + 1)

export function useMentions(
  t: Thread,
  bot: Bot,
  key: string,
  enabled: boolean,
  input: RefObject<HTMLTextAreaElement | null>,
  cursor: number,
  move: (n: number) => void,
  draft: DraftRevision,
) {
  const id = useId()
  const bots = useHQ((s) => s.bots)
  const remote = useHQ((s) => isRemote(s.host))
  const local = useHQ((s) => thisComputer(s.host?.platform))
  const { scope, mention } = draft
  const query = useMemo(
    () => (mention >= 0 && cursor > mention ? mentionTrigger(t.draft, cursor) : undefined),
    [draft, cursor],
  )
  const [dismissed, dismiss] = useState<typeof query>()
  const [highlight, select] = useState<{ query: typeof query; index: number }>()
  const [opened, open] = useState<{ scope: string; folder: FolderGrant }>()
  const [loaded, store] = useState<{ lookup: object; paths: ReferencePath[]; error?: string }>()
  const [revision, reload] = useState(0)
  const [review, show] = useState<Review>()
  const [waiting, wait] = useState<typeof query>()
  const turn = useRef(0)
  const current = useRef(query)
  const placement = useRef<{
    field: HTMLTextAreaElement
    scope: string
    draft: string
    caret: number
  } | null>(null)
  const folder = opened?.scope === scope ? opened.folder : undefined
  const span = dismissed !== query ? query : undefined
  const linksOnly = !!bot.members || !!t.branch
  const kind = enabled && (!linksOnly || span?.kind === 'url') ? span?.kind : undefined
  const value = span?.value ?? ''
  const lookup = useMemo(() => ({ span, folder, revision }), [span, folder, revision])
  const fileKind = kind === 'file' || kind === 'folder' ? kind : undefined
  const listing = fileKind && (folder || (t.sid && t.cwd)) && safeMentionPath(value, true)
  const matching = loaded?.lookup === lookup ? loaded : undefined
  const isBusy = !!query && waiting === query
  // Place the caret when React commits this edit. A later animation frame
  // could collapse a new selection or steal focus back from another control.
  useLayoutEffect(() => {
    const edit = placement.current
    if (!edit) return
    placement.current = null
    const field = input.current
    if (!field || field !== edit.field || scope !== edit.scope || field.value !== edit.draft) return
    field.focus({ preventScroll: true })
    field.setSelectionRange(edit.caret, edit.caret)
  })
  useLayoutEffect(() => {
    current.current = query
    wait(undefined)
    if (dismissed && dismissed !== query) dismiss(undefined)
    return () => {
      current.current = undefined
      turn.current++
    }
  }, [query, dismissed])
  useEffect(
    () => () => {
      if (folder) closeFolder(folder)
    },
    [folder],
  )
  useEffect(() => {
    if (!fileKind || !listing) return
    let alive = true
    const at = value.lastIndexOf('/') + 1,
      parent = value.slice(0, at),
      term = value.slice(at)
    const read = async () => {
      if (!folder)
        return window.hq.call('referenceList', { profile: t.profile, sid: t.sid, kind: fileKind, value })
      const rows = await window.hq.call('folderRead', {
        profile: t.profile,
        grant: folder.grant,
        path: parent.slice(0, -1),
        hidden: term.startsWith('.'),
      })
      return rows
        .flatMap((item): ReferencePath[] =>
          item.kind === 'link' ||
          (fileKind === 'folder' && item.kind !== 'folder') ||
          !item.name.toLocaleLowerCase().includes(term.toLocaleLowerCase()) ||
          !safeMentionPath(parent + item.name)
            ? []
            : [{ kind: item.kind, path: parent + item.name }],
        )
        .slice(0, 40)
    }
    const timer = setTimeout(() => {
      read().then(
        (paths) => {
          if (alive) store({ lookup, paths })
        },
        (error) => {
          if (alive) store({ lookup, paths: [], error: detail(error) })
        },
      )
    }, 95)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [listing, fileKind, folder, lookup, t.profile, t.sid, value])

  function live() {
    const thread = get().threads[key]
    return (
      !!query &&
      current.current === query &&
      (get().key === key || get().reply?.key === key) &&
      thread?.profile === t.profile &&
      thread.sid === t.sid &&
      thread.cwd === t.cwd &&
      thread.draft === t.draft &&
      thread.draftProject?.id === t.draftProject?.id &&
      !thread.submitting &&
      suggestionScope(get(), key, thread) === scope &&
      !!input.current
    )
  }
  function insert(value = '', space = false) {
    if (!span || !live()) return
    const { draft, caret } = mentionEdit(t.draft, span, value, space)
    placement.current = { field: input.current!, scope, draft, caret }
    setDraft(draft, key)
    move(caret)
  }
  async function chooseFolder(valid: () => boolean) {
    if (!valid()) return
    const selected = await window.hq.call('folderOpen', {
      profile: t.profile,
      sid: t.sid,
      projectId: t.draftProject?.folder || isHQ(get().host) ? undefined : t.draftProject?.id,
      ...(!t.sid && t.draftProject?.folder && { startAt: t.draftProject.key }),
    })
    if (!selected) return
    if (!valid()) {
      closeFolder(selected)
      return
    }
    open({ scope, folder: selected })
    return selected
  }
  function perform(work: (valid: () => boolean) => Promise<unknown>) {
    if (isBusy || !live()) return
    const gen = ++turn.current
    wait(query)
    const valid = () => gen === turn.current && live()
    work(valid)
      .catch((e) => {
        if (valid()) toast(e)
      })
      .finally(() => {
        if (gen === turn.current) wait(undefined)
      })
  }
  function attach(file: Attachment) {
    if (!live() || get().host?.readOnly) return
    if (get().threads[key].files.length >= maxChatFiles) return toast(chatFileLimitMessage)
    void addFiles([file], key)
    if (get().threads[key].files.some((item) => item.id === file.id)) insert()
  }
  async function preview(file: Attachment, adding = false) {
    const entry: Review = { scope, file, attach: adding ? () => attach(file) : undefined }
    show(entry)
    try {
      const data = await window.hq.call('referenceReview', { id: file.id, profile: t.profile, sid: t.sid })
      show((old) => (old === entry ? { ...entry, preview: data } : old))
    } catch (e) {
      show((old) => (old === entry ? { ...entry, error: detail(e) } : old))
    }
  }
  function choose(choice: ReferenceChoice) {
    perform(async (valid) => {
      const git = choice.kind === 'staged' || choice.kind === 'diff'
      const source = git && !folder ? await chooseFolder(valid) : folder
      if (!valid() || (git && !source)) return
      const file = await window.hq.call('referencePick', {
        profile: t.profile,
        sid: t.sid,
        choice,
        grant: source?.grant,
      })
      if (!valid()) return
      if (git) await preview(file, true)
      else attach(file)
    })
  }
  const rows: Row[] = []
  let note = ''
  if (span && !kind && /^[\w.-]*$/.test(span.word)) {
    const word = span.word.toLowerCase()
    if (enabled)
      for (const [label, help] of starters) {
        if (!label.slice(1).startsWith(word) || (linksOnly && label !== '@url:')) continue
        const git = label === '@diff' || label === '@staged'
        rows.push({
          label,
          detail: help,
          icon: git ? GitCompare : label === '@url:' ? Link2 : label === '@file:' ? FileText : Folder,
          choose: () => (git ? choose({ kind: label === '@diff' ? 'diff' : 'staged' }) : insert(label)),
        })
      }
    const aliases = bots.some((b) => b.id.toLowerCase() === 'hermes')
    const choices: { rank: number; row: Row }[] = []
    function mention(label: string, alias: string, other?: Bot) {
      if (!/^[\w.-]+$/.test(alias)) return
      const handle = alias.toLowerCase()
      const name = (label + ' ' + (other?.id ?? '')).toLowerCase()
      if (!handle.includes(word) && !name.includes(word)) return
      // Users address room members by handle. A partial local name must
      // never outrank the handle typed for another seat on this gateway.
      const rank = handle === word ? 0 : handle.startsWith(word) ? 1 : name.startsWith(word) ? 2 : 3
      choices.push({
        rank,
        row: {
          label,
          detail: '@' + alias,
          bot: other,
          icon: other ? undefined : Users,
          choose: () => insert('@' + alias, true),
        },
      })
    }
    for (const other of bots) {
      if (
        other.id === bot.id ||
        other.hidden ||
        other.members ||
        (bot.members && !bot.members.includes(other.id))
      )
        continue
      const alias =
        bot.handles?.[other.id] || (enabled && !bot.members && other.id === 'default' && !aliases ? 'hermes' : other.id)
      mention(other.name, alias, other)
    }
    for (const [id, label] of Object.entries(bot.linkedMembers ?? {})) {
      const alias = bot.handles?.[id]
      if (alias) mention(label, alias)
    }
    rows.push(
      ...choices
        .sort((a, b) => a.rank - b.rank)
        .slice(0, 6)
        .map((choice) => choice.row),
    )
    const everyone = bot.members && everyoneRank(word, Object.values(bot.handles ?? {}))
    if (everyone) {
      const row = { label: '@everyone', detail: uiText('Every bot in this group chat'), icon: Users, choose: () => insert('@everyone', true) }
      if (everyone === 'first') rows.unshift(row)
      else rows.push(row)
    }
  }
  if (kind === 'url') {
    const url = draftURL(value)
    if (!url)
      note = value
        ? 'Enter a web address without a username or password.'
        : 'Type or paste a web address after @url:'
    else
      rows.push({
        label: 'Attach link',
        detail: shortLink(url),
        icon: Link2,
        choose: () => {
          if (!live()) return
          try {
            update(key, { links: uniqueLinks([...(get().threads[key].links ?? []), url]) })
            insert()
          } catch (e) {
            toast(e)
          }
        },
      })
  }
  if (fileKind) {
    const path = (value: string) => insert('@' + fileKind + ':' + (/\s/.test(value) ? '"' : '') + value)
    const prefix = value.slice(0, value.lastIndexOf('/') + 1)
    if (!safeMentionPath(value, true)) note = 'Stay within the selected folder.'
    else if (listing && !matching) note = 'Looking in this folder…'
    else if (listing) {
      if (matching?.error) note = matching.error
      else if (!matching?.paths.length) note = 'No matches in this folder.'
      if (fileKind === 'folder' && prefix && value === prefix)
        rows.push({
          label: 'Attach this folder',
          detail: prefix,
          icon: Folder,
          choose: () => choose({ kind: 'folder', path: prefix.slice(0, -1) }),
        })
      for (const item of matching?.paths ?? []) {
        const folder = item.kind === 'folder'
        const name = part(item.path)
        if (!folder || fileKind === 'folder')
          rows.push({
            label: name,
            detail: folder
              ? 'Attach folder'
              : item.path === name
                ? 'Attach file'
                : item.path.slice(0, -name.length),
            icon: folder ? Folder : FileText,
            choose: () => choose(item),
          })
        if (folder)
          rows.push({
            label: name + '/',
            detail: 'Browse folder',
            icon: FolderOpen,
            choose: () => path(item.path + '/'),
          })
      }
      if (prefix)
        rows.push({
          label: 'Up one folder',
          detail: prefix,
          icon: FolderOpen,
          choose: () => path(prefix.slice(0, prefix.slice(0, -1).lastIndexOf('/') + 1)),
        })
      if (matching && !matching.paths.length)
        rows.push({
          label: 'Retry',
          detail: 'Refresh folder',
          icon: RefreshCw,
          choose: () => reload((n) => n + 1),
        })
    }
    if (!listing || matching)
      rows.push({
        label: remote ? 'Browse gateway folder' : folder ? 'Change folder…' : 'Choose folder…',
        detail: folder?.root ?? t.cwd ?? 'Choose where to look',
        icon: FolderOpen,
        choose: () => perform(chooseFolder),
      })
  }
  const visible = rows.length > 0 || !!note
  const index = highlight && highlight.query === query && highlight.index < rows.length ? highlight.index : 0
  const active = rows.length ? id + '-' + index : undefined
  useEffect(() => {
    if (active) document.getElementById(active)?.scrollIntoView({ block: 'nearest' })
  }, [active, query])
  function keyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!visible || e.shiftKey || e.metaKey || e.altKey || e.ctrlKey) return false
    if (e.key === 'Escape') {
      dismiss(query)
      wait(undefined)
    } else if (rows.length && (e.key === 'ArrowUp' || e.key === 'ArrowDown'))
      select({ query, index: (index + rows.length + (e.key === 'ArrowUp' ? -1 : 1)) % rows.length })
    else if (e.key === 'Enter' || e.key === 'Tab') {
      if (e.key === 'Tab' && (isBusy || !rows[index])) return false
      if (!isBusy) rows[index]?.choose()
    } else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }
  function close() {
    show(undefined)
    input.current?.focus({ preventScroll: true })
  }
  const panel = review?.scope === scope ? review : undefined
  return {
    keyDown,
    visible,
    reviewPending: () => {
      const end = pendingReference(t.draft)
      if (!end || !input.current) return false
      if (linksOnly && !/@url:/i.test(t.draft.slice(0, end).split(/\s/).at(-1) ?? '')) {
        toast('Use the + menu for available attachments in this chat.')
        return true
      }
      input.current.focus()
      input.current.setSelectionRange(end, end)
      dismiss(undefined)
      move(end)
      if (!visible || !span || cursor !== end) toast('Review the reference before sending.')
      else if (!isBusy && rows.length) rows[index]?.choose()
      return true
    },
    preview: (file: Attachment) => (file.mime === referenceMime ? () => void preview(file) : undefined),
    aria: visible
      ? { 'aria-controls': id, 'aria-activedescendant': active, 'aria-autocomplete': 'list' as const }
      : {},
    list: visible && (
      <div
        className="mention-list claw-command-list composer-references"
        id={id}
        role="listbox"
        aria-label={enabled ? 'Bots and references' : 'Bot mentions'}
        aria-busy={isBusy}
      >
        {(note || isBusy) && (
          <div role="status" className="hint">
            {isBusy ? 'Checking the selection…' : note}
          </div>
        )}
        {rows.map(({ label, detail, icon: Icon, bot, choose }, i) => (
          <button
            role="option"
            key={i}
            id={id + '-' + i}
            aria-selected={i === index}
            tabIndex={-1}
            disabled={isBusy}
            onMouseDown={(e) => e.preventDefault()}
            onClick={choose}
            title={label + ' · ' + detail}
          >
            {bot ? <Face bot={bot} size={22} /> : Icon && <Icon size={16} />}
            <strong className="ellipsis">{label}</strong>
            <small className="ellipsis">{detail}</small>
          </button>
        ))}
      </div>
    ),
    dialog: panel && (
      <Dialog
        header
        label={uiText("Review reference")}
        className="reference-preview"
        onClose={close}
        footer={
          <>
            <button data-focus className="secondary" onClick={close}>
              {panel.attach ? uiText("Cancel") : uiText("Close")}
            </button>
            {panel.attach ? (
              <button
                className="primary"
                disabled={!panel.preview}
                onClick={() => {
                  panel.attach?.()
                  close()
                }}
              >
                Attach changes
              </button>
            ) : (
              <button
                className="secondary"
                onClick={() => {
                  update(key, (old) => ({ ...old, files: old.files.filter((f) => f.id !== panel.file.id) }))
                  close()
                }}
              >
                {uiText("Remove")}
              </button>
            )}
          </>
        }
      >
        <div className="dialog-body">
          <strong>{panel.file.name}</strong>
          {panel.preview ? (
            <>
              <p className="hint">
                {bot.name} · {panel.preview.remote ? uiText("Gateway") : uiText(local)} · {panel.preview.root}
              </p>
              <pre tabIndex={0}>{panel.preview.text}</pre>
            </>
          ) : panel.error ? (
            <p role="alert">{errorWords(panel.error)}</p>
          ) : (
            <p role="status">{uiText("Checking reference…")}</p>
          )}
        </div>
      </Dialog>
    ),
  }
}
