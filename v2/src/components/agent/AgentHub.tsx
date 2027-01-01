import { thisComputer } from '../../shared/computer'
import { uiText } from '../../shared/localization'
import { canReturnToSearch, returnToSearch } from '../../searchReturn'
import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import {
  Activity,
  Monitor,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  PanelsTopLeft,
  RefreshCw,
  type LucideIcon,
} from 'lucide-react'
import {
  fieldLabel,
  pages,
  settingsPageLabels,
  offlinePages,
  type AgentNavigate,
  type AgentPage,
} from '../../shared/agent'
import {
  modal,
  navigate,
  showAgentPage,
  settings,
  set,
  useHQ,
  type SettingsRoute,
  type SettingsTab,
} from '../../store'
import { desktopGroups as nativeGroups } from '../../shared/clawSections'
import { clawPlaces, clawSections, type ClawSection } from '../../shared/clawSections'
import { pinIcon } from '../NavigationIcon'
import { configurationIcon, preferenceIcons } from '../SettingsIcons'
import { SettingsFinder, type Destination } from './SettingsFinder'
import { ClawSections } from './ClawSections'
import { canOpenAgent, canOpenPreference, isHQ, isOpenClaw, isRemote } from '../../shared/availability'
import type { Bot, Thread } from '../../shared/types'
import { DetachButton, useUtilityEdits } from '../../utilityWindows'
import { Button, Dialog } from '../ui'
import { Face } from '../Face'
import { SettingsContent } from '../Settings'
import { ModelTarget } from '../ModelControls'
import { ConfigView, Review, SaveBar, useConfig } from './Config'
import { Console, Memories, TaskBoard } from './Workspace'
import { isSetupArea, modelAreas } from '../../shared/modelSetup'
import { AgentFeatures } from './Features'
import { HQModels } from '../HQSetup'
import { SettingsGateways } from '../Gateways'
import '../../agent.css'

function tab(name: SettingsTab): Destination {
  return { name, icon: preferenceIcons[name], route: { page: 'preferences', tab: name } }
}
function link(
  page: AgentPage,
  query?: string,
  name: string = settingsPageLabels[page] ?? pages.find(([id]) => page === id)![1],
  icon: LucideIcon = configurationIcon({ page, query }),
): Destination {
  return { name, icon, route: { page, query } }
}
const sections = [
  {
    name: 'This Mac',
    items: [
      tab('General'),
      tab('Appearance'),
      tab('Chat & browser'),
      tab('Typing & shortcuts'),
      tab('Notifications'),
      tab('Voice & microphone'),
      tab('Device Access'),
      tab('Phones'),
      tab('Backup & recovery'),
      tab('About HQ Bot'),
    ],
  },
  {
    name: 'Bot',
    items: [
      link('profile'),
      link('settings', '#models', 'Model & reasoning'),
      tab('Tools & permissions'),
      tab('Check-ins'),
      tab('Tile Model'),
      link('settings', '#memory', 'Memory settings'),
      link('settings'),
    ],
  },
  {
    name: 'Hermes services',
    items: [
      link('model'),
      link('extensions'),
      link('channels'),
      tab('Vault & keys'),
      tab('Usage'),
      link('system'),
    ],
  },
]
const recovery = [
  {
    name: 'Local Hermes profiles',
    items: pages
      .filter(([page]) => offlinePages.has(page))
      .map(([page, name]) => link(page, undefined, name)),
  },
]
function same(a: SettingsRoute, b: SettingsRoute) {
  if (a.page === 'preferences') return b.page === 'preferences' && a.tab === b.tab
  return a.page === b.page && a.query === b.query
}
function parent(route: SettingsRoute): SettingsRoute {
  if (route.page === 'extensions' && route.query === 'shopping')
    return { page: 'preferences', tab: 'Vault & keys' }
  switch (route.page) {
    case 'preferences':
      return route
    case 'settings':
      return ['#models', '#memory'].includes(route.query || '') ? route : { page: 'settings' }
    case 'keys':
      if (route.query?.startsWith('add/')) return { page: 'model', query: 'custom-endpoints' }
      return { page: 'preferences', tab: 'Vault & keys' }
    case 'setup':
    case 'console':
      return { page: 'system' }
    default:
      return { page: route.page }
  }
}

type Blocker =
  | 'terminal'
  | 'note'
  | 'project'
  | 'task'
  | 'channel edit'
  | 'key edit'
  | 'plugin edit'
  | 'server edit'
  | 'setting edit'
  | 'webhook edit'
  | 'profile edit'
export type FeatureProps = {
  bot: Bot
  t?: Thread
  local?: boolean
  preferences: (tab: SettingsTab, focus?: string) => void
  go: AgentNavigate
  query?: string
  leave: (action: () => void) => void
  protect: (kind?: Blocker) => void
  invalidate: () => void
}
export default function AgentHub({ bot, t, local = false }: { bot: Bot; t?: Thread; local?: boolean }) {
  const start = useHQ((s) => s.agentRoute)
  const bots = useHQ((s) => (local ? s.localBots : s.bots))
  const [route, select] = useState<SettingsRoute>(start || { page: 'settings' })
  const [review, showReview] = useState(false)
  const [discard, setDiscard] = useState<{ action: () => void; all: boolean }>()
  const [blocker, protect] = useState<Blocker>()
  const [stale, invalidate] = useState(false)
  const [narrowList, expand] = useState(false)
  const [previous, history] = useState<{ route: SettingsRoute; restore?: () => void }[]>([])
  const scroll = useRef<HTMLDivElement>(null)
  const config = useConfig(bot.id, route.page === 'settings')
  const dirty = config.changed.length > 0
  useUtilityEdits(dirty || !!blocker || config.saving)
  const reviewOpen = review && dirty
  const host = useHQ((s) => s.host)
  const remote = isRemote(host)
  const hq = !local && isHQ(host)
  const groups = local
    ? recovery
    : sections
        .map((group) => ({
          ...group,
          name: isOpenClaw(host) && group.name === 'Hermes services' ? (hq ? 'HQ' : 'OpenClaw') : group.name,
          items: group.items
            .filter(({ route }) =>
              route.page === 'preferences'
                ? canOpenPreference(host, route.tab)
                : canOpenAgent(host, route.page, route.query),
            )
            // Beside Models & keys, as HQ's own Bots have no system page to find it on.
            .flatMap((item) => hq && item.route.page === 'model' && canOpenAgent(host, 'system', 'gateway-usage')
              ? [item, link('system', 'gateway-usage', 'Token Usage', Activity)] : [item])
            .map((item) => {
              if (hq && item.route.page === 'model') return { ...item, name: 'Models & keys' }
              if (!remote || same(item.route, { page: 'system', query: 'gateway-usage' })) return item
              if (item.route.page === 'system')
                return { ...item, name: isOpenClaw(host) ? 'OpenClaw tools' : 'System status' }
              if (item.route.page === 'preferences' && item.route.tab === 'Voice & microphone')
                return { ...item, name: 'Read aloud' }
              if (item.route.page === 'preferences' && item.route.tab === 'Vault & keys')
                return { ...item, name: 'Vault' }
              return item
            }),
        }))
        .filter((group) => group.items.length)
  if (isOpenClaw(host) && !hq && !local) {
    for (const { group, entries } of nativeGroups) {
      if (group !== 'OpenClaw · Agent' && group !== 'OpenClaw · Gateway') continue
      groups.push({
        name: group,
        items: entries.flatMap(({ id, title }) => {
          const key = clawPlaces[id]
          return key && canOpenAgent(host, 'system', key) ? [link('system', key, title, pinIcon(id, ArrowUpRight))] : []
        }),
      })
    }
  }
  const destination: SettingsRoute =
    local && route.page !== 'preferences' ? { page: route.page } : parent(route)
  const active =
    groups.find((group) => group.items.some((item) => same(item.route, route))) ??
    groups.find((group) => group.items.some((item) => same(item.route, destination)))
  const mac = !reviewOpen && active?.name === 'This Mac'
  const current =
    active?.items.find((item) => same(item.route, route)) ??
    active?.items.find((item) => same(item.route, destination))
  const title =
    route.page === 'preferences'
      ? (current?.name ?? route.tab)
      : route.page === 'system' && route.query === 'gateway-usage' ? 'Token Usage'
      : route.page === 'system' && route.query === 'safety' ? 'Tool rules'
      : route.page === 'system' && route.query === 'machines' ? 'Machines Bots can use'
      : route.page === 'system' && route.query?.startsWith('sessionWorkspace/') ? 'Session workspace'
      : isOpenClaw(host) && route.page === 'system' && route.query && Object.hasOwn(clawSections, route.query)
        && !(current && same(current.route, route)) ? clawSections[route.query as ClawSection]
      : route.page === 'extensions' && route.query === 'hq-updates' ? 'HQ add-on updates'
      : route.page === 'extensions' && route.query === 'updates'
        ? 'Plugin updates'
        : route.page === 'extensions' && route.query === 'pages'
          ? 'Plugin pages'
          : route.page === 'extensions' && route.query === 'health'
            ? 'Connector health'
            : route.page === 'extensions' && route.query === 'shopping'
              ? 'Shopping & payments'
              : route.page === 'model' && route.query === 'custom-endpoints'
                ? 'Custom endpoints'
                : route.page === 'model' && route.query === 'provider-accounts'
                  ? 'Provider accounts'
                  : route.page === 'model' && isSetupArea(route.query)
                    ? modelAreas[route.query]
                    : remote && route.page === 'memory' && route.query === 'learning'
                      ? 'Learning history'
                      : current?.route.page === route.page
                        ? current.name
                        : (settingsPageLabels[route.page] ?? pages.find((p) => p[0] === route.page)![1])
  const query = route.page === 'preferences' ? undefined : route.query
  const nav = useRef<HTMLElement>(null)
  const listWasOpen = useRef(false)
  const focusSearch = useRef(false)
  useEffect(() => {
    if (local || discard) return
    function find() {
      const field = nav.current?.querySelector<HTMLInputElement>('.settings-finder input')
      if (!field || !field.closest('dialog')?.contains(document.activeElement)) return
      if (field.offsetWidth) field.select()
      else {
        focusSearch.current = true
        expand(true)
      }
    }
    window.addEventListener('hq.settings.find', find)
    return () => window.removeEventListener('hq.settings.find', find)
  }, [local, discard])

  function guard(action: () => void, all = false) {
    if (config.saving) return
    if (blocker || (all && dirty)) setDiscard({ action, all })
    else action()
  }
  function visit(next: SettingsRoute, restore?: () => void) {
    const remember = () => history(stack => [...stack.slice(-12), { route, restore }])
    if (same(route, next) && !reviewOpen) {
      // A search can target another field on the page that is already open.
      if (restore) {
        const reveal = () => {
          remember()
          select({ ...next })
          expand(false)
        }
        // Device Access remounts the editor when the focused permission changes.
        if (next.page === 'preferences' && next.tab === 'Device Access') guard(reveal)
        else reveal()
      } else if (next.page === 'preferences' && (next.focus || (route.page === 'preferences' && route.focus))) {
        guard(() => {
          select(next)
          expand(false)
        })
      } else expand(false)
      return
    }
    guard(() => {
      if (!same(route, next)) remember()
      config.clearNotice()
      select(next)
      showReview(false)
      expand(false)
    })
  }
  const go: AgentNavigate = (page, query) => {
    if (!canOpenAgent(host, page, query)) return
    // Work belongs in the main window. Recovery can still use the local board and notes.
    if (
      !local &&
      !query &&
      (page === 'memory' ||
        page === 'projects' ||
        page === 'activity' ||
        page === 'inbox' ||
        page === 'board')
    ) {
      leave(() => navigate(page, bot.id))
      return
    }
    visit({ page, query })
  }
  function changeProfile(id: string) {
    leave(() => {
      if (route.page === 'preferences') settings(route.tab, id)
      else {
        const nextQuery =
          route.page === 'slash' || (route.page === 'console' && route.query?.startsWith('>'))
            ? undefined
            : route.page === 'system' && route.query?.startsWith('sessionWorkspace/')
              ? 'sessionWorkspace'
              : route.query
        showAgentPage(route.page, nextQuery, id)
      }
    })
  }
  const back = () =>
    guard(() => {
      if (reviewOpen) {
        showReview(false)
        return
      }
      if (previous.length) {
        config.clearNotice()
        const entry = previous.at(-1)!
        select(entry.route)
        if (entry.restore) {
          entry.restore()
          focusSearch.current = true
          expand(window.matchMedia('(max-width: 800px)').matches)
        }
        history(previous.slice(0, -1))
      } else if (canReturnToSearch()) returnToSearch()
    }, !previous.length && !reviewOpen)
  const leave = (action: () => void) => guard(action, true)
  // Browse all Bots can open a chat in this window while Settings is underneath it.
  useLayoutEffect(() => {
    if (!dirty && !blocker && !config.saving) return
    set({ guardSettingsClose: leave })
    return () => set({ guardSettingsClose: undefined })
  }, [dirty, blocker, config.saving])
  useEffect(() => {
    if (route.page === 'settings' && stale && !config.loading && !config.saving) {
      invalidate(false)
      config.refresh()
    }
  }, [route.page, stale, config.loading, config.saving])
  useEffect(() => {
    const body = scroll.current
    if (!body) return
    body.scrollTop = 0
    if (focusSearch.current) return
    const focus = route.page === 'preferences' ? route.focus :
      route.page === 'settings' && !query?.startsWith('#') ? query :
      route.page === 'extensions' && query === 'plugins' ? 'Plugins' :
      route.page === 'session' && query === 'reasoning' ? 'Conversation reasoning' :
      route.page === 'session' && query === 'context' ? 'Context window' :
      route.page === 'session' && query === 'approvals' ? 'Approvals' : undefined
    if (focus && !reviewOpen) {
      const label = CSS.escape(focus)
      const find = () => {
        const key = body.querySelector<HTMLElement>(`[data-prerequisite="${label}"]`)?.dataset.owner ?? label
        const item = route.page === 'settings' ? body.querySelector<HTMLElement>(`[data-key="${key}"]`) : null
        const control = route.page === 'settings' ?
          item?.querySelector<HTMLElement>(`[aria-label="${CSS.escape(uiText(fieldLabel(focus)))}"]:enabled, input:checked`) ??
          item?.querySelector<HTMLElement>('input:enabled, select:enabled, textarea:enabled, button:enabled') ?? item :
          body.querySelector<HTMLElement>(
          `[aria-label="${label}"],[aria-label="${CSS.escape(uiText(focus))}"],[data-setting-focus="${label}"]`,
        )
        if (!control || control.matches(':disabled')) return false
        control.focus()
        control.scrollIntoView({ block: 'nearest' })
        return true
      }
      if (find()) return
      // Some controls arrive with the gateway or Mac preferences. Stop following
      // the search as soon as the user chooses another field.
      const observer = new MutationObserver(() => {
        if (find()) stop()
      })
      function stop() {
        observer.disconnect()
        document.removeEventListener('pointerdown', stop, true)
        document.removeEventListener('keydown', stop, true)
      }
      observer.observe(body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['disabled', 'aria-label', 'data-setting-focus'],
      })
      document.addEventListener('pointerdown', stop, true)
      document.addEventListener('keydown', stop, true)
      return stop
    }
  }, [route, reviewOpen])
  useEffect(() => {
    if (!dirty) showReview(false)
  }, [dirty])
  useEffect(() => {
    if (focusSearch.current) {
      focusSearch.current = false
      nav.current?.querySelector<HTMLInputElement>('.settings-finder input')?.select()
    } else if (narrowList) {
      const selected =
        nav.current?.querySelector<HTMLButtonElement>('[aria-current]') ??
        nav.current?.querySelector('button')
      selected?.focus({ preventScroll: true })
      selected?.closest('[role="group"]')?.scrollIntoView({ block: 'start' })
    } else if (nav.current?.offsetWidth)
      nav.current.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
    else if (listWasOpen.current && !scroll.current?.contains(document.activeElement))
      scroll.current?.parentElement?.querySelector<HTMLButtonElement>('.agent-nav-toggle')?.focus()
    listWasOpen.current = narrowList
  }, [route, narrowList])
  const props: FeatureProps = {
    bot,
    local,
    t: !window.hq.utility && t?.profile === bot.id ? t : undefined,
    go,
    query,
    preferences: (tab, focus) => visit({ page: 'preferences', tab, focus }),
    leave,
    protect,
    invalidate: () => invalidate(true),
  }
  const destinations = (
    <div className="agent-destinations">
      {groups.map((group) => (
        <div key={group.name} role="group" aria-label={uiText(group.name)}>
          {group.name !== 'Bot' && <small>{uiText(group.name)}</small>}
          {(local || group.name === 'Bot' || group.name === 'OpenClaw' || group.name === 'HQ') && (
            <label className="agent-target" title={'Editing @' + bot.id}>
              <Face bot={bot} size={29} />
              <span>
                {bot.name}
                <small>{group.name === 'Bot' && 'Bot · '}@{bot.id}</small>
              </span>
              <ChevronDown size={14} />
              <select
                aria-label={hq ? uiText("Bot") : isOpenClaw(host) ? uiText("OpenClaw agent") : uiText("Hermes profile")}
                value={bot.id}
                disabled={config.saving}
                onChange={(e) => changeProfile(e.target.value)}
              >
                {bots
                  .filter((b) => !b.members)
                  .map((b) => (
                    <option value={b.id} key={b.id}>
                      {b.name} · @{b.id}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <div className={local ? undefined : 'inset-group'}>
            {group.items.map(({ route: next, name, icon: Icon }) => (
              <button
                key={name}
                onClick={() => visit(next)}
                aria-current={!reviewOpen && next === current?.route ? 'page' : undefined}
              >
                <Icon className={local ? undefined : 'setting-mark'} size={local ? 17 : 20} />
                {uiText(name)}
                {next.page === 'settings' && !next.query && dirty && <span className="edit-mark" />}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
  const panel = (
    <Dialog
      label={local ? 'Hermes Agent' : uiText("Settings")}
      className={'agent-dialog' + (local ? '' : ' settings-dialog') + (narrowList ? ' show-navigation' : '')}
      onClose={() => {
        if (discard) setDiscard(undefined)
        else if (narrowList) expand(false)
        else if (reviewOpen) showReview(false)
        else leave(() => modal())
      }}
    >
      <div className="agent-layout" inert={!!discard}>
        <nav ref={nav} aria-label={local ? uiText("Hermes features") : uiText("Settings")} className="agent-nav" data-platform={host?.platform}>
          <h2>{local ? 'Hermes Agent' : uiText("Settings")}</h2>
          {local ? (
            destinations
          ) : (
            <SettingsFinder groups={groups} bot={bot.name} profile={bot.id} visit={visit}
              chat={!window.hq.utility && t?.profile === bot.id && t.sid && !t.readonly && !t.error ? t : undefined}
              openList={list => leave(() => modal(list, bot.id))}>
              {destinations}
            </SettingsFinder>
          )}
          {local && (
            <button className="agent-back" onClick={() => leave(() => modal())}>
              <ArrowLeft size={16} />
              Back to connection
            </button>
          )}
        </nav>
        <div className="agent-content">
          <header className="agent-top">
            <Button
              className="agent-nav-toggle"
              icon={PanelsTopLeft}
              label={local ? uiText("Hermes navigation") : uiText("Settings navigation")}
              aria-expanded={narrowList}
              onClick={() => expand(!narrowList)}
              plain
            />
            {(!!previous.length || reviewOpen || canReturnToSearch()) && (
              <Button
                icon={ArrowLeft}
                data-search-back={(!narrowList && !discard) || undefined}
                label={!previous.length && !reviewOpen ? uiText("Back to search") : uiText("Go back")}
                plain
                size={16}
                onClick={back}
                disabled={config.saving}
              />
            )}
            <h2>{reviewOpen ? uiText("Review changes") : uiText(title)}</h2>
            {!local && (
              <DetachButton
                profile={bot.id}
                disabled={dirty || !!blocker || config.saving}
                view={{ kind: 'settings', route }}
              />
            )}
            {mac ? (
              <span className="settings-scope">
                <Monitor size={15} />
                {uiText(thisComputer(host?.platform))}
              </span>
            ) : (
              <span className="agent-tag" title={'@' + bot.id}>
                <Face size={18} bot={bot} />
                <span>{bot.name}</span>
              </span>
            )}
          </header>
          <div ref={scroll} className="agent-scroll">
            {local && (
              <p className="agent-note">{uiText("Local settings · Reconnect to use chat and live gateway controls.")}</p>
            )}
            {config.error && config.data && (
              <p className="agent-banner danger" role="alert">
                {uiText(config.error)}
                <button disabled={config.saving} onClick={config.refresh}>
                  <RefreshCw size={13} />
                  Reload and compare
                </button>
              </p>
            )}
            {config.notice && (
              <p className="agent-banner" role="status">
                <Check size={15} />
                {uiText(config.notice)}
              </p>
            )}
            <fieldset
              key={
                route.page === 'settings'
                  ? 'settings'
                  : route.page === 'preferences'
                    ? 'pref:' + route.tab
                    : route.page + ':' + (route.query || '')
              }
              disabled={config.saving}
              className={(route.page === 'preferences' && !reviewOpen ? 'settings-body' : 'agent-fields') + ' view-enter'}
            >
              {reviewOpen && (
                <div className="view-enter">
                  <p className="agent-note">
                    These changes apply to {bot.name} in all Hermes clients. Review permissions, providers,
                    and limits before saving.
                  </p>
                  <Review config={config} />
                </div>
              )}
              {route.page === 'settings' ? (
                <div hidden={reviewOpen}>
                  {!local && query === '#models' && (
                    <div className="model-targets">
                      <ModelTarget bot={bot} action={() => leave(() => modal('model', bot.id))} />
                    </div>
                  )}
                  <ConfigView key={route.query} local={local} config={config} go={go} initial={route.query} />
                </div>
              ) : reviewOpen ? null : route.page === 'preferences' ? (
                <SettingsContent {...props} tab={route.tab} focus={route.focus} />
              ) : route.page === 'system' && isOpenClaw(host) && !(hq && route.query === 'gateway-usage') ? (
                <ClawSections
                  key={bot.id}
                  profile={bot.id}
                  initial={route.query}
                  protect={protect}
                  go={go}
                />
              ) : route.page === 'model' && hq ? (
                <HQModels />
              ) : route.page === 'console' ? (
                <Console {...props} key={route.query} />
              ) : route.page === 'memory' ? (
                <Memories {...props} key={route.query} />
              ) : route.page === 'board' ? (
                <TaskBoard {...props} />
              ) : (
                <AgentFeatures {...props} page={route.page} key={route.page + ':' + (route.query || '')} />
              )}
            </fieldset>
          </div>
          {dirty && (
            <SaveBar config={config} show={(show) => guard(() => showReview(show))} review={reviewOpen} />
          )}
        </div>
      </div>
      {discard && (
        <div className="agent-guard" role="alertdialog" aria-label={uiText("Unsaved changes")}>
          <div>
            <h2>
              {blocker === 'terminal'
                ? uiText("Close the running session?")
                : blocker
                  ? 'Discard this ' + blocker + '?'
                  : 'Discard changes to ' + bot.name + '?'}
            </h2>
            {blocker && (
              <p>
                {blocker === 'terminal'
                  ? uiText("This stops the interactive Hermes client. Changes already made in Hermes will remain.")
                  : 'Your unsaved ' + blocker + ' will be lost.'}
              </p>
            )}
            {discard.all && dirty && (
              <p>
                There{' '}
                {config.changed.length === 1 ? 'is one edit' : 'are ' + config.changed.length + ' edits'}{' '}
                waiting for review.
              </p>
            )}
            <div>
              <button className="secondary" autoFocus onClick={() => setDiscard(undefined)}>
                {blocker === 'terminal' ? uiText("Keep running") : uiText("Keep editing")}
              </button>
              <button
                className="primary"
                onClick={() => {
                  setDiscard(undefined)
                  if (blocker === 'profile edit')
                    void window.hq.call('instructions', { profile: bot.id, action: 'forget' }).catch(() => {})
                  if (discard.all) config.discard()
                  discard.action()
                }}
              >
                {blocker === 'terminal' ? uiText("Close session") : uiText("Discard changes")}
                <ArrowRight size={15} />
              </button>
            </div>
          </div>
        </div>
      )}
    </Dialog>
  )
  return local ? panel : <SettingsGateways>{panel}</SettingsGateways>
}
