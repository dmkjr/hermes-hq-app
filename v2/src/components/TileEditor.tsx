import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import {
  liveSources,
  nativeFormats,
  tileInstructions,
  type NativeFormat,
  type LiveSource,
} from '../shared/dashboard'
import { useLayoutEffect, useRef, useState } from 'react'
import { FolderOpen, CalendarClock, ChartColumn } from 'lucide-react'
import { Face } from './Face'
import { TileIdeas } from './TileIdeas'
import { isHQ } from '../shared/availability'
import { newHQTile } from '../shared/hqTileMaking'
import { errorText } from '../shared/identity'
import { SharedFiles, type SharedFile } from './SharedFiles'
import { TileFace } from './TilePreview'
import { tileJobs } from '../tileSchedules'
import { pausedJob, suggestedSchedule } from '../shared/tileModels'
import {
  tileName,
  tileSymbols,
  tileSizes,
  webLink,
  type Tile,
  type TileChange,
  type TilePage,
  type TileSize,
} from '../shared/tiles'
import { requestTile } from '../tileWork'
import { changeTile, makeTile } from '../tileMakers'
import {
  duplicateTilePrompt, hasChange, newTilePrompt, quickChanges, sizeWords, tileSchedules, toggleChange, type TileSchedule,
} from '../shared/tileMaking'
import { newLead } from '../shared/tileRequests'
import { get, toast, useHQ } from '../store'
import { Dialog, Select, Spinner, useResource } from './ui'

export type TileForm =
  | { kind: 'new'; description?: string }
  | { kind: 'edit' | 'unpin' | 'change' | 'duplicate'; pin: Tile }
  | { kind: 'page'; page?: TilePage }
  | { kind: 'removePage'; page: TilePage }

type Props = {
  form: TileForm
  sourceKey?: string
  initialBot: string
  initialPage: string
  pages: TilePage[]
  ownerIds?: string[]
  save: (change: TileChange) => Promise<boolean>
  close: () => void
  busy: boolean
  error: string
  protect: (kind?: string) => void
  /** The Favorites page that asked for a new tile. It goes there when it is ready. */
  favoritePage?: string
}

const sources = ['Ask a Bot', 'Live data', 'Files'] as const
const fileSources = ['Add a file', 'From chat', 'Web link'] as const
const sizes = Object.entries(tileSizes)

export function TileEditor({
  form,
  sourceKey,
  initialBot,
  initialPage,
  pages,
  ownerIds,
  save,
  close,
  busy: saving,
  error,
  protect,
  favoritePage,
}: Props) {
  // HQ's own Bots save a tile themselves, so there is no draft to review and no format to choose.
  const hq = useHQ((s) => isHQ(s.host))
  const counted = useHQ((s) => !isHQ(s.host) || !!s.host?.hqCan?.usage)
  const [format, formatAs] = useState<NativeFormat | 'scheduled'>('auto')
  const [updates, updateEvery] = useState<TileSchedule>('auto')
  const [sending, wait] = useState(false)
  const [source, connect] = useState<LiveSource>(counted ? 'usage' : 'jobs')
  const bots = useHQ((s) => s.bots).filter((b) => !b.members && !b.hidden && (!ownerIds || ownerIds.includes(b.id)))
  const drawn = useHQ((s) => !!sourceKey && s.prefs.tilePreviews.includes(sourceKey))
  const online = useHQ((s) => s.status === 'online' && !s.host?.readOnly)
  const pin = 'pin' in form ? form.pin : undefined
  const isPage = 'page' === form.kind || form.kind === 'removePage'
  const remove = form.kind === 'unpin' || form.kind === 'removePage'
  const existing = 'page' in form ? form.page : undefined
  const initialName = pin?.title || existing?.name || ''
  const [symbol, icon] = useState(existing?.symbol || '')
  const [name, rename] = useState(initialName)
  const [tab, setTab] = useState<(typeof sources)[number]>('Ask a Bot')
  const [fileMode, setFileMode] = useState<(typeof fileSources)[number]>(hq ? 'From chat' : 'Add a file')
  const mode = tab === 'Files' ? fileMode : tab
  const prompt = useRef<HTMLTextAreaElement>(null)
  const [page, move] = useState(initialPage)
  const [size, resize] = useState<TileSize>(pin?.size ?? 'small')
  const [profile, owner] = useState(() =>
    bots.some((b) => b.id === initialBot) ? initialBot : (bots[0]?.id ?? ''),
  )
  const [link, changeLink] = useState('')
  const [file, picked] = useState('')
  const [shared, select] = useState<SharedFile>()
  const [ask, describe] = useState(form.kind === 'new' ? form.description ?? '' : '')
  const [failure, fail] = useState('')
  const busy = saving || sending
  const live = mode === 'Live data'
  const fromChat = mode === 'From chat'
  const varying = form.kind === 'change' || form.kind === 'duplicate'
  const asking = varying || (form.kind === 'new' && mode === 'Ask a Bot')
  // The Bot makes, schedules and pins these by itself. Other formats are reviewed in chat first.
  const making = varying || (asking && (hq || format === 'scheduled'))
  const ownerProfile = bots.find((b) => b.id === (varying ? form.pin.profile : profile))
  const fromLink = mode === 'Web link'
  // How often the tile is kept fresh, when a job does it. The change can be asked for without knowing.
  const status = useResource(async () => {
    if (!varying) return
    const jobs = await tileJobs(form.pin.profile)
    const job = jobs.find((row) => row.job_id === form.pin.jobId) ?? suggestedSchedule(form.pin.value, jobs)
    return job && (pausedJob(job) ? uiText('Updates paused') : uiText('Updates: %@').replace('%@', () => job.schedule || uiText('Scheduled')))
  }, [varying])
  const dirty =
    name !== initialName ||
    symbol !== (existing?.symbol || '') ||
    size !== (pin?.size ?? 'small') ||
    page !== initialPage ||
    !!(link || file || shared || ask || format !== 'auto')
  useLayoutEffect(() => {
    if (dirty) {
      protect(isPage ? 'page name' : 'tile')
      return () => protect()
    }
  }, [dirty, isPage, protect])
  const value = fromLink ? link.trim() : fromChat ? shared?.value : file
  const canSave =
    ((form.kind !== 'new' && !varying) || !!ownerProfile) &&
    (remove ||
      (isPage
        ? !!name.trim() && (!existing || dirty)
        : form.kind === 'edit'
          ? dirty
          : asking
            ? !!ask.trim()
            : live
              ? true
              : fromLink
                ? !!webLink(link)
                : !!value))
  async function pick() {
    try {
      const result = await window.hq.call('pick', {})
      if (result.length > 1) throw new Error('Choose one file per tile.')
      if (result[0]?.path) picked(result[0].path)
      fail('')
    } catch (e) {
      fail(errorText(e))
    }
  }
  async function make() {
    const what = ask.trim()
    wait(true)
    fail('')
    try {
      if (form.kind === 'change')
        await changeTile(form.pin, { pages, previewKeys: { [form.pin.id]: sourceKey ?? '' } }, what)
      else if (form.kind === 'duplicate') {
        const name = tileName(form.pin), path = form.pin.value
        await makeTile({ profile: form.pin.profile, kind: 'duplicate', sourceKey, page, size,
          maker: { name, path, what }, prompt: duplicateTilePrompt(path, name, what, size) })
      } else await makeTile({ profile, kind: 'new', page, size, maker: { what }, favoritePage,
        prompt: hq ? newHQTile(what, sizeWords(size === 'small' ? undefined : size), updates) : newTilePrompt(what, size === 'small' ? undefined : size, updates) })
      toast(uiText(form.kind === 'change' ? '%@ is changing your tile' : '%@ is making your tile').replace('%@', () => ownerProfile!.name))
      protect()
      close()
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  function submit() {
    if (!canSave || busy) return
    const fields = { page, title: name, size }
    if (live) return void save({ action: 'live', profile, source, ...fields })
    if (making) return void make()
    if (asking && format !== 'scheduled') {
      const text =
        newLead +
        ask.trim() +
        '. ' +
        tileInstructions(format) +
        ' Design for the ' +
        tileSizes[size].toLowerCase() +
        ' size. Do not schedule updates or pin anything. Return each finished file as a MEDIA attachment so I can review it in HQ Bot.'
      protect()
      if (!requestTile({ profile, kind: 'new', sourceKey, page, size }, text, favoritePage)) {
        protect('tile')
        fail(get().notice || 'Finish this Bot’s unsent chat before creating a new draft.')
      }
      return
    }
    switch (form.kind) {
      case 'new':
        if (value)
          void save({
            ...fields,
            action: 'pin',
            profile,
            link: fromLink || (fromChat && !!shared?.link),
            value,
            sessionId: fromChat ? shared?.sid : undefined,
            sessionTitle: fromChat ? shared?.title : undefined,
          })
        return
      case 'edit':
        return void save({ ...fields, action: 'edit', id: form.pin.id })
      case 'unpin':
        return void save({ action: 'unpin', id: form.pin.id })
      case 'page':
        return void save({ action: 'page', id: form.page?.id, name, symbol })
      case 'removePage':
        return void save({ action: 'removePage', id: form.page.id })
    }
  }
  const heading = varying
    ? form.kind === 'change'
      ? 'Change with Bot'
      : 'Duplicate with Bot'
    : remove
      ? isPage
        ? 'Remove page?'
        : 'Remove tile?'
      : isPage
        ? existing
          ? 'Rename page'
          : 'New page'
        : pin
          ? 'Edit tile'
          : 'Add Tile'
  const action = making
    ? uiText(form.kind === 'change' ? 'Change' : form.kind === 'duplicate' ? 'Duplicate' : 'Make')
    : asking
    ? 'Review in chat'
    : remove
      ? isPage
        ? 'Remove page'
        : 'Remove tile'
      : isPage
        ? existing
          ? 'Save name'
          : 'Create page'
        : pin
          ? 'Save changes'
          : 'Add to Tiles'
  return (
    <Dialog
      header
      label={heading}
      className={form.kind === 'new' ? 'tile-editor tile-create' : 'tile-editor'}
      // A refused ask is shown here, so the sheet waits for the answer.
      onClose={() => { if (!sending) close() }}
      footer={
        <>
          <button className="secondary" disabled={busy} onClick={close}>
            {uiText("Cancel")}
          </button>
          <button
            className={remove ? 'secondary danger' : 'primary'}
            disabled={!canSave || busy || (making && !online)}
            onClick={submit}
          >
            {busy ? <Spinner /> : action}
          </button>
        </>
      }
    >
      {form.kind === 'new' && (
        <div className="tile-options tile-tabs" role="group" aria-label={uiText("Tile source")}>
          {sources.map((item) => (
            <button
              key={item}
              aria-pressed={tab === item}
              onClick={() => {
                setTab(item)
                fail('')
              }}
            >
              {item}
            </button>
          ))}
        </div>
      )}
      <div className="dialog-body" key={tab}>
        {remove ? (
          <p>
            {pin
              ? 'Remove “' +
                tileName(pin) +
                '” from Tiles on all your HQ devices? The original file or link will stay available.'
              : 'Remove “' +
                existing?.name +
                '” from your HQ devices? Its tiles will move to ' +
                pages[0].name +
                '.'}
          </p>
        ) : isPage ? (
          <>
            <label className="field-label" htmlFor="tile-page">
              Page name
            </label>
            <input
              data-focus
              className="field"
              id="tile-page"
              value={name}
              maxLength={60}
              onChange={(e) => rename(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit()
              }}
            />
            <div className="tile-choice">
              <span>{uiText("Icon")}</span>
              <Select
                label={uiText("Page icon")}
                value={symbol}
                change={icon}
                options={[
                  ['', uiText("None")],
                  ...(symbol && !Object.hasOwn(tileSymbols, symbol)
                    ? [[symbol, 'Current icon'] as [string, string]]
                    : []),
                  ...Object.entries(tileSymbols),
                ]}
              />
            </div>
          </>
        ) : (
          <>
            {varying && pin && (
              <>
                <div className="tile-changing" role="group" aria-label={tileName(pin)}>
                  <TileFace pin={pin} show={drawn} />
                  <div>
                    <strong>{tileName(pin)}</strong>
                    {ownerProfile && <span><Face bot={ownerProfile} size={18} still />{ownerProfile.name}</span>}
                    {status.value && <small><CalendarClock size={13} aria-hidden="true" />{status.value}</small>}
                  </div>
                </div>
                {!ownerProfile && <p className="error" role="alert">{uiText("Bot unavailable")}</p>}
                <label className="field-label" htmlFor="tile-revise">
                  {uiText(form.kind === 'change' ? 'What Should Change?' : 'How Should the New Tile Differ?')}
                </label>
                <textarea
                  className="field"
                  id="tile-revise"
                  rows={3}
                  value={ask}
                  data-focus
                  placeholder={uiText(form.kind === 'change' ? 'For example: make it a bar chart and add last month' : 'For example: show expenses instead of revenue')}
                  onChange={(e) => describe(e.target.value)}
                />
                <span className="field-label">{uiText('Quick Changes')}</span>
                <div className="tile-quick" role="group" aria-label={uiText('Quick Changes')}>
                  {quickChanges.map(([label, words]) => (
                    <button key={label} type="button" className="pill small" title={uiText(words)}
                      aria-pressed={hasChange(ask, words)} onClick={() => describe(toggleChange(words, ask))}>
                      {uiText(label)}
                    </button>
                  ))}
                </div>
                {ownerProfile && <p className="hint">
                  {uiText(form.kind === 'change'
                    ? '%@ changes it in a new chat. The tile stays where it is and shows it’s being changed, then it’s drawn again when it’s done.'
                    : '%@ copies this tile’s style into a new tile in a separate chat. The original tile stays untouched.')
                    .replace('%@', () => ownerProfile.name)}
                  {form.kind === 'change' && !hq && ' ' + uiText('HQ keeps the current design in Versions.')}
                </p>}
              </>
            )}
            {!pin && (
              <>
                {asking ? (
                  <>
                    <label className="field-label" htmlFor="tile-ask">
                      On the Tile
                    </label>
                    <textarea
                      ref={prompt}
                      data-focus
                      id="tile-ask"
                      className="field"
                      rows={2}
                      aria-label={uiText("What should this tile show?")}
                      placeholder={uiText("What should it show?")}
                      value={ask}
                      onChange={(e) => describe(e.target.value)}
                    />
                    <p className="hint">
                      {hq ? uiText('The Bot makes it in a new chat. It appears here when it’s ready.') : making ? uiText('The Bot creates and pins a scheduled HTML tile.')
                        : 'Review the draft in chat before sending. Pin the result from the reply.'}
                    </p>
                  </>
                ) : live ? (
                  <>
                    <div className="tile-options" role="group" aria-label={uiText("Live data source")}>
                      {Object.entries(liveSources).filter(([id]) => id !== 'usage' || counted).map(([id, name]) => (
                        <button
                          key={id}
                          aria-pressed={source === id}
                          onClick={() => connect(id as LiveSource)}
                        >
                          {id === 'usage' ? <ChartColumn size={16} /> : <CalendarClock size={16} />}
                          {uiText(name)}
                        </button>
                      ))}
                    </div>
                    <p className="hint">
                      Refreshes every 30 seconds while visible, without sending a prompt.
                    </p>
                  </>
                ) : (
                  <div className="tile-options" role="group" aria-label={uiText("File source")}>
                    {fileSources.filter((item) => !hq || item !== 'Add a file').map((item) => (
                      <button
                        key={item}
                        aria-pressed={mode === item}
                        onClick={() => {
                          setFileMode(item)
                          fail('')
                        }}
                      >
                        {item}
                      </button>
                    ))}
                  </div>
                )}
                <span className="field-label">{asking ? 'Made By' : uiText("Bot")}</span>
                <div className="tile-makers" role="group" aria-label={uiText("Tile Bot")}>
                  {bots.map((bot) => (
                    <button
                      key={bot.id}
                      aria-pressed={bot.id === profile}
                      title={bot.name}
                      onClick={() => {
                        if (profile !== bot.id) select(undefined)
                        owner(bot.id)
                      }}
                    >
                      <Face bot={bot} size={40} still />
                      <span>{bot.name}</span>
                    </button>
                  ))}
                  {!bots.length && <p className="hint">{uiText("Connect a Bot to add a tile.")}</p>}
                </div>
                {asking ? (
                  <>
                    {!ask.trim() && ownerProfile && (
                      <TileIdeas
                        bot={ownerProfile}
                        choose={(text, suggested) => {
                          describe(text)
                          if (suggested) {
                            formatAs(suggested)
                            resize('medium')
                          } else if (format === 'email') formatAs('auto')
                          prompt.current?.focus()
                        }}
                      />
                    )}
                    {!hq && <div className="tile-choice">
                      <span>{uiText("Format")}</span>
                      <Select
                        label={uiText("Tile format")}
                        value={format}
                        options={[...Object.entries(nativeFormats), ['scheduled', uiText('HTML with updates')]]}
                        change={(value) => {
                          const next = value as NativeFormat | 'scheduled'
                          formatAs(next)
                          if (next === 'report') resize('extraLarge')
                          else if (['chart', 'metrics', 'list', 'email'].includes(next))
                            resize('medium')
                        }}
                      />
                    </div>}
                    {making && <div className="tile-choice">
                      <span>{uiText('Updates')}</span>
                      <Select label={uiText('Tile updates')} value={updates} change={updateEvery}
                        options={tileSchedules.map(([id, name]) => [id, uiText(name)])} />
                    </div>}
                  </>
                ) : live ? null : fromLink ? (
                  <>
                    <label className="field-label" htmlFor="tile-link">
                      {uiText("Web address")}
                    </label>
                    <input
                      id="tile-link"
                      type="url"
                      className="field"
                      placeholder="https://example.com"
                      value={link}
                      maxLength={4096}
                      onChange={(e) => changeLink(e.target.value)}
                    />
                    {link && !webLink(link) && (
                      <p className="hint">{uiText("Use an http or https link without a username or password.")}</p>
                    )}
                  </>
                ) : fromChat ? (
                  ownerProfile && <SharedFiles key={ownerProfile.id} bot={ownerProfile} chosen={shared?.value ?? ''} choose={select} />
                ) : (
                  <button className="secondary tile-pick" onClick={pick}>
                    <FolderOpen size={16} />
                    {file ? 'Change file' : 'Choose file'}
                  </button>
                )}
              </>
            )}
            {(hq ? pin?.kind === 'link' || (fromLink && value) : pin || (!asking && !live && value)) && <p className="hint tile-path">{pin?.value || value}</p>}
            {!asking && (
              <>
                <label className="field-label" htmlFor="tile-name">
                  Name (optional)
                </label>
                <input
                  id="tile-name"
                  data-focus={pin ? '' : undefined}
                  className="field"
                  value={name}
                  maxLength={120}
                  placeholder={pin ? tileName({ ...pin, title: undefined }) : uiText("Automatic")}
                  onChange={(e) => rename(e.target.value)}
                />
              </>
            )}
            {form.kind !== 'change' && <div className="tile-choice">
              <span>{uiText("Size")}</span>
              <Select label={uiText("Tile size")} value={size} options={sizes} change={(v) => resize(v as TileSize)} />
            </div>}
            {!varying && (pin || pages.length > 1) && (
              <div className="tile-choice">
                <span>{uiText("Page")}</span>
                <Select
                  label={uiText("Tile page")}
                  value={page}
                  options={pages.map((p) => [p.id, p.name])}
                  change={move}
                />
              </div>
            )}
            {!pin && !asking && !live && (!hq || fromLink) && (
              <p className="hint">
                HQ syncs the {fromLink ? 'link' : 'file path'} and tile settings across your devices.
              </p>
            )}
          </>
        )}
        {(failure || error) && (
          <p role="alert" className="error">
            {errorWords(failure || error)}
          </p>
        )}
      </div>
    </Dialog>
  )
}
