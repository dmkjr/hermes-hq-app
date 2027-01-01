import { computerText, computerWords } from '../computerText'
import { uiText } from '../shared/localization'
import { useFirstMatch } from './useFirstMatch'
import { PageActionField } from './PageActionField'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight } from 'lucide-react'
import { set, toast, useHQ } from '../store'
import { isHQ } from '../shared/availability'
import type { Ops } from '../shared/types'
import { Button, Feedback, Row, Section, Select, Toggle, useResource } from './ui'
import { useAction, Refresh } from './agent/Workspace'
import { AgentSearch } from './agent/Config'
import { ToolActions } from './ToolActions'
import { filterApps, pageSize, suggestions, useComposioPages } from './composioCatalog'
import { CatalogEntry } from './CatalogEntry'
import { appApprovalDetail } from './HQAppAccess'
type Query = Ops['composio'][0]
type Answer = Ops['composio'][1]
type State = NonNullable<Answer['state']>
type Detail = NonNullable<Answer['details']>
const call = (q: Query) => window.hq.call('composio', q)
/** HQ's own Bots go by their names, and have no gateway, server or environment to speak of. */
function useOwn() {
  const own = useHQ((s) => isHQ(s.host))
  const bots = useHQ((s) => s.bots)
  const called = (id: string) => (own ? bots.find((bot) => bot.id === id)?.name || id : '@' + id)
  return { own, called }
}

export function Composio() {
  const data = useResource(async () => (await call({ action: 'status' })).state!, [])
  const [message, say] = useState('')
  const [manage, setManage] = useState(false)
  const [app, selectApp] = useState('')
  useEffect(() => {
    if (!data.loading) set({ composioConnected: !!data.value?.linked })
  }, [data.loading, data.value?.linked])
  if (data.value?.linked && !manage)
    return <Catalog state={data.value} initialSearch={app} close={() => setManage(true)} />
  return (
    <>
      <Feedback {...data} />
      {data.error && <Catalog />}
      {message && (
        <p role="status" className="agent-banner">
          {message}
        </p>
      )}
      {data.value && (
        <Project
          key={data.value.revision}
          state={data.value}
          browse={() => {
            say('')
            setManage(false)
          }}
          reload={(message = '', selected = '') => {
            selectApp(selected)
            setManage(!selected)
            say(message)
            data.reload()
          }}
        />
      )}
    </>
  )
}
function Project({
  state,
  browse,
  reload,
}: {
  state: State
  browse: () => void
  reload: (message?: string, selected?: string) => void
}) {
  const { revision, grants } = state
  const locked = useHQ((s) => s.host?.readOnly)
  const { own, called } = useOwn()
  const readOnly = own ? computerText('HQ is read-only on this Mac. You can browse apps here.') : uiText('This gateway is read-only. You can browse apps here.')
  const [mode, show] = useState<'access' | 'setup' | 'forget' | 'unlink'>()
  const [app, selectApp] = useState('')
  const action = useAction()
  const [source, pick] = useState('')
  const [label, type] = useState(state.label || '')
  const key = useRef<HTMLInputElement>(null)
  const [ready, entered] = useState(false)
  const [review, confirm] = useState(false)
  const cancel = () => {
    show(undefined)
    selectApp('')
    pick('')
    entered(false)
    confirm(false)
    action.reset()
  }
  const run = (q: Query) =>
    void action.run(async () => reload((await call(q)).message, q.action === 'setup' ? app : ''))
  const on = grants.filter((g) => g.state === 'on' || g.state === 'disabled')
  const copy = on.map((g) => called(g.profile)).join(', ')
  if (mode === 'access') return <Access state={state} close={cancel} reload={reload} />
  return (
    <>
      {!state.linked && (
        <div hidden={!!mode}>
          {locked && <p className="agent-banner">{readOnly}</p>}
          <Catalog
            connect={
              locked
                ? undefined
                : (name) => {
                    selectApp(name)
                    show('setup')
                  }
            }
          />
        </div>
      )}
      {(mode || state.configured || state.linked) && (
        <Section
          title={app ? 'Connect a Composio project for ' + app : 'Composio project'}
          action={!mode && <Refresh label="Composio" refresh={() => reload()} />}
        >
          {action.feedback}
          {!mode && (
            <>
              <Row
                detail={
                  state.linked
                    ? 'Composio · Connected'
                    : computerWords('Connect this Mac to the existing gateway project to manage apps.')
                }
              >
                {state.label || (state.configured ? 'Existing gateway project' : uiText("Choose a project"))}
              </Row>
              {state.linked && (
                <Row action={browse} detail={uiText("Find apps and manage connected accounts")}>
                  Browse Composio apps
                </Row>
              )}
              {state.configured && (
                <Row
                  action={() => show('access')}
                  detail={state.all ? uiText("All current and future Bots") : copy || 'No Bots have access'}
                >
                  {uiText("Bot access")}
                </Row>
              )}
              {!locked && (
                <>
                  {state.linked && <Row action={() => show('setup')}>{uiText("Update project key")}</Row>}
                  {state.linked && <Row action={() => show('forget')}>{uiText(own ? 'Remove key' : 'Forget key on this Mac')}</Row>}
                  {state.configured && !own && <Row action={() => show('unlink')}>{uiText("Unlink gateway project")}</Row>}
                </>
              )}
            </>
          )}
          {mode === 'setup' && (
            <fieldset className="agent-form" disabled={action.busy || locked}>
              <label>
                {computerWords('Project name on this Mac')}
                <input
                  className="field"
                  autoFocus
                  value={label}
                  autoComplete="off"
                  maxLength={80}
                  onChange={(e) => {
                    type(e.target.value)
                    confirm(false)
                  }}
                />
              </label>
              {on.length > 0 && !own && (
                <Row
                  right={
                    <Select
                      label={uiText("Project key source")}
                      value={source}
                      options={[
                        ['', uiText("Paste key")],
                        ...on.map((g): [string, string] => [g.profile, 'From @' + g.profile]),
                      ]}
                      change={(v) => {
                        pick(v)
                        entered(false)
                        confirm(false)
                      }}
                    />
                  }
                >
                  Project key
                </Row>
              )}
              {!source && (
                <label>
                  Composio API key
                  <input
                    ref={key}
                    className="field"
                    type="password"
                    autoComplete="new-password"
                    onChange={(e) => {
                      entered(!!e.target.value.trim())
                      confirm(false)
                    }}
                  />
                </label>
              )}
              <p>
                {own ? uiText(state.configured ? 'Use a key of the same project. For another project, remove this key first.' : 'Apps you connect are kept in the project of this key.') : state.configured
                  ? 'The key must match the existing project.'
                  : 'This creates a multi-account session in the selected project and saves the shared connection on the gateway.'}{' '}
                {own ? computerText('HQ checks the key with Composio and keeps it encrypted on this Mac. No Bot ever gets it.') : computerWords('HQ Bot verifies the key with Composio and encrypts it on this Mac. Bot grants are separate.')}
              </p>
              {source && <p>{computerWords('Approve on this Mac to use the project key saved for')} @{source}.</p>}
              <button
                className="primary"
                disabled={!label.trim() || (!ready && !source)}
                onClick={() => {
                  if (!review) return confirm(true)
                  const value = key.current?.value
                  if (key.current) key.current.value = ''
                  entered(false)
                  confirm(false)
                  run({
                    action: 'setup',
                    label,
                    revision,
                    ...(source ? { profile: source } : { key: value }),
                  })
                }}
              >
                {review ? 'Verify and save project' : 'Review project'}
              </button>
              <button className="secondary" onClick={cancel}>
                {uiText("Cancel")}
              </button>
            </fieldset>
          )}
          {(mode === 'forget' || mode === 'unlink') && (
            <>
              <p>
                {mode === 'forget'
                  ? own ? uiText('Remove the key? No Bot can use connected apps then. The accounts stay in your Composio dashboard, and the same key brings them back.') : computerWords('Remove the encrypted project key from this Mac? Connected accounts and Bot grants will stay in place.')
                  : state.all || grants.some((t) => t.state !== 'off')
                    ? 'Turn off All Bots, revoke current grants and check unavailable or conflicting servers before switching projects.'
                    : 'Remove this gateway’s project record and forget the local key? Accounts stay connected in Composio.'}
              </p>
              <div className="agent-actions left">
                <button className="secondary" disabled={action.busy} onClick={cancel}>
                  {uiText("Cancel")}
                </button>
                <button
                  className="secondary danger"
                  disabled={
                    locked || action.busy || (mode === 'unlink' && (state.all || grants.some((t) => t.state !== 'off')))
                  }
                  onClick={() => run({ action: mode, revision })}
                >
                  {mode === 'forget' ? own ? uiText('Remove key') : 'Forget local key' : 'Unlink project'}
                </button>
              </div>
            </>
          )}
        </Section>
      )}
      {(state.linked || mode === 'setup') && (
        <Row
          action={() =>
            void action.run(() => window.hq.call('external', { url: 'https://platform.composio.dev/' }))
          }
        >
          Open Composio dashboard
        </Row>
      )}
      {locked && state.linked && <p>{own ? computerText('HQ is read-only on this Mac.') : uiText("This gateway is read-only.")}</p>}
    </>
  )
}
function Access({
  state,
  close,
  reload,
}: {
  state: State
  close: () => void
  reload: (message?: string) => void
}) {
  const { grants, revision } = state
  const locked = useHQ((s) => s.host?.readOnly) || !state.linked
  const { own, called } = useOwn()
  const [draft, change] = useState<Record<string, boolean>>({})
  const [review, confirm] = useState(false)
  const [all, include] = useState(state.all)
  const action = useAction()
  const canAll = grants.every((g) => !g.selected && (g.state === 'off' || g.state === 'on'))
  const changed = grants.filter(
    (g) => Object.hasOwn(draft, g.profile) && draft[g.profile] !== ['on', 'disabled'].includes(g.state),
  )
  const save = () =>
    action.run(async () => {
      const result = await call({
        action: 'access',
        revision,
        all,
        changes: Object.fromEntries(changed.map((g) => [g.profile, draft[g.profile]])),
      })
      reload(result.message)
    })
  return (
    <Section title={uiText("Bot access")}>
      <Row action={action.busy ? undefined : close}>{uiText("Back to project")}</Row>
      {action.feedback}
      {!review && (
        <Row
          right={
            <Toggle
              label={uiText("All current and future Bots")}
              on={all}
              disabled={locked || (!canAll && !all)}
              change={(v) => {
                include(v)
                if (v) change(Object.fromEntries(grants.map((g) => [g.profile, true])))
              }}
            />
          }
        >
          {uiText("All current and future Bots")}
        </Row>
      )}
      {(review ? changed : grants).map((g) => {
        const value = draft[g.profile] ?? ['on', 'disabled'].includes(g.state)
        const reason =
          g.state === 'conflict'
            ? 'A different server uses this name.'
            : g.state === 'unavailable'
              ? 'Unavailable. Refresh after reconnecting.'
              : g.state === 'disabled'
                ? 'Server is disabled. Revoke to remove it.'
                : ''
        const detail = review ? (value ? 'Grant access' : 'Revoke access') : g.selected ? uiText('Selected accounts only') : reason
        const warning = own && g.autoApprove && (!review || value) ? uiText('This Bot auto-approves requests.') : ''
        return (
          <Row
            key={g.profile}
            detail={[detail, warning].filter(Boolean).join(' ')}
            right={
              !review ? (
                <Toggle
                  label={own ? uiText('Composio apps for %@').replace('%@', () => called(g.profile)) : 'Composio for @' + g.profile}
                  on={value}
                  disabled={locked || ['conflict', 'unavailable'].includes(g.state)}
                  change={(v) => {
                    change({ ...draft, [g.profile]: v })
                    if (!v) include(false)
                  }}
                />
              ) : undefined
            }
          >
            {called(g.profile)}
          </Row>
        )
      })}
      <p>
        {own
          ? uiText('Turning a Bot on here allows all Composio apps. To allow just one account, open the app in Connect Apps.') + ' ' + uiText(appApprovalDetail)
          : 'Granting access saves the project key in the Bot’s environment and adds a Composio server. The Bot can use all apps in the session. Revoking removes the server and its matching key.'}
      </p>
      {all && !own && (
        <p>
          {computerWords('New Bots will automatically receive the project key when this Mac connects and the gateway includes them.')}
        </p>
      )}
      {!all && state.all && <p>{uiText("Future Bots will stop receiving automatic access.")}</p>}
      {!locked && (
        <div className="agent-actions left">
          {review && (
            <button className="secondary" disabled={action.busy} onClick={() => confirm(false)}>
              {uiText("Keep editing")}
            </button>
          )}
          <button
            className="primary"
            disabled={action.busy || (!changed.length && state.all === all)}
            onClick={() => (review ? void save() : confirm(true))}
          >
            {review ? 'Apply Bot access' : 'Review Bot access'}
          </button>
        </div>
      )}
      {action.error && <Row action={() => reload()}>{uiText("Reload grants")}</Row>}
    </Section>
  )
}
function Catalog({
  state,
  initialSearch = '',
  close,
  connect,
}: {
  state?: State
  initialSearch?: string
  close?: () => void
  connect?: (name: string) => void
}) {
  const [search, type] = useState(initialSearch)
  const [scope, filter] = useState('All apps')
  const [order, sort] = useState('')
  const [letter, setLetter] = useState('')
  const [page, setPage] = useState(0)
  const [selected, choose] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  const previous = useRef<{ slug: string; top: number } | null>(null)
  const query = search.trim()
  const narrowed = !!(query || order || letter || scope !== 'All apps')
  const catalog = useComposioPages(state?.revision, query, scope === 'Connected', narrowed, page)
  const results = filterApps(state ? catalog.apps : suggestions(query, !narrowed), scope, letter, order)
  const start = page * pageSize
  const shown = results.slice(start, start + pageSize)
  const more =
    start + shown.length < results.length ||
    (!narrowed && !!catalog.cursor && !catalog.loading && !catalog.error)
  const openFirst = useFirstMatch(panel, shown.length && !catalog.loading ? query : '', 'button.row')
  const count = results.length.toLocaleString() + (results.length === 1 ? ' app' : ' apps')

  useLayoutEffect(() => {
    if (page && !shown.length && !catalog.loading && !catalog.error) setPage(page - 1)
  }, [page, shown.length, catalog.loading, catalog.error])

  useLayoutEffect(() => {
    const root = panel.current!
    const body = root.closest('.dialog-body')!
    if (!selected && previous.current) {
      const { top, slug } = previous.current
      previous.current = null
      body.scrollTop = top
      const row = root.querySelector<HTMLButtonElement>('[data-app="' + CSS.escape(slug) + '"]')
      ;(row || root.querySelector('input'))?.focus({ preventScroll: true })
    } else {
      body.scrollTop = 0
      if (selected) root.querySelector('button')?.focus()
    }
  }, [selected, page, order, scope, letter, search])

  function reset() {
    type('')
    filter('All apps')
    sort('')
    setLetter('')
    setPage(0)
    panel.current?.querySelector('input')?.focus()
  }

  if (state && selected)
    return (
      <div ref={panel}>
        <Toolkit
          key={selected}
          state={state}
          slug={selected}
          close={(app) => {
            catalog.update(app)
            choose('')
          }}
        />
      </div>
    )

  return (
    <div ref={panel} className="composio-browser">
      <div className="composio-controls">
        <div className="agent-filters">
          <AgentSearch
            label={state ? 'Search Composio' : 'Search all apps'}
            value={search}
            change={(v) => {
              type(v)
              setPage(0)
            }}
            submit={openFirst}
          />
          {connect && (
            <button className="secondary" onClick={() => connect('')}>
              Connect project
            </button>
          )}
          {close && (
            <button className="link" onClick={close}>
              Manage project and Bot access
            </button>
          )}
        </div>
        <div className="agent-filters">
          {state && (
            <Select
              label={uiText("Filter apps")}
              options={['All apps', 'Connected', 'Not connected', 'No sign-in']}
              value={scope}
              change={(v) => {
                filter(v)
                setPage(0)
              }}
            />
          )}
          <Select
            label={uiText("First letter")}
            value={letter}
            options={[['', uiText("Any letter")], ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ#']}
            change={(v) => {
              setLetter(v)
              setPage(0)
            }}
          />
          <Select
            label={uiText("Sort apps")}
            value={order}
            options={[
              ['', uiText("Popular")],
              ['asc', uiText("Name A–Z")],
              ['desc', uiText("Name Z–A")],
            ]}
            change={(v) => {
              sort(v)
              setPage(0)
            }}
          />
          {narrowed && (
            <button className="link" onClick={reset}>
              {uiText("Reset")}
            </button>
          )}
          {!state && (
            <button
              className="link more-link"
              title={uiText("Open the Composio directory in your browser")}
              onClick={() =>
                void window.hq.call('external', { url: 'https://composio.dev/toolkits' }).catch(toast)
              }
            >
              Composio website <ArrowUpRight size={15} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="composio-summary">
          <span className="ellipsis" role="status">
            {state ? state.label : narrowed ? 'Directory' : 'Popular apps on Composio'}
            {' · '}
            {catalog.loading ? 'Loading apps…' : catalog.error || catalog.cursor ? count + ' loaded' : count}
          </span>
          {(page > 0 || more) && (
            <div className="composio-pages">
              <Button
                plain
                icon={ChevronLeft}
                label={uiText("Previous apps")}
                disabled={!page}
                onClick={() => setPage(page - 1)}
              />
              <span>
                {shown.length
                  ? (start + 1).toLocaleString() + '–' + (start + shown.length).toLocaleString()
                  : '…'}
              </span>
              <Button
                plain
                icon={ChevronRight}
                label={uiText("Next apps")}
                disabled={!more}
                onClick={() => setPage(page + 1)}
              />
            </div>
          )}
        </div>
      </div>
      <Feedback loading={catalog.loading && !shown.length} error={catalog.error} reload={catalog.retry} />
      <Section>
        {shown.map((app) => (
          <CatalogEntry
            key={app.slug}
            slug={app.slug}
            name={app.name}
            action={
              state
                ? () => {
                    previous.current = {
                      slug: app.slug,
                      top: panel.current!.closest('.dialog-body')!.scrollTop,
                    }
                    choose(app.slug)
                  }
                : connect && (() => connect(app.name))
            }
            detail={[
              app.status === 'ACTIVE'
                ? 'Connected'
                : app.status === 'EXPIRED' || app.status === 'INACTIVE'
                  ? 'Sign in again'
                  : app.status ||
                    (app.noAuth ? 'No sign-in' : app.custom ? 'May need a custom auth configuration' : ''),
              app.description,
            ]
              .filter(Boolean)
              .join(' · ')}
          />
        ))}
        {!shown.length && !catalog.loading && !catalog.error && (
          <Row action={narrowed ? reset : undefined}>
            {narrowed ? 'No matching apps. Clear search and filters' : 'No apps in this project.'}
          </Row>
        )}
      </Section>
      <PageActionField page="connect-apps" query={search} search={v => { type(v); setPage(0) }} first={openFirst} />
    </div>
  )
}
function Toolkit({
  slug,
  state,
  close,
}: {
  slug: string
  state: State
  close: (app?: Detail['app']) => void
}) {
  const { revision } = state
  const { own, called } = useOwn()
  const locked = useHQ((s) => s.host?.readOnly)
  const entry = useResource(
    async () => (await call({ action: 'detail', revision, slug })).details!,
    [revision, slug],
  )
  const [updated, save] = useState<Detail>()
  const details = updated || entry.value
  const [flow, track] = useState<Answer['flow']>()
  const [edit, choose] = useState<{ mode: 'rename' | 'disconnect'; account: Detail['accounts'][number] }>()
  const [alias, type] = useState('')
  const [message, say] = useState('')
  const action = useAction()
  const ticket = flow?.ticket
  useEffect(
    () => () => {
      if (ticket) void call({ action: 'cancel', ticket }).catch(() => {})
    },
    [ticket],
  )
  function run(q: Query) {
    say('')
    void action.run(async () => {
      const result = await call(q)
      if (result.details) save(result.details)
      track(result.flow)
      say(result.message || '')
      choose(undefined)
      type('')
    })
  }
  const grants = state.grants
    .filter((g) => g.state === 'on' && (!g.selected || details?.permissions?.some((p) => p.agentId === g.profile && p.accounts.some((a) => a.mode !== 'off'))))
    .map((g) => called(g.profile))
    .join(', ')
  if (!details)
    return (
      <>
        <Row action={() => close()}>{uiText("Back to apps")}</Row>
        <Feedback {...entry} />
      </>
    )
  const { app, accounts, tools, revision: before } = details
  const full = accounts.some((a) => a.status === 'ACTIVE')
  return (
    <>
      <Row action={action.busy ? undefined : () => close(app)}>{uiText("Back to apps")}</Row>
      {action.feedback}
      {message && <p role="status">{message}</p>}
      <Section title={app.name}>
        <p>{app.description}</p>
        <p>
          {own ? (grants ? uiText('Bots that can use this app: %@').replace('%@', () => grants) : uiText('No Bot can use this app yet. Turn Bots on under Bot access.')) : grants
            ? 'Bots with access include ' + grants + '.'
            : 'Check Bot access on the project to share these apps.'}{' '}
          {!own && 'Account changes apply to the whole Composio session.'}
        </p>
        {flow ? (
          <div className="agent-actions left">
            <button
              className="primary"
              disabled={action.busy || locked}
              onClick={() => run({ action: 'open', revision, ...flow })}
            >
              {uiText("Open")} {flow.host}
            </button>
            <button
              className="secondary"
              disabled={action.busy}
              onClick={() => run({ action: 'check', revision, ticket: flow.ticket })}
            >
              Check connection
            </button>
            <button
              className="secondary"
              disabled={action.busy}
              onClick={() => run({ action: 'cancel', ticket: flow.ticket })}
            >
              Stop waiting
            </button>
          </div>
        ) : edit ? (
          <fieldset className="agent-form" disabled={action.busy || locked}>
            {edit.mode === 'disconnect' ? (
              <p>{uiText("Disconnect")} {edit.account.alias || app.name} for all Bots using this project?</p>
            ) : (
              <label>
                {uiText("Account name")}
                <input
                  className="field"
                  value={alias}
                  maxLength={256}
                  onChange={(e) => type(e.target.value)}
                />
              </label>
            )}
            <button
              className="secondary"
              onClick={() => {
                choose(undefined)
                type('')
              }}
            >
              {uiText("Cancel")}
            </button>
            <button
              className={'secondary' + (edit.mode === 'disconnect' ? ' danger' : '')}
              onClick={() =>
                run(
                  edit.mode === 'disconnect'
                    ? { action: 'disconnect', revision, slug, before, id: edit.account.id }
                    : { action: 'rename', revision, slug, before, id: edit.account.id, alias },
                )
              }
            >
              {edit.mode === 'disconnect' ? 'Disconnect account' : uiText("Save name")}
            </button>
          </fieldset>
        ) : (
          <>
            {accounts.map((a, i) => (
              <div key={a.id}>
                <Row detail={[a.status, a.created].filter(Boolean).join(' · ')}>
                  {a.alias || 'Account ' + (i + 1)}
                </Row>
                {!locked && (
                  <div className="agent-actions left">
                    {a.canIdentify && a.status === 'ACTIVE' &&
                      <button className="secondary" disabled={action.busy}
                        onClick={() => run({ action: 'identity', revision, slug, before, id: a.id })}>
                        Check signed-in identity
                      </button>}
                    <button
                      className="secondary"
                      onClick={() => {
                        choose({ mode: 'rename', account: a })
                        type(a.alias)
                      }}
                    >
                      {uiText("Rename")}
                    </button>
                    <button className="secondary" onClick={() => choose({ mode: 'disconnect', account: a })}>
                      {uiText("Disconnect")}
                    </button>
                  </div>
                )}
              </div>
            ))}
            {app.noAuth ? (
              <p>{uiText("No sign-in required.")}</p>
            ) : (
              !locked &&
              (!full || state.multiple) && (
                <>
                  {app.custom && (
                    <p>{uiText("This toolkit may require a developer app configured in the Composio dashboard.")}</p>
                  )}
                  <fieldset className="agent-form" disabled={action.busy}>
                    {state.multiple && (
                      <label>
                        New account name{!full ? " " + uiText("(optional)") : ''}
                        <input
                          className="field"
                          value={alias}
                          maxLength={256}
                          onChange={(e) => type(e.target.value)}
                          autoComplete="off"
                        />
                      </label>
                    )}
                    <button
                      className="primary"
                      disabled={full && !alias.trim()}
                      onClick={() => run({ action: 'connect', revision, slug, before, alias })}
                    >
                      {full ? 'Add another account' : 'Start sign-in'}
                    </button>
                  </fieldset>
                </>
              )
            )}
          </>
        )}
      </Section>
      {tools && (
        <Section title={'Tools · ' + tools.length}>
          <ToolActions tools={tools} />
        </Section>
      )}
    </>
  )
}
