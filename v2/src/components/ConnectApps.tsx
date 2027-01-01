import { HQDirectApps, directMatches } from './HQDirectApps'
import { computerText, computerWords } from '../computerText'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowLeft, ArrowUpRight, Check, ChevronRight, KeyRound, Plus, RefreshCw, Search, X } from 'lucide-react'
import type { Bot, Ops } from '../shared/types'
import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { errorText } from '../shared/identity'
import { isHQ } from '../shared/availability'
import { modal, openAgent, set, settings, startDraft, useHQ } from '../store'
import { useMcpDirectory } from './HQMcp'
import type { Channel } from '../shared/hqChannels'
import { ChannelCards, ChannelSetup, channelMatches } from './HQChannels'
import { AppMark } from './AppMark'
import { Face } from './Face'
import { appApprovalDetail, HQAppAccess, HQMacApps } from './HQAppAccess'
import { NousAccounts, type AccountTask } from './NousAccounts'
import { onReturn, useFirstMatch } from './useFirstMatch'
import { PageActionField } from './PageActionField'
import { ToolActions } from './ToolActions'
import { useAction } from './agent/Workspace'
import { Button, Dialog, Feedback, Row, Section, Select, Spinner, Toggle, useResource } from './ui'
import {
  communityEntry, ideas, mergeApps, oneEach, otherWays, popularApps, searchApps, sortApps, tryPrompts, viaOf, yourApps, type AppEntry,
} from './appDirectory'
import type { Connector } from '../shared/connectorSearch'
import {
  cancelConnect,
  connectApp,
  connectShown,
  dismissConnectError,
  openAgain,
  useConnectFlow,
} from './connectFlow'
import '../agent.css'
import './connect-apps.css'

type Project = NonNullable<Ops['composio'][1]['state']>
const composio = (q: Ops['composio'][0]) => window.hq.call('composio', q)
const fill = (text: string, value: string) => uiText(text).replace('%@', () => value)
const owner = { type: 'account' } as const
const pageStep = 60
/** HQ's own Bots have one way to connect, and no gateway behind it. */
const useOwn = () => useHQ((s) => isHQ(s.host))
function explanation({ source, by, host, setup }: AppEntry, bot: string, own: boolean) {
  if (own) return uiText('Choose which Bots can use each account. A Bot with access to all Composio apps can use every account.')
  if (by === 'community')
    return uiText('%@ runs this connector, and nobody at HQ has reviewed it. It sees whatever %@ sends it, so connect it only if you trust that site.')
      .replace('%@', () => host ?? '').replace('%@', () => bot)
  if (by === 'picked') return fill('Connects %@ straight to this app. HQ checked that its sign-in opens.', bot)
  if (source === 'nous') return uiText('Bots signed in to the same Nous account share these apps.')
  if (source === 'hermes') return fill('These apps connect directly to %@ on this gateway.', bot)
  return setup
    ? uiText('Composio is a separate service. Bots with the project key can use every app in the project.')
    : uiText('Bots with this Composio project key can use every app in the project.')
}

/** Every way to connect, read together. One that fails never hides the others. */
function useApps(id: string) {
  const own = useOwn()
  /** Ways that only a Bot on a gateway has. */
  const gateway = <T,>(load: () => Promise<T>) => async () => (own ? undefined : await load())
  const catalog = useResource(gateway(() => window.hq.rpc(id, 'connectors.catalog', {})), [id], true)
  const accounts = useResource(gateway(() => window.hq.rpc(id, 'connectors.list', { owner })), [id], true)
  const labels = useResource(
    gateway(async () => (await window.hq.call('nous', { action: 'labels', profile: id, slug: 'all' })).labels),
    [id],
    true,
  )
  const presets = useResource(gateway(() => window.hq.rpc(id, 'mcp.catalog', {})), [id], true)
  const servers = useResource(gateway(() => window.hq.rpc(id, 'mcp.servers.status', {})), [id], true)
  const installed = useResource(
    gateway(async () => (await window.hq.call('connectorDirectory', { action: 'installed', profile: id })).installed),
    [id],
    true,
  )
  const project = useResource(async () => (await composio({ action: 'status' })).state, [id], true)
  const linked = useResource(
    async () => {
      if (!project.value?.linked) return []
      const { catalog } = await composio({
        action: 'catalog', revision: project.value.revision, connected: true, scan: true,
      })
      return catalog?.results
    },
    [id, project.value?.revision],
    true,
  )
  const nousReady = accounts.value ? accounts.value.available : accounts.error ? false : undefined
  const apps = useMemo(
    () =>
      mergeApps({
        catalog: catalog.value?.connectors,
        accounts: accounts.value?.connectors ?? undefined,
        nousReady,
        labels: labels.value,
        presets: presets.value?.servers,
        servers: servers.value?.servers,
        installed: installed.value,
        linked: linked.value,
        composioReady: !!project.value?.linked,
      }),
    [catalog.value, accounts.value, nousReady, labels.value, presets.value, servers.value, installed.value, linked.value, project.value],
  )
  useEffect(() => {
    if (!project.loading) set({ composioConnected: !!project.value?.linked })
  }, [project.loading, project.value?.linked])
  const all = [catalog, accounts, labels, presets, servers, installed, project, linked]
  return {
    apps,
    project: project.value,
    nousReady,
    /** Composio rejected the saved key. */
    badKey: /project key/i.test(linked.error ?? ''),
    composioError: linked.error || project.error,
    // Popular apps can change their method while this loads, so hold the first list until it settles.
    loading: !catalog.value && catalog.loading || !accounts.value && accounts.loading || !presets.value && presets.loading ||
      !installed.value && installed.loading || !project.value && project.loading,
    refresh: () => all.forEach((item) => item.reload()),
  }
}
type Data = ReturnType<typeof useApps>
type Place = { page: 'channel'; id: string; provider: Channel; app?: never } | { page: 'app' | 'setup'; id: string; app?: AppEntry } | { page: 'key' }

/** Connectors other people made, from the public list. Typing settles before it asks. */
function useCommunity(query: string, limit: number) {
  const [found, show] = useState<{ query: string; rows: Connector[]; total: number }>({ query: '', rows: [], total: 0 })
  const text = query.trim()
  useEffect(() => {
    if (!text) return show({ query: '', rows: [], total: 0 })
    let current = true
    const timer = setTimeout(() => {
      void window.hq.call('connectorDirectory', { action: 'search', query: text.slice(0, 200), limit }).then(
        ({ results = [], total = 0 }) => current && show({ query: text, rows: results, total }),
        () => current && show({ query: text, rows: [], total: 0 }),
      )
    }, 150)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [text, limit])
  return { ...found, waiting: found.query !== text }
}

function Waiting({ quiet }: { quiet?: boolean }) {
  return (
    <span className="connect-wait">
      {!quiet && <Spinner />}
      <button className="secondary" onClick={() => void openAgain()}>{uiText('Open again')}</button>
      <Button plain icon={X} size={16} label={uiText('Cancel sign-in')} onClick={cancelConnect} />
    </span>
  )
}

export function ConnectApps({ bot }: { bot: Bot }) {
  const everyone = useHQ((s) => s.bots)
  const [target, pick] = useState(bot.id)
  // The Bot it was opened from stays in the list, even when it is hidden.
  const bots = everyone.filter((b) => !b.members && b.id !== 'all' && (!b.hidden || b.id === bot.id))
  const chosen = bots.find((b) => b.id === target) ?? bot
  // A finished search and place belong to the app list, not the Bot, but accounts and sign-ins don't carry over.
  return <Apps key={chosen.id} bot={chosen} picker={bots.length > 1 && (
    <div className="connect-for">
      <span>{uiText('Connect for')}</span>
      <Select label={uiText('Connect for')} value={chosen.id} options={bots.map((b): [string, string] => [b.id, b.name])} change={pick} />
    </div>
  )} />
}
function Apps({ bot, picker }: { bot: Bot; picker: ReactNode }) {
  const id = bot.id
  const data = useApps(id)
  const { apps } = data
  const own = useOwn()
  const locked = !!useHQ((s) => s.host?.readOnly)
  const progress = useConnectFlow()
  const [query, type] = useState('')
  const [category, pick] = useState('')
  const [browse, all] = useState(false)
  const mcp = useMcpDirectory(own, locked, query)
  const [shown, more] = useState(pageStep)
  const [place, go] = useState<Place>()
  const [refreshDirect, refreshConnections] = useState(0)
  const [fresh, celebrate] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const header = useRef<HTMLDivElement>(null)
  const openFirst = useFirstMatch(list, place ? '' : query, '[data-app], .mcp-servers button.row')
  const previous = useRef<{ id: string; top: number } | undefined>(undefined)
  const selected = place && 'id' in place ? apps.find((app) => app.id === place.id) ?? place.app : undefined
  const open = !!place
  useLayoutEffect(() => {
    if (open) header.current?.querySelector('button')?.focus()
    else if (previous.current && list.current) {
      const { id, top } = previous.current
      list.current.scrollTop = top
      list.current.querySelector<HTMLButtonElement>('[data-app="' + CSS.escape(id) + '"]')?.focus({ preventScroll: true })
      previous.current = undefined
    }
  }, [open])
  const { done } = progress
  useEffect(() => {
    if (!done) return
    data.refresh()
    if (done.profile === id) {
      celebrate(done.id)
      go({ page: 'app', id: done.id })
    }
    connectShown()
  }, [done?.count])

  const show = (next: Place) => {
    if (!place && 'id' in next) previous.current = { id: next.id, top: list.current?.scrollTop || 0 }
    celebrate('')
    dismissConnectError()
    go(next)
  }
  const back = () => {
    celebrate('')
    go(undefined)
  }
  const connect = (app: AppEntry) => {
    if (app.setup) return show({ page: 'setup', id: app.id })
    void connectApp(app, id)
  }
  const waiting = (app: AppEntry) => progress.flow?.app.id === app.id
  const action = (app: AppEntry): ReactNode => {
    if (progress.busy === app.id) return <Spinner />
    if (waiting(app)) return <Waiting quiet />
    const label = (text: string) => fill(text, app.name) + ' · ' + uiText(viaOf(app))
    if (app.state === 'connected')
      return (
        <button className="connected" aria-label={label('Manage %@')} onClick={() => show({ page: 'app', id: app.id })}>
          <Check size={15} /> {uiText('Manage')}
        </button>
      )
    if (app.state === 'off') return <span className="app-state">{uiText('Off')}</span>
    const again = app.state === 'attention'
    return (
      <button
        className="pill small connect-btn"
        disabled={locked || !!progress.busy || !!progress.flow}
        aria-label={label(again ? 'Reconnect %@' : app.setup ? 'Set up %@' : 'Connect %@')}
        onClick={() => connect(app)}
      >
        {uiText(again ? 'Reconnect' : app.setup ? 'Set up' : 'Connect')}
      </button>
    )
  }
  const cell = (app: AppEntry) => {
    const community = app.by === 'community' && app.state === 'available'
    const failed = progress.error?.id === app.id ? progress.error.text : ''
    const detail = failed || (app.issue && uiText(app.issue)) ||
      (app.state === 'connected' ? app.account || uiText('Connected')
        : app.state === 'pending' ? uiText('Sign-in pending')
          : app.description ? uiText(app.description) : app.setup ? uiText('Project key required') : '')
    return (
      <div className="app-cell" key={app.id}>
        <button data-app={app.id} className="app-name" onClick={() => show({ page: 'app', id: app.id, app })}>
          <AppMark app={app} />
          <span>
            <strong className="ellipsis">{app.name}</strong>
            <small className="app-provider ellipsis">{community ? app.host : uiText(viaOf(app))}</small>
            {waiting(app)
              ? <small role="status" className="connect-status"><Spinner size={13} /> {uiText('Finish signing in in your browser')}</small>
              : <small role={failed ? 'alert' : undefined} className={failed || app.issue ? 'app-issue' : undefined}>{detail}</small>}
          </span>
        </button>
        {community && !waiting(app) && progress.busy !== app.id ? (
          <button className="pill small connect-btn" aria-label={fill('Review %@', app.name) + ' · ' + app.host}
            onClick={() => show({ page: 'app', id: app.id, app })}>{uiText('Review')}</button>
        ) : action(app)}
      </div>
    )
  }
  const categories = [...new Set(apps.map((app) => app.category).filter(Boolean))].sort()
  const filtering = !!(query.trim() || category || browse)
  const popular = useMemo(() => popularApps(apps, 8), [apps])
  const showPopular = own && browse && !query.trim() && !category
  const results = useMemo(() => {
    if (!filtering) return []
    const rows = category ? apps.filter((app) => app.category === category) : apps
    const matches = oneEach(query.trim() ? searchApps(rows, query) : sortApps(rows))
    return showPopular ? matches.filter((app) => !popular.includes(app)) : matches
  }, [apps, query, category, filtering, showPopular, popular])
  const mine = useMemo(() => yourApps(apps), [apps])
  const tries = useMemo(() => ideas(apps, 4), [apps])
  const community = useCommunity(category || own ? '' : query, shown)
  const others = community.rows.map(communityEntry)
  const section = (key: string, title: string, rows: AppEntry[], note?: string) => rows.length > 0 && (
    <section key={key} data-apps={key} aria-label={title}>
      <h3 className="apps-heading">{title}</h3>
      {note && <p className="apps-note">{note}</p>}
      <div className="app-grid">{rows.map(cell)}</div>
    </section>
  )
  const narrow = (run: () => void) => {
    run()
    more(pageStep)
    if (list.current) list.current.scrollTop = 0
  }
  const keyIssue = data.badKey && (
    <div className="app-cell">
      <span className="app-name">
        <span className="brand"><KeyRound size={21} /></span>
        <span>
          <strong>{uiText('Composio key')}</strong>
          <small className="app-issue">{uiText('The key stopped working, so its apps can’t be used')}</small>
        </span>
      </span>
      <button className="pill small connect-btn" disabled={locked} onClick={() => show({ page: 'key' })}>{uiText('Update key')}</button>
    </div>
  )
  return (
    <Dialog label={uiText('Connect Apps')} className="apps-dialog connect-apps-dialog">
      <div className="apps-header" ref={header}>
        {place && <Button plain icon={ArrowLeft} label={uiText('Back to apps')} onClick={back} />}
        <div className="apps-title">{!place && <h2 className="ellipsis">{uiText('Connect Apps')}</h2>}</div>
        {!place && picker}
        {!place && <Button plain icon={RefreshCw} data-page-refresh label={uiText('Refresh apps')} size={16} onClick={() => { data.refresh(); mcp.reload(); refreshConnections(n => n + 1) }} />}
      </div>
      {place?.page === 'channel' ? (
        <ChannelSetup bot={bot} provider={place.provider} locked={locked} />
      ) : place?.page === 'key' || (place?.page === 'setup' && selected) ? (
        <Setup key={place.page} bot={bot} app={place.page === 'setup' ? selected : undefined} project={data.project}
          refresh={data.refresh}
          ready={(app) => {
            data.refresh()
            if (!app) return back()
            go({ page: 'app', id: app.id })
            void connectApp({ ...app, setup: false }, id)
          }} />
      ) : selected ? (
        <AppPage key={selected.id} bot={bot} app={selected} data={data} fresh={fresh === selected.id}
          locked={locked} action={action} waiting={waiting(selected)} show={(app) => go({ page: 'app', id: app.id, app })}
          error={progress.error?.id === selected.id ? progress.error.text : ''} />
      ) : (
        <>
          <div className="apps-controls">
            <div className="apps-search">
              <label className="search-field">
                <Search size={18} />
                <input
                  ref={search}
                  data-focus
                  aria-label={uiText('Search all apps')}
                  type="search"
                  value={query}
                  onChange={(e) => narrow(() => type(e.target.value))}
                  onKeyDown={onReturn(openFirst)}
                  placeholder={uiText('Search all apps')}
                />
                {query && <Button icon={X} label={uiText('Clear search')} plain onClick={() => narrow(() => type(''))} />}
              </label>
              {categories.length > 0 && (
                <Select
                  label={uiText('App category')}
                  value={category}
                  options={[['', uiText('Categories')], ...categories.map((name): [string, string] => [name, uiText(name)])]}
                  change={(value) => narrow(() => pick(value))}
                />
              )}
            </div>
          </div>
          <div className="app-list" ref={list}>
            {own && !filtering && !locked && (
              <div className="box">
                <Row icon={Plus} label={uiText('Add connector')}
                  detail={uiText('Browse apps or sign in directly below.')}
                  action={() => narrow(() => { all(true); search.current?.focus() })}>
                  {uiText('Add connector')}
                </Row>
              </div>
            )}
            {own && !category && <HQDirectApps refresh={refreshDirect} key={bot.id} bot={bot} locked={locked} query={query} />}
            {own && !category && mcp.section}
            {own && !category && <ChannelCards agentId={bot.id} query={query}
              open={provider => show({ page: 'channel', id: 'messaging-' + provider, provider })} />}
            {own && !category && !browse && <HQMacApps bot={bot} locked={locked} query={query} />}
            {locked && <p className="hint">{own ? computerText('HQ is read-only on this Mac. You can browse apps here.') : uiText('This gateway is read-only. You can browse apps here.')}</p>}
            {filtering ? (
              <>
                {browse && (own || (!query.trim() && !category)) && (
                  <button className="link connect-more" onClick={() => narrow(() => { all(false); type(''); pick('') })}><ArrowLeft size={14} />{uiText('Back to apps')}</button>
                )}
                {showPopular && section('popular', uiText('Popular'), popular)}
                {section('found', uiText(query.trim() ? 'Best matches' : category || 'All apps'), results.slice(0, shown))}
                {section('community', uiText('Community'), results.length > shown ? [] : others, uiText('Made by others, not reviewed by HQ'))}
                {(results.length > shown || community.total > others.length) && (
                  <button className="link connect-more" onClick={() => more(shown + pageStep)}>{uiText('Show more apps')}</button>
                )}
                {query.trim() && !own && !data.loading && !community.waiting && (
                  <section className="connect-fallback" data-apps="fallback">
                    <span>
                      <strong>{uiText('Not here? It can still be done')}</strong>
                      <small>{fill('%@ can try the website in its browser.', bot.name)}</small>
                    </span>
                    <button className="secondary" onClick={() => startDraft(bot.id, fill('Use your browser to help me with this: %@', query.trim()))}>
                      {fill('Ask %@ to do it', bot.name)}
                    </button>
                  </section>
                )}
                {!(own && !category && (directMatches(query) || channelMatches(query).length)) && !results.length && !others.length && (!mcp.visible || category) && !data.loading && !community.waiting && (
                  <div className="search-empty">
                    {uiText('No matching apps')}
                    <button className="link" onClick={() => narrow(() => { type(''); pick('') })}>{uiText('Clear search')}</button>
                  </div>
                )}
              </>
            ) : data.loading ? (
              <Feedback loading />
            ) : (
              <>
                {keyIssue}
                {section('mine', uiText('Your apps'), mine, own ? uiText(appApprovalDetail) : undefined)}
                {data.nousReady === false && !locked && !apps.some((app) => app.source === 'nous') && (
                  <section data-provider="nous">
                    <button className="link provider-more" onClick={() => openAgent('model', 'provider-accounts', id)}>
                      {uiText('Sign in to Nous to connect more apps without a key')}<ChevronRight size={14} />
                    </button>
                  </section>
                )}
                {tries.length > 0 && (
                  <section data-apps="ideas" aria-label={fill('Things %@ could do', bot.name)}>
                    <h3 className="apps-heading">{fill('Things %@ could do', bot.name)}</h3>
                    <div className="idea-grid">
                      {tries.map(({ app, text }) => (
                        <button key={app.id} className="idea" onClick={() =>
                          app.state === 'connected' ? startDraft(bot.id, uiText(text)) : show({ page: 'app', id: app.id })}>
                          <span>{uiText(text)}</span>
                          <small>{app.state === 'connected' ? app.name : fill('Connect %@ first', app.name)}</small>
                        </button>
                      ))}
                    </div>
                  </section>
                )}
                {section('popular', uiText('Popular'), popular)}
                {data.composioError && !data.badKey && (
                  <p className="hint" role="status">
                    {uiText('Some Composio apps couldn’t be checked.')}{' '}
                    <button className="link" onClick={data.refresh}>{uiText('Try again')}</button>
                  </p>
                )}
                {(!own || locked) && <button className="link connect-more" onClick={() => narrow(() => all(true))}>
                  {uiText('Browse all apps')}<ChevronRight size={14} />
                </button>}
                {(data.project?.configured || data.project?.linked) && (
                  <button className="link connect-more" onClick={() => modal('composio', id)}>
                    {uiText('Composio settings')}<ChevronRight size={14} />
                  </button>
                )}
              </>
            )}
          </div>
          <PageActionField page="connect-apps" hasSearch={own} query={query} search={(value) => narrow(() => type(value))} first={openFirst} />
        </>
      )}
    </Dialog>
  )
}

type PageProps = {
  bot: Bot
  app: AppEntry
  data: Data
  fresh: boolean
  locked: boolean
  waiting: boolean
  error: string
  action: (app: AppEntry) => ReactNode
  show: (app: AppEntry) => void
}
function AppPage(props: PageProps) {
  const { bot, app, waiting, error, action } = props
  const [account, report] = useState('')
  const connected = app.state === 'connected'
  const as = account || app.account
  const others = otherWays(props.data.apps, app)
  const own = useOwn()
  return (
    <div className="app-detail dialog-body">
      <div className="app-hero">
        <AppMark app={app} />
        <h2>{app.name}</h2>
        <strong className="provider-via">{[uiText(viaOf(app)), app.host].filter(Boolean).join(' · ')}</strong>
        {(app.state === 'available' || app.source === 'composio') && <p>{explanation(app, bot.name, own)}</p>}
        {own && !waiting && <p>{uiText(appApprovalDetail)}</p>}
        {connected && !waiting ? (
          <span className="connected-text" role="status">
            <Check size={15} />
            {as ? fill('Connected as %@', as) : uiText('Connected')}
          </span>
        ) : (
          <>
            <p>
              {waiting
                ? uiText('Finish signing in in your browser. HQ notices when you’re done.')
                : app.issue ? uiText(app.issue)
                  : app.state === 'off' ? uiText('Turned off. Turn it on under “What they can do”.')
                    : app.description && uiText(app.description)}
            </p>
            {waiting ? <Waiting /> : action(app)}
          </>
        )}
        {error && <p role="alert" className="danger">{errorWords(error)}</p>}
      </div>
      {connected && (
        <Section title={uiText('Try it')}>
          {tryPrompts(app).map((text) => (
            <Row key={text} right={
              <button className="secondary" aria-label={fill('Ask %@', bot.name) + ': ' + uiText(text)}
                onClick={() => startDraft(bot.id, uiText(text))}>{fill('Ask %@', bot.name)}</button>
            }>{uiText(text)}</Row>
          ))}
        </Section>
      )}
      {app.source === 'nous' && app.state !== 'available' && <NousDetails {...props} report={report} />}
      {app.source === 'hermes' && app.state !== 'available' && <ServerDetails {...props} />}
      {app.source === 'composio' && !app.setup && (own || app.state !== 'available') && <ComposioDetails {...props} report={report} />}
      {others.length > 0 && !waiting && (
        <Section title={uiText('Other ways to connect')}>
          {others.map((row) => (
            <Row key={row.id} action={() => props.show(row)}
              detail={row.state === 'connected' ? uiText('Connected') : row.setup ? uiText('Project key required') : undefined}>{uiText(viaOf(row))}</Row>
          ))}
        </Section>
      )}
    </div>
  )
}
type Report = { report: (account: string) => void }

function NousDetails({ bot, app, data, locked, waiting, report }: PageProps & Report) {
  const entry = useResource(
    async () => (await window.hq.call('nous', { action: 'list', profile: bot.id, slug: app.slug })).view,
    [bot.id, app.slug, app.state],
    true,
  )
  const [task, edit] = useState<AccountTask | 'all'>()
  const view = entry.value
  const accounts = view?.accounts.filter((a) => !a.retired) ?? []
  const current = accounts.find((a) => a.active) ?? accounts[0]
  const name = (a: (typeof accounts)[number]) => a.label || a.alias || app.name
  useEffect(() => {
    if (current) report(current.label || current.alias)
  }, [current?.id, current?.label, current?.alias])
  const tools = view?.policy?.available ? view.policy.tools : undefined
  return (
    <>
      <Section title={uiText('Access')}>
        <Row action={() => settings('Tools & permissions', bot.id)} detail={uiText('Every Bot signed in to this Nous account')}>{uiText('Bots')}</Row>
        <Row action={tools ? () => edit({ mode: 'tools' }) : undefined}
          detail={tools ? uiText('%@ of %@ actions allowed').replace('%@', String(tools.filter((t) => t.enabled).length)).replace('%@', String(tools.length))
            : entry.loading ? uiText('Checking…') : uiText('Action details are unavailable right now')}>
          {uiText('What they can do')}
        </Row>
      </Section>
      <Section title={uiText('Account')}>
        {entry.error && (
          <Row right={<button className="secondary" onClick={entry.reload}>{uiText('Try again')}</button>}>
            {uiText('Account details are unavailable right now')}
          </Row>
        )}
        {accounts.map((a) => (
          <Row key={a.id} detail={a.label && a.alias ? a.alias : undefined} right={
            <button className="secondary" disabled={locked || waiting} aria-label={fill('Disconnect %@', name(a))}
              onClick={() => edit({ mode: 'remove', id: a.id })}>{uiText('Disconnect')}</button>
          }>{name(a)}</Row>
        ))}
        {view?.named && !locked && <Row action={() => edit({ mode: 'add' })} right={<Plus size={16} />}>{uiText('Add another account')}</Row>}
        <Row action={() => edit('all')}>{uiText('Rename or reconnect accounts')}</Row>
      </Section>
      {task && (
        <NousAccounts profile={bot.id} name={app.name} slug={app.slug} task={task === 'all' ? undefined : task}
          changed={() => { entry.reload(); data.refresh() }} close={() => edit(undefined)} />
      )}
    </>
  )
}

/** Asks once, in place, before an account is disconnected. */
function Confirm({ text, label, busy, run, close }: { text: string; label: string; busy: boolean; run: () => void; close: () => void }) {
  return (
    <div className="connect-confirm">
      <p>{text}</p>
      <div className="agent-actions left">
        <button className="secondary" disabled={busy} onClick={close}>{uiText('Cancel')}</button>
        <button className="secondary danger" disabled={busy} onClick={run}>{label}</button>
      </div>
    </div>
  )
}

function ServerDetails({ bot, app, data, locked, waiting }: PageProps) {
  const [removing, confirm] = useState(false)
  const action = useAction()
  return (
    <>
      <Section title={uiText('Access')}>
        <Row detail={fill('Only %@. Connect it again from another Bot to share it.', bot.name)}>{uiText('Bots')}</Row>
        <Row action={() => openAgent('extensions', 'mcp/' + app.slug, bot.id)} detail={uiText('Review this app’s tools and server settings')}>{uiText('What they can do')}</Row>
      </Section>
      <Section title={uiText('Account')}>
        {action.feedback}
        {removing ? (
          <Confirm busy={action.busy} label={uiText('Disconnect')} close={() => confirm(false)}
            text={fill('Disconnect %@? The Bot can’t use it until you connect it again.', app.name)}
            run={() => void action.run(async () => {
              await window.hq.call('mcpAction', { action: 'remove', profile: bot.id, name: app.slug, confirm: app.slug })
              confirm(false)
              data.refresh()
            })} />
        ) : (
          <Row right={<button className="secondary" disabled={locked || waiting} onClick={() => confirm(true)}>{uiText('Disconnect')}</button>}>{app.name}</Row>
        )}
      </Section>
    </>
  )
}

function BotToggles({ bots, on, disabled, all, change, changeAll }: {
  bots: Bot[]
  on: (id: string) => boolean
  disabled: (id: string) => boolean
  all: boolean
  change: (id: string, value: boolean) => void
  changeAll?: (value: boolean) => void
}) {
  return (
    <>
      {bots.map((bot) => (
        <Row key={bot.id} leading={<Face bot={bot} size={28} still />}
          right={<Toggle label={fill('Composio apps for %@', bot.name)} on={on(bot.id)} disabled={disabled(bot.id)} change={(v) => change(bot.id, v)} />}>
          {bot.name}
        </Row>
      ))}
      <Row detail={uiText('Includes Bots you add later')}
        right={<Toggle label={uiText('All Bots')} on={all} disabled={!changeAll} change={(v) => changeAll?.(v)} />}>{uiText('All Bots')}</Row>
    </>
  )
}
function useGatewayBots() {
  const bots = useHQ((s) => s.bots)
  return useMemo(() => bots.filter((bot) => !bot.members), [bots])
}

function ComposioDetails({ bot, app, data, fresh, locked, waiting, report }: PageProps & Report) {
  const own = useOwn()
  const { project } = data
  const revision = project?.revision ?? ''
  const bots = useGatewayBots()
  const entry = useResource(
    async () => project?.linked ? (await composio({ action: 'detail', revision, slug: app.slug })).details : undefined,
    [revision, app.slug, app.state, waiting], // A sign-in that ended may have added an account.
    true,
  )
  const details = entry.value
  const action = useAction()
  const [removing, confirm] = useState('')
  const [adding, add] = useState(false)
  const [alias, type] = useState('')
  const [tools, showTools] = useState(false)
  const [names, identify] = useState<Record<string, string>>({})
  const accounts = details?.accounts ?? []
  const active = accounts.filter((a) => a.status === 'ACTIVE')
  const name = (a: (typeof accounts)[number]) => names[a.id] || a.alias || (accounts.length > 1 ? fill('Account %@', String(accounts.indexOf(a) + 1)) : app.name)
  async function check(account: string) {
    const { message = '' } = await composio({ action: 'identity', revision, slug: app.slug, id: account, before: details!.revision })
    const label = message.replace(/^Signed in as /, '')
    identify((old) => ({ ...old, [account]: label }))
    if (active.length === 1) report(label)
  }
  const newest = fresh && active.length === 1 && active[0].canIdentify ? active[0].id : ''
  useEffect(() => {
    // Finishing a sign-in answers "which account was that?" without another tap.
    if (newest) void check(newest).catch(() => {})
  }, [newest])
  const grants = new Map(project?.grants.map((g) => [g.profile, g]))
  const state = (id: string) => grants.get(id)?.state
  function access(changes: Record<string, boolean>, all: boolean) {
    void action.run(async () => {
      await composio({ action: 'access', revision, changes, all })
    }).finally(data.refresh)
  }
  const shared = bots.filter((b) => grants.has(b.id))
  const blocked = shared.filter((b) => state(b.id) === 'conflict' || state(b.id) === 'unavailable')
  const busy = action.busy || locked || !project
  return (
    <>
      {action.feedback}
      {own ? details && <HQAppAccess details={details} bots={shared} disabled={busy || waiting || entry.loading || !!entry.error}
        name={name} revoke={(profile) => access({ [profile]: false }, false)}
        change={(profile, id, mode) => void action.run(async () => {
          await composio({ action: 'appPermission', revision, slug: app.slug, before: details.revision, id, profile, mode })
        }).finally(data.refresh)} /> : <Section title={uiText('Which Bots can use your Composio apps?')}>
        <BotToggles bots={shared} all={!!project?.all} on={(id) => state(id) === 'on'}
          disabled={(id) => busy || state(id) === 'conflict' || state(id) === 'unavailable'}
          change={(id, value) => access({ [id]: value }, value ? !!project?.all : false)}
          changeAll={busy || (blocked.length > 0 && !project?.all) ? undefined : (value) =>
            access(value ? Object.fromEntries(shared.filter((b) => state(b.id) === 'off').map((b) => [b.id, true])) : {}, value)} />
        {blocked.length > 0 && (
          <Row action={() => modal('composio', bot.id)} detail={blocked.map((b) => b.name).join(', ')}>{uiText('Some Bots need a closer look')}</Row>
        )}
      </Section>}
      <Section title={uiText('Account')}>
        {entry.error && <Feedback {...entry} />}
        {accounts.map((a) => removing === a.id ? (
          <Confirm key={a.id} busy={busy} label={uiText('Disconnect')} close={() => confirm('')}
            text={fill('Disconnect %@ for every Bot that uses your Composio apps?', name(a))}
            run={() => void action.run(async () => {
              await composio({ action: 'disconnect', revision, slug: app.slug, before: details!.revision, id: a.id })
              confirm('')
              entry.reload()
              data.refresh()
            })} />
        ) : (
          <Row key={a.id} detail={a.status === 'ACTIVE' ? undefined : uiText('Sign-in expired')} right={
            <span className="agent-actions">
              {a.canIdentify && a.status === 'ACTIVE' && !names[a.id] && (
                <button className="secondary" disabled={busy} onClick={() => void action.run(() => check(a.id))}>{uiText('Check account')}</button>
              )}
              <button className="secondary" disabled={busy || waiting} aria-label={fill('Disconnect %@', name(a))} onClick={() => confirm(a.id)}>{uiText('Disconnect')}</button>
            </span>
          }>{name(a)}</Row>
        ))}
        {project?.multiple && active.length > 0 && !locked && (adding ? (
          <form className="connect-add" onSubmit={(e) => {
            e.preventDefault()
            if (!alias.trim()) return
            add(false)
            void connectApp(app, bot.id, alias)
            type('')
          }}>
            <input className="field" autoFocus aria-label={uiText('Account name')} placeholder={uiText('Name this account, like Work')}
              maxLength={32} value={alias} onChange={(e) => type(e.target.value)} />
            <button className="secondary" type="button" onClick={() => { add(false); type('') }}>{uiText('Cancel')}</button>
            <button className="primary" disabled={!alias.trim() || waiting}>{uiText('Continue')}</button>
          </form>
        ) : (
          <Row action={() => add(true)} right={<Plus size={16} />}>{uiText('Add another account')}</Row>
        ))}
        {!!details?.tools?.length && <Row action={() => showTools(!tools)}>{uiText(tools ? 'Hide what Bots can do' : 'See what Bots can do')}</Row>}
        {tools && details?.tools && <ToolActions tools={details.tools} />}
      </Section>
    </>
  )
}

/* The only place that asks for a Composio key. Everything after it uses the project the
   main process reports, so a key supplied another way can replace this page later. */
function Setup({ bot, app, project, refresh, ready }: {
  bot: Bot
  app?: AppEntry
  project?: Project
  refresh: () => void
  ready: (app?: AppEntry) => void
}) {
  const bots = useGatewayBots()
  const own = useOwn()
  const using = project?.grants.filter((g) => g.state === 'on' || g.state === 'disabled') ?? []
  const [paste, usePaste] = useState(false)
  const source = !paste && !project?.linked ? using[0]?.profile : undefined
  const input = useRef<HTMLInputElement>(null)
  const [filled, enter] = useState(false)
  const [picked, choose] = useState<Record<string, boolean>>({})
  const [all, include] = useState(!!project?.all)
  const [step, say] = useState('')
  const [error, fail] = useState('')
  let submitted: Record<string, boolean> = {}
  const granted = (id: string) => using.some((g) => g.profile === id)
  const on = (id: string) => all || (picked[id] ?? (granted(id) || (!using.length && id === bot.id)))
  const link = (url: string) => void window.hq.call('external', { url }).catch((e) => fail(errorText(e)))
  async function submit() {
    if (step) return
    const key = input.current?.value.trim()
    fail('')
    say(uiText('Checking your key…'))
    try {
      const { state: now } = await composio({ action: 'status' })
      if (!now) throw Error('Try again.')
      await composio({ action: 'setup', revision: now.revision, label: now.label || 'Composio', ...(source ? { profile: source } : { key }) })
      if (app && !own) {
        say(uiText('Setting up your Bots…'))
        const { state: next } = await composio({ action: 'status' })
        const grants = next?.grants.filter((g) => bots.some((b) => b.id === g.profile)) ?? []
        const changes = Object.fromEntries(grants.flatMap((g) => g.state === 'off' && on(g.profile) ? [[g.profile, true]] : []))
        submitted = changes
        if (next && (Object.keys(changes).length || all !== next.all))
          await composio({ action: 'access', revision: next.revision, changes, all })
      }
      if (input.current) input.current.value = ''
      enter(false)
      ready(app)
    } catch (e) {
      fail(errorText(e))
      say('')
      choose((old) => ({ ...old, ...submitted }))
      refresh()
    }
  }
  const name = app?.name ?? ''
  return (
    <div className="app-detail dialog-body">
      <div className="app-hero">
        {app ? <AppMark app={app} /> : <span className="brand"><KeyRound size={34} /></span>}
        <h2>{app ? uiText('Set up Composio') : uiText('Update your Composio key')}</h2>
        <p>{app
          ? fill('%@ uses a separate Composio project. Add its key once, then sign in to the app.', name)
          : uiText(own ? 'Paste a new key from the same Composio project.' : 'Paste a new key from the same Composio project. HQ also updates the Bots that use it.')}</p>
      </div>
      <form className="connect-steps" onSubmit={(e) => { e.preventDefault(); if (source || filled) void submit() }}>
        {source ? (
          <Step n={1} title={uiText('Use the key you already have')}>
            <p>{fill(computerWords('%@ already uses Composio. HQ asks you to confirm on this Mac before it copies the key.'), bots.find((b) => b.id === source)?.name ?? '@' + source)}</p>
            <button type="button" className="link" disabled={!!step} onClick={() => usePaste(true)}>{uiText('Paste a different key')}</button>
          </Step>
        ) : (
          <>
            <Step n={1} title={uiText('Get your key')}>
              <p>{uiText('Sign up or sign in to Composio, then copy your project’s API key.')}</p>
              <button type="button" className="secondary" onClick={() => link('https://platform.composio.dev/')}>{uiText('Open Composio')} <ArrowUpRight size={14} /></button>
            </Step>
            <Step n={2} title={uiText('Paste it here')}>
              <p>{uiText('HQ keeps it encrypted on this Mac.')}</p>
              <input ref={input} className="field" type="password" autoComplete="new-password" spellCheck={false} disabled={!!step}
                aria-label={uiText('Composio key')} placeholder={uiText('Composio key')} onChange={(e) => enter(!!e.target.value.trim())} />
            </Step>
          </>
        )}
        {app && !own && (
          <Step n={source ? 2 : 3} title={uiText('Choose your Bots')}>
            <p>{uiText('Bots you turn on get this key, so they can use every app you connect through Composio.')}</p>
            <div className="box">
              <BotToggles bots={bots} all={all} on={on} disabled={(id) => !!step || granted(id)}
                change={(id, value) => { choose({ ...picked, [id]: value }); if (!value) include(false) }}
                changeAll={step ? undefined : include} />
            </div>
          </Step>
        )}
        <Step n={app && !own ? (source ? 3 : 4) : 3} title={app ? fill('Sign in to %@', name) : uiText('Save it')}>
          {app && <p>{uiText('HQ opens the sign-in page as soon as your key checks out.')}</p>}
          {error && <p role="alert" className="danger">{errorWords(error)}</p>}
          <button className="primary" disabled={!!step || (!source && !filled)}>{app ? fill('Continue to %@', name) : uiText('Update key')}</button>
          {step && <small role="status" className="connect-status"><Spinner size={13} /> {step}</small>}
        </Step>
      </form>
    </div>
  )
}
function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <div className="connect-step">
      <b aria-hidden="true">{n}</b>
      <div><strong>{title}</strong>{children}</div>
    </div>
  )
}
