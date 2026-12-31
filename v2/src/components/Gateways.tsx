import { macOrWindows, thisComputer } from '../shared/computer'
import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { windowHidden, onVisibilityChange, offVisibilityChange } from '../windowVisibility'
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  Bot,
  Check,
  Cloud,
  Copy,
  KeyRound,
  Laptop,
  Pencil,
  Plus,
  Server,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react'
import { errorText } from '../shared/identity'
import { isHQ } from '../shared/availability'
import { hqKeepWords, keepWords, removalWords, signOutWords } from '../shared/gatewayRemoval'
import { CloudGateways, type CloudTarget } from './CloudGateways'
import { CloudPanel } from './CloudPanel'
import { GatewayUpdateButton, gatewayUpdate } from './HermesUpdate'
import { useGatewayVersions } from '../hermesUpdates'
import { isHermesCloud } from '../shared/browserSetup'
import { SSHSignIn } from './SSHSignIn'
import { OpenClawSignIn } from './OpenClawSignIn'
import { HQSetup } from './HQSetup'
import { GatewaySignIn } from './GatewaySignIn'
import { LinkedBotsDialog } from './LinkedBots'
import type { RemoteGatewayState } from '../shared/types'
import { set, changeReadOnly, guardSettings, selectBot, toast, useHQ, type State } from '../store'
import {
  Button,
  copy,
  Dialog,
  Feedback,
  keyboardContext,
  Menu,
  Row,
  Section,
  Spinner,
  useResource,
  Toggle,
  type MenuPoint,
} from './ui'
import { GatewayAccessRow } from './GatewayAccess'
import type { GatewayEntry } from '../shared/utilityWindows'
import { openGateways, openNative } from '../native'
import '../gateways.css'

type Gateway = RemoteGatewayState['gateways'][number]
type Entry = GatewayEntry | 'reauth' | 'guide' | 'access' | 'agent'
export const localGateway: Gateway = { id: '', name: 'Local Hermes', base: 'On this Mac' }

function useGatewayDirectory(close?: () => void, initialError = '', paused = false) {
  const list = useResource(
    async () => (window.hq?.utility ? undefined : window.hq.call('gatewayList', undefined)),
    [],
    true,
  )
  const [edit, setEdit] = useState<Gateway | GatewayEntry>()
  const [error, setError] = useState(initialError)
  const [opening, setOpening] = useState<string>()
  const pausedRef = useRef(paused || !!edit)
  pausedRef.current = paused || !!edit
  const state = list.value
  const selected = state?.active ? state.gateways.find((g) => g.id === state.active) : localGateway
  const others = state ? [localGateway, ...state.gateways].filter((g) => g.id !== state.active) : []

  // A sign-in can open a new window, and another window can rename or remove a gateway.
  useEffect(() => {
    if (window.hq?.utility) return
    const refresh = () => {
      if (!pausedRef.current) list.reload()
    }
    const stop = useHQ.subscribe((next, previous) => {
      if (!close && previous.gatewayOpen && !next.gatewayOpen) refresh()
    })
    window.addEventListener('focus', refresh)
    return () => {
      stop()
      window.removeEventListener('focus', refresh)
    }
  }, [])

  async function open(gateway: Gateway) {
    if (opening !== undefined) return
    setOpening(gateway.id)
    setError('')
    try {
      await window.hq.call('gatewayUse', { id: gateway.id })
      close?.()
    } catch (e) {
      if (errorText(e).includes('Gateway change cancelled')) return
      if (!gateway.id && !close) return toast(e)
      if (gateway.id) setEdit(gateway)
      setError(errorText(e))
    } finally {
      setOpening(undefined)
    }
  }

  return { list, selected, others, open, opening, edit, setEdit, error, setError }
}

function signInFor(gateway?: Gateway, entry?: Entry) {
  if (entry === 'hq' || gateway?.harness === 'hq') return HQSetup
  if (entry === 'ssh' || gateway?.transport === 'ssh') return SSHSignIn
  if (entry === 'openclaw' || gateway?.engine === 'openclaw') return OpenClawSignIn
  return GatewaySignIn
}

export function gatewayAddress(gateway: Gateway, platform?: string) {
  if (gateway.harness === 'hq') return platform === 'darwin' ? 'On this Mac' : 'On this computer'
  const prefix = gateway.engine === 'openclaw' ? 'OpenClaw · ' : gateway.transport === 'ssh' ? 'SSH · ' : ''
  const base =
    !gateway.id && gateway.base === 'On this Mac' && platform !== 'darwin' ? 'On this computer' : gateway.base
  return prefix + base
}

function GatewayRows({
  directory,
  controls,
  returnTo,
}: {
  directory: ReturnType<typeof useGatewayDirectory>
  controls?: (gateway: Gateway) => ReactNode
  returnTo?: string
}) {
  const { list, selected, others, open, opening } = directory
  const account = useHQ((s) => s.host?.account)
  const platform = useHQ((s) => s.host?.platform)
  const status = useHQ((s) => s.status)
  const writable = useHQ((s) => !s.host?.readOnly)
  // This window's gateway answers once it is online. The others are read with their saved sign-in.
  const { versions, runs, checking, check } = useGatewayVersions([
    ...(selected && !selected.engine && status === 'online' ? [selected.id] : []),
    ...others.filter((gateway) => !gateway.engine).map((gateway) => gateway.id),
  ])
  const cloudUpdate = (gateway: Gateway) =>
    isHermesCloud(gateway.base) ? () => openGateways('cloud') : undefined
  const current = selected && !selected.engine ? gatewayUpdate(selected.id, versions, runs) : undefined
  const [menu, showMenu] = useState<{ at: MenuPoint; base: string }>()
  // This Mac has no address to copy.
  const context = (gateway: Gateway) =>
    gateway.id && gateway.harness !== 'hq'
      ? (e: React.MouseEvent<HTMLElement>) => {
          e.preventDefault()
          showMenu({ at: { x: e.clientX, y: e.clientY, trigger: e.currentTarget }, base: gateway.base })
        }
      : undefined
  if (!list.value) return <Feedback {...list} />
  const identity =
    account && selected?.harness !== 'hq' && [
      account.provider === 'nous' ? 'Nous' : account.provider,
      account.provider === 'OpenClaw' && account.user === 'This Mac' ? thisComputer(platform) : account.user,
    ].join(' · ')
  return (
    <>
      {menu && (
        <Menu
          at={menu.at}
          close={() => showMenu(undefined)}
          items={[{ label: uiText('Copy address'), icon: Copy, action: () => void copy(menu.base) }]}
        />
      )}
      {selected && (
        <Row
          onContextMenu={context(selected)}
          className="gateway-current"
          icon={selected.harness === 'hq' ? Bot : selected.id ? Server : Laptop}
          detail={
            <>
              {identity && <span title={identity}>{identity}</span>}
              <span title={gatewayAddress(selected, platform)}>{gatewayAddress(selected, platform)}</span>
              {current?.line && (
                <span className="gateway-version" data-available={current.available || undefined}>
                  {current.line}
                </span>
              )}
            </>
          }
          right={
            <>
              <span className="gateway-status" role="status">
                {status === 'online' ? (
                  <>
                    <Check size={15} /> {uiText('Connected')}
                  </>
                ) : status === 'connecting' ? (
                  <>
                    <Spinner size={14} /> {uiText('Connecting')}
                  </>
                ) : (
                  uiText('Offline')
                )}
              </span>
              {writable && (
                <GatewayUpdateButton
                  gateway={selected.id}
                  name={selected.name}
                  update={current}
                  cloud={cloudUpdate(selected)}
                />
              )}
              {selected.id && controls?.(selected)}
            </>
          }
        >
          <span title={selected.name}>{selected.name}</span>
          <span className="gateway-here">{uiText('This window')}</span>
        </Row>
      )}
      {others.map((gateway) => {
        const Icon = gateway.harness === 'hq' ? Bot : gateway.id ? Server : Laptop
        const address = gatewayAddress(gateway, platform)
        const update = gateway.engine ? undefined : gatewayUpdate(gateway.id, versions, runs)
        return (
          <div key={gateway.id} className="gateway-choice">
            <button
              type="button"
              className="row"
              data-focus={returnTo === gateway.id || undefined}
              aria-disabled={opening !== undefined}
              aria-busy={opening === gateway.id}
              onClick={() => void open(gateway)}
              onContextMenu={context(gateway)}
              onKeyDown={context(gateway) ? keyboardContext : undefined}
            >
              <Icon size={17} />
              <span className="row-body">
                <span title={gateway.name}>{gateway.name}</span>
                <small title={address}>{address}</small>
                {update?.line && (
                  <small className="gateway-version" data-available={update.available || undefined}>
                    {update.line}
                  </small>
                )}
              </span>
              <span className="gateway-switch">
                {opening === gateway.id ? uiText('Switching…') : uiText('Switch')}
              </span>
            </button>
            <GatewayUpdateButton
              gateway={gateway.id}
              name={gateway.name}
              update={update}
              cloud={cloudUpdate(gateway)}
            />
            {gateway.id && controls?.(gateway)}
          </div>
        )
      })}
      {!window.hq.utility && others.some((gateway) => gateway.id && !gateway.engine) && (
        <Row
          right={
            <button className="link" disabled={checking} onClick={check}>
              {uiText('Check versions')}
            </button>
          }
          detail={uiText('Machines that are asleep or signed out are not checked.')}
        >
          {uiText('Hermes versions')}
        </Row>
      )}
    </>
  )
}

// General and Settings search share the same saved list and sign-in recovery.
const SavedGateways = createContext<ReturnType<typeof useGatewayDirectory> | null>(null)
export function useSavedGateways() {
  const directory = useContext(SavedGateways)
  if (!directory) throw new Error('Missing Settings gateway directory')
  return directory
}

export function SettingsGateways({ children }: { children: ReactNode }) {
  const directory = useGatewayDirectory()
  const { list, edit, setEdit, error, setError } = directory
  const gateway = typeof edit === 'object' ? edit : undefined
  const Login = signInFor(gateway)
  function finish() {
    setEdit(undefined)
    setError('')
    list.reload()
  }
  return (
    <SavedGateways.Provider value={directory}>
      {children}
      {gateway && <Login gateway={gateway} initialError={error} cancel={finish} close={finish} />}
    </SavedGateways.Provider>
  )
}

// Detached Settings delegates sign-in and gateway selection to its owning chat window.
export function GatewayDirectory() {
  const directory = useSavedGateways()
  const { opening } = directory
  const utility = window.hq?.utility
  const desktop = useHQ((s) => macOrWindows(s.host?.platform))
  const [cloud, showCloud] = useState(false)
  const busy = opening !== undefined
  return (
    <Section
      className="gateway-directory"
      title={uiText('Gateways')}
      action={
        <button type="button" className="primary" disabled={busy} onClick={() => openGateways('add')}>
          <Plus size={16} /> {uiText('Add gateway')}
        </button>
      }
    >
      {!utility && <GatewayRows directory={directory} />}
      <Row
        icon={SlidersHorizontal}
        label={uiText('Manage gateways')}
        className="gateway-manage"
        detail={utility ? 'Add or switch gateways in the main HQ window.' : undefined}
        action={() => {
          if (!busy) openNative('gateway')
        }}
      >
        {uiText('Manage gateways')}
      </Row>
      {desktop &&
        (cloud && !utility ? (
          <CloudGateways inline cancel={() => showCloud(false)} close={() => showCloud(false)} />
        ) : (
          <Row
            icon={Cloud}
            action={() => (utility ? openGateways('cloud') : showCloud(true))}
            detail={uiText('Manage hosted agents and desktops.')}
          >
            Hermes Cloud
          </Row>
        ))}
    </Section>
  )
}

export function Gateways({
  close,
  entry: request,
}: {
  close: () => void
  entry?: Exclude<State['gatewayOpen'], boolean>
}) {
  const entry = typeof request === 'string' ? request : undefined
  const failed = typeof request === 'object' ? request : undefined
  const [linking, link] = useState(false)
  const [switched, setSwitched] = useState<{ address: string; setup?: string }>()
  const [hosted, manageAgent] = useState<CloudTarget>()
  const directory = useGatewayDirectory(
    close,
    failed?.error,
    Boolean(entry || linking || hosted || switched !== undefined),
  )
  const { list, selected, opening, edit, setEdit, error, setError } = directory
  const background = useResource(() => window.hq.call('gatewayBackground', {}), [], true)
  const version = useHQ((s) => s.host?.version)
  const host = useHQ((s) => s.host)
  const status = useHQ((s) => s.status)
  const connectionError = useHQ((s) => s.error)
  const mac = host?.platform === 'darwin'
  const hq = isHQ(host)
  const tabs = useHQ((s) => s.gatewayTabs)
  const [all, setAll] = useState(false)
  const [returnTo, restore] = useState<string>()
  const [name, setName] = useState('')
  const [rename, setRename] = useState<Gateway>()
  const [remove, setRemove] = useState<Gateway>()
  const [signingOut, askSignOut] = useState(false)
  const [pending, setPending] = useState<'remove' | 'rename' | 'signOut'>()
  const body = useRef<HTMLDivElement>(null)
  const alert = useRef<HTMLParagraphElement>(null)
  const form = useId()
  const state = list.value
  const working = !!pending || opening !== undefined

  useEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: 'nearest' })
  }, [error])

  // Returning from a detail replaces its trigger. Restore the same action, even after a rename.
  useLayoutEffect(() => {
    if (!returnTo) return
    const dialog = body.current?.closest('dialog')
    dialog?.querySelector<HTMLButtonElement>('[data-focus], .gateway-return, [data-returned] button')?.focus()
    restore(undefined)
  }, [returnTo])

  function dismiss() {
    if (working) return
    setError('')
    if (all) {
      restore('browse')
      setAll(false)
    } else if (rename) {
      restore('rename-' + rename.id)
      setRename(undefined)
    } else if (remove) {
      restore('remove-' + remove.id)
      setRemove(undefined)
    } else if (signingOut) {
      restore('sign-out')
      askSignOut(false)
    } else close()
  }

  function controls(gateway: Gateway) {
    return (
      <>
        {gateway.harness !== 'hq' && <Button
          plain
          size={16}
          icon={Copy}
          label={uiText('Copy address of %@').replace('%@', () => gateway.name)}
          onClick={() => void copy(gateway.base)}
        />}
        <Button
          plain
          size={16}
          icon={Pencil}
          label={'Rename ' + gateway.name}
          data-focus={returnTo === 'rename-' + gateway.id || undefined}
          disabled={working}
          onClick={() => {
            setError('')
            setName(gateway.name)
            setRename(gateway)
          }}
        />
        {gateway.id !== selected?.id && (
          <Button
            plain
            size={16}
            label={'Remove ' + gateway.name}
            data-focus={returnTo === 'remove-' + gateway.id || undefined}
            icon={Trash2}
            disabled={working}
            onClick={() => void askRemove(gateway)}
          />
        )}
      </>
    )
  }

  async function saveName() {
    if (!rename || working || !name.trim()) return
    setPending('rename')
    try {
      list.reloadWith(await window.hq.call('gatewayRename', { id: rename.id, name }))
      restore('rename-' + rename.id)
      setRename(undefined)
      setError('')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setPending(undefined)
    }
  }

  // Count first: messages and recordings that never left this Mac go with the gateway.
  const leaving = remove?.id ?? (signingOut ? selected?.id : undefined)
  const waiting = useResource(
    async () => (leaving && window.hq.call('gatewayPending', { id: leaving })) || undefined,
    [leaving],
  )

  // Say so before the question, not after the answer. A window may have closed since the list was read.
  async function askRemove(gateway: Gateway) {
    setError('')
    const saved = (await window.hq.call('gatewayList', undefined).catch(() => undefined))?.gateways
    if (saved?.find((row) => row.id === gateway.id)?.open)
      setError('Close that gateway’s window before removing it.')
    else setRemove(gateway)
  }

  async function forget() {
    if (working || !remove) return
    setPending('remove')
    setError('')
    try {
      list.reloadWith(await window.hq.call('gatewayRemove', { id: remove.id }))
      restore('add')
      setRemove(undefined)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setPending(undefined)
    }
  }

  // The next saved gateway opens as this window closes, or Local Hermes when this was the only one.
  const next = state?.gateways.find((g) => g.id !== selected?.id)
  const signOutText =
    selected &&
    [
      next &&
        uiText('%1$@ leaves this list and HQ switches to %2$@.')
          .replace('%1$@', () => selected.name)
          .replace('%2$@', () => next.name),
      (waiting.value || waiting.error) && signOutWords(waiting.value, mac),
      uiText('Your bots and chats stay on %@. You can sign in again any time.').replace(
        '%@',
        () => selected.name,
      ),
    ]
      .filter(Boolean)
      .join(' ')
  async function signOut() {
    if (working) return
    setPending('signOut')
    setError('')
    try {
      await window.hq.call('gatewaySignOut', undefined)
    } catch (e) {
      setError(errorText(e))
      setPending(undefined)
    }
  }

  if ((entry === 'bots' || linking) && state && selected)
    return (
      <LinkedBotsDialog
        active={state.active}
        name={selected.name}
        close={
          entry === 'bots'
            ? close
            : () => {
                link(false)
                list.reload()
                restore('bots')
              }
        }
      />
    )

  if (switched !== undefined)
    return (
      <OpenClawSignIn
        initialAddress={switched.address}
        initialSetup={switched.setup}
        initialError=""
        cancel={() => setSwitched(undefined)}
        close={close}
      />
    )

  const agentPage =
    hosted ??
    (entry === 'agent' && selected && isHermesCloud(selected.base)
      ? { address: selected.base }
      : entry === 'cloud-agent' && host?.cloudAgent
        ? { address: host.cloudAgent, list: true }
        : undefined)
  if (agentPage)
    return (
      <CloudGateways
        at={agentPage}
        close={close}
        cancel={
          hosted
            ? () => {
                manageAgent(undefined)
                list.reload()
                restore('agent')
              }
            : close
        }
      />
    )

  // A different window may have removed the menu selection before the switch finished.
  const direct =
    entry === 'guide' ||
    entry === 'add' ||
    entry === 'access' ||
    entry === 'openclaw' ||
    entry === 'ssh' ||
    entry === 'hq' ||
    entry === 'cloud' ||
    entry === 'cloud-agent'
  const directEdit = typeof edit === 'string'
  const retry = failed && state?.gateways.find((g) => g.id === failed.id)
  if (
    entry !== 'bots' &&
    entry !== 'agent' &&
    (direct || directEdit || (state && (entry || retry || edit)))
  ) {
    if (entry === 'cloud' || entry === 'cloud-agent' || edit === 'cloud')
      return (
        <CloudGateways
          close={close}
          cancel={
            entry
              ? close
              : () => {
                  setEdit(undefined)
                  setError('')
                  list.reload()
                  restore('cloud')
                }
          }
        />
      )
    const gateway =
      entry === 'reauth'
        ? selected?.id
          ? selected
          : undefined
        : (retry ?? (typeof edit === 'string' ? undefined : edit))
    const method = entry ?? (typeof edit === 'string' ? edit : undefined)
    const Login = signInFor(gateway, method)
    const finishEdit =
      entry || retry
        ? close
        : () => {
            restore(gateway?.id ?? method)
            setError('')
            setEdit(undefined)
            list.reload()
          }
    if (Login === GatewaySignIn)
      return (
        <GatewaySignIn
          gateway={gateway}
          start={entry === 'guide' || entry === 'access' ? entry : undefined}
          prefill={entry === 'add' ? host?.gatewayPrefill : undefined}
          initialError={error}
          onOpenClaw={!gateway ? (address, setup) => setSwitched({ address, setup }) : undefined}
          cancel={finishEdit}
          close={close}
        />
      )
    return <Login gateway={gateway} initialError={error} cancel={finishEdit} close={close} />
  }

  return (
    <Dialog
      label={
        all
          ? uiText('All Gateways')
          : rename
            ? uiText('Rename gateway')
            : remove
              ? uiText('Remove gateway?')
              : signingOut && selected
                ? uiText('Sign out of %@?').replace('%@', () => selected.name)
                : uiText('Gateways')
      }
      header
      className="gateways-dialog"
      onClose={dismiss}
      footer={
        all ? (
          <button className="secondary" onClick={dismiss}>
            Back to Gateways
          </button>
        ) : rename ? (
          <>
            <button className="secondary" onClick={dismiss} disabled={working}>
              {uiText('Cancel')}
            </button>
            <button className="primary" form={form} type="submit" disabled={working || !name.trim()}>
              {uiText('Save name')}
            </button>
          </>
        ) : remove ? (
          <>
            <button key="keep" className="secondary" disabled={working} onClick={dismiss} autoFocus>
              {uiText('Cancel')}
            </button>
            <button
              className="secondary danger"
              disabled={working || !(waiting.value || waiting.error)}
              onClick={() => void forget()}
            >
              {working ? uiText('Removing…') : uiText('Remove gateway')}
            </button>
          </>
        ) : signingOut ? (
          <>
            <button key="stay" className="secondary" disabled={working} onClick={dismiss} autoFocus>
              {uiText('Cancel')}
            </button>
            <button
              className="secondary danger"
              disabled={working || !(waiting.value || waiting.error)}
              onClick={() => void signOut()}
            >
              {working ? uiText('Signing out…') : uiText('Sign Out')}
            </button>
          </>
        ) : state || list.error ? (
          <>
            <button
              className="secondary"
              disabled={working}
              data-focus={returnTo === 'openclaw' || undefined}
              onClick={() => setEdit('openclaw')}
            >
              {uiText('Connect to OpenClaw')}
            </button>
            <button
              className="primary"
              data-focus={returnTo === 'add' || undefined}
              disabled={working}
              onClick={() => setEdit('add')}
            >
              <Plus size={16} /> {uiText('Add gateway')}
            </button>
          </>
        ) : null
      }
    >
      <div className="dialog-body" ref={body}>
        {!state && <Feedback {...list} />}
        {all && state ? (
          <AllGateways active={state.active} close={close} />
        ) : rename ? (
          <form
            id={form}
            onSubmit={(e) => {
              e.preventDefault()
              void saveName()
            }}
          >
            <label className="field-label" htmlFor={form + '-rename'}>
              {mac ? uiText('Gateway name on this Mac') : 'Gateway name on this computer'}
            </label>
            <input
              id={form + '-rename'}
              className="field"
              maxLength={64}
              autoFocus
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <p className="hint">{gatewayAddress(rename, host?.platform)}</p>
          </form>
        ) : remove ? (
          <>
            <p>{remove.harness === 'hq' ? uiText(hqKeepWords) : keepWords(remove.name, mac)}</p>
            {remove.harness !== 'hq' && (waiting.value || waiting.error) && <p>{removalWords(waiting.value)}</p>}
          </>
        ) : signingOut && selected ? (
          <p>{signOutText}</p>
        ) : (
          state && (
            <>
              <Section
                className="gateway-directory"
                title={uiText('Saved gateways')}
                action={version && <small>HQ {version}</small>}
              >
                <GatewayRows directory={directory} controls={controls} returnTo={returnTo} />
              </Section>
              <p className="hint" role="status">
                {opening !== undefined ? 'Opening gateway…' : uiText('Each gateway opens in its own HQ window.')}
              </p>
              {(macOrWindows(host?.platform) || host?.platform === 'linux') && (
                <Section title={uiText('More ways to connect')}>
                  {!hq && host?.ownBots && !host.readOnly && (
                    <Row
                      icon={Bot}
                      className={returnTo === 'hq' ? 'gateway-description gateway-return' : 'gateway-description'}
                      action={() => setEdit('hq')}
                      detail={uiText('Use Claude Code, Codex, a local model or an API key.')}
                    >
                      {uiText('Run Bots on this Mac')}
                    </Row>
                  )}
                  {macOrWindows(host?.platform) && (
                    <Row
                      icon={Cloud}
                      className={
                        returnTo === 'cloud' ? 'gateway-description gateway-return' : 'gateway-description'
                      }
                      action={() => setEdit('cloud')}
                      detail={uiText('Sign in with Nous to manage hosted agents and desktops.')}
                    >
                      Hermes Cloud
                    </Row>
                  )}
                  <Row
                    icon={KeyRound}
                    className={
                      returnTo === 'ssh' ? 'gateway-description gateway-return' : 'gateway-description'
                    }
                    action={() => setEdit('ssh')}
                    detail={uiText('Connect to a private Hermes dashboard.')}
                  >
                    {uiText('Connect with SSH')}
                  </Row>
                </Section>
              )}
              {macOrWindows(host?.platform) && selected && isHermesCloud(selected.base) && (
                <div className="cloud-panel" data-returned={returnTo === 'agent' || undefined}>
                  <CloudPanel address={selected.base} manage={manageAgent} />
                </div>
              )}
              {selected && (
                <Section
                  title={uiText('This window')}
                  action={
                    selected.id && !hq && (
                      <button
                        className="link"
                        data-focus={returnTo === selected.id || undefined}
                        disabled={working}
                        onClick={() => setEdit(selected)}
                      >
                        {uiText('Sign in again')}
                      </button>
                    )
                  }
                >
                  {/* A Hermes that Nous hosts is never behind someone's own Cloudflare Access. */}
                  {selected.id && !hq &&
                    !selected.transport &&
                    !selected.base.startsWith('ws://') &&
                    !isHermesCloud(selected.base) && (
                      <GatewayAccessRow
                        claw={!!selected.engine}
                        on={!!selected.access}
                        host={new URL(selected.base).host}
                        changed={list.reload}
                      />
                    )}
                  {status === 'offline' && connectionError && (
                    <Row
                      className="gateway-description"
                      detail={<span role="status">{connectionError}</span>}
                    >
                      {uiText('Offline')}
                    </Row>
                  )}
                  <Row
                    className="gateway-description"
                    detail={
                      host?.deviceReadOnly
                        ? 'OpenClaw gave this device read-only access. Check device permissions in OpenClaw.'
                        : host?.forcedReadOnly
                          ? 'Locked at launch.'
                          : hq
                          ? uiText('Browse without sending messages, decisions or changes. Saved drafts stay here.')
                          : 'Browse without sending messages, decisions or changes to this gateway. Saved drafts stay here.'
                    }
                    right={
                      <Toggle
                        label={uiText('Read-only gateway')}
                        on={!!host?.readOnly}
                        disabled={!host || host.forcedReadOnly || host.deviceReadOnly}
                        change={(v) => void changeReadOnly(v).catch((e) => setError(errorText(e)))}
                      />
                    }
                  >
                    {uiText(hq ? 'Read-only' : 'Read-only gateway')}
                  </Row>
                  {!hq && <Row
                    className="gateway-description"
                    detail={
                      mac
                        ? uiText(
                            'After closing this window, keep checking this gateway. New replies and requests still send alerts, and unread Bots count in the Dock. Stops when you quit HQ Bot.',
                          )
                        : uiText(
                            'After closing this window, keep checking this gateway. New replies and requests still send alerts, and unread Bots count in the app icon. Stops when you quit HQ Bot.',
                          )
                    }
                    right={
                      <Toggle
                        label={uiText('Check in the background')}
                        on={!!background.value}
                        disabled={background.loading}
                        change={(enabled) =>
                          void window.hq
                            .call('gatewayBackground', { enabled })
                            .then(background.reloadWith)
                            .catch((e) => setError(errorText(e)))
                        }
                      />
                    }
                  >
                    {uiText('Check in the background')}
                  </Row>}
                  {background.error && <Feedback {...background} />}
                  {selected.id && !hq && (
                    <Row
                      className="gateway-description"
                      detail={uiText(
                        mac
                          ? 'Removes the saved sign-in from this Mac and closes this window.'
                          : 'Removes the saved sign-in from this computer and closes this window.',
                      )}
                      right={
                        <button
                          className="secondary danger"
                          data-focus={returnTo === 'sign-out' || undefined}
                          disabled={working}
                          onClick={() => {
                            setError('')
                            askSignOut(true)
                          }}
                        >
                          {uiText('Sign Out')}
                        </button>
                      }
                    >
                      {uiText('Sign Out')}
                    </Row>
                  )}
                </Section>
              )}
              <Section title={uiText('All Gateways')}>
                {selected && (
                  <Row
                    className={returnTo === 'bots' ? 'gateway-return' : ''}
                    action={() => link(true)}
                    detail={uiText('Link a Bot’s main chat or a whole OpenClaw gateway.')}
                  >
                    {uiText('Add Bots from gateways')}
                  </Row>
                )}
                {macOrWindows(host?.platform) && tabs?.available && (
                  <Row
                    className="gateway-description"
                    detail={uiText(
                      'Show Bots and tabs from saved Hermes and OpenClaw gateways. Chats open in their own window.',
                    )}
                    right={
                      <Toggle
                        label={uiText('All Gateways Together')}
                        on={tabs.enabled}
                        disabled={working}
                        change={(enabled) =>
                          void window.hq.call('gatewayTabs', { enabled }).catch((e) => setError(errorText(e)))
                        }
                      />
                    }
                  >
                    {uiText('All Gateways Together')}
                  </Row>
                )}
                <Row
                  className={returnTo === 'browse' ? 'gateway-return' : ''}
                  action={() => setAll(true)}
                  detail={uiText('See unread activity and working Bots across saved gateways.')}
                >
                  Browse all Bots
                </Row>
              </Section>
            </>
          )
        )}
        {error && (
          <p ref={alert} className="error" role="alert">
            {errorWords(error)}
          </p>
        )}
      </div>
    </Dialog>
  )
}

function AllGateways({ close }: { active: string; close: () => void }) {
  const [query, search] = useState('')
  const [error, fail] = useState('')
  const [opening, busy] = useState(false)
  const [sections, setSections] = useState<import('../shared/gateways').BrowseSection[]>()
  const view = useRef('')
  const refresh = () => {
    const token = view.current
    if (!token) return
    void window.hq.call('gatewayBrowse', { action: 'refresh', view: token }).catch((e) => fail(errorText(e)))
  }
  useEffect(() => {
    const stop = () => {
      const token = view.current
      view.current = ''
      if (token) void window.hq.call('gatewayBrowse', { action: 'stop', view: token }).catch(() => {})
    }
    const visit = () => {
      if (windowHidden()) {
        stop()
        setSections(undefined)
        return
      }
      if (view.current) return
      const token = crypto.randomUUID()
      view.current = token
      void window.hq.call('gatewayBrowse', { action: 'start', view: token }).catch((e) => {
        if (view.current === token) fail(errorText(e))
      })
    }
    const off = window.hq.listen((event) => {
      if (event.kind === 'gatewayDirectoryChanged' && event.view === view.current) setSections(event.sections)
    })
    const focused = () => {
      if (!windowHidden()) view.current ? refresh() : visit()
    }
    onVisibilityChange(visit)
    window.addEventListener('focus', focused)
    visit()
    return () => {
      stop()
      off()
      offVisibilityChange(visit)
      window.removeEventListener('focus', focused)
    }
  }, [])
  const q = query.trim().toLocaleLowerCase()
  const result = {
    value: sections,
    loading: !sections || sections.some((s) => s.state === 'connecting'),
    reload: refresh,
  }
  async function jump(row: string) {
    if (opening) return
    if (result.value?.find((g) => g.row === row)?.sleeping) {
      set({ gatewayOpen: 'cloud' })
      return
    }
    fail('')
    busy(true)
    try {
      const result = await window.hq.call('gatewayBrowse', { action: 'open', view: view.current, row })
      if (result.local) {
        const { profile, sid } = result.local
        close()
        guardSettings(() => void selectBot(profile, sid).catch(toast))
        return
      }
      close()
    } catch (e) {
      if (!errorText(e).includes('Gateway change cancelled')) fail(errorText(e))
    } finally {
      busy(false)
    }
  }
  return (
    <>
      <input
        className="field"
        type="search"
        autoFocus
        value={query}
        onChange={(e) => search(e.target.value)}
        placeholder={uiText('Search Bots and gateways')}
        aria-label={uiText('Search Bots and gateways')}
      />
      <div className="gateway-options">
        <span role="status">{result.loading ? 'Checking gateways…' : 'Showing saved gateways'}</span>
        <button className="link" onClick={result.reload} disabled={result.loading}>
          {uiText('Refresh')}
        </button>
      </div>
      {!result.value && <Feedback {...result} />}
      {result.value?.map((group) => {
        const matching = group.bots.filter((bot) =>
          (group.name + ' ' + bot.name + ' ' + bot.profile).toLocaleLowerCase().includes(q),
        )
        if (q && !matching.length && !group.name.toLocaleLowerCase().includes(q)) return null
        return (
          <Section
            key={group.id}
            title={group.name}
            action={
              <small>
                {group.sleeping
                  ? 'Sleeping'
                  : group.state === 'online'
                    ? group.background
                      ? 'Checking in background'
                      : uiText('Connected')
                    : group.state === 'connecting'
                      ? uiText('Connecting…')
                      : uiText('Offline')}
              </small>
            }
          >
            {matching.map((bot) => (
              <Row
                key={bot.profile}
                action={() => void jump(bot.row)}
                detail={
                  [
                    bot.attention ? 'Needs you' : '',
                    bot.working ? 'Working' : '',
                    bot.unread ? bot.unread + ' unread' : '',
                  ]
                    .filter(Boolean)
                    .join(' · ') || bot.profile
                }
              >
                {bot.name}
              </Row>
            ))}
            {!matching.length && (
              <Row action={() => void jump(group.row)}>
                {group.sleeping ? 'Manage in Hermes Cloud' : 'Open gateway'}
              </Row>
            )}
          </Section>
        )
      })}
      {q &&
        result.value &&
        !result.value.some((g) =>
          [g.name, ...g.bots.map((b) => g.name + ' ' + b.name + ' ' + b.profile)].some((s) =>
            s.toLocaleLowerCase().includes(q),
          ),
        ) && <p className="hint">{uiText('No matching Bots or gateways.')}</p>}
      {error && (
        <p className="error" role="alert">
          {errorWords(error)}
        </p>
      )}
    </>
  )
}
