import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlarmClock, ArrowLeft, BookOpen, Brain, FolderOpen, FolderSearch, MessageCircle, PenLine, Plus, RefreshCw, Search, Settings2, Trash2, UserRound, X } from 'lucide-react'
import { matchWords } from '../shared/agent'
import { displayName } from '../shared/displayName'
import { errorWords } from '../shared/errorWords'
import type { HQFoundSkill, HQHostReply, HQHostRequest, HQNotes, HQSkill, HQSkillBots } from '../shared/hqHost'
import { addNote, changeNote, readNotes, roomLeft, type Note } from '../shared/hqNotes'
import { botWords, groupFound, skillName } from '../shared/hqSkills'
import { errorText } from '../shared/identity'
import { language, uiText } from '../shared/localization'
import type { Bot } from '../shared/types'
import { get, modal, setDraft, startDraft, useHQ } from '../store'
import { Brand } from './Brand'
import { Field } from './GatewaySignIn'
import { Button, Dialog, Feedback, Row, Section, Spinner, Toggle, useResource } from './ui'
import '../agent.css'
import './hqKnowledge.css'

const ask = (request: HQHostRequest): Promise<HQHostReply> => window.hq.call('hqHost', request)
const fill = (key: string, ...values: string[]) => uiText(key).replace(/%@/g, () => values.shift() ?? '')
const unread = () => Error('HQ couldn’t read this. Try again.')

/** Asks before something typed or saved is lost. Cancel has the focus. */
function Confirm({
  title,
  children,
  yes,
  no = 'Cancel',
  act,
  close,
}: {
  title: string
  children: ReactNode
  yes: string
  no?: string
  act: () => void | Promise<void>
  close: () => void
}) {
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  async function run() {
    if (busy) return
    wait(true)
    fail('')
    try {
      await act()
    } catch (e) {
      fail(errorText(e))
      wait(false)
    }
  }
  return (
    <Dialog
      header
      label={title}
      onClose={() => !busy && close()}
      footer={
        <>
          <button className="secondary" data-focus disabled={busy} onClick={close}>
            {uiText(no)}
          </button>
          <button className="secondary danger" disabled={busy} onClick={() => void run()}>
            {busy ? <Spinner /> : uiText(yes)}
          </button>
        </>
      }
    >
      <div className="dialog-body">
        {children}
        {error && <p className="error" role="alert">{errorWords(error)}</p>}
      </div>
    </Dialog>
  )
}

/** A save found newer text. What the person typed stays until they choose. */
function Changed({ keep, reload }: { keep: () => void; reload: () => void }) {
  return (
    <div className="agent-banner" role="alert">
      <span className="spacer">{uiText('This changed while you were writing. What you typed is still here.')}</span>
      <button type="button" className="link" onClick={keep}>
        {uiText('Keep mine')}
      </button>
      <button type="button" className="link" onClick={reload}>
        {uiText('Reload')}
      </button>
    </div>
  )
}

// ------------------------------------------------------------ Memory

function room({ text, limit }: HQNotes, used = text.length) {
  const count = roomLeft(limit, used, language === 'en')
  return count ? fill('Room for about %@ more words', count.toLocaleString()) : uiText('Almost full. Delete a note to make room.')
}

type MemoryProps = { bot: Bot; protect: (kind?: string) => void; leave: (action: () => void) => void }

/** More › Memory for a Bot HQ runs: its own notes, and what every Bot knows about the person. */
export function HQMemory({ bot, protect, leave }: MemoryProps) {
  const [tab, pick] = useState<'notes' | 'about'>('notes')
  const tabs = [
    ['notes', 'Bot notes', Brain],
    ['about', 'About you', UserRound],
  ] as const
  return (
    <>
      <div className="agent-pills">
        {tabs.map(([id, label, Icon]) => (
          <button key={id} aria-pressed={tab === id} onClick={() => tab !== id && leave(() => pick(id))}>
            <Icon size={14} />
            {uiText(label)}
          </button>
        ))}
      </div>
      {tab === 'notes' ? <BotNotes bot={bot} protect={protect} /> : <AboutYou protect={protect} />}
    </>
  )
}

type Edit = { note?: Note; text: string }

function BotNotes({ bot, protect }: Pick<MemoryProps, 'bot' | 'protect'>) {
  const id = useId()
  const profile = bot.id
  const data = useResource(async () => {
    const { notes } = await ask({ action: 'notes', profile })
    if (!notes) throw unread()
    return notes
  }, [profile], true)
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  const [edit, start] = useState<Edit>()
  const [removing, remove] = useState<Note | 'all'>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [stale, warn] = useState(false)
  const [query, type] = useState('')
  const saved = data.value
  const notes = useMemo(() => readNotes(saved?.text ?? ''), [saved?.text])
  // The note being edited is in the form.
  const shown = notes.filter((note) => note.line !== edit?.note?.line && (!query.trim() || matchWords(note.text, query)))
  const dirty = !!edit && edit.text.trim() !== (edit.note?.text ?? '')
  useEffect(() => {
    if (dirty) protect('note')
    return () => protect()
  }, [dirty, protect])
  // The Bot can write a note while this page is open.
  useEffect(() => {
    if (edit) return
    addEventListener('focus', data.reload)
    return () => removeEventListener('focus', data.reload)
  }, [!edit, data.reload])
  const close = () => {
    start(undefined)
    fail('')
    warn(false)
  }
  /** Saves the whole list as it was read, with one change. */
  async function write(text: string) {
    try {
      const { notes: next } = await ask({ action: 'saveNotes', profile, revision: saved!.revision, text })
      if (next) data.reloadWith(next)
      else data.reload()
    } catch (e) {
      const { notes: now } = await ask({ action: 'notes', profile }).catch(() => ({ notes: undefined }))
      if (now && now.revision !== saved!.revision) data.reloadWith(now)
      throw Object.assign(Error(errorText(e)), { stale: !!now && now.revision !== saved!.revision })
    }
  }
  async function save() {
    if (!edit || !saved || busy || !edit.text.trim()) return
    // The note itself may be gone by now. Then this is a new one.
    const text = (edit.note && changeNote(saved.text, edit.note, edit.text)) ?? addNote(saved.text, edit.text)
    if (text.length > saved.limit && text.length >= saved.text.length) return fail('There is no room for this note. Shorten it, or delete one you no longer need.')
    wait(true)
    fail('')
    warn(false)
    try {
      await write(text)
      close()
    } catch (e) {
      if ((e as { stale?: boolean }).stale) warn(true)
      else fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  const locked = readOnly || busy || !saved
  if (!saved) return <Feedback {...data} />
  const empty = !notes.length
  const form = edit && (
    <form
      className="agent-form"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <label className="field-label" htmlFor={id}>{uiText(edit.note ? 'Edit note' : 'New note')}</label>
      <textarea id={id} className="field hq-note" autoFocus value={edit.text} maxLength={2000} disabled={busy}
        placeholder={uiText('One thing worth knowing in every chat.')}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
          e.preventDefault()
          void save()
        }}
        onChange={(e) => start({ ...edit, text: e.target.value })} />
      {stale && (
        <Changed
          keep={() => warn(false)}
          reload={() => {
            const note = edit.note && notes.find((row) => row.line === edit.note!.line)
            if (note) start({ note, text: note.text })
            else start(undefined)
            warn(false)
          }}
        />
      )}
      {error && <p className="error" role="alert">{errorWords(error)}</p>}
      <div className="agent-actions">
        <button type="button" className="secondary" disabled={busy} onClick={close}>{uiText('Cancel')}</button>
        <button className="primary" disabled={busy || stale || !edit.text.trim()}>{busy ? <Spinner /> : uiText('Save note')}</button>
      </div>
    </form>
  )
  return (
    <>
      <p className="agent-note">{fill('What %@ keeps between chats and reads at the start of each reply.', bot.name)}</p>
      {data.error && <Feedback {...data} />}
      {!empty && (
        <div className="agent-actions hq-notes-actions">
          <small>{room(saved)}</small>
          <Button plain icon={RefreshCw} size={15} data-page-refresh label={uiText('Refresh')} busy={data.loading} onClick={data.reload} />
          {!readOnly && (
            <>
              <button className="secondary" disabled={locked || !!edit} onClick={() => remove('all')}>{uiText('Delete all…')}</button>
              <button className="primary" disabled={locked || !!edit} onClick={() => { type(''); start({ text: '' }) }}>
                <Plus size={14} /> {uiText('Add note')}
              </button>
            </>
          )}
        </div>
      )}
      {form}
      {notes.length > 8 && (
        <div className="agent-filters">
          <label className="search-field">
            <Search size={16} />
            <input type="search" aria-label={uiText('Find a note')} placeholder={uiText('Find a note')} value={query} onChange={(e) => type(e.target.value)} />
          </label>
        </div>
      )}
      {shown.length > 0 && (
        <Section>
          {shown.map((note) => (
            <div key={note.line} className="memory-note">
              <p>{note.text}</p>
              {!readOnly && (
                <>
                  <Button plain icon={PenLine} size={14} disabled={locked || !!edit} label={fill('Edit “%@”', note.text)} title={uiText('Edit note')}
                    onClick={() => { fail(''); start({ note, text: note.text }) }} />
                  <Button plain icon={Trash2} size={14} disabled={locked || !!edit} label={fill('Delete “%@”', note.text)} title={uiText('Delete note')}
                    onClick={() => remove(note)} />
                </>
              )}
            </div>
          ))}
        </Section>
      )}
      {!empty && !edit && !shown.length && <div className="agent-empty">{uiText('No matching notes.')}</div>}
      {empty && !edit && (
        <div className="agent-empty">
          <BookOpen size={23} />
          <strong>{uiText('No notes yet')}</strong>
          <span>{fill('Tell %@ something worth keeping, such as how you like your mornings planned. It saves a short note and remembers it in every chat.', bot.name)}</span>
          {!readOnly && (
            <button className="secondary" disabled={locked} onClick={() => start({ text: '' })}>
              <Plus size={14} /> {uiText('Add note')}
            </button>
          )}
        </div>
      )}
      {removing && (
        <Confirm
          title={uiText(removing === 'all' ? 'Delete all notes?' : 'Delete this note?')}
          yes={removing === 'all' ? 'Delete all' : 'Delete'}
          close={() => remove(undefined)}
          act={async () => {
            const text = removing === 'all' ? '' : changeNote(saved.text, removing)
            if (text !== undefined) await write(text)
            remove(undefined)
          }}
        >
          {removing !== 'all' && <p className="hq-quote">{removing.text}</p>}
          <p>{fill(removing === 'all' ? '%@ forgets everything it noted. Its chats stay.' : '%@ no longer knows this in new replies. Its chats stay.', bot.name)}</p>
        </Confirm>
      )}
    </>
  )
}

function AboutYou({ protect }: Pick<MemoryProps, 'protect'>) {
  const data = useResource(async () => {
    const { notes } = await ask({ action: 'about' })
    if (!notes) throw unread()
    return notes
  }, [])
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  const [base, load] = useState<HQNotes>()
  const [text, type] = useState('')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [now, warn] = useState<HQNotes>()
  const [done, finish] = useState(false)
  const show = (value: HQNotes) => {
    load(value)
    type(value.text)
  }
  useEffect(() => {
    if (data.value) show(data.value)
  }, [data.value])
  const dirty = !!base && text !== base.text
  useEffect(() => {
    if (dirty) protect('note')
    return () => protect()
  }, [dirty, protect])
  async function save() {
    if (!base || !dirty || busy) return
    wait(true)
    fail('')
    try {
      const { notes } = await ask({ action: 'saveAbout', revision: base.revision, text })
      show(notes ?? { ...base, text })
      if (!notes) data.reload()
      finish(true)
    } catch (e) {
      const { notes } = await ask({ action: 'about' }).catch(() => ({ notes: undefined }))
      if (notes && notes.revision !== base.revision) warn(notes)
      else fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <p className="agent-note">{uiText('Every Bot that HQ runs reads this. Only you can change it.')}</p>
      {!base && <Feedback {...data} />}
      {base && (
        <form
          className="agent-form"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <textarea className="field hq-about" aria-label={uiText('About you')} value={text} maxLength={base.limit} readOnly={readOnly} disabled={busy}
            placeholder={uiText('Your name, how you like to be spoken to, the people and work your Bots should know about.')}
            onChange={(e) => {
              type(e.target.value)
              finish(false)
            }} />
          {now && (
            <Changed
              keep={() => {
                load(now)
                warn(undefined)
              }}
              reload={() => {
                show(now)
                warn(undefined)
              }}
            />
          )}
          {error && <p className="error" role="alert">{errorWords(error)}</p>}
          {!readOnly && (
            <div className="agent-actions">
              <small role="status">
                {done && !dirty ? uiText('Saved') : text.length > base.limit * 0.8 ? fill('Room for about %@ more words', roomLeft(base.limit, text.length, language === 'en').toLocaleString()) : ''}
              </small>
              <button className="primary" disabled={!dirty || busy || !!now}>{busy ? <Spinner /> : uiText('Save')}</button>
            </div>
          )}
        </form>
      )}
    </>
  )
}

// ------------------------------------------------------------ Skills

const has = (skill: Pick<HQSkill, 'bots'>, bot: string) => skill.bots === 'all' || skill.bots.includes(bot)
const trust = 'A skill never lets a Bot do more than you allow. Add only skills you trust.'

function useBots() {
  const bots = useHQ((s) => s.bots)
  return useMemo(() => bots.filter((bot) => !bot.members), [bots])
}
/** Which Bots have it, by name. */
function BotsChoice({
  value,
  change,
  disabled,
}: {
  value: HQSkillBots
  change: (bots: HQSkillBots) => void
  disabled?: boolean
}) {
  const bots = useBots()
  return (
    <Section title={uiText('Bots that can use it')}>
      <Row
        detail={uiText('Bots you make later have it too.')}
        right={
          <Toggle label={uiText('All Bots')} on={value === 'all'} disabled={disabled}
            change={(on) => change(on ? 'all' : bots.map((bot) => bot.id))} />
        }
      >
        {uiText('All Bots')}
      </Row>
      {value !== 'all' &&
        bots.map((bot) => (
          <Row
            key={bot.id}
            right={
              <Toggle label={bot.name} on={value.includes(bot.id)} disabled={disabled}
                change={(on) => change(on ? [...value, bot.id] : value.filter((id) => id !== bot.id))} />
            }
          >
            {bot.name}
          </Row>
        ))}
    </Section>
  )
}

/** Puts the start of a message in the composer. The person finishes and sends it. */
function draftInChat(skill: string, bot: Bot) {
  const { active, manage, workspace, key, threads } = get()
  const text = fill('Use the %@ skill to', skill) + ' '
  if (bot.id !== active || workspace || manage) return startDraft(bot.id, text)
  modal()
  setDraft([threads[key]?.draft, text].filter(Boolean).join('\n'))
}

function SkillFields({
  description,
  instructions,
  change,
  disabled,
}: {
  description: string
  instructions: string
  change: (next: { description?: string; instructions?: string }) => void
  disabled?: boolean
}) {
  const id = useId()
  return (
    <>
      <label className="field-label" htmlFor={id + 'd'}>{uiText('When to use it')}</label>
      <textarea id={id + 'd'} className="field hq-note" value={description} maxLength={1024} disabled={disabled}
        placeholder={uiText('Plans a week of meals and writes the shopping list. Use it when someone asks what to cook.')}
        onChange={(e) => change({ description: e.target.value })} />
      <label className="field-label" htmlFor={id + 'i'}>{uiText('Instructions')}</label>
      <textarea id={id + 'i'} className="field hq-steps" value={instructions} disabled={disabled}
        placeholder={uiText('The steps, in your own words. Say what a good result looks like.')}
        onChange={(e) => change({ instructions: e.target.value })} />
    </>
  )
}

type View = { page: 'list' } | { page: 'skill'; name: string } | { page: 'new' } | { page: 'add' }
type PageProps = {
  /** Work that a click on Back would lose. */
  protect: (dirty: boolean) => void
  done: (notice?: string) => void
  /** The bar under the page, which stays in view. */
  footer: (buttons: ReactNode) => ReactNode
}

export function HQSkills({ bot }: { bot: Bot }) {
  const bots = useBots()
  const data = useResource(async () => (await ask({ action: 'skills' })).skills ?? [], [], true)
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  const [view, show] = useState<View>({ page: 'list' })
  const [query, type] = useState('')
  const [notice, inform] = useState('')
  const [leaving, askLeave] = useState<() => void>()
  const dirty = useRef(false)
  const header = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const last = useRef('')
  const protect = (value: boolean) => {
    dirty.current = value
  }
  const leave = (action: () => void) => (dirty.current ? askLeave(() => action) : action())
  const open = (next: View) => {
    dirty.current = false
    inform('')
    if (next.page === 'skill') last.current = next.name
    show(next)
  }
  const done = (words = '') => {
    dirty.current = false
    show({ page: 'list' })
    inform(words)
    data.reload()
  }
  useLayoutEffect(() => {
    if (view.page !== 'list') return header.current?.querySelector('button')?.focus()
    list.current?.querySelector<HTMLElement>('[data-skill="' + CSS.escape(last.current) + '"]')?.focus()
  }, [view.page])
  const skills = data.value ?? []
  const shown = skills.filter((skill) => matchWords([skill.name, displayName(skill.name), skill.description].join(' '), query))
  const title =
    view.page === 'skill' ? displayName(view.name) : uiText(view.page === 'new' ? 'New skill' : view.page === 'add' ? 'Add skills' : 'Skills')
  const page: PageProps = { protect, done, footer: (buttons) => <div className="dialog-footer">{buttons}</div> }
  return (
    <Dialog label={uiText('Skills')} className="apps-dialog hq-skills" onClose={() => leave(() => modal())}>
      <div className="apps-header" ref={header}>
        {view.page !== 'list' && (
          <Button plain icon={ArrowLeft} label={uiText('Back to skills')} onClick={() => leave(() => { open({ page: 'list' }); data.reload() })} />
        )}
        <div className="apps-title">
          <h2 className="ellipsis">{title}</h2>
          {view.page === 'list' && <small>{uiText('Steps your Bots follow when a task calls for them')}</small>}
        </div>
        {view.page === 'list' && (
          <Button plain icon={RefreshCw} size={16} data-page-refresh label={uiText('Refresh skills')} busy={data.loading} onClick={data.reload} />
        )}
      </div>
      {view.page === 'skill' && <SkillPage key={view.name} name={view.name} bot={bot} bots={bots} readOnly={readOnly} {...page} />}
      {view.page === 'new' && <NewSkill {...page} />}
      {view.page === 'add' && <AddSkills {...page} />}
      {view.page === 'list' && (
        <>
          <div className="apps-controls">
            <div className="apps-search">
              <label className="search-field">
                <Search size={18} />
                <input data-focus type="search" aria-label={uiText('Search skills')} placeholder={uiText('Search skills')}
                  value={query} onChange={(e) => type(e.target.value)} />
                {query && <Button icon={X} plain label={uiText('Clear search')} onClick={() => type('')} />}
              </label>
              {!readOnly && (
                <>
                  <button className="secondary" onClick={() => open({ page: 'new' })}>{uiText('New skill')}</button>
                  <button className="primary" onClick={() => open({ page: 'add' })}>{uiText('Add skills…')}</button>
                </>
              )}
            </div>
          </div>
          <div className="app-list" ref={list}>
            {notice && <p role="status" className="hint">{notice}</p>}
            {!data.value && <Feedback {...data} />}
            {data.value && data.error && <Feedback {...data} />}
            {data.value && !shown.length && (
              <div className="search-empty">
                {skills.length ? uiText('No matching skills') : (
                  <>
                    <strong>{uiText('No skills yet')}</strong>
                    <span>{uiText('Write down how you like something done, or add skills you already have in Claude Code or Codex.')}</span>
                  </>
                )}
                {skills.length > 0 && <button className="link" onClick={() => type('')}>{uiText('Clear search')}</button>}
              </div>
            )}
            <div className="app-grid">
              {shown.map((skill) => (
                <div className="app-cell" key={skill.name}>
                  <button className="app-name" data-skill={skill.name} onClick={() => open({ page: 'skill', name: skill.name })}>
                    <Brand slug={'skill:' + skill.name} skill />
                    <span>
                      <strong className="ellipsis" title={skill.name}>{displayName(skill.name)}</strong>
                      <small className={skill.problem ? 'app-issue' : undefined} title={skill.problem ? undefined : skill.description}>
                        {skill.problem ? errorWords(skill.problem) : skill.description}
                      </small>
                      <small>{botWords(skill.bots, bots)}</small>
                    </span>
                  </button>
                </div>
              ))}
            </div>
            {skills.length > 0 && <p className="hint">{uiText(trust)}</p>}
          </div>
        </>
      )}
      {leaving && (
        <Confirm title={uiText('Discard changes?')} yes="Discard" no="Keep editing" close={() => askLeave(undefined)}
          act={() => {
            askLeave(undefined)
            dirty.current = false
            leaving()
          }}>
          <p>{uiText('What you typed here isn’t saved yet.')}</p>
        </Confirm>
      )}
    </Dialog>
  )
}

function SkillPage({ name, bot, bots, readOnly, protect, done, footer }: PageProps & { name: string; bot: Bot; bots: Bot[]; readOnly: boolean }) {
  const form = useId()
  const data = useResource(async () => {
    const { skill } = await ask({ action: 'skill', name })
    if (!skill) throw unread()
    return skill
  }, [name], true)
  type Skill = NonNullable<HQHostReply['skill']>
  const [saved, load] = useState<Skill>()
  const [text, type] = useState({ description: '', instructions: '' })
  const [busy, wait] = useState<'save' | 'bots'>()
  const [error, fail] = useState('')
  const [now, warn] = useState<Skill>()
  const [savedNow, finish] = useState(false)
  const [removing, remove] = useState(false)
  const show = (skill: Skill) => {
    load(skill)
    type({ description: skill.description, instructions: skill.instructions })
  }
  useEffect(() => {
    if (data.value) show(data.value)
  }, [data.value])
  const dirty = !!saved && (text.description !== saved.description || text.instructions !== saved.instructions)
  useEffect(() => protect(dirty), [dirty])
  const read = async () => (await ask({ action: 'skill', name }).catch(() => ({ skill: undefined }))).skill
  async function save() {
    if (!saved || !dirty || busy || !text.description.trim()) return
    wait('save')
    fail('')
    try {
      const { skill } = await ask({ action: 'saveSkill', name, revision: saved.revision, ...text })
      const next = skill ?? (await read())
      if (next) show(next)
      finish(true)
    } catch (e) {
      const next = await read()
      if (next && next.revision !== saved.revision) warn(next)
      else fail(errorText(e))
    } finally {
      wait(undefined)
    }
  }
  async function choose(value: HQSkillBots) {
    if (!saved || busy) return
    const before = saved.bots
    wait('bots')
    fail('')
    load({ ...saved, bots: value })
    try {
      await ask({ action: 'skillBots', name, bots: value })
    } catch (e) {
      load((old) => old && { ...old, bots: before })
      fail(errorText(e))
    } finally {
      wait(undefined)
    }
  }
  if (!saved) return <div className="app-detail dialog-body"><Feedback {...data} /></div>
  const locked = readOnly || !!busy
  const user = has(saved, bot.id) ? bot : bots.find((one) => has(saved, one.id))
  return (
    <>
      <div className="app-detail dialog-body">
        {saved.problem && <p className="error" role="status">{errorWords(saved.problem)}</p>}
        <form
          id={form}
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <SkillFields {...text} disabled={locked} change={(next) => {
            type((old) => ({ ...old, ...next }))
            finish(false)
          }} />
        </form>
        {now && (
          <Changed
            keep={() => {
              load(now)
              warn(undefined)
            }}
            reload={() => {
              show(now)
              warn(undefined)
            }}
          />
        )}
        {error && <p className="error" role="alert">{errorWords(error)}</p>}
        <BotsChoice value={saved.bots} change={(value) => void choose(value)} disabled={locked} />
        <Section>
          {!saved.problem && user && (
            <Row icon={MessageCircle} detail={fill('Starts a message to %@. You finish and send it.', user.name)}
              action={dirty ? undefined : () => draftInChat(saved.name, user)}>
              {uiText('Use in chat')}
            </Row>
          )}
          <Row icon={FolderOpen}
            detail={[
              saved.files === 1 ? uiText('1 more file') : saved.files > 1 ? fill('%@ more files', String(saved.files)) : '',
              saved.scripts ? uiText('Has scripts') : '',
            ].filter(Boolean).join(' · ') || undefined}
            action={readOnly ? undefined : () => {
              fail('')
              void ask({ action: 'showSkill', name }).catch((e) => fail(errorText(e)))
            }}>
            {uiText('Show in Finder')}
          </Row>
          {!readOnly && (
            <Row icon={Trash2} className="danger" action={busy ? undefined : () => remove(true)}>
              {uiText('Delete skill…')}
            </Row>
          )}
        </Section>
      </div>
      {!readOnly && footer(
        <>
          <small role="status" className="hq-saved">{savedNow && !dirty ? uiText('Saved') : ''}</small>
          <button className="primary" type="submit" form={form} disabled={!dirty || locked || !!now || !text.description.trim()}>
            {busy === 'save' ? <Spinner /> : uiText('Save')}
          </button>
        </>,
      )}
      {removing && (
        <Confirm title={fill('Delete %@?', displayName(saved.name))} yes="Delete" close={() => remove(false)}
          act={async () => {
            await ask({ action: 'deleteSkill', name, revision: saved.revision })
            done(uiText('Skill moved to the Trash.'))
          }}>
          <p>{uiText('Your Bots stop using it. Its folder moves to the Trash.')}</p>
        </Confirm>
      )}
    </>
  )
}

function NewSkill({ protect, done, footer }: PageProps) {
  const form = useId()
  const [name, rename] = useState('')
  const [text, type] = useState({ description: '', instructions: '' })
  const [bots, choose] = useState<HQSkillBots>('all')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const folder = skillName(name)
  const ready = !!folder && !!text.description.trim() && !!text.instructions.trim() && !busy
  useEffect(() => protect(!!(name + text.description + text.instructions).trim()), [name, text])
  async function create() {
    if (!ready) return
    wait(true)
    fail('')
    try {
      await ask({ action: 'createSkill', name: folder, ...text, bots })
      done(fill('Added %@.', displayName(folder)))
    } catch (e) {
      fail(errorText(e))
      wait(false)
    }
  }
  return (
    <>
      <form
        id={form}
        className="app-detail dialog-body"
        onSubmit={(e) => {
          e.preventDefault()
          void create()
        }}
      >
        <Field label={uiText('Name')} value={name} change={rename} maxLength={64} disabled={busy} placeholder={uiText('Weekly meals')} autoFocus />
        {name.trim() && folder !== name.trim() && (
          <p className="hint" role="status">
            {folder ? fill('Saved as %@.', folder) : uiText('Use letters from a to z or numbers in the name.')}
          </p>
        )}
        <SkillFields {...text} disabled={busy} change={(next) => type((old) => ({ ...old, ...next }))} />
        <BotsChoice value={bots} change={choose} disabled={busy} />
        {error && <p className="error" role="alert">{errorWords(error)}</p>}
      </form>
      {footer(
        <button className="primary" type="submit" form={form} disabled={!ready}>
          {busy ? <Spinner /> : uiText('Create skill')}
        </button>,
      )}
    </>
  )
}

const places: Record<HQFoundSkill['from'], string> = {
  'Claude Code': 'Claude Code',
  Codex: 'Codex',
  Hermes: 'Hermes',
  Agents: 'Shared by several apps',
  Folder: 'From your folder',
}
function AddSkills({ protect, done, footer }: PageProps) {
  const data = useResource(async () => (await ask({ action: 'findSkills' })).found ?? [], [])
  const [folder, open] = useState<HQFoundSkill[]>()
  const [picked, pick] = useState<string[]>([])
  const [query, type] = useState('')
  const [bots, choose] = useState<HQSkillBots>('all')
  const [busy, wait] = useState<'folder' | 'add'>()
  const [error, fail] = useState('')
  const [result, finish] = useState<{ added: number; failed: NonNullable<HQHostReply['failed']> }>()
  const found = useMemo(() => [...(folder ?? []), ...(data.value ?? [])], [folder, data.value])
  const usable = (skill: HQFoundSkill) => !skill.taken && !skill.problem
  const shown = found.filter((skill) => matchWords([skill.name, displayName(skill.name), skill.description, uiText(places[skill.from])].join(' '), query))
  // Two apps often hold the same skill. HQ keeps one of each name.
  const twin = (skill: HQFoundSkill) => found.some((other) => other !== skill && other.name === skill.name && picked.includes(other.ticket))
  useEffect(() => protect(picked.length > 0 && !result), [picked.length, result])
  async function chooseFolder() {
    if (busy) return
    wait('folder')
    fail('')
    try {
      const { found: next } = await ask({ action: 'chooseSkills' })
      if (next) {
        const gone = new Set(folder?.map((skill) => skill.ticket))
        pick((old) => old.filter((ticket) => !gone.has(ticket)))
        open(next)
        type('')
        if (!next.length) fail('There are no skills in that folder. A skill is a folder with a SKILL.md file.')
      }
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(undefined)
    }
  }
  async function add() {
    if (busy || !picked.length) return
    wait('add')
    fail('')
    try {
      const { failed = [] } = await ask({ action: 'addSkills', tickets: picked, bots })
      const added = picked.length - failed.length
      protect(false)
      if (!failed.length) return done(added === 1 ? uiText('Added 1 skill.') : fill('Added %@ skills.', String(added)))
      finish({ added, failed })
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(undefined)
    }
  }
  if (result)
    return (
      <>
        <div className="app-detail dialog-body" role="status">
          {result.added > 0 && <p>{result.added === 1 ? uiText('Added 1 skill.') : fill('Added %@ skills.', String(result.added))}</p>}
          <Section title={uiText('Not added')}>
            {result.failed.map(({ name, reason }) => (
              <Row key={name} detail={errorWords(reason)}>{displayName(name)}</Row>
            ))}
          </Section>
        </div>
        {footer(<button className="primary" autoFocus onClick={() => done()}>{uiText('Done')}</button>)}
      </>
    )
  return (
    <>
      <div className="apps-controls">
        <div className="apps-search">
          <label className="search-field">
            <Search size={18} />
            <input type="search" autoFocus aria-label={uiText('Search skills')} placeholder={uiText('Search skills')} value={query}
              onChange={(e) => type(e.target.value)} />
            {query && <Button icon={X} plain label={uiText('Clear search')} onClick={() => type('')} />}
          </label>
          <button className="secondary" disabled={!!busy} onClick={() => void chooseFolder()}>
            {busy === 'folder' ? <Spinner /> : <FolderSearch size={16} />} {uiText('Choose Folder…')}
          </button>
        </div>
      </div>
      <div className="app-list hq-found">
        <p className="hint">{uiText(trust) + ' ' + uiText('HQ makes its own copy and leaves the original alone.')}</p>
        {error && <p className="error" role="alert">{errorWords(error)}</p>}
        {!data.value && <Feedback {...data} />}
        {data.value && !shown.length && !error && (
          <div className="search-empty">
            {found.length ? uiText('No matching skills') : uiText('HQ found no skills on this Mac. Choose a folder that has some.')}
          </div>
        )}
        {groupFound(shown).map(({ from, skills }) => {
          const free = skills.filter((skill) => usable(skill) && (picked.includes(skill.ticket) || !twin(skill)))
          const all = free.length > 0 && free.every((skill) => picked.includes(skill.ticket))
          return (
            <Section
              key={from}
              title={uiText(places[from])}
              action={free.length > 1 && (
                <button type="button" className="link" disabled={!!busy} onClick={() => {
                  const tickets = free.map((skill) => skill.ticket)
                  pick((old) => (all ? old.filter((ticket) => !tickets.includes(ticket)) : [...new Set([...old, ...tickets])]))
                }}>
                  {uiText(all ? 'Select None' : 'Select All')}
                </button>
              )}
            >
              {skills.map((skill) => {
                const on = picked.includes(skill.ticket)
                const blocked = !usable(skill) || (!on && twin(skill))
                return (
                  <label key={skill.ticket} className="row">
                    <input type="checkbox" checked={on} disabled={blocked || !!busy} aria-label={displayName(skill.name)}
                      onChange={() => pick((old) => (on ? old.filter((ticket) => ticket !== skill.ticket) : [...old, skill.ticket]))} />
                    <span className="row-body">
                      <span>{displayName(skill.name)}</span>
                      <small className={skill.problem ? 'app-issue' : undefined}>{skill.problem ? errorWords(skill.problem) : skill.description}</small>
                    </span>
                    {(skill.taken || skill.scripts || (blocked && !skill.problem)) && (
                      <small className="hq-tag">{uiText(skill.taken ? 'Already in HQ' : blocked && !skill.problem ? 'Already chosen' : 'Has scripts')}</small>
                    )}
                  </label>
                )
              })}
            </Section>
          )
        })}
        {picked.length > 0 && <BotsChoice value={bots} change={choose} disabled={!!busy} />}
      </div>
      {footer(
        <button className="primary" disabled={!picked.length || !!busy} onClick={() => void add()}>
          {busy === 'add' ? <Spinner /> : picked.length > 1 ? fill('Add %@ skills', String(picked.length)) : uiText('Add skill')}
        </button>,
      )}
    </>
  )
}

// ------------------------------------------------------------ Bot Info

/** Bot Info › what the Bot remembers and which skills it has, with the way to both pages. */
export function HQKnowledgeRows({ bot, memory, skills }: { bot: Bot; memory?: () => void; skills?: () => void }) {
  const open = useHQ((s) => !!s.modal || !!s.workspace)
  const data = useResource(async () => {
    if (open) return
    const [notes, all, help] = await Promise.all([ask({ action: 'notes', profile: bot.id }), ask({ action: 'skills' }),
      ask({ action: 'assistance', profile: bot.id }).catch(() => undefined)])
    return { help: help?.assistance, notes: readNotes(notes.notes?.text ?? '').length, skills: (all.skills ?? []).filter((skill) => has(skill, bot.id) && !skill.problem) }
  }, [bot.id, open], true)
  const { value } = data
  const names = value?.skills.map((skill) => displayName(skill.name)) ?? []
  return (
    <>
      {memory && (
        <Row icon={BookOpen} action={memory}
          detail={value && (value.notes === 1 ? uiText('1 note') : value.notes ? fill('%@ notes', String(value.notes)) : uiText('No notes yet'))}>
          {uiText('Memory')}
        </Row>
      )}
      {!bot.members && (
        <Row icon={AlarmClock} action={() => modal('hqAssistance', bot.id)}
          detail={value?.help?.suggestions.length ? uiText('Suggested skill') : undefined}>
          {uiText('Check-ins & learning')}
        </Row>
      )}
      {skills && (
        <Row icon={Settings2} action={skills}
          detail={value && (!names.length ? uiText('No skills yet') : names.length > 3 ? fill('%@ and %@ more', names.slice(0, 2).join(', '), String(names.length - 2)) : names.join(', '))}>
          {uiText('Skills')}
        </Row>
      )}
    </>
  )
}
