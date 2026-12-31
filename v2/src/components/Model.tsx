import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import type { ModelOptionsResult } from '../../vendor/hermes/gateway-contract.generated'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Brain, Check, ChevronDown, ChevronRight, Copy, DollarSign, Search, Star, X } from 'lucide-react'
import type { Bot, Thread } from '../shared/types'
import { useBotModel } from '../botModel'
import { canOpenAgent, engineName, isHQ } from '../shared/availability'
import { errorText } from '../shared/identity'
import { headerModel } from '../shared/header-model'
import { matchWords } from '../shared/agent'
import {
  draftBefore,
  get,
  loadChat,
  modal,
  openAgent,
  pref,
  setDraft,
  startForSetting,
  toast,
  update,
  useHQ,
} from '../store'
import { settingWaits } from '../shared/modelPreferences'
import {
  Button,
  copy,
  Dialog,
  Feedback,
  keyboardContext,
  Menu,
  Row,
  Select,
  Spinner,
  Toggle,
  useResource,
  type Action,
  type MenuPoint,
} from './ui'
import { EffortControl, effortOptions } from './ModelControls'
import { Face } from './Face'
import { ProviderMark } from './ProviderMark'
import { modelCatalog, alias, compareProviders } from '../shared/providerMenus'
import { capabilitiesFor } from '../shared/effort'
import { ProviderMenus } from './ProviderMenus'
import { QuickUsage } from './QuickUsage'
import { PickerUsage } from './PickerUsage'
import { ProviderAuthNote } from './ProviderAuthNote'
import { useCatalogChanges } from './useCatalogChanges'
import { readProfileCatalog, useUsage, useUsageProfile } from './useUsage'
import { ChatModelPanel } from './ChatModelPanel'
import { HQAccessRow } from './HQSetup'
import { ClawApprovalsRow } from './ClawApprovalsRow'
import {
  foldedProviders,
  foldProvider,
  favoriteKey,
  modelKey,
  modelKeys,
  modelLibrary,
  modelPrice,
  priceLine,
  rememberModel,
  toggleModel,
} from '../shared/modelPreferences'

// A preview is usable only within the same roster generation of this
// gateway window. Never persist a provider catalog or act on cached prices.
const previews = new WeakMap<Bot, { login: number; catalog: ModelOptionsResult }>()
type ModelView = 'models' | 'details' | 'prices' | 'menus'
type PickerProps = { bot: Bot; t: Thread; manage: boolean; chatKey: string }
export function Model({ bot, t }: { bot: Bot; t: Thread }) {
  const manage = useHQ((s) => !!s.target)
  const key = useHQ((s) => s.key)
  return (
    <ModelPicker key={manage ? bot.id : draftBefore(key)} bot={bot} t={t} manage={manage} chatKey={key} />
  )
}

function ModelPicker(props: PickerProps) {
  const usage = useUsageProfile(props.bot.id)
  const [panel, view] = useState<ModelView>(() => (get().modelPrices ? 'prices' : 'models'))
  const [quick, setQuick] = useState(() => !props.manage && get().modal === 'quickThinking')
  // Keep the current panel across login changes. All provider data,
  // pending choices and pricing confirmations belong to just one login.
  return (
    <LoginPicker
      key={usage.id}
      {...props}
      usage={usage}
      panel={panel}
      view={view}
      quick={quick}
      setQuick={setQuick}
    />
  )
}

function LoginPicker({
  bot,
  t,
  manage,
  chatKey,
  usage,
  panel,
  view,
  quick,
  setQuick,
}: PickerProps & {
  usage: ReturnType<typeof useUsageProfile>
  panel: ModelView
  view: (panel: ModelView) => void
  quick: boolean
  setQuick: (quick: boolean) => void
}) {
  const claw = useHQ((s) => s.host?.engine === 'openclaw')
  const hq = useHQ((s) => isHQ(s.host))
  const defaults = useBotModel(bot, manage)
  const advanced = useHQ((s) => canOpenAgent(s.host, 'settings', '#models'))
  const sid = !manage && bot.id === t.profile ? t.sid : undefined
  const readonly = useHQ((s) => s.host?.readOnly || s.status !== 'online')
  const appearance = useHQ((s) => s.prefs.appearance)
  const library = useMemo(() => modelLibrary(appearance), [appearance])
  const [anchor] = useState(() =>
    quick ? document.getElementById('composer')?.getBoundingClientRect() : undefined,
  )
  const [priceMenu, openPrice] = useState<{ at: MenuPoint; items: Action[] }>()
  const [priceRefresh, reprice] = useState(() => !!get().modelPrices)
  const [fast, accelerate] = useState<boolean>()
  const [token, review] = useState<string>()
  const [clear, clearList] = useState(false)
  const controls = useResource(
    async () => (!sid || readonly ? undefined : window.hq.call('modelControls', { profile: bot.id, sid })),
    [bot.id, sid, readonly],
    true,
  )
  const waitForModels = appearance['hq.models.waitForCatalog'] === true
  const folded = useMemo(() => foldedProviders(appearance), [appearance])
  const result = useResource(
    () =>
      !claw && !sid && !priceRefresh
        ? readProfileCatalog(usage, true)
        : window.hq.rpc(bot.id, 'model.options', {
            session_id: sid,
            picker_usage: false,
            include_unconfigured: false,
            ...(priceRefresh ? { refresh: true } : {}),
          }),
    [bot.id, sid, priceRefresh, usage],
    !waitForModels,
  )
  useEffect(() => {
    if (!result.loading && result.value) previews.set(bot, { login: usage.id, catalog: result.value })
  }, [bot, usage.id, result.loading, result.value])
  useCatalogChanges(bot.id, result.reload)
  // The model list never waits for these readings.
  const plans = useUsage(usage, { current: bot.provider })
  const last = !waitForModels && result.loading && !result.value ? previews.get(bot) : undefined
  const preview = last?.login === usage.id ? last.catalog : undefined
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [initial] = useState(() => {
    const q = get().modelRequest
    if (q?.key === chatKey && q.sid === t.sid && q.global === manage && t.profile === bot.id) return q
  })
  const staged = useRef(false)
  const started = useRef('')
  const [query, type] = useState(initial?.model || '')
  const [provider, filter] = useState(initial?.provider || '')
  const [collection, browse] = useState<'All' | 'Favorites' | 'Recent'>('All')
  const [choice, pick] = useState<{ model: string; provider: string }>()
  const [effort, setEffort] = useState<string>()
  const [busy, saving] = useState(false)
  const [error, fail] = useState('')
  const [confirm, request] = useState('')
  const menus = useHQ((s) => s.prefs.providerPrefs)
  const raw = result.value?.providers || []
  const model = (manage ? bot.model : t.modelOverride?.model || t.model) || result.value?.model || bot.model
  const current =
    (manage ? bot.provider : t.modelOverride?.provider || t.provider) ||
    result.value?.provider ||
    bot.provider ||
    raw.find((p) => p.is_current)?.slug
  const providers = useMemo(
    () =>
      modelCatalog(
        menus,
        result.value?.providers ?? preview?.providers ?? [],
        current,
        model,
        claw,
        (p, id) => library.favorites.has(favoriteKey(modelKey(p, id))),
      ),
    [menus, result.value, preview, current, model, claw, library],
  )
  const selected = choice ?? { model, provider: current }
  const source = providers.find((p) => p.slug === selected.provider)
  const capabilities = selected.model ? capabilitiesFor(source, selected.model) : undefined
  // Before the first message there is no session to ask. Choosing a setting starts the chat, and Hermes confirms it then.
  const showFast =
    !manage &&
    !!capabilities?.fast &&
    (sid ? controls.value?.canFast && controls.value.fast !== undefined : !claw)
  const changedFast = showFast && fast !== undefined && !!controls.value?.fast !== fast
  const waits = !manage && settingWaits(t)
  const locked = readonly
    ? 'Reconnect with write access to change settings.'
    : result.loading
      ? 'Checking model support…'
      : t.readonly || t.archived || t.error
        ? 'This chat is read-only.'
        : t.loading || (!sid && !manage && (t.submitting || t.requested))
          ? 'Waiting for the chat to load…'
          : ''
  const changed = effort != null && effort !== (t.reasoning || '')
  const canSave =
    defaults.available &&
    !busy &&
    !readonly &&
    !result.loading &&
    !result.error &&
    panel !== 'menus' &&
    (!locked || (!sid && !changed && !changedFast)) &&
    (!choice ||
      (source?.models?.includes(choice.model) && !source.unavailable_models?.includes(choice.model))) &&
    (choice || changed || changedFast) &&
    (!changed || (!locked && effortOptions(capabilities).some(([id]) => id === effort))) &&
    (manage || t.profile === bot.id)
  const catalog = useMemo(
    () =>
      providers
        .filter((p) => !provider || p.slug === provider)
        .sort(compareProviders)
        .map((p) => {
          const ids = [...new Set([...(p.featured_models || []), ...(p.models || [])])]
          if (p.slug === current && model && ids.includes(model))
            ids.unshift(...ids.splice(ids.indexOf(model), 1))
          const rows = ids.flatMap((id) => {
            const info = headerModel({ provider: p.slug, model: id }, {})
            const name = alias(menus, p.slug, id) || info?.name
            return info &&
              name &&
              (!query || matchWords([p.name, p.slug, name, info.name, id].join(' '), query))
              ? [{ ...info, name, disabled: p.unavailable_models?.includes(id) }]
              : []
          })
          return { p, rows }
        })
        .filter(({ p, rows }) => rows.length || (!query && p.warning)),
    [providers, menus, query, provider, model, current],
  )
  const groups = useMemo(() => {
    const stars = library.favorites
    const recently = new Set(library.recent.map((m) => favoriteKey(modelKey(m.provider, m.id))))
    const ordered =
      collection === 'Recent'
        ? recently
        : collection === 'Favorites'
          ? stars
          : new Set([...stars, ...recently])
    const ranked = new Map(Array.from(ordered, (k, i) => [k, i]))
    const favorite = catalog
      .flatMap(({ p, rows }) =>
        rows.flatMap((row) => {
          const key = favoriteKey(modelKey(p.slug, row.id))
          const rank = ranked.get(key)
          if (rank === undefined) return []
          const heading = collection !== 'Recent' && stars.has(key) ? 'Favorites' : 'Recent'
          return [{ p, rows: [row], heading, rank, foldable: false, closed: false }]
        }),
      )
      .sort((a, b) => a.rank - b.rank)
    const rest = catalog.flatMap(({ p, rows }) => {
      const available = rows.filter((row) => !ordered.has(favoriteKey(modelKey(p.slug, row.id))))
      if (!available.length && !p.warning) return []
      const foldable = !!available.length && !query && !provider
      const closed = foldable && folded.has(p.slug)
      return [{ p, heading: p.name || p.slug, rows: closed ? [] : available, foldable, closed }]
    })
    return collection === 'All' && !preview ? [...favorite, ...rest] : favorite
  }, [catalog, library, collection, folded, query, provider, preview])
  const count = groups.reduce((total, group) => total + group.rows.length, 0)
  useEffect(() => {
    if (!initial || staged.current || result.loading || !result.value) return
    staged.current = true
    if (initial.provider && !providers.some((p) => p.slug === initial.provider)) {
      filter('')
      fail('That provider is unavailable. Choose an available provider.')
      return
    }
    const matches = providers.filter(
      (p) =>
        (!initial.provider || initial.provider === p.slug) &&
        p.models?.includes(initial.model) &&
        !p.unavailable_models?.includes(initial.model),
    )
    const selected = matches.length === 1 ? matches[0] : matches.find((p) => p.slug === current)
    if (!selected) {
      if (initial.model)
        fail(
          matches.length
            ? 'Choose the provider for this model.'
            : 'That model is unavailable. Choose an available model.',
        )
      return
    }
    if (initial.effort) {
      if (!effortOptions(capabilitiesFor(selected, initial.model)).some(([id]) => id === initial.effort)) {
        fail('This model does not offer the requested effort. Choose a supported effort before saving.')
        return
      }
      setEffort(initial.effort)
    }
    pick({ model: initial.model, provider: selected.slug })
  }, [initial, result.loading, result.value, providers, current])
  const info = headerModel({ model: model || '', provider: current || '' }, {})
  const currentName = info && (alias(menus, current || '', info.id) || info.name)
  // One Tab stop for a long catalog. Arrows move between visible, available models.
  const selectedGroup = groups.find(
    ({ p, rows }) => p.slug === selected.provider && rows.some((row) => row.id === selected.model),
  )
  const focusRow =
    selectedGroup?.rows.find((row) => row.id === selected.model && !row.disabled) ??
    groups.find(({ rows }) => rows.some((row) => !row.disabled))?.rows.find((row) => !row.disabled)

  const quickModels = quick
    ? catalog.flatMap(({ p, rows }) =>
        rows.flatMap((row) => {
          if (row.disabled) return []
          const key = modelKey(p.slug, row.id)
          const isDefault = p.slug === bot.provider && row.id === bot.model
          if (!isDefault && !library.favorites.has(favoriteKey(key))) return []
          const label =
            (isDefault ? 'Bot default' : 'Favorite') + ' · ' + row.name + ' · ' + (p.name || p.slug)
          return [{ key, label, id: row.id, provider: p.slug }]
        }),
      )
    : []
  function stageModel(provider: string, id: string) {
    const caps = capabilitiesFor(
      providers.find((p) => p.slug === provider),
      id,
    )
    const saved = library.preset(provider, id)
    const preset = !manage && (provider !== current || id !== model)
    pick({ model: id, provider })
    setEffort(preset && effortOptions(caps).some(([v]) => v === saved.effort) ? saved.effort : undefined)
    accelerate(preset && caps?.fast ? saved.fast : undefined)
    review(undefined)
    request('')
    fail('')
  }

  function resetList() {
    if (list.current) list.current.scrollTop = 0
  }
  async function save() {
    if (!canSave) return
    if (
      initial &&
      (get().key !== chatKey ||
        get().threads[chatKey]?.sid !== (started.current || initial.sid) ||
        get().threads[chatKey]?.profile !== bot.id ||
        get().host?.readOnly ||
        get().status !== 'online')
    ) {
      fail('Reopen the picker in the original chat.')
      return
    }
    saving(true)
    fail('')
    let key = chatKey,
      notice = ''
    try {
      if (manage && choice) {
        const warning = await defaults.save(choice, !!confirm)
        if (warning) {
          request(warning)
          return
        }
      } else if (!manage) {
        if (get().key !== chatKey || get().threads[chatKey]?.sid !== sid)
          throw Error('Reopen the picker in the original chat.')
        let persisted = false,
          deferred = false,
          carried = false
        if (!sid && (changed || changedFast)) {
          key = await startForSetting(chatKey)
          started.current = get().threads[key]?.sid ?? ''
          if (!started.current) throw Error('Reopen the picker in the original chat.')
        }
        const chat = get().threads[key]
        const session = chat?.sid
        // The running reply keeps its settings. These are for the next one.
        const waiting = waits || settingWaits(chat)
        const base = session ? { profile: bot.id, sid: session, ...(waiting && { waiting }) } : undefined
        // A model waiting for the next message would bring its own effort. Save it with this one instead.
        const held =
          changed && !choice && chat.modelOverride?.model
            ? { model: chat.modelOverride.model, provider: chat.modelOverride.provider || current || '' }
            : undefined
        const target = choice ?? held
        if (target && base && chat.modelSession && chat.revision !== undefined) {
          const response = await window.hq.call('modelChange', {
            ...base,
            revision: chat.revision,
            generation: chat.generation,
            action: 'model',
            ...target,
            confirm: token,
            effort: effort || undefined,
          })
          if (response.warning) {
            request(response.warning)
            review(response.token)
            return
          }
          deferred = !!response.deferred
          carried = !!response.carry
          persisted = !carried
          if (persisted) {
            update(
              key,
              waiting
                ? { modelOverride: undefined, model: target.model, provider: target.provider }
                : { modelOverride: undefined },
            )
            if (!waiting) await loadChat(key, true)
          }
        }
        if ((!persisted || effort === '') && changed && effort != null && base) {
          const response = await window.hq.call('sessionChange', { ...base, action: 'reasoning', effort })
          if (['failed', 'error', 'rejected'].includes(response.status))
            throw new Error(engineName(get().host) + ' could not apply this reasoning effort.')
          if (!waiting) await loadChat(key, true)
        }
        if (changed && waiting) update(key, { reasoning: effort || undefined })
        if (target && !persisted)
          update(key, (thread) =>
            thread.sid === session
              ? {
                  ...thread,
                  modelOverride: { ...target, ...(changed && effort && session && { reasoning: effort }) },
                }
              : thread,
          )
        if (changedFast && base && fast !== undefined) {
          const now = get().threads[key]
          if (now?.sid !== session || now.error || now.revision === undefined)
            throw Error('Check the conversation before changing Fast Mode.')
          const state = sid
            ? controls.value
            : await window.hq.call('modelControls', { profile: bot.id, sid: base.sid })
          if (!state?.canFast || state.fast === undefined)
            throw Error(uiText('Fast is unavailable for this model.'))
          if (state.fast !== fast)
            await window.hq.call('modelChange', {
              ...base,
              revision: now.revision,
              generation: now.generation,
              action: 'fast',
              expected: state.fast,
              on: fast,
            })
          update(key, { tier: fast ? 'priority' : 'normal' })
        }
        if (choice && (deferred || carried))
          notice = uiText('%@ will be used for your next message.').replace(
            '%@',
            () => headerModel(choice, {})?.name || choice.model,
          )
        if (selected.provider && selected.model) {
          pref({
            appearance: rememberModel(
              get().prefs.appearance,
              {
                id: selected.model,
                provider: selected.provider,
                name:
                  headerModel({ provider: selected.provider, model: selected.model }, {})?.name ||
                  selected.model,
                providerName: source?.name,
              },
              { effort, fast: showFast ? fast : undefined },
            ),
          })
        }
      }
      if (
        initial?.draft &&
        get().threads[key]?.sid === (started.current || initial.sid) &&
        get().threads[key]?.draft === initial.draft
      )
        setDraft('', key)
      if ((get().modal === 'model' || get().modal === 'quickThinking') && get().key === key) modal()
      toast(
        notice ||
          (manage
            ? uiText('Profile model saved')
            : changed
              ? uiText('Chat settings saved')
              : uiText('Model selected for this chat')),
      )
    } catch (e) {
      if (manage) request('')
      fail(errorText(e))
    } finally {
      saving(false)
    }
  }

  function move(direction: number) {
    const rows = Array.from(
      list.current?.querySelectorAll<HTMLButtonElement>('button.model-choice:enabled') ?? [],
    )
    const index = rows.findIndex((button) => button === document.activeElement)
    if (index === 0 && direction < 0) search.current?.focus()
    else rows[index + direction]?.focus()
  }

  return (
    <Dialog
      label={manage ? uiText('Bot model') : uiText('Model')}
      style={
        quick && anchor
          ? {
              margin: 0,
              left: `clamp(20px, ${anchor.left + anchor.width / 2 - 220}px, max(20px, 100vw - 460px))`,
              top: 'auto',
              bottom: `clamp(20px, ${window.innerHeight - anchor.top + 20}px, 100dvh - 380px)`,
              overflowY: 'auto',
            }
          : undefined
      }
      className={quick ? 'model-dialog quick-thinking' : 'model-dialog'}
      onClose={() => {
        if (!busy) modal()
      }}
      footer={
        <>
          {choice && (
            <small className="ellipsis" title={choice.model}>
              {source?.name} · {choice.model}
            </small>
          )}
          <button className="secondary" disabled={busy} onClick={() => modal()}>
            {uiText('Cancel')}
          </button>
          {panel === 'menus' ? (
            <button type="submit" form="provider-menu-form" className="primary" disabled={!raw.length}>
              {uiText('Save menus')}
            </button>
          ) : (
            <button className="primary" disabled={!canSave} onClick={() => void save()}>
              {busy ? (
                <Spinner />
              ) : confirm ? (
                uiText('Confirm')
              ) : manage ? (
                uiText('Save model')
              ) : quick || changed || changedFast ? (
                uiText('Apply changes')
              ) : (
                uiText('Use model')
              )}
            </button>
          )}
        </>
      }
    >
      {quick ? (
        <header className="model-heading">
          <Face bot={bot} size={30} still />
          <button
            data-focus
            className="quick-model"
            disabled={busy}
            onClick={() => {
              setQuick(false)
              requestAnimationFrame(() => search.current?.focus())
            }}
          >
            <strong className="ellipsis">
              {currentName || uiText('Choose model')}
              {current && ' · ' + (providers.find((p) => p.slug === current)?.name || current)}
            </strong>
            <small>
              {bot.name} {uiText('· This chat only')}
            </small>
          </button>
          <button
            disabled={busy}
            onClick={() => {
              view('details')
              setQuick(false)
            }}
          >
            {uiText('More')}
          </button>
        </header>
      ) : (
        <>
          <header className="model-heading">
            <Face bot={bot} size={36} still />
            <div>
              <h2 className="ellipsis">
                {manage ? uiText('Default model') : uiText('Switch model')}
                {currentName && <span> · {currentName}</span>}
              </h2>
              <small>
                {bot.name} ·{' '}
                {manage
                  ? hq
                    ? uiText('New chats start with it')
                    : claw
                    ? uiText('OpenClaw agent')
                    : uiText('Hermes profile')
                  : uiText('This chat only')}
              </small>
            </div>
          </header>
          <div className="model-navigation" role="group" aria-label={uiText('Model views')} inert={busy}>
            <button aria-pressed={panel === 'models'} onClick={() => view('models')}>
              {uiText('Models')}
            </button>
            {!manage && (
              <button aria-pressed={panel === 'details'} onClick={() => view('details')}>
                {uiText('Thinking & controls')}
              </button>
            )}
            {!claw && (
              <button
                aria-pressed={panel === 'prices'}
                onClick={() => {
                  view('prices')
                  reprice(true)
                }}
              >
                {uiText('Prices')}
              </button>
            )}
            <button
              aria-pressed={panel === 'menus'}
              onClick={() => {
                filter('')
                view('menus')
              }}
            >
              {uiText('Menus')}
            </button>
          </div>
          {panel === 'menus' ? (
            <ProviderMenus
              catalogOnly={claw}
              providers={raw}
              current={current}
              onDone={() => view('models')}
            />
          ) : panel === 'details' ? (
            <ChatModelPanel
              thread={t}
              bot={bot}
              chatKey={chatKey}
              providerName={raw.find((p) => p.slug === current)?.name}
              controls={controls.value}
              refresh={controls.reload}
              locked={locked}
              waits={waits}
              busy={busy}
              saving={saving}
            />
          ) : (
            <>
              <div className="model-query" inert={busy}>
                <div className="search-field">
                  <Search size={16} />
                  <input
                    ref={search}
                    data-focus
                    type="search"
                    value={query}
                    placeholder={uiText('Search models or providers')}
                    aria-label={uiText('Search models')}
                    onChange={(e) => {
                      type(e.target.value)
                      resetList()
                    }}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return
                      if (event.key === 'ArrowDown') {
                        event.preventDefault()
                        move(1)
                      }
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        list.current?.querySelector<HTMLButtonElement>('button.model-choice:enabled')?.click()
                      }
                    }}
                  />
                  {query && (
                    <Button
                      icon={X}
                      label={uiText('Clear search')}
                      size={14}
                      plain
                      onClick={() => {
                        type('')
                        resetList()
                        search.current?.focus()
                      }}
                    />
                  )}
                </div>
                {providers.length > 1 && (
                  <Select
                    label={uiText('Provider')}
                    value={provider}
                    options={[
                      ['', uiText('All providers')],
                      ...providers.map((p): [string, string] => [p.slug, p.name || p.slug]),
                    ]}
                    change={(slug) => {
                      filter(slug)
                      if (slug && choice && choice.provider !== slug) {
                        review(undefined)
                        accelerate(undefined)
                        pick(undefined)
                        request('')
                        setEffort(undefined)
                        fail('')
                      }
                      resetList()
                    }}
                  />
                )}
              </div>
              <div className="model-filters" inert={busy}>
                <div role="group" aria-label={uiText('Model collection')}>
                  {(['All', 'Favorites', 'Recent'] as const).map((label) => (
                    <button
                      key={label}
                      aria-pressed={collection === label}
                      onClick={() => {
                        browse(label)
                        resetList()
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <small role="status">
                  {result.loading ? uiText('Loading…') : count + (count === 1 ? ' model' : ' models')}
                </small>
              </div>
              <div className="dialog-body model-results" ref={list} inert={busy}>
                <Feedback {...result} loading={result.loading && !result.value} />
                {result.value && !providers.length && (
                  <p className="hint">
                    {hq
                      ? uiText('Add a key, a local server or an installed app to choose a model.')
                      : claw
                      ? uiText('No models are available for this OpenClaw account.')
                      : uiText('Set up a model provider in Hermes to choose a model.')}
                  </p>
                )}
                {hq && result.value && !providers.length && (
                  <button className="link" onClick={() => openAgent('model')}>{uiText('Models & keys')}</button>
                )}
                {providers.length > 0 && !result.loading && !groups.length && (
                  <div className="model-empty">
                    <p>
                      {query || provider
                        ? uiText('No matching models')
                        : collection === 'Favorites'
                          ? uiText('Star a model in All to save it here.')
                          : collection === 'Recent'
                            ? uiText('Models you switch to will appear here.')
                            : uiText('No available models.')}
                    </p>
                    {(query || provider || collection !== 'All') && (
                      <button
                        className="link"
                        onClick={() => {
                          browse('All')
                          filter('')
                          type('')
                          search.current?.focus()
                        }}
                      >
                        {uiText('Show all models')}
                      </button>
                    )}
                  </div>
                )}
                <div
                  className="model-list"
                  inert={!!preview}
                  aria-busy={result.loading}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                      event.preventDefault()
                      move(event.key === 'ArrowDown' ? 1 : -1)
                    }
                  }}
                >
                  {groups.map(({ p, rows, heading, foldable, closed }, i) => (
                    <section
                      key={JSON.stringify([heading, p.slug, foldable ? 'provider' : rows[0]?.id])}
                      aria-label={heading}
                    >
                      {foldable ? (
                        <h3>
                          <button
                            className="model-disclosure"
                            aria-expanded={!closed}
                            aria-label={(closed ? 'Expand ' : 'Collapse ') + heading}
                            onClick={() => pref({ appearance: foldProvider(get().prefs.appearance, p.slug) })}
                          >
                            {closed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                            {heading}
                          </button>
                        </h3>
                      ) : (
                        groups[i - 1]?.heading !== heading && collection === 'All' && <h3>{heading}</h3>
                      )}
                      {foldable && !closed && (
                        <PickerUsage groups={plans.groups} slug={p.slug} now={plans.now} profile={bot.id} />
                      )}
                      {foldable && <ProviderAuthNote slug={p.slug} profile={bot.id} />}
                      {p.warning && p.warning !== groups[i - 1]?.p.warning && (
                        <p className="hint">{p.warning}</p>
                      )}
                      {rows.map((row) => {
                        const { id, name, disabled } = row
                        const active = selected.provider === p.slug && selected.model === id
                        const key = modelKey(p.slug, id)
                        const starred = library.favorites.has(favoriteKey(key))
                        const caps = p.capabilities?.[id]
                        const facts = [
                          heading !== p.name && (p.name || p.slug),
                          name.toLowerCase() !== id.toLowerCase() && id,
                          panel !== 'prices' &&
                            caps?.context_window &&
                            caps.context_window > 0 &&
                            Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(
                              caps.context_window,
                            ) + ' context',
                          caps?.reasoning && 'Thinking',
                          caps?.fast && 'Fast',
                          panel !== 'prices' && p.pricing?.[id]?.free && 'Free',
                        ]
                          .filter(Boolean)
                          .join(' · ')
                        return (
                          <div
                            key={key}
                            className="model-entry"
                            data-selected={active}
                            onContextMenu={
                              panel === 'prices'
                                ? (e) => {
                                    e.preventDefault()
                                    const price = priceLine(p, id, name)
                                    openPrice({
                                      at: { x: e.clientX, y: e.clientY },
                                      items: [
                                        {
                                          label: uiText('Copy Model ID'),
                                          icon: Copy,
                                          action: () => void copy(id),
                                        },
                                        ...(price
                                          ? [
                                              {
                                                label: uiText('Copy Price'),
                                                icon: DollarSign,
                                                action: () => void copy(price),
                                              },
                                            ]
                                          : []),
                                      ],
                                    })
                                  }
                                : undefined
                            }
                          >
                            <button
                              className="row model-choice"
                              aria-label={name.toLowerCase() === id.toLowerCase() ? id : name + ' ' + id}
                              tabIndex={focusRow === row ? 0 : -1}
                              aria-pressed={active}
                              disabled={disabled}
                              title={id}
                              onKeyDown={panel === 'prices' ? keyboardContext : undefined}
                              onClick={() => stageModel(p.slug, id)}
                            >
                              <ProviderMark brand={row.brand} size={19} />
                              <span className="row-body">
                                <span>{name}</span>
                                {facts && <small>{facts}</small>}
                                {panel === 'prices' && <small>{modelPrice(p, id)}</small>}
                                {panel === 'prices' && p.capabilities?.[id]?.context_window && (
                                  <small>
                                    {p.capabilities[id].context_window.toLocaleString()} token window
                                  </small>
                                )}
                              </span>
                              {disabled ? (
                                <small>{uiText('Unavailable')}</small>
                              ) : (
                                current === p.slug && model === id && <small>{uiText('Current')}</small>
                              )}
                              {active && <Check size={17} />}
                            </button>
                            <Button
                              icon={Star}
                              plain
                              label={(starred ? 'Unstar ' : 'Star ') + name + ' · ' + (p.name || p.slug)}
                              title={
                                starred
                                  ? uiText('Remove from favorite models')
                                  : uiText('Add to favorite models')
                              }
                              aria-pressed={starred}
                              size={15}
                              onClick={() => pref({ appearance: toggleModel(get().prefs.appearance, key) })}
                            />
                          </div>
                        )
                      })}
                    </section>
                  ))}
                </div>
                {priceMenu && (
                  <Menu at={priceMenu.at} items={priceMenu.items} close={() => openPrice(undefined)} />
                )}
                {!query &&
                  collection === 'All' &&
                  (library.stars.length > 0 || library.recent.length > 0) && (
                    <div className="model-clear">
                      {clear ? (
                        <>
                          <button className="link" onClick={() => clearList(false)}>
                            {uiText('Keep list')}
                          </button>
                          <button
                            className="link"
                            onClick={() => {
                              pref({
                                appearance: {
                                  ...get().prefs.appearance,
                                  [modelKeys.stars]: [],
                                  [modelKeys.recent]: [],
                                },
                              })
                              clearList(false)
                            }}
                          >
                            {uiText('Clear both')}
                          </button>
                        </>
                      ) : (
                        <button className="link" onClick={() => clearList(true)}>
                          {uiText('Clear starred and recent models…')}
                        </button>
                      )}
                    </div>
                  )}
              </div>
            </>
          )}
        </>
      )}
      <div
        className="model-settings"
        inert={busy}
        hidden={panel === 'menus' || (manage && !advanced && !confirm && !error && !defaults.error)}
      >
        {manage && advanced && (
          <Row
            icon={Brain}
            detail={uiText('Reasoning effort, service tier and context window')}
            action={() => openAgent('settings', '#models', bot.id)}
          >
            {uiText('Model settings')}
          </Row>
        )}
        {quick && !!quickModels.length && (
          <Row
            right={
              <Select
                label={uiText('Bot default and favorite models')}
                disabled={busy || !!locked}
                value={choice ? modelKey(choice.provider, choice.model) : ''}
                options={[
                  ['', uiText('Choose model')],
                  ...quickModels.map(({ key, label }): [string, string] => [key, label]),
                ]}
                change={(key) => {
                  const next = quickModels.find((item) => item.key === key)
                  if (next) stageModel(next.provider, next.id)
                  else {
                    pick(undefined)
                    setEffort(undefined)
                    accelerate(undefined)
                    review(undefined)
                    request('')
                    fail('')
                  }
                }}
              />
            }
          >
            {uiText('This chat')}
          </Row>
        )}
        {showFast && (
          <Row
            detail={uiText('This chat only. May cost more.')}
            right={
              <Toggle
                label={uiText('Fast Mode')}
                on={fast ?? !!controls.value?.fast}
                disabled={!!locked}
                change={(v) => {
                  accelerate(v)
                  review(undefined)
                  request('')
                }}
              />
            }
          >
            {uiText('Fast Mode')}
          </Row>
        )}
        {!manage && (
          <EffortControl
            value={effort ?? t.reasoning ?? ''}
            change={(v) => {
              setEffort(v)
              review(undefined)
              request('')
            }}
            disabled={locked && uiText(locked)}
            capabilities={capabilities}
          />
        )}
        {!manage && hq && <HQAccessRow bot={bot} disabled={!!readonly || busy} />}
        {!manage && claw && !hq && <ClawApprovalsRow profile={bot.id} disabled={!!readonly || busy} />}
        {quick && <QuickUsage chat={t} current={current} fallback={bot.provider} />}
        {quick && result.error && (
          <p role="alert" className="error">
            {errorWords(result.error)}
          </p>
        )}
        {confirm && (
          <p role="alert" className="hint">
            {confirm}
          </p>
        )}
        {(error || defaults.error) && (
          <p role="alert" className="error">
            {error || defaults.error}
          </p>
        )}
      </div>
    </Dialog>
  )
}
