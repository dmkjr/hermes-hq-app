import { uiText } from '../shared/localization'
import { useEffect, useId, useState, type KeyboardEvent, type RefObject } from 'react'
import type { Thread } from '../shared/types'
import { builtIns, commandOptions, type ClawCommand } from '../shared/clawCommands'
import { canOpenAgent, isHQ } from '../shared/availability'
import { gatewayScope } from '../sessionReads'
import { get, interrupt, modal, newChat, openAgent, setDraft, toast, useHQ } from '../store'
import { Dialog, Row, Section, Spinner } from './ui'
import './clawCommands.css'

function Catalog({
  items,
  loading,
  unavailable,
  close,
  choose,
}: {
  items: ClawCommand[]
  loading: boolean
  unavailable: boolean
  close: () => void
  choose: (name: string) => void
}) {
  const hq = useHQ((s) => isHQ(s.host))
  const [query, filter] = useState('')
  const groups = new Map<string, ClawCommand[]>()
  for (const item of items) {
    if (
      ![item.name, item.description, item.category, ...item.aliases]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase())
    )
      continue
    if (!groups.has(item.category)) groups.set(item.category, [])
    groups.get(item.category)!.push(item)
  }
  return (
    <Dialog label={uiText(hq ? "Chat commands" : "OpenClaw commands")} header onClose={close}>
      <div className="claw-catalog">
        <label className="search-field">
          <input
            type="search"
            data-focus
            value={query}
            onChange={(e) => filter(e.target.value)}
            aria-label={uiText("Find command")}
            placeholder={uiText("Find a command or skill")}
          />
        </label>
        <p className="muted">{uiText("Choose a command to put it in the composer. Review it before sending.")}</p>
        {loading ? (
          <Spinner />
        ) : (
          unavailable && (
            <p role="status">{uiText("Couldn’t load gateway commands. Chat shortcuts are still available.")}</p>
          )
        )}
        {[...groups].map(([name, entries]) => (
          <Section title={name} key={name}>
            {entries.map((item) => (
              <Row
                key={item.name}
                detail={[item.description, item.aliases.join(' ')].filter(Boolean).join(' · ')}
                action={() => choose(item.name + (item.arguments ? ' ' : ''))}
              >
                {item.name}
              </Row>
            ))}
          </Section>
        ))}
        {!groups.size && !loading && <p role="status">{uiText("No matching commands.")}</p>}
      </div>
    </Dialog>
  )
}

export const localClawCommands = new Set(['/', '/help', '/commands', '/new', '/model', '/reset', '/clear', '/stop'])

export type ClawCommandClassification = {
  word: string
  arg: string
  isLocal: boolean
  hasUnexpectedArg: boolean
}

export function classifyClawCommand(raw: string): ClawCommandClassification | undefined {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/')) return undefined
  const match =
    trimmed === '/'
      ? (['/', '/', ''] as const)
      : /^(\/[\p{L}\p{N}_.:-]+)(?:\s+([\s\S]*))?$/u.exec(trimmed)
  if (!match) return undefined
  const word = match[1].toLowerCase()
  const arg = (match[2] ?? '').trim()
  const isLocal = localClawCommands.has(word)
  return { word, arg, isLocal, hasUnexpectedArg: isLocal && arg.length > 0 }
}

export function runClawCommand(
  parsed: ClawCommandClassification | undefined,
  opts: {
    enabled: boolean
    hasAttachments: boolean
    key: string
    owner: string
    t: Pick<Thread, 'sid' | 'profile' | 'running'>
    expand: (value: string) => void
    show: () => void
  },
): boolean {
  if (!opts.enabled || !parsed) return false
  const state = get()
  if (state.key !== opts.key) return false
  if (gatewayScope(state.host, state.gatewayTabs?.id) !== opts.owner) return false
  if (opts.hasAttachments) {
    opts.expand('')
    toast('Keep attachments and quoted replies separate from commands.')
    return true
  }
  if (parsed.hasUnexpectedArg) {
    opts.expand('')
    toast(`${parsed.word} doesn’t take arguments.`)
    return true
  }
  switch (parsed.word) {
    case '/new':
      opts.expand('')
      setDraft('', opts.key)
      newChat()
      return true
    case '/model':
      opts.expand('')
      setDraft('', opts.key)
      modal('model')
      return true
    case '/stop':
      opts.expand('')
      if (opts.t.running) {
        setDraft('', opts.key)
        void interrupt(opts.key)
      } else toast('No reply is running.')
      return true
    case '/':
    case '/help':
    case '/commands':
      opts.show()
      return true
    case '/reset':
    case '/clear':
      opts.expand('')
      if (isHQ(state.host)) {
        toast(uiText('Start a new chat with /new to start fresh. Notes your Bot saved stay.'))
        return true
      }
      if (!opts.t.sid) toast('Start a conversation first.')
      else if (!canOpenAgent(state.host, 'system', 'sessionWorkspace/' + opts.t.sid))
        toast('Session workspace isn’t available for this chat.')
      else {
        setDraft('', opts.key)
        openAgent('system', 'sessionWorkspace/' + opts.t.sid, opts.t.profile)
      }
      return true
    default:
      return false
  }
}

export function useClawCommands(
  t: Thread,
  key: string,
  enabled: boolean,
  input: RefObject<HTMLTextAreaElement | null>,
  online: boolean,
) {
  const id = useId()
  const hq = useHQ((s) => isHQ(s.host))
  const owner = useHQ((s) => gatewayScope(s.host, s.gatewayTabs?.id))
  const scope = owner + '\u001f' + key + '\u001f' + (t.sid || '')
  const [expanded, expand] = useState('')
  const [hidden, hide] = useState('')
  const [position, select] = useState(-1)
  const [data, save] = useState<{ scope: string; items: ClawCommand[]; error?: boolean }>()
  const hasAttachments = !!(t.files.length || t.links?.length || t.quoted)
  const eligible = enabled && !hasAttachments
  const viewing = enabled && expanded === scope
  const draft = eligible && t.draft.startsWith('/') && !/[\n\r]/.test(t.draft) ? t.draft : ''
  const parsed = enabled ? classifyClawCommand(t.draft) : undefined
  // HQ's own Bots have no commands beyond the ones built in.
  const requested = enabled && online && !hq && !!(viewing || draft)
  useEffect(() => {
    if (!requested) {
      save(undefined)
      return
    }
    let active = true
    window.hq.call('clawCommands', { profile: t.profile, sid: t.sid }).then(
      (items) => {
        if (active && gatewayScope(get().host, get().gatewayTabs?.id) === owner) save({ scope, items })
      },
      () => {
        if (active && gatewayScope(get().host, get().gatewayTabs?.id) === owner)
          save({ scope, items: [], error: true })
      },
    )
    return () => {
      active = false
    }
  }, [requested, scope, owner, online, t.profile, t.sid])
  useEffect(() => {
    select(-1)
    hide('')
  }, [scope, t.draft])
  useEffect(() => {
    expand('')
  }, [scope])
  const loaded = data?.scope === scope ? data : undefined
  // Side Chat belongs to an OpenClaw gateway.
  const own = hq ? builtIns.filter((item) => item.name !== '/btw') : builtIns
  const items = loaded ? [...own, ...loaded.items] : own
  const options = !viewing && draft && draft !== hidden ? commandOptions(items, draft) : []
  const index = position < options.length ? position : -1
  const active = index >= 0 ? id + '-' + index : undefined
  useEffect(() => {
    if (active) document.getElementById(active)?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const focus = () => requestAnimationFrame(() => input.current?.focus({ preventScroll: true }))
  const close = () => {
    expand('')
    hide(t.draft)
    focus()
  }
  const insert = (value: string) => {
    const state = get()
    if (
      state.key !== key ||
      state.threads[key]?.draft !== t.draft ||
      state.host?.readOnly ||
      state.threads[key]?.readonly ||
      gatewayScope(state.host, state.gatewayTabs?.id) !== owner
    )
      return
    if (!eligible) {
      expand('')
      return toast('Keep attachments and quoted replies separate from commands.')
    }
    const suffix = viewing && !draft && value.endsWith(' ') && t.draft.trim() ? ' ' + t.draft : ''
    expand('')
    setDraft(value.trimEnd() + (suffix || value.slice(value.trimEnd().length)), key)
    focus()
  }
  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!options.length || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false
    const current = options[index < 0 ? 0 : index]
    if (e.key === 'Escape') hide(draft)
    else if (e.key === 'ArrowDown') select((index + 1) % options.length)
    else if (e.key === 'ArrowUp') select((index <= 0 ? options.length : index) - 1)
    else if (
      e.key === 'Tab' ||
      (e.key === 'Enter' &&
        (index >= 0 || (!draft.includes(' ') && draft.length > 1 && draft.toLowerCase() !== current.label)))
    ) {
      if (e.currentTarget.selectionStart !== draft.length) return false
      insert(current.insert)
    } else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }
  const stop = eligible && parsed?.word === '/stop' && !parsed.hasUnexpectedArg && !!t.running
  const actionLabel = !eligible || !parsed?.isLocal
    ? undefined
    : parsed.hasUnexpectedArg
      ? 'Review chat command'
      : parsed.word === '/stop' && t.running
        ? 'Stop reply (/stop)'
        : parsed.word === '/new'
          ? 'Start new chat'
          : parsed.word === '/model'
            ? 'Choose model'
            : 'Review chat command'
  const show = () => expand(scope)
  const rejectAttached = () => {
    if (!enabled || !hasAttachments || get().key !== key) return false
    if (gatewayScope(get().host, get().gatewayTabs?.id) !== owner) return false
    if (!parsed) return false
    expand('')
    toast('Keep attachments and quoted replies separate from commands.')
    return true
  }
  const execute = () => runClawCommand(parsed, { enabled, hasAttachments, key, owner, t, expand, show })
  return {
    keyDown,
    show,
    execute,
    rejectAttached,
    stop,
    actionLabel,
    aria: options.length
      ? { 'aria-controls': id, 'aria-activedescendant': active, 'aria-autocomplete': 'list' as const }
      : {},
    list: options.length > 0 && (
      <div id={id} className="mention-list claw-command-list" role="listbox" aria-label={uiText(hq ? "Chat commands" : "OpenClaw commands")}>
        {options.map((o, i) => (
          <button
            key={i}
            id={id + '-' + i}
            role="option"
            tabIndex={-1}
            aria-selected={i === index}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => insert(o.insert)}
          >
            <strong className="ellipsis">{o.label}</strong>
            <small className="ellipsis">{o.description || o.category}</small>
          </button>
        ))}
      </div>
    ),
    dialog: viewing && (
      <Catalog
        items={items}
        loading={requested && !loaded}
        unavailable={!!loaded?.error}
        close={close}
        choose={insert}
      />
    ),
  }
}
