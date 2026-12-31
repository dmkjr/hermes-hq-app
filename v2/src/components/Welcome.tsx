import { macOrWindows } from '../shared/computer'
import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bot,
  Check,
  ChevronRight,
  Cloud,
  KeyRound,
  Network,
  Copy,
  Laptop,
  Link2,
  RefreshCw,
  Server,
  Sparkles,
  ShieldCheck,
  Settings2,
  type LucideIcon,
} from 'lucide-react'
import scene from '../../assets/hq-dawn.svg'
import { clawLook, isHQ, isRemote } from '../shared/availability'
import { needsReauth } from '../shared/gateways'
import { noBotsYet } from '../shared/rosterNotice'
import { openNative } from '../native'
import { cancelSetup, get, loadRoster, modal, openAgent, set, useHQ } from '../store'
import { HQ2Guide } from './HQ2Guide'
import { AgentHub } from './Modals'
import { Button, copy, Dialog, Spinner, useMedia } from './ui'
import '../welcome.css'

const installationGuide = 'https://hermesagent.com/docs/getting-started/installation'

function Choice({
  icon: Icon,
  title,
  detail,
  primary,
  guide,
  action,
  disabled,
}: {
  icon: LucideIcon
  title: string
  detail: string
  primary?: boolean
  guide?: boolean
  action: () => void
  disabled?: boolean
}) {
  const Arrow = primary ? ArrowRight : ChevronRight
  return (
    <button
      className={'welcome-choice' + (primary ? ' primary' : '')}
      disabled={disabled}
      data-guide={guide || undefined}
      onClick={action}
    >
      <Icon size={22} />
      <span>
        {title}
        <small>{detail}</small>
      </span>
      <Arrow size={18} />
    </button>
  )
}

function Command({ text }: { text: string }) {
  return (
    <div className="welcome-command">
      <code>{text}</code>
      <Button plain label={'Copy ' + text} icon={Copy} size={16} onClick={() => void copy(text)} />
    </div>
  )
}

function Step({
  number,
  title,
  children,
  done,
}: {
  number: number
  title: string
  children?: ReactNode
  done?: boolean
}) {
  return (
    <li>
      <span className={done ? 'complete' : undefined} aria-hidden="true">
        {done ? <Check size={15} /> : number}
      </span>
      <div>
        <h2>{title}</h2>
        {children}
      </div>
    </li>
  )
}

type Attempt = 'retry' | 'start' | 'check'
type Connect = (attempt: Attempt) => void

function LocalGuide({
  cancel,
  connect,
  pending,
  failed,
  profile,
}: {
  cancel: () => void
  connect: Connect
  pending?: Attempt
  failed?: Attempt
  profile?: string
}) {
  const installation = useHQ((s) => s.installation)
  const installed = installation === 'installed'
  const cloud = useHQ((s) => macOrWindows(s.host?.platform))
  const override = installation === 'override'
  const readOnly = useHQ((s) => s.host?.readOnly)
  const error = useHQ((s) => s.error)
  const [linkError, fail] = useState(false)
  const feedback = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (failed && !pending) feedback.current?.scrollIntoView({ block: 'nearest' })
  }, [failed, pending])
  const openGuide = () => {
    fail(false)
    void window.hq.call('external', { url: installationGuide }).catch(() => fail(true))
  }
  return (
    <>
      <button
        className="welcome-back link"
        onClick={() => {
          if (pending) cancel()
          set({ localGuide: false })
        }}
      >
        <ArrowLeft size={16} /> {uiText("Back")}
      </button>
      <h1 tabIndex={-1}>{uiText("Set up this Mac")}</h1>
      {!installed && cloud && !readOnly && (
        <p>
          {uiText("Keep your Bot on this Mac or")}{' '}
          <button className="link" onClick={() => set({ gatewayOpen: 'cloud' })} disabled={!!pending}>
            {uiText("use Hermes Cloud")}
          </button>{' '}
          {uiText("if you want it available while this Mac sleeps. Hosting may cost money.")}
        </p>
      )}
      <ol className="welcome-steps">
        <Step
          number={1}
          done={installed}
          title={
            installed
              ? uiText("Hermes Agent found")
              : override
                ? uiText("Check your Hermes location")
                : uiText("Install Hermes Agent")
          }
        >
          {!installed &&
            (override ? (
              <p>
                {uiText("HQ couldn’t run the command set in")} <code>HQ_BOT_HERMES</code>{uiText(". Correct the absolute path or remove the override, then reopen HQ.")}
              </p>
            ) : (
              <>
                <p>
                  {uiText("Open the guide and copy the macOS command under “Without Hermes Desktop”. Press ⌘ Space, open Terminal, paste the command and press Return.")}
                </p>
                <button className="link" onClick={openGuide}>
                  {uiText("Open installation guide")} <ArrowUpRight size={15} />
                </button>
                {linkError && (
                  <div role="alert">
                    <p>{uiText("HQ couldn’t open your browser. Copy this link instead.")}</p>
                    <Command text={installationGuide} />
                  </div>
                )}
              </>
            ))}
        </Step>
        <Step number={2} title={uiText("Choose a model")}>
          <p>
            {uiText("Your model writes the replies. Choose a provider in Hermes, sign in or create an account there, then pick a model. Skip this step if you already have one.")}
          </p>
          {installed &&
            !readOnly &&
            (profile ? (
              <button className="link" onClick={() => openAgent('setup', 'model', profile)}>
                {uiText("Set up a model in HQ")} <ChevronRight size={15} />
              </button>
            ) : (
              <>
                <p>{uiText("To choose one now, run this in Terminal.")}</p>
                <Command text="hermes --profile default model" />
              </>
            ))}
        </Step>
        <Step number={3} title={uiText("Connect to your Bots")}>
          <p>
            {readOnly
              ? uiText("Start Hermes outside HQ, then try again. This window is read-only.")
              : installed
                ? uiText("Start Hermes to load your Bots. HQ checks the model in an empty first chat without sending a message.")
                : uiText("When you finish, come back here. HQ will check for Hermes on this Mac.")}
          </p>
        </Step>
      </ol>
      {failed && !pending && !(installed && failed === 'check') && (
        <div className="welcome-error" role="alert" ref={feedback}>
          <p>
            {installed
              ? uiText("HQ couldn’t load your Bots. Check Hermes in Terminal, then try again.")
              : override
                ? uiText("HQ still can’t run the selected command.")
                : uiText("HQ couldn’t find Hermes yet. Finish the installation and open Hermes once.")}
          </p>
          {installed && (
            <>
              <Command text="hermes doctor" />
              {profile && !readOnly && (
                <button className="link" onClick={() => openAgent('system', 'maintenance', profile)}>
                  {uiText("Diagnose or update Hermes")} <ChevronRight size={15} />
                </button>
              )}
              <details>
                <summary>{uiText("Repair a failed start")}</summary>
                <p>
                  {uiText("Open Terminal on this Mac. Run Doctor above and address any setup issues it reports. If HQ needs a newer gateway, review and install the update, then restart Hermes.")}
                </p>
                <Command text="hermes update" />
                <p>{uiText("Choose Try again here to reopen your previous Bot. Unsent drafts stay on this Mac.")}</p>
              </details>
            </>
          )}
          {error && (
            <details>
              <summary>{uiText("Connection details")}</summary>
              <p>{errorWords(error)}</p>
            </details>
          )}
        </div>
      )}
      <div className="welcome-actions">
        <button
          className="primary"
          disabled={!!pending}
          onClick={() => connect(!installed ? 'check' : readOnly ? 'retry' : 'start')}
        >
          {pending ? (
            <>
              <Spinner />
              {pending === 'start' ? uiText("Starting Hermes…") : uiText("Checking…")}
            </>
          ) : (
            <>
              {!installed ? uiText("Check installation") : readOnly ? uiText("Try again") : uiText("Start Hermes")}{' '}
              <ArrowRight size={16} />
            </>
          )}
        </button>
        {pending ? (
          <button className="secondary" onClick={cancel}>
            {uiText("Cancel connection")}
          </button>
        ) : (
          installed &&
          !readOnly && (
            <button className="secondary" disabled={!!pending} onClick={() => connect('retry')}>
              {uiText("Try again")}
            </button>
          )
        )}
      </div>
    </>
  )
}

export function Welcome() {
  const upgrade = useHQ((s) => s.modal === 'hq2Guide')
  const still = useMedia('(prefers-reduced-motion: reduce)')
  const host = useHQ((s) => s.host)
  const remote = isRemote(host)
  const hq = isHQ(host)
  const profile = useHQ((s) => (s.localBots.find((b) => b.id === s.active) ?? s.localBots[0])?.id)
  const local = useHQ((s) => (s.modal === 'agent' ? s.localBots.find((b) => b.id === s.target) : undefined))
  const status = useHQ((s) => s.status)
  const error = useHQ((s) => s.error)
  const guide = useHQ((s) => s.localGuide)
  const installation = useHQ((s) => s.installation)
  const installed = installation === 'installed'
  const [pending, wait] = useState<Attempt>()
  const [failed, fail] = useState<Attempt>()
  const advancedButton = useRef<HTMLButtonElement>(null)
  const [advanced, expand] = useState(false)
  const [slow, reveal] = useState(false)
  const [presented, show] = useState(false)
  const content = useRef<HTMLDivElement>(null)
  const previous = useRef(guide)
  const connecting = status === 'connecting'
  useEffect(() => {
    if (!connecting) {
      show(true)
      return
    }
    const timer = setTimeout(() => reveal(true), 1400)
    return () => clearTimeout(timer)
  }, [connecting])
  useLayoutEffect(() => {
    if (previous.current === guide) return
    previous.current = guide
    if (guide) {
      content.current?.querySelector('h1')?.focus()
      content.current?.scrollTo(0, 0)
    } else {
      const panel = content.current
      const button =
        panel?.querySelector<HTMLButtonElement>('[data-guide]') ??
        panel?.querySelector<HTMLButtonElement>('.welcome-choice.primary')
      button?.focus()
    }
  }, [guide])
  function setup() {
    expand(false)
    fail(undefined)
    set({ localGuide: true })
  }
  const request = useRef(0)
  function cancel() {
    ++request.current
    cancelSetup()
    fail(undefined)
    wait(undefined)
  }
  async function connect(attempt: Attempt) {
    if (get().status !== 'offline') return
    fail(undefined)
    const n = ++request.current
    wait(attempt)
    await loadRoster(attempt === 'start' ? 'start' : 'retry')
    if (n !== request.current) return
    if (get().status === 'offline') fail(attempt)
    wait(undefined)
  }
  const login = needsReauth(error)
  const empty = remote && !connecting && noBotsYet(error)
  const readOnly = host?.readOnly
  const busy = !!pending || connecting
  const initial = connecting && !presented
  const skipSplash = useHQ((s) => s.prefs.skipIntroSplash)
  if (skipSplash && initial && !slow && !guide)
    return (
      <main className="splash window-drag" role="status" aria-label={uiText("Connecting")}>
        <Spinner />
      </main>
    )
  const startHere = installed && !readOnly
  // Hermes that is already here stays first. Otherwise this is the shortest way to a first Bot.
  const ownBots = !!host?.ownBots
  const runHere = ownBots && !remote && !initial && !readOnly && (
    <Choice
      primary={!installed}
      icon={Bot}
      title={uiText('Run Bots on this Mac')}
      detail={uiText('Use Claude Code, Codex, a local model or an API key.')}
      disabled={busy}
      action={() => set({ gatewayOpen: 'hq' })}
    />
  )
  return (
    <main
      className="welcome"
      aria-label={uiText("HQ setup")}
      data-state={status}
      onKeyDown={(event) => {
        if (advanced && !guide && event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault()
          expand(false)
          advancedButton.current?.focus()
        }
      }}
    >
      <div className="welcome-scene" aria-hidden="true">
        <img alt="" src={still ? scene : scene + '#hq-face'} draggable={false} />
      </div>
      <div className="window-drag" />
      <div className="welcome-scroll" ref={content}>
        <div className="welcome-content" key={guide ? 'local' : 'home'}>
          {!window.hq ? (
            <>
              <h1>{uiText("Open HQ Bot")}</h1>
              <p>{errorWords(error)}</p>
            </>
          ) : guide ? (
            <LocalGuide
              cancel={cancel}
              connect={connect}
              pending={pending}
              failed={failed}
              profile={profile}
            />
          ) : (
            <>
              <h1>{empty ? uiText('No Bots Yet') : hq ? (connecting ? uiText('Opening your Bots') : uiText('HQ couldn’t start your Bots')) : remote ? 'Reconnect to ' + host?.gatewayName : uiText("Welcome to HQ")}</h1>
              <p>
                {initial ? (
                  <span role="status">
                    <Spinner /> {hq ? uiText('Starting your Bots…') : remote ? uiText("Connecting to your gateway…") : uiText("Looking for Hermes on this Mac…")}
                  </span>
                ) : empty ? (
                  hq ? uiText('Bots you make here show up in this list.') : clawLook(host) ? uiText('Agents you create on your OpenClaw gateway show up here.') : uiText('Bots you make in Hermes show up here.')
                ) : hq ? (
                  uiText('Your chats and files are still on this Mac.')
                ) : remote ? (
                  login ? (
                    uiText("Sign in again to open your Bots and chats.")
                  ) : (
                    uiText("Check your network and make sure the gateway is running.")
                  )
                ) : readOnly ? (
                  uiText("This window is read-only. Start Hermes outside HQ, then try again.")
                ) : installed ? (
                  uiText(ownBots
                    ? "HQ found Hermes on this Mac. Start it to open your chats, run Bots with HQ, or connect to a Bot elsewhere."
                    : "HQ found Hermes on this Mac. Start it to open your chats, or connect to a Bot elsewhere.")
                ) : (
                  uiText(ownBots
                    ? "Run Bots on this Mac, or connect to Bots that already run somewhere else."
                    : "Your Bot runs on a computer or in the cloud. HQ brings its chats to this Mac.")
                )}
              </p>
              {(!initial || slow) && (
                <>
                  <div className="welcome-choices">
                    {remote ? (
                      <>
                        <Choice
                          primary
                          icon={login ? Server : RefreshCw}
                          title={login ? uiText("Sign in again") : uiText("Try again")}
                          detail={
                            login
                              ? uiText("Use the address saved for this gateway.")
                              : hq ? uiText('Start your Bots again.') : uiText("Check the connection to your gateway.")
                          }
                          disabled={login ? !!pending : busy}
                          action={() => {
                            if (login) {
                              if (connecting) cancel()
                              set({ gatewayOpen: 'reauth' })
                            } else void connect('retry')
                          }}
                        />
                      </>
                    ) : (
                      !initial &&
                      (startHere || readOnly) && (
                        <Choice
                          primary
                          icon={Laptop}
                          disabled={busy}
                          title={startHere ? uiText("Start Hermes") : uiText("Try again")}
                          detail={startHere ? uiText("Open the Bots on this Mac.") : uiText("Check for Hermes on this Mac.")}
                          action={() => void connect(startHere ? 'start' : 'retry')}
                        />
                      )
                    )}
                    {runHere}
                    <Choice
                      primary={!ownBots && !remote && !installed && !readOnly}
                      icon={Link2}
                      title={uiText("I have an address")}
                      detail={
                        clawLook(host)
                          ? uiText("Enter a Hermes link to add another gateway.")
                          : uiText("Enter a Hermes link and sign in.")
                      }
                      action={() => set({ gatewayOpen: 'add' })}
                    />
                    <Choice
                      icon={Server}
                      title={uiText("Help me connect my Bot")}
                      detail={uiText("Find the address on another computer.")}
                      action={() => set({ gatewayOpen: 'guide' })}
                    />
                    {!ownBots && !remote && !initial && !installed && !readOnly && (
                      <Choice
                        guide
                        icon={Sparkles}
                        title={uiText("I’m starting from scratch")}
                        detail={
                          host?.platform === 'darwin'
                            ? uiText("Set up Hermes on this Mac or in the cloud.")
                            : uiText("Install Hermes and choose a model.")
                        }
                        action={setup}
                        disabled={busy}
                      />
                    )}
                  </div>
                  <div className="welcome-links welcome-methods">
                    {ownBots && !remote && !initial && !installed && !readOnly && (
                      <button className="link" data-guide disabled={busy} onClick={setup}>
                        <Laptop size={16} /> {uiText("Set up Hermes")}
                      </button>
                    )}
                    <button className="link" onClick={() => set({ gatewayOpen: 'openclaw' })}>
                      <Network size={16} /> {uiText("Connect to OpenClaw")}
                    </button>
                    <button
                      ref={advancedButton}
                      className="link"
                      aria-expanded={advanced}
                      onClick={() => expand(!advanced)}
                    >
                      <Settings2 size={16} /> {uiText("Advanced setup")}
                    </button>
                  </div>
                  {advanced && (
                    <div className="welcome-choices welcome-advanced">
                      {(macOrWindows(host?.platform) || host?.platform === 'linux') && (
                        <>
                          {macOrWindows(host?.platform) && (
                            <Choice
                              icon={Cloud}
                              title="Hermes Cloud"
                              detail={uiText("Open or create a hosted Bot with Nous.")}
                              action={() => set({ gatewayOpen: 'cloud' })}
                            />
                          )}
                          <Choice
                            icon={KeyRound}
                            title={uiText("Connect with SSH")}
                            detail={uiText("Use a private Hermes dashboard.")}
                            action={() => set({ gatewayOpen: 'ssh' })}
                          />
                        </>
                      )}
                      <Choice
                        icon={ShieldCheck}
                        title="Cloudflare Access"
                        detail={uiText("Use an address and a service token.")}
                        action={() => set({ gatewayOpen: 'access' })}
                      />
                    </div>
                  )}
                  {pending ? (
                    <p role="status">
                      <Spinner />{' '}
                      {pending === 'start' ? uiText("Starting Hermes on this Mac…") : uiText("Checking the connection…")}
                    </p>
                  ) : remote && !initial && (failed || error) ? (
                    <div className="welcome-error" role="alert">
                      <p>
                        {error || uiText("HQ still can’t reach the gateway. Check that it’s running and try again.")}
                      </p>
                    </div>
                  ) : (
                    !remote &&
                    (failed || installation === 'override') &&
                    !initial && (
                      <div className="welcome-error" role="alert">
                        <p>
                          {installation === 'override'
                            ? uiText("Check the Hermes command selected for HQ.")
                            : failed === 'start'
                              ? uiText("Hermes didn’t start. Open setup to check your model and diagnose the connection.")
                              : failed && installation === 'missing'
                                ? uiText(ownBots
                                  ? "HQ couldn’t find Hermes. Choose “Set up Hermes” for installation help."
                                  : "HQ couldn’t find Hermes. Choose “I’m starting from scratch” for installation help.")
                                : uiText("HQ still can’t reach the gateway. Check that it’s running and try again.")}
                        </p>
                        {error && (
                          <details>
                            <summary>{uiText("Connection details")}</summary>
                            <p>{errorWords(error)}</p>
                          </details>
                        )}
                      </div>
                    )
                  )}
                  <div className="welcome-links">
                    {connecting && (pending || slow) && (
                      <button className="link" onClick={cancel}>
                        {uiText("Cancel connection")}
                      </button>
                    )}
                    {hq ? null : remote ? (
                      <button
                        className="link"
                        disabled={login ? busy : !!pending}
                        onClick={() => {
                          if (login) void connect('retry')
                          else {
                            if (connecting) cancel()
                            set({ gatewayOpen: 'reauth' })
                          }
                        }}
                      >
                        {login ? uiText("Try again") : uiText("Sign in again")}
                      </button>
                    ) : (
                      !initial && (
                        <>
                          {installed && !readOnly && (
                            <button className="link" data-guide disabled={busy} onClick={setup}>
                              {uiText("Set up Hermes")}
                            </button>
                          )}
                          {!readOnly && (
                            <button className="link" disabled={busy} onClick={() => void connect('retry')}>
                              {uiText("Try again")}
                            </button>
                          )}
                        </>
                      )
                    )}
                    <button className="link" onClick={() => openNative('gateway')}>
                      {uiText("Gateways")}
                    </button>
                    <button className="link" onClick={() => modal('hq2Guide')}>
                      {uiText("HQ 2 guide")}
                    </button>
                    {profile && (
                      <button
                        className="link"
                        disabled={busy}
                        onClick={() => openAgent('settings', undefined, profile)}
                      >
                        {uiText("Open local settings")}
                      </button>
                    )}
                  </div>
                  {!remote && !failed && installation !== 'override' && !pending && !initial && error && (
                    <div className="welcome-error">
                      <details>
                        <summary>{uiText("Connection details")}</summary>
                        <p>{errorWords(error)}</p>
                      </details>
                    </div>
                  )}
                </>
              )}
            </>
          )}
          {guide && profile && (
            <button
              className="welcome-settings link"
              disabled={busy}
              onClick={() => openAgent('settings', undefined, profile)}
            >
              <Settings2 size={15} /> {uiText("Open local settings")}
            </button>
          )}
        </div>
      </div>
      {upgrade && <HQ2Guide />}
      {local && (
        <Suspense
          fallback={
            <Dialog label="Hermes Agent" className="agent-dialog">
              <div className="progress">
                <Spinner />
              </div>
            </Dialog>
          }
        >
          <AgentHub key={local.id} bot={local} local />
        </Suspense>
      )}
    </main>
  )
}
