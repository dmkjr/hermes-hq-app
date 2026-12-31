import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  AppWindow,
  ArrowUpRight,
  CircleCheck,
  Circle,
  FolderOpen,
  HardDrive,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Smile,
  type LucideIcon,
} from 'lucide-react'
import { effortLabel } from '../shared/effort'
import { errorWords } from '../shared/errorWords'
import {
  hqAccess,
  type HQAccess,
  type HQBot,
  type HQBotDraft,
  type HQHostRequest,
  type HQModel,
  type HQModelChoice,
  type HQProvider,
  type HQProviderID,
} from '../shared/hqHost'
import { checkDelay, nothingReady, scheduleWords, sortProviders, wayProviders, type Way } from '../shared/hqSetup'
import { errorText } from '../shared/identity'
import { uiText } from '../shared/localization'
import type { Bot, Thread } from '../shared/types'
import { editBot, get, loadRoster, modal, openAgent, removeBot, selectBot, toast, useHQ } from '../store'
import { Field } from './GatewaySignIn'
import { ChatStarters } from './ModelReadiness'
import { Dialog, Feedback, Row, Section, Select, Spinner, Toggle, useResource } from './ui'
import '../gateways.css'

const ask = (request: HQHostRequest) => window.hq.call('hqHost', request)
const fill = (key: string, value: string) => uiText(key).replace(/%@/g, () => value)

const icons: Record<HQProvider['kind'], LucideIcon> = {
  app: AppWindow,
  local: HardDrive,
  key: KeyRound,
  custom: Server,
}
/** Official pages only. HQ never installs or signs in to these itself. */
const pages: Partial<Record<HQProviderID, string>> = {
  'claude-code': 'https://code.claude.com/docs/en/setup',
  codex: 'https://developers.openai.com/codex/cli',
  ollama: 'https://ollama.com/download',
  lmstudio: 'https://lmstudio.ai/download',
  anthropic: 'https://platform.claude.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  openrouter: 'https://openrouter.ai/settings/keys',
}

/** Where someone finds a first model to install. */
const modelPages: Partial<Record<HQProviderID, string>> = {
  ollama: 'https://ollama.com/library',
  lmstudio: 'https://lmstudio.ai/models',
}

/** A sentence from the main process names the product itself, so its translation is stored with a placeholder. */
export function providerSentence(provider: Pick<HQProvider, 'name' | 'detail'>) {
  const { name } = provider
  // It was already worded for this system. The catalog keeps the Mac wording and rewords it itself.
  const detail = (provider.detail ?? '').replace(/\bthis computer\b/g, 'this Mac')
  // Another value can be in it too, such as the name of a plan, which the shared patterns know.
  const said = errorWords(detail)
  return name && said === detail ? fill(detail.split(name).join('%@'), name) : said
}
/** The line under a name: what is ready, or the next step. */
export function providerLine(provider: HQProvider) {
  if (provider.detail) return providerSentence(provider)
  const { kind, state, hint, address } = provider
  if (state === 'ready') {
    if (kind === 'app') return uiText('Installed on this Mac')
    if (hint) return fill('Key ending in %@', hint)
    // An address of this computer means nothing to someone new.
    if (kind === 'local' && /^https?:\/\/(?:127\.0\.0\.1|localhost)[:/]/.test(address ?? '')) return uiText('Running on this Mac')
    return address ?? uiText('Ready')
  }
  if (state === 'missing') return uiText('Not installed')
  if (state === 'signedOut') return uiText('Not signed in')
  if (state === 'unsupported') return uiText('Needs an update')
  if (state === 'offline') return uiText('Not answering')
  if (state === 'noModel') return uiText('No model installed')
  return uiText(kind === 'key' ? 'Add an API key' : 'Not running')
}

/** The model a new Bot starts with: the provider's own default, then the first that can use tools. */
export function sensibleModel(models: readonly HQModel[]) {
  return (
    models.find((model) => model.isDefault && model.tools !== false) ??
    models.find((model) => model.tools !== false) ??
    models[0]
  )
}

const accessNames: Record<HQAccess, string> = {
  ask: 'Ask first',
  folder: 'Work in its folder',
  full: 'Full access',
}
const accessDetails: Record<HQAccess, string> = {
  ask: 'Reads its own folder. Asks before it changes a file, runs a command or uses anything else.',
  folder: 'Changes files in its own folder and opens web pages without asking. Asks before it goes outside it.',
  full: 'Never asks. It can read, change and delete anything you can on this Mac.',
}

/** `watch` looks again when the person comes back from installing something, at most every 5 seconds. */
function useProviders(watch = false) {
  const asked = useRef(false)
  const looked = useRef(0)
  const result = useResource(
    async () => {
      const { status } = await ask({ action: 'status', ...(asked.current && { refresh: true }) })
      if (!status) throw Error('HQ couldn’t check what can run your Bots. Try again.')
      return status
    },
    [],
    true,
  )
  const { reload } = result
  /** Looks again instead of answering from memory. */
  const check = useCallback(() => {
    asked.current = true
    looked.current = Date.now()
    reload()
  }, [reload])
  useEffect(() => {
    if (!watch) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const back = () => {
      clearTimeout(timer)
      timer = setTimeout(check, checkDelay(looked.current, Date.now()))
    }
    addEventListener('focus', back)
    return () => {
      clearTimeout(timer)
      removeEventListener('focus', back)
    }
  }, [watch, check])
  return { ...result, check }
}

function PageLink({ url, children }: { url: string; children: ReactNode }) {
  const [failed, fail] = useState(false)
  return (
    <>
      <button
        type="button"
        className="link setup-link"
        onClick={() => {
          fail(false)
          void window.hq.call('external', { url }).catch(() => fail(true))
        }}
      >
        {children} <ArrowUpRight size={15} aria-hidden="true" />
      </button>
      {failed && (
        <p className="hint" role="alert">
          {uiText('HQ couldn’t open your browser. Copy this link instead.')} <span dir="ltr">{url}</span>
        </p>
      )}
    </>
  )
}

// ------------------------------------------------------------ What runs the Bots

function ProviderRows({
  providers,
  choose,
  add,
  disabled,
}: {
  providers: HQProvider[]
  choose: (provider: HQProvider) => void
  /** Offers someone's own server too. */
  add?: () => void
  disabled?: boolean
}) {
  const sorted = sortProviders(providers)
  const ready = sorted.filter((provider) => provider.state === 'ready')
  const rest = sorted.filter((provider) => provider.state !== 'ready')
  const row = (provider: HQProvider) => (
    <Row
      key={provider.id}
      icon={icons[provider.kind]}
      className="gateway-description"
      detail={providerLine(provider)}
      action={disabled ? undefined : () => choose(provider)}
    >
      {provider.name}
    </Row>
  )
  return (
    <>
      {ready.length > 0 && <Section title={uiText('Ready')}>{ready.map(row)}</Section>}
      {(rest.length > 0 || add) && <Section title={uiText(ready.length ? 'More choices' : 'Choose one to set up')}>
        {rest.map(row)}
        {add && (
          <Row
            icon={Plus}
            className="gateway-description"
            detail={uiText('Any server that works with OpenAI’s chat format.')}
            action={disabled ? undefined : add}
          >
            {uiText('Custom address…')}
          </Row>
        )}
      </Section>}
    </>
  )
}

/**
 * An app the person installs and opens themselves. One that signs people in says where to do that, and HQ never asks
 * for the sign-in. One that runs models here says what it needs of this computer.
 */
function AppDialog({
  provider,
  checking,
  check,
  address,
  close,
}: {
  provider: HQProvider
  checking: boolean
  check: () => void
  /** Opens the address, for a server that runs somewhere else. */
  address?: () => void
  close: () => void
}) {
  const local = provider.kind === 'local'
  const page = provider.state === 'noModel' ? modelPages[provider.id] : pages[provider.id]
  const ready = provider.state === 'ready'
  return (
    <Dialog
      header
      label={provider.name}
      className="gateways-dialog"
      onClose={close}
      footer={
        <>
          <button className="secondary" onClick={close}>
            {uiText('Close')}
          </button>
          <button className="primary" disabled={checking} onClick={check}>
            {checking ? <Spinner /> : <RefreshCw size={16} />} {uiText('Check again')}
          </button>
        </>
      }
    >
      <div className="dialog-body">
        <p role="status">{providerLine(provider)}</p>
        {provider.version && <p className="hint">{fill('Version %@', provider.version)}</p>}
        {local ? (
          <p className="hint">{uiText(localNeeds)}</p>
        ) : (
          <p className="hint">{fill('HQ runs your own copy of %@. Its use is billed to your own account.', provider.name)}</p>
        )}
        {page && !ready && (
          <PageLink url={page}>
            {local ? (provider.state === 'noModel' ? uiText('See its models') : fill('Get %@', provider.name)) : uiText('Open installation guide')}
          </PageLink>
        )}
        {!ready && <p className="hint">{uiText('Come back here when you’re done. HQ looks again by itself.')}</p>}
        {address && (
          <button type="button" className="link setup-link" onClick={address}>{uiText('It runs at another address…')}</button>
        )}
      </div>
    </Dialog>
  )
}

const localNeeds =
  'Free, with nothing sent to a company. A model is a download of several gigabytes, and a good one wants 16 GB of memory or more. Smaller models are weaker with files and tools.'

/** A key or an address. HQ checks it by reading the model list, which costs nothing. */
function KeyDialog({
  provider,
  storage,
  close,
}: {
  provider?: HQProvider
  storage: boolean
  /** `ready` is false when it was saved but can't answer yet. */
  close: (saved?: HQProviderID | true, ready?: boolean) => void
}) {
  const form = useId()
  const custom = !provider || provider.kind === 'custom'
  const local = provider?.kind === 'local'
  const [name, setName] = useState(provider?.name ?? '')
  const [address, setAddress] = useState(provider?.address ?? '')
  const [key, setKey] = useState('')
  const [busy, wait] = useState<'connect' | 'disconnect'>()
  const [removing, confirm] = useState(false)
  const [error, fail] = useState('')
  const saved = !!provider?.hint || provider?.kind === 'custom'
  const needsKey = provider?.kind === 'key'
  const title = provider?.name ?? uiText('Custom address')
  const ready = needsKey ? !!key.trim() && storage : !!address.trim() && (!key.trim() || storage)
  async function run(kind: 'connect' | 'disconnect') {
    if (busy) return
    wait(kind)
    fail('')
    try {
      if (kind === 'disconnect') {
        await ask({ action: 'disconnect', provider: provider!.id })
        return close(true)
      }
      const reply = await ask({
        action: 'connect',
        provider: provider?.id ?? 'custom',
        ...(key.trim() && { key: key.trim() }),
        ...(!needsKey && { address: address.trim() }),
        ...(custom && name.trim() && { name: name.trim() }),
      })
      const id = reply.provider ?? provider?.id
      // A server can be there and still have no model.
      const found = local && (await ask({ action: 'status' }).catch(() => undefined))?.status?.providers.find((row) => row.id === id)
      close(id ?? true, !found || found.state === 'ready')
    } catch (e) {
      fail(providerSentence({ name: title, detail: errorText(e) }))
      wait(undefined)
    }
  }
  if (removing)
    return (
      <Dialog
        header
        label={fill('Remove %@?', title)}
        className="gateways-dialog"
        onClose={() => !busy && confirm(false)}
        footer={
          <>
            <button key="keep" className="secondary" autoFocus disabled={!!busy} onClick={() => confirm(false)}>
              {uiText('Cancel')}
            </button>
            <button className="secondary danger" disabled={!!busy} onClick={() => void run('disconnect')}>
              {busy ? <Spinner /> : uiText('Remove')}
            </button>
          </>
        }
      >
        <div className="dialog-body">
          <p>{uiText('The saved key and address are deleted from this Mac. Bots that use them stop answering until you choose another model.')}</p>
          {error && <p className="error" role="alert">{errorWords(error)}</p>}
        </div>
      </Dialog>
    )
  return (
    <Dialog
      header
      label={title}
      className="gateways-dialog"
      onClose={() => !busy && close()}
      footer={
        <>
          {saved && (
            <button className="secondary danger" disabled={!!busy} onClick={() => confirm(true)}>
              {uiText('Remove')}
            </button>
          )}
          <button className="secondary" disabled={!!busy} onClick={() => close()}>
            {uiText('Cancel')}
          </button>
          <button className="primary" type="submit" form={form} disabled={!!busy || !ready}>
            {busy ? <><Spinner /> {uiText('Checking…')}</> : uiText('Save')}
          </button>
        </>
      }
    >
      <form
        id={form}
        className="dialog-body"
        onSubmit={(e) => {
          e.preventDefault()
          if (ready) void run('connect')
        }}
      >
        {provider?.detail && <p className="hint" role="status">{providerSentence(provider)}</p>}
        {custom && (
          <Field label={uiText('Name')} value={name} change={setName} maxLength={64} required={false} disabled={!!busy}
            placeholder={uiText('My server')} data-focus={!provider || undefined} />
        )}
        {!needsKey && (
          <Field label={uiText('Address')} value={address} change={setAddress} type="url" dir="ltr" disabled={!!busy}
            placeholder="https://models.example.com/v1" />
        )}
        <Field
          label={uiText(needsKey ? 'API key' : 'API key (if it needs one)')}
          value={key}
          change={setKey}
          type="password"
          dir="ltr"
          reveal
          required={needsKey}
          disabled={!!busy || !storage}
          data-focus={needsKey || undefined}
          placeholder={provider?.hint ? '•••• ' + provider.hint : undefined}
        />
        {storage ? (
          <p className="hint">
            {uiText(local
              ? 'HQ checks the address by reading its model list. Models you run here cost nothing.'
              : 'HQ checks this by reading the model list, which is free. The key is encrypted on this Mac and never shown again.')}
          </p>
        ) : (
          <p className="hint" role="status">
            {uiText('HQ can’t keep keys safely on this Mac right now. Unlock Keychain and reopen HQ.')}
          </p>
        )}
        {provider && pages[provider.id] && (
          <PageLink url={pages[provider.id]!}>
            {needsKey ? uiText('Get a key') : fill('Get %@', provider.name)}
          </PageLink>
        )}
        {error && <p className="error" role="alert">{errorWords(error)}</p>}
      </form>
    </Dialog>
  )
}

/** The list with its dialogs. `pick` gets a provider that is ready to answer. */
function Providers({
  result,
  way = 'all',
  pick,
  disabled,
}: {
  result: ReturnType<typeof useProviders>
  way?: Way
  pick?: (id: HQProviderID) => void
  disabled?: boolean
}) {
  const [open, show] = useState<HQProviderID | 'custom'>()
  const [guiding, guide] = useState(false)
  const status = result.value
  const provider = status?.providers.find((row) => row.id === open)
  // One that runs here by itself is installed first. Its address matters only when it is somewhere else.
  const start = (row: HQProvider) => {
    guide(row.kind === 'local' && (row.state === 'off' || row.state === 'noModel'))
    show(row.id)
  }
  const guided = provider?.kind === 'app' || (provider?.kind === 'local' && guiding)
  // One that became ready while its page was open needs no more reading.
  const waited = useRef(false)
  useEffect(() => {
    if (!pick || !guided) return
    if (provider.state !== 'ready') waited.current = true
    else if (waited.current) {
      waited.current = false
      show(undefined)
      pick(provider.id)
    }
  }, [provider?.state, guided])
  if (!status) return <Feedback {...result} />
  return (
    <>
      <ProviderRows
        providers={wayProviders(way, status.providers)}
        disabled={disabled}
        add={way === 'plan' || way === 'free' ? undefined : () => show('custom')}
        choose={(row) => (pick && row.state === 'ready' ? pick(row.id) : start(row))}
      />
      <div className="settings-note">
        <button type="button" className="link" disabled={result.loading} onClick={result.check}>
          {result.loading ? <Spinner size={14} /> : <RefreshCw size={14} />} {uiText('Check again')}
        </button>
      </div>
      {result.error && <Feedback {...result} />}
      {provider && guided ? (
        <AppDialog
          provider={provider}
          checking={result.loading}
          check={result.check}
          address={provider.kind === 'local' ? () => guide(false) : undefined}
          close={() => {
            waited.current = false
            show(undefined)
          }}
        />
      ) : (
        open && (provider || open === 'custom') && (
          <KeyDialog
            key={open}
            provider={provider}
            storage={status.storage}
            close={(saved, ready = true) => {
              guide(true)
              // Without a model there is nothing to pick yet, so its page says what is left to do.
              show(typeof saved === 'string' && !ready ? saved : undefined)
              if (saved) result.check()
              if (typeof saved === 'string' && ready) pick?.(saved)
            }}
          />
        )
      )}
    </>
  )
}

/** What someone new knows about themselves, before the names of any products. */
function Ways({ choose }: { choose: (way: Way) => void }) {
  return (
    <>
      <Section>
        <Row icon={AppWindow} className="gateway-description" action={() => choose('plan')}
          detail={uiText('HQ uses the Claude Code or Codex app you installed and signed in to.')}>
          {uiText('I pay for Claude or ChatGPT')}
        </Row>
        <Row icon={HardDrive} className="gateway-description" action={() => choose('free')}
          detail={uiText('A model runs here with Ollama or LM Studio. It needs a large download and enough memory.')}>
          {uiText('I want it free, on this Mac')}
        </Row>
        <Row icon={KeyRound} className="gateway-description" action={() => choose('key')}
          detail={uiText('The company behind the key bills you for each reply.')}>
          {uiText('I have an API key')}
        </Row>
      </Section>
      <div className="settings-note">
        <button type="button" className="link" onClick={() => choose('all')}>{uiText('All choices')}</button>
      </div>
    </>
  )
}
const wayWords: Record<Way, string> = {
  plan: 'Install the app of the company you pay, open it and sign in there. HQ then uses your own copy.',
  free: 'Install one of these and a model in it. HQ finds it by itself.',
  key: 'Paste a key from the company’s own site. It bills you for each reply, apart from any plan you have.',
  all: 'Choose what runs your Bot. HQ keeps its chats and files on this Mac, with no gateway to install. It works while HQ is open.',
}

/** Settings › Models & keys, for every Bot HQ runs here. */
export function HQModels() {
  const result = useProviders()
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  return (
    <>
      <p className="agent-note">
        {uiText('What can answer for your Bots on this Mac. Each Bot keeps its own choice.')}
      </p>
      <Providers result={result} disabled={readOnly} />
    </>
  )
}

// ------------------------------------------------------------ A Bot's own choices

type Fields = {
  name: string
  instructions: string
  access: HQAccess
  folder?: string
  model?: HQModelChoice
}

function ModelFields({
  providers,
  value,
  change,
  disabled,
}: {
  providers: HQProvider[]
  value?: HQModelChoice
  change: (model: HQModelChoice) => void
  disabled?: boolean
}) {
  const [query, search] = useState('')
  const provider = providers.find((row) => row.id === value?.provider)
  const asked = useRef(false)
  const id = value?.provider
  const result = useResource(
    async () => {
      if (!id) return { id, models: [] as HQModel[] }
      const again = asked.current
      asked.current = false
      return { id, models: (await ask({ action: 'models', provider: id, ...(again && { refresh: true }) })).models ?? [] }
    },
    [id],
  )
  // For one render after a switch this is still the last provider's list.
  const loaded = result.value?.id === id ? result.value?.models : undefined
  const models = loaded ?? []
  const loading = result.loading || !loaded && !result.error
  const model = models.find((row) => row.id === value?.model)
  useEffect(() => {
    if (!value || value.model || !loaded) return
    const first = sensibleModel(loaded)
    if (first) change({ provider: value.provider, model: first.id })
  }, [loaded, value?.provider])
  useEffect(() => search(''), [id])
  const choices = sortProviders(providers).filter((row) => row.state === 'ready' || row.id === id)
  const term = query.trim().toLowerCase()
  const shown = term
    ? models.filter((row) => (row.name + ' ' + row.id).toLowerCase().includes(term) || row.id === value?.model)
    : models
  // A model the list no longer has stays visible, so saving another change never swaps it silently.
  const listed = value?.model && !model ? [{ id: value.model, name: value.model }, ...shown] : shown
  return (
    <>
      <Section title={uiText('Model')}>
        <Row
          right={
            <Select
              label={uiText('Runs with')}
              value={id ?? ''}
              disabled={disabled}
              change={(next) => change({ provider: next as HQProviderID, model: '' })}
              options={[
                ...(id ? [] : [['', uiText('Choose…')] as [string, string]]),
                ...choices.map((row) => [row.id, row.name] as [string, string]),
              ]}
            />
          }
        >
          {uiText('Runs with')}
        </Row>
        {id && loading && (
          <Row right={<Spinner />}>{uiText('Loading models…')}</Row>
        )}
        {id && !loading && listed.length > 0 && (
          <Row
            detail={model?.tools === false ? uiText('This model can chat but can’t use files or tools.') : undefined}
            className="gateway-description"
            right={
              <Select
                label={uiText('Model')}
                value={value?.model ?? ''}
                disabled={disabled}
                change={(next) => change({ provider: id, model: next })}
                options={listed.map((row) => [row.id, row.name] as [string, string])}
              />
            }
          >
            {uiText('Model')}
          </Row>
        )}
        {id && !!model?.efforts?.length && (
          <Row
            right={
              <Select
                label={uiText('Thinking')}
                value={value?.effort ?? ''}
                disabled={disabled}
                change={(effort) => change({ provider: id, model: model.id, ...(effort && { effort }) })}
                options={[
                  ['', uiText('Default')],
                  ...model.efforts.map((effort) => [effort, uiText(effortLabel(effort) ?? effort)] as [string, string]),
                ]}
              />
            }
          >
            {uiText('Thinking')}
          </Row>
        )}
      </Section>
      {models.length > 30 && (
        <Field label={uiText('Find a model')} type="search" required={false} value={query} change={search} disabled={disabled} />
      )}
      {id && result.error && (
        <Feedback
          {...result}
          reload={() => {
            asked.current = true
            result.reload()
          }}
        />
      )}
      {id && !loading && !models.length && (
        <Field
          label={uiText('Model name')}
          dir="ltr"
          value={value?.model ?? ''}
          disabled={disabled}
          change={(next) => change({ provider: id, model: next })}
        />
      )}
      {provider?.kind === 'app' && (
        <p className="hint">{fill('HQ runs your own copy of %@. Its use is billed to your own account.', provider.name)}</p>
      )}
    </>
  )
}

function AccessChoices({
  value,
  change,
  disabled,
}: {
  value: HQAccess
  change: (access: HQAccess) => void
  disabled?: boolean
}) {
  const name = useId()
  return (
    <fieldset className="hq-access" disabled={disabled}>
      <legend className="field-label">{uiText('What it may do')}</legend>
      <div className="box">
        {hqAccess.map((access) => (
          <label key={access} className="row">
            <input type="radio" className="sr-only" name={name} value={access} checked={access === value}
              aria-label={uiText(accessNames[access])} onChange={() => change(access)} />
            <span className="row-body">
              <span>{uiText(accessNames[access])}</span>
              <small>{uiText(accessDetails[access])}</small>
            </span>
            {access === value ? <CircleCheck size={17} aria-hidden="true" /> : <Circle size={17} aria-hidden="true" />}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function BotFields({
  value,
  change,
  providers,
  disabled,
  fail,
}: {
  value: Fields
  change: (next: Partial<Fields>) => void
  providers: HQProvider[]
  disabled?: boolean
  fail: (message: string) => void
}) {
  const id = useId()
  const [choosing, choose] = useState(false)
  async function pick() {
    if (choosing) return
    choose(true)
    fail('')
    try {
      const { folder } = await ask({ action: 'chooseFolder' })
      if (folder) change({ folder })
    } catch (e) {
      fail(errorText(e))
    } finally {
      choose(false)
    }
  }
  return (
    <div className="hq-bot-fields">
      <Field label={uiText('Name')} value={value.name} change={(name) => change({ name })} maxLength={80}
        placeholder={uiText('My Bot')} disabled={disabled} data-focus />
      <ModelFields providers={providers} value={value.model} change={(model) => change({ model })} disabled={disabled} />
      <AccessChoices value={value.access} change={(access) => change({ access })} disabled={disabled} />
      <label className="field-label" htmlFor={id}>{uiText('Instructions (optional)')}</label>
      <textarea id={id} className="field" value={value.instructions} maxLength={20_000} disabled={disabled}
        placeholder={uiText('How it should help, and anything it should always know.')}
        onChange={(e) => change({ instructions: e.target.value })} />
      <Section title={uiText('Folder')}>
        <Row
          icon={FolderOpen}
          className="gateway-description"
          detail={value.folder ? <span dir="ltr">{value.folder}</span> : uiText('A new folder of its own, in HQ › Bots in your home folder.')}
          right={
            <button type="button" className="link" disabled={disabled || choosing} onClick={() => void pick()}>
              {uiText('Change…')}
            </button>
          }
        >
          {uiText('Files the Bot works with')}
        </Row>
      </Section>
    </div>
  )
}

/** What was typed for a Bot that isn't made yet, until HQ quits. A key is never part of it. */
const kept: { first?: Fields; next?: Fields } = {}
const blank: Fields = { name: '', instructions: '', access: 'ask' }

const complete = (fields: Fields) => !!fields.name.trim() && !!fields.model?.provider && !!fields.model.model.trim()

/**
 * Run Bots on this Mac, and New Bot in HQ's own window. It never sends a prompt:
 * the first message is always the person's.
 */
export function HQSetup({
  create = false,
  initialError = '',
  cancel,
  close,
}: {
  /** New Bot in a window that already runs Bots here. */
  create?: boolean
  initialError?: string
  cancel: () => void
  close: () => void
}) {
  const form = useId()
  const [step, go] = useState<'providers' | 'bot'>('providers')
  const [way, walk] = useState<Way>()
  const result = useProviders(step === 'providers')
  const status = result.value
  const section = useHQ((s) => (create ? s.sectionName : undefined))
  const readOnly = useHQ((s) => create && !!s.host?.readOnly)
  const slot = create ? 'next' : 'first'
  const [fields, edit] = useState<Fields>(() => kept[slot] ?? blank)
  useEffect(() => {
    kept[slot] = fields
  }, [fields])
  const [busy, wait] = useState(false)
  const [error, fail] = useState(initialError)
  const body = useRef<HTMLDivElement>(null)
  const change = (next: Partial<Fields>) => edit((now) => ({ ...now, ...next }))
  const started = useRef(false)
  // With something ready, New Bot starts at its name. So does a form that was closed half-way.
  useEffect(() => {
    if (started.current || !status) return
    started.current = true
    const ready = sortProviders(status.providers).filter((provider) => provider.state === 'ready')
    const before = ready.find((provider) => provider.id === fields.model?.provider)
    if (before) return go('bot')
    if (!create || !ready.length) return
    change({ model: { provider: ready[0].id, model: '' } })
    go('bot')
  }, [status])
  // Someone new starts from what they have, not from a list of products.
  const asking = step === 'providers' && !way && !!status && nothingReady(status.providers)
  useEffect(() => {
    body.current?.scrollTo(0, 0)
    if (step === 'bot') body.current?.querySelector<HTMLElement>('[data-focus]')?.focus()
  }, [step])
  useEffect(() => {
    if (error) body.current?.querySelector('[role=alert]')?.scrollIntoView({ block: 'nearest' })
  }, [error])
  const existing = !create && !!status?.bots
  const forget = () => {
    edit(blank)
    delete kept[slot]
  }
  async function submit(bot?: HQBotDraft) {
    if (busy || readOnly) return
    wait(true)
    fail('')
    try {
      if (!create) {
        await ask({ action: 'start', ...(bot && { bot }) })
        forget()
        return close()
      }
      const { profile } = await ask({ action: 'createBot', bot: bot! })
      await loadRoster('refresh')
      forget()
      close()
      if (!profile) return
      if (section) await editBot(profile, { section }).catch(toast)
      await selectBot(profile)
    } catch (e) {
      fail(errorText(e))
      wait(false)
    }
  }
  const save = () => {
    if (!complete(fields)) return
    const { name, instructions, access, folder, model } = fields
    void submit({
      name: name.trim(),
      model: { ...model!, model: model!.model.trim() },
      access,
      ...(instructions.trim() && { instructions: instructions.trim() }),
      ...(folder && { folder }),
    })
  }
  const dismiss = () => {
    if (!busy) cancel()
  }
  return (
    <Dialog
      header
      label={create ? uiText('New Bot') : uiText('Run Bots on this Mac')}
      className="gateways-dialog"
      onClose={dismiss}
      footer={
        existing ? (
          <>
            <button className="secondary" disabled={busy} onClick={dismiss}>
              {uiText('Cancel')}
            </button>
            <button className="primary" disabled={busy} onClick={() => void submit()}>
              {busy ? <Spinner /> : uiText('Open')}
            </button>
          </>
        ) : step === 'providers' ? (
          <>
            {way && (
              <button className="secondary" onClick={() => walk(undefined)}>
                {uiText('Back')}
              </button>
            )}
            <button className="secondary" onClick={dismiss}>
              {uiText('Cancel')}
            </button>
          </>
        ) : (
          <>
            <button
              className="secondary"
              disabled={busy}
              onClick={() => {
                fail('')
                go('providers')
              }}
            >
              {uiText('Back')}
            </button>
            <button className="primary" type="submit" form={form} disabled={busy || readOnly || !complete(fields)}>
              {busy ? <><Spinner /> {uiText('Creating…')}</> : uiText('Create Bot')}
            </button>
          </>
        )
      }
    >
      <div className="dialog-body" ref={body}>
        {existing ? (
          <p>{uiText('Your Bots are already on this Mac, with their chats and files. Open them in their own window.')}</p>
        ) : step === 'providers' ? (
          <>
            <p className="hint">
              {uiText(asking
                ? 'HQ keeps your Bot’s chats and files on this Mac. A model has to write its replies. What do you have?'
                : create && (!way || way === 'all') ? 'Choose what runs this Bot.' : wayWords[way ?? 'all'])}
            </p>
            {asking ? (
              <Ways choose={walk} />
            ) : (
              <Providers
                key={way}
                result={result}
                way={way}
                disabled={readOnly}
                pick={(provider) => {
                  if (fields.model?.provider !== provider) change({ model: { provider, model: '' } })
                  go('bot')
                }}
              />
            )}
          </>
        ) : (
          status && (
            <form
              id={form}
              onSubmit={(e) => {
                e.preventDefault()
                save()
              }}
            >
              <BotFields value={fields} change={change} providers={status.providers} disabled={busy || readOnly} fail={fail} />
              <p className="hint">{uiText('HQ creates the Bot without sending a message.')}</p>
              <p className="hint">{uiText(scheduleWords)}</p>
            </form>
          )
        )}
        {error && <p className="error" role="alert">{errorWords(error)}</p>}
      </div>
    </Dialog>
  )
}

/** Only what changed is sent, so a save never writes back an old value. */
export function botChanges(saved: HQBot, fields: Fields) {
  const model = fields.model && { ...fields.model, model: fields.model.model.trim() }
  const same = JSON.stringify([saved.model?.provider, saved.model?.model, saved.model?.effort || '']) ===
    JSON.stringify([model?.provider, model?.model, model?.effort || ''])
  return {
    ...(fields.name.trim() !== saved.name && { name: fields.name.trim() }),
    ...(fields.instructions.trim() !== saved.instructions.trim() && { instructions: fields.instructions.trim() }),
    ...(fields.access !== saved.access && { access: fields.access }),
    ...(fields.folder && fields.folder !== saved.folder && { folder: fields.folder }),
    ...(model && !same && { model }),
  }
}

/** Edit Bot: everything HQ keeps about a Bot it runs. The face has its own page. */
export function HQBotEditor({ bot }: { bot: Bot }) {
  const form = useId()
  const status = useProviders()
  const [saved, load] = useState<HQBot>()
  const [fields, edit] = useState<Fields>()
  const [attempt, retry] = useState(0)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  useEffect(() => {
    let current = true
    fail('')
    void ask({ action: 'bot', profile: bot.id })
      .then(({ bot: value }) => {
        if (!current) return
        if (!value) throw Error('This Bot is no longer available. Choose a Bot again.')
        load(value)
        edit({ name: value.name, instructions: value.instructions, access: value.access, folder: value.folder, model: value.model })
      })
      .catch((e) => current && fail(errorText(e)))
    return () => {
      current = false
    }
  }, [bot.id, attempt])
  const changes = saved && fields ? botChanges(saved, fields) : {}
  const dirty = Object.keys(changes).length > 0
  const ready = !!fields?.name.trim() && (!fields.model || !!fields.model.model.trim()) && dirty && !busy && !readOnly
  async function save() {
    if (!saved || !ready) return
    wait(true)
    fail('')
    try {
      await ask({ action: 'saveBot', profile: bot.id, revision: saved.revision, change: changes })
      void loadRoster('poll')
      modal()
    } catch (e) {
      fail(errorText(e))
      wait(false)
    }
  }
  return (
    <Dialog
      header
      label={uiText('Edit Bot')}
      className="gateways-dialog"
      onClose={() => !busy && modal()}
      footer={
        <>
          <button className="secondary" disabled={busy} onClick={() => modal()}>
            {uiText('Cancel')}
          </button>
          <button className="primary" type="submit" form={form} disabled={!ready}>
            {busy ? <Spinner /> : uiText('Save')}
          </button>
        </>
      }
    >
      <div className="dialog-body">
        {!fields && !error && <Feedback loading />}
        {fields && (
          <form
            id={form}
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            <BotFields
              value={fields}
              change={(next) => edit((now) => now && { ...now, ...next })}
              providers={status.value?.providers ?? []}
              disabled={busy || readOnly}
              fail={fail}
            />
          </form>
        )}
        {fields && (
          <Section>
            <Row icon={Smile} action={busy || dirty ? undefined : () => modal('editFace', bot.id)}
              detail={dirty ? uiText('Save your changes first.') : undefined}>
              {uiText('Face and photo')}
            </Row>
          </Section>
        )}
        {error && (
          <div className="error" role="alert">
            {errorWords(error)}{' '}
            <button type="button" className="link" disabled={busy} onClick={() => retry((n) => n + 1)}>
              {uiText('Reload')}
            </button>
          </div>
        )}
      </div>
    </Dialog>
  )
}

export function HQDeleteBot({ bot }: { bot: Bot }) {
  const saved = useResource(async () => (await ask({ action: 'bot', profile: bot.id })).bot, [bot.id])
  // Only a folder HQ made for this Bot may go. One the person chose can hold other work.
  const own = /[\\/]HQ[\\/]Bots[\\/][^\\/]+[\\/]?$/.test(saved.value?.folder ?? '')
  const [files, remove] = useState(false)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  const cancel = () => {
    if (!busy) modal()
  }
  async function submit() {
    if (busy || readOnly) return
    wait(true)
    fail('')
    try {
      await removeBot(bot, bot.id, own && files)
    } catch (e) {
      fail(errorText(e))
      wait(false)
    }
  }
  return (
    <Dialog
      header
      label={fill('Delete %@?', bot.name)}
      onClose={cancel}
      footer={
        <>
          <button className="secondary" autoFocus disabled={busy} onClick={cancel}>
            {uiText('Cancel')}
          </button>
          <button className="secondary danger" disabled={busy || readOnly} onClick={() => void submit()}>
            {busy ? <Spinner /> : uiText('Delete Bot')}
          </button>
        </>
      }
    >
      <div className="dialog-body">
        <p>{uiText('Its chats, notes, jobs and settings are deleted from this Mac. This can’t be undone.')}</p>
        {own ? (
          <Section>
            <Row
              icon={FolderOpen}
              detail={saved.value && <span dir="ltr">{saved.value.folder}</span>}
              right={<Toggle label={uiText('Delete its files too')} on={files} disabled={busy || !saved.value} change={remove} />}
            >
              {uiText('Delete its files too')}
            </Row>
          </Section>
        ) : (
          saved.value && <p className="hint">{fill('Files stay in %@.', saved.value.folder)}</p>
        )}
        {error && <p className="error" role="alert">{errorWords(error)}</p>}
      </div>
    </Dialog>
  )
}

// ------------------------------------------------------------ Bot Info and the first chat

function useHQBot(profile: string) {
  const editing = useHQ((s) => !!s.modal)
  return useResource(
    async () => (editing ? undefined : (await ask({ action: 'bot', profile })).bot),
    [profile, editing],
    true,
  )
}

/** Bot Info › Instructions. The words are read here and changed in Edit Bot. */
export function HQInstructions({ bot }: { bot: Bot }) {
  const saved = useHQBot(bot.id)
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  return (
    <Section title={uiText('Bot instructions')}>
      {!saved.value && <Feedback {...saved} />}
      {saved.value && (saved.value.instructions
        ? <textarea aria-label={uiText('Bot instructions')} className="soul" readOnly value={saved.value.instructions} />
        : <Row>{uiText('No instructions yet.')}</Row>)}
      {!readOnly && (
        <Row icon={Pencil} action={() => modal('edit', bot.id)}>
          {uiText('Edit instructions')}
        </Row>
      )}
    </Section>
  )
}

/** Bot Info › what the Bot may do, and where its files are. */
export function HQBotRows({ bot }: { bot: Bot }) {
  const saved = useHQBot(bot.id)
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  const action = readOnly ? undefined : () => modal('edit', bot.id)
  if (!saved.value) return saved.error ? <Feedback {...saved} /> : null
  return (
    <Section title={uiText('What it may do')}>
      <Row icon={ShieldCheck} detail={uiText(accessDetails[saved.value.access])} action={action}>
        {uiText(accessNames[saved.value.access])}
      </Row>
      <Row icon={FolderOpen} detail={<span dir="ltr">{saved.value.folder}</span>} action={action}>
        {uiText('Folder')}
      </Row>
    </Section>
  )
}

/** What the Bot may do, beside the chat's model. It opens over that dialog, so it reads by itself. */
export function HQAccessRow({ bot, disabled }: { bot: Bot; disabled: boolean }) {
  const saved = useResource(async () => (await ask({ action: 'bot', profile: bot.id })).bot, [bot.id])
  if (!saved.value) return null
  return (
    <Row icon={ShieldCheck} detail={uiText(accessDetails[saved.value.access])}
      action={disabled ? undefined : () => modal('edit', bot.id)}>
      {uiText(accessNames[saved.value.access])}
    </Row>
  )
}

/** The first chat checks what the Bot runs with. It never writes a message by itself. */
export function HQFirstChat({ bot, thread }: { bot: Bot; thread: Thread }) {
  const editing = useHQ((s) => !!s.modal)
  const check = useResource(async () => {
    if (editing) return
    const [{ bot: saved }, { status }] = await Promise.all([
      ask({ action: 'bot', profile: bot.id }),
      ask({ action: 'status' }),
    ])
    return { model: saved?.model, provider: status?.providers.find((row) => row.id === saved?.model?.provider) }
  }, [bot.id, editing], true)
  const { model, provider } = check.value ?? {}
  if (!check.value || (model && provider?.state === 'ready'))
    return (
      <>
        {provider && <small role="status">{fill('Runs with %@', provider.name)}</small>}
        <ChatStarters bot={bot} thread={thread} first />
      </>
    )
  return (
    <>
      <p role="status">
        {model && provider ? provider.name + ' · ' + providerLine(provider) : uiText('Choose what runs this Bot before you send a message.')}
      </p>
      <div className="intro-actions">
        {model && provider ? (
          <button className="primary" onClick={() => openAgent('model', undefined, bot.id)}>
            {uiText('Models & keys')}
          </button>
        ) : (
          <button className="primary" disabled={!!get().host?.readOnly} onClick={() => modal('edit', bot.id)}>
            {uiText('Edit Bot')}
          </button>
        )}
        <button className="secondary" disabled={check.loading} onClick={check.reload}>
          {uiText('Check again')}
        </button>
      </div>
    </>
  )
}
