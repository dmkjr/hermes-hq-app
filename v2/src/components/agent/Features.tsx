import { thisComputer } from '../../shared/computer'
import { uiText } from '../../shared/localization'
import { errorWords } from '../../shared/errorWords'
import { DashboardPages } from '../DashboardPages'
import { ConnectorHealth } from '../ConnectorHealth'
import { Shopping } from './Shopping'
import { lazy, Suspense, useRef, useState } from 'react'
import {
  Activity,
  Archive,
  AudioLines,
  Blocks,
  BookOpen,
  Brain,
  Cable,
  CircleUser,
  Clock3,
  Cpu,
  FileText,
  Globe,
  HardDrive,
  KeyRound,
  Layers,
  Link2,
  ListChecks,
  MessagesSquare,
  Network,
  Plug,
  Puzzle,
  Radio,
  ScrollText,
  Server,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  SquareTerminal,
  Stethoscope,
  Unplug,
  Users,
  WandSparkles,
  Webhook,
} from 'lucide-react'
import type { ModelOptionProvider } from '../../../vendor/hermes/gateway-contract.generated'
import { isSetupArea } from '../../shared/modelSetup'
import { matchWords, pretty, type AgentPage, modelLinks } from '../../shared/agent'
import { isHQ, isRemote } from '../../shared/availability'
import { compareProviders } from '../../shared/providerMenus'
import { modal, navigate, useHQ } from '../../store'
import { Button, copy, Feedback, Row, Section, Select, Spinner, useResource } from '../ui'
import type { FeatureProps } from './AgentHub'
import { modelReadiness } from '../ModelReadiness'
import { ModelTarget } from '../ModelControls'
import { InstallPlugin } from './InstallPlugin'
import { Conversation } from './Conversation'
import { AgentSearch } from './Config'
import { Inbox, Projects } from './Projects'
import { Refresh, useAction } from './Workspace'
import { Environment, PlatformSettings } from './Environment'
import { McpServers, PluginDetails } from './Extensions'
import { ChatCommands } from './ChatCommands'

import { Advanced } from './Advanced'
import { ProfileSettings } from './ProfileSettings'
import { CustomEndpoints, ProviderAccounts } from './ServiceSettings'
import { Maintenance } from './Maintenance'
import { GatewayLogs } from './GatewayLogs'
import { SafetyRules } from './SafetyRules'
import { UserDevice } from './UserDevice'
import { AgentMachines, MachinesRow } from './AgentMachines'
import { GatewayUsage } from './GatewayUsage'
import { HQUsage } from './HQUsage'
import { Logs, Analytics } from './Diagnostics'
import { Pairing, Webhooks } from './Messaging'
const ModelSetup = lazy(() => import('./models/ModelSetup'))
const modelIcons = {
  helpers: Layers,
  mixture: Network,
  fallbacks: ListChecks,
  delegation: Brain,
  routing: Network,
}
const Setup = lazy(() => import('./Setup'))

export function AgentFeatures({ page, ...props }: FeatureProps & { page: AgentPage }) {
  const hq = useHQ((s) => isHQ(s.host))
  const remote = useHQ((s) => isRemote(s.host))
  if (page === 'extensions' && !props.local && props.query === 'hq-updates')
    return (
      <Section title={'HQ add-ons · @' + props.bot.id}>
        <InstallPlugin
          key={props.bot.id + '/hq'}
          profile={props.bot.id}
          installed
          addOns
          maintenance={() => props.go('system', 'maintenance')}
          done={() => {}}
        />
      </Section>
    )
  if (page === 'extensions' && !props.local && props.query === 'updates')
    return (
      <Section title={'Plugins · @' + props.bot.id}>
        <InstallPlugin
          key={props.bot.id}
          profile={props.bot.id}
          installed
          maintenance={() => props.go('system', 'maintenance')}
          done={() => {}}
        />
      </Section>
    )
  if (page === 'extensions' && !props.local && props.query === 'pages')
    return <DashboardPages key={props.bot.id} profile={props.bot.id} />
  if (page === 'extensions' && !props.local && props.query === 'shopping')
    return <Shopping key={props.bot.id} {...props} />
  if (page === 'model' && !props.local && props.query === 'provider-accounts')
    return <ProviderAccounts key={props.bot.id} {...props} />
  if (page === 'model' && !props.local && props.query === 'custom-endpoints')
    return <CustomEndpoints key={props.bot.id} {...props} />
  if (page === 'model' && !props.local && isSetupArea(props.query))
    return (
      <Suspense
        fallback={
          <div className="progress">
            <Spinner />
          </div>
        }
      >
        <ModelSetup {...props} key={props.bot.id + props.query} area={props.query} />
      </Suspense>
    )
  if (props.query?.startsWith('field/') && ['model', 'keys', 'extensions', 'channels'].includes(page))
    return <Advanced {...props} />
  if (page === 'system' && props.query === 'maintenance')
    return <Maintenance key={props.bot.id} profile={props.bot.id} go={props.go} />
  if (page === 'system' && props.query === 'safety')
    return (
      <>
        {remote && <UserDevice key={props.bot.id} profile={props.bot.id} />}
        <SafetyRules
          key={props.bot.id + '/rules'}
          profile={props.bot.id}
          settings={remote ? undefined : () => props.go('settings', '#safety')}
        />
      </>
    )
  if (page === 'system' && props.query === 'gateway-usage')
    return hq ? <HQUsage profile={props.bot.id} /> : <GatewayUsage />
  if (page === 'system' && props.query === 'machines') return <AgentMachines protect={props.protect} />
  if (page === 'system' && props.query === 'logs')
    return remote ? <GatewayLogs key={props.bot.id} {...props} /> : <Logs {...props} />
  if (page === 'system' && props.query === 'usage') return <Analytics {...props} />
  if (page === 'channels' && props.query === 'pairing') return <Pairing {...props} />
  if (page === 'channels' && props.query === 'webhooks') return <Webhooks key={props.bot.id} {...props} />
  if (page === 'channels' && !props.query && remote)
    return (
      <Section title={'Messaging · @' + props.bot.id}>
        <Row
          icon={Radio}
          detail={uiText('Credentials, connections and platform settings')}
          action={() => props.go('channels', 'catalog')}
        >
          {uiText('Manage messaging platforms')}
        </Row>
        <Row icon={Link2} action={() => props.go('channels', 'pairing')}>
          {uiText('Direct message pairing')}
        </Row>
        <Row icon={Webhook} action={() => props.go('channels', 'webhooks')}>
          {uiText('Webhooks')}
        </Row>
      </Section>
    )
  if (props.local) {
    const go = props.go
    if (page === 'model')
      return (
        <Section title={uiText('Model selection')}>
          <Row icon={Cpu} action={() => go('setup', 'model')}>
            Model and provider setup
          </Row>
          <Row icon={Brain} action={() => go('settings', '#models')}>
            {uiText('Model settings')}
          </Row>
          <Row icon={Layers} action={() => go('settings', '#auxiliary')}>
            {uiText('Auxiliary models')}
          </Row>
          <Row icon={Network} action={() => go('model', 'field/moa.presets.default.reference_models')}>
            Mixture of agents
          </Row>
          <Row icon={ListChecks} action={() => go('model', 'field/fallback_providers')}>
            {uiText('Fallback providers')}
          </Row>
          <Row icon={ListChecks} action={() => go('model', 'field/delegation.fallback_providers')}>
            {uiText('Delegation fallbacks')}
          </Row>
        </Section>
      )
    if (page === 'channels' && !props.query)
      return (
        <Section title={uiText('Messaging')}>
          <Row icon={Radio} action={() => go('channels', 'catalog')}>
            {uiText('Manage messaging platforms')}
          </Row>
          <Row icon={Network} action={() => go('channels', 'field/gateway.profile_routes')}>
            {uiText('Messaging routes')}
          </Row>
          <Row icon={Link2} action={() => go('channels', 'pairing')}>
            {uiText('Direct message pairing')}
          </Row>
          <Row icon={Webhook} action={() => go('channels', 'webhooks')}>
            {uiText('Webhooks')}
          </Row>
          <Row icon={WandSparkles} action={() => go('setup', 'gateway')}>
            {uiText('Gateway setup')}
          </Row>
        </Section>
      )
    if (page === 'system')
      return (
        <Section title={uiText('Local diagnostics')}>
          <Row icon={Server} action={() => go('system', 'maintenance')}>
            {uiText('Gateway maintenance')}
          </Row>
          <Row icon={Activity} action={() => go('system', 'gateway-usage')}>
            {uiText('Gateway usage history')}
          </Row>
          <Row icon={Activity} action={() => go('system', 'usage')}>
            {uiText('Usage analytics')}
          </Row>
          <Row icon={Stethoscope} action={() => go('console', '>doctor')}>
            Hermes Doctor
          </Row>
          <Row icon={ScrollText} action={() => go('system', 'logs')}>
            {uiText('Logs')}
          </Row>
          <Row icon={Archive} action={() => go('console', 'backup')}>
            Backups
          </Row>
          <Row icon={Settings2} action={() => go('settings', '#system')}>
            System settings
          </Row>
        </Section>
      )
  }
  switch (page) {
    case 'profile':
      return <ProfileSettings {...props} />
    case 'projects':
      return <Projects {...props} />
    case 'inbox':
      return <Inbox {...props} />
    case 'activity':
    case 'session':
      return <Conversation {...props} activity={page === 'activity'} />
    case 'model':
      return <Models {...props} />
    case 'extensions':
      return props.query === 'health' ? (
        <ConnectorHealth {...props} />
      ) : props.query === 'mcp' || props.query?.startsWith('mcp/') ? (
        <McpServers key={props.bot.id} {...props} />
      ) : props.query?.startsWith('plugin/') ? (
        <PluginDetails {...props} />
      ) : (
        <Extensions {...props} />
      )
    case 'keys':
      return <Environment {...props} />
    case 'channels':
      return props.query ? <PlatformSettings key={props.bot.id} {...props} /> : <Channels {...props} />
    case 'system':
      return <System {...props} />
    case 'slash':
      return <ChatCommands {...props} />
    case 'setup':
      return (
        <Suspense
          fallback={
            <div className="progress">
              <Spinner />
            </div>
          }
        >
          <Setup {...props} />
        </Suspense>
      )
  }
  return null
}

function ProviderAccount({
  p,
  profile,
  reload,
  setup,
}: {
  p: ModelOptionProvider
  profile: string
  reload: () => void
  setup?: () => void
}) {
  const [mode, show] = useState<'save' | 'disconnect'>()
  const [confirm, type] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const action = useAction()
  const canSave = !!p.key_env && p.auth_type === 'api_key' && !p.is_user_defined
  const save = async () => {
    const apiKey = input.current?.value.trim()
    if (!apiKey) throw new Error('Enter your API key.')
    if (input.current) input.current.value = ''
    await window.hq.call('providerKey', { profile, action: 'save', slug: p.slug, apiKey })
    show(undefined)
    reload()
  }
  const disconnect = async () => {
    await window.hq.call('providerKey', { profile, action: 'disconnect', slug: p.slug, confirm })
    show(undefined)
    reload()
  }
  return (
    <>
      {p.warning && <p>{p.warning}</p>}
      <small>{[p.slug, p.auth_type && pretty(p.auth_type), p.key_env].filter(Boolean).join(' · ')}</small>
      {!!p.featured_models?.length && <p>{p.featured_models.slice(0, 5).join(' · ')}</p>}
      {action.feedback}
      {mode ? (
        <div className="agent-form">
          {mode === 'save' ? (
            <>
              <p>
                Save a {p.name} key with Hermes for <strong>@{profile}</strong>. This replaces any existing
                key. Bots with shared credentials may also be affected.
              </p>
              <input
                type="password"
                aria-label={p.name + ' API key'}
                placeholder={uiText('Paste an API key')}
                className="field"
                ref={input}
                autoComplete="new-password"
                autoFocus
                spellCheck={false}
                disabled={action.busy}
              />
            </>
          ) : (
            <>
              <p>
                {uiText('Disconnect')} {p.name} from <strong>@{profile}</strong>? Hermes removes the
                provider’s keys, sign-ins, and pooled credentials. This can affect other Bots that share
                sign-in.
              </p>
              <label>
                {uiText('Type')} <strong>{p.slug}</strong> to confirm
                <input
                  aria-label={uiText('Confirm provider to disconnect')}
                  className="field"
                  value={confirm}
                  spellCheck={false}
                  autoFocus
                  onChange={(e) => type(e.target.value)}
                />
              </label>
            </>
          )}
          <div className="agent-actions">
            <button
              className="secondary"
              disabled={action.busy}
              onClick={() => {
                show(undefined)
                type('')
                action.reset()
              }}
            >
              {uiText('Cancel')}
            </button>
            <button
              className="primary"
              disabled={action.busy || (mode === 'disconnect' && confirm !== p.slug)}
              onClick={() => void action.run(mode === 'save' ? save : disconnect)}
            >
              {action.busy ? <Spinner /> : mode === 'save' ? 'Save API key' : 'Confirm disconnect'}
            </button>
          </div>
        </div>
      ) : (
        <div className="agent-actions left">
          {canSave && (
            <button className="secondary" onClick={() => show('save')}>
              <KeyRound size={14} />
              {p.authenticated ? uiText('Replace API key') : 'Add API key'}
            </button>
          )}
          {setup && (
            <button className="secondary" onClick={setup}>
              <WandSparkles size={14} />
              {uiText('Provider setup')}
            </button>
          )}
          {p.authenticated && !p.is_user_defined && (
            <button className="secondary" onClick={() => show('disconnect')}>
              <Unplug size={14} />
              {uiText('Disconnect')}
            </button>
          )}
        </div>
      )}
    </>
  )
}

function Models({ bot, go, t, leave }: FeatureProps) {
  const remote = useHQ((s) => isRemote(s.host))
  const [q, type] = useState('')
  const models = useResource(
    () => window.hq.rpc(bot.id, 'model.options', { include_unconfigured: true, picker_usage: false }),
    [bot.id],
  )
  const providers = (models.value?.providers || [])
    .filter((p) => matchWords([p.name, p.slug, p.key_env, ...(p.models || [])].join(' '), q))
    .sort((a, b) => Number(!!b.authenticated) - Number(!!a.authenticated) || compareProviders(a, b))
  return (
    <>
      <div className="model-targets">
        <ModelTarget
          bot={{ ...bot, model: bot.model || models.value?.model || '' }}
          action={() => leave(() => modal('model', bot.id))}
        />
        {t && <ModelTarget bot={bot} t={t} action={() => leave(() => modal('model'))} />}
      </div>
      <Section title={uiText('Model settings')}>
        <Row icon={CircleUser} action={() => go('model', 'provider-accounts')}>
          {uiText('Provider accounts')}
        </Row>
        <Row icon={Server} action={() => go('model', 'custom-endpoints')}>
          {uiText('Custom endpoints')}
        </Row>
        <Row
          icon={Brain}
          detail={uiText('Default reasoning effort, service tier and context window')}
          action={() => go('settings', '#models')}
        >
          {uiText('Model & reasoning')}
        </Row>
        {modelLinks.map(([, target, name, detail]) => (
          <Row key={target} icon={modelIcons[target]} detail={detail} action={() => go('model', target)}>
            {name}
          </Row>
        ))}
      </Section>
      {!remote && (
        <>
          <Section title={uiText('Configuration fields')}>
            <Row icon={Layers} action={() => go('settings', '#auxiliary')}>
              {uiText('Auxiliary models')}
            </Row>
            <Row icon={ListChecks} action={() => go('model', 'field/fallback_providers')}>
              {uiText('Fallback providers')}
            </Row>
            <Row icon={ListChecks} action={() => go('model', 'field/delegation.fallback_providers')}>
              {uiText('Delegation fallbacks')}
            </Row>
          </Section>
          <Section title={uiText('Provider accounts')}>
            <Row
              icon={KeyRound}
              detail={uiText('Sign in, choose a provider, or configure a custom endpoint')}
              action={() => go('setup', 'model')}
            >
              Interactive model setup
            </Row>
            <Row icon={KeyRound} action={() => go('keys')}>
              {uiText('Keys & environment')}
            </Row>
            <Row icon={CircleUser} action={() => go('console', 'auth')}>
              Credential pools
            </Row>
          </Section>
        </>
      )}
      <div className="agent-filters">
        <AgentSearch label={uiText('Search providers and models')} value={q} change={type} />
        <Refresh label={uiText('providers')} refresh={models.reload} />
      </div>
      <Feedback {...models} />
      {models.value && !providers.length && <p className="agent-empty">{uiText('No matching providers.')}</p>}
      {!!providers.length && (
        <Section title={providers.length === 1 ? '1 provider' : providers.length + ' providers'}>
          {providers.map((p) => (
            <details className="agent-disclosure" key={p.slug}>
              <summary>
                {p.name}
                <small>
                  {[
                    p.is_current && 'Current',
                    p.authenticated && 'Connected',
                    p.total_models || p.models?.length
                      ? (p.total_models || p.models?.length) + ' models'
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </summary>
              <ProviderAccount
                p={p}
                profile={bot.id}
                reload={models.reload}
                setup={remote ? undefined : () => go('setup', 'model')}
              />
            </details>
          ))}
        </Section>
      )}
    </>
  )
}

function Extensions({ bot, leave, go, preferences }: FeatureProps) {
  const remote = useHQ((s) => isRemote(s.host))
  const [q, type] = useState('')
  const mcp = useResource(() => window.hq.rpc(bot.id, 'mcp.servers.status', {}), [bot.id])
  const plugins = useResource(() => window.hq.rpc(bot.id, 'plugins.list', {}), [bot.id])
  const filtered = (plugins.value?.plugins || []).filter((p) =>
    matchWords([p.name, p.key, p.version, p.enabled ? 'on enabled' : 'off disabled'].join(' '), q),
  )
  const servers = (mcp.value?.servers || []).filter((s) =>
    matchWords([s.name, s.transport, s.status, s.plugin].join(' '), q),
  )
  return (
    <>
      <Section>
        <Row
          icon={Blocks}
          detail={uiText('Connect an account or inspect its tools')}
          action={() => leave(() => modal('apps', bot.id))}
        >
          Apps & connectors
        </Row>
        <Row
          icon={Network}
          action={() => leave(() => modal('composio', bot.id))}
          detail={uiText('Connect a project and choose which Bots can use its apps')}
        >
          Composio
        </Row>
        <Row icon={Puzzle} action={() => go('extensions', 'hq-updates')}>
          {uiText('HQ add-on updates')}
        </Row>
        <Row
          icon={Puzzle}
          action={() => go('extensions', 'updates')}
          detail={uiText('Installed versions, updates and removal')}
        >
          {uiText('Plugin updates')}
        </Row>
        <Row
          icon={Puzzle}
          action={() => go('extensions', 'pages')}
          detail={uiText('Open dashboards supplied by installed plugins')}
        >
          {uiText('Plugin pages')}
        </Row>
        <Row
          icon={Activity}
          action={() => go('extensions', 'health')}
          detail={uiText('Check sign-in, failures and tool counts across Bots')}
        >
          {uiText('Connector health')}
        </Row>
        <Row
          icon={BookOpen}
          detail={uiText('Browse and enable this Bot’s skills')}
          action={() => leave(() => modal('skills', bot.id))}
        >
          {uiText('Skills')}
        </Row>
        <Row
          icon={ShieldCheck}
          detail={uiText('Enable toolsets and manage access to MCP servers')}
          action={() => preferences('Tools & permissions')}
        >
          {uiText('Tools & permissions')}
        </Row>
        {!remote && (
          <>
            <Row icon={Puzzle} action={() => go('settings', '#tools')}>
              Tool and extension settings
            </Row>
            <Row icon={SlidersHorizontal} action={() => go('setup', 'tools')}>
              Tools by platform
            </Row>
          </>
        )}
      </Section>
      <div className="agent-filters extension-filters">
        <AgentSearch label={uiText('Search plugins and servers')} value={q} change={type} />
        <Refresh
          label={uiText('extensions')}
          refresh={() => {
            mcp.reload()
            plugins.reload()
          }}
        />
      </div>
      <Feedback {...mcp} />
      <Section title={'MCP servers' + (mcp.value ? ' · ' + servers.length : '')}>
        {servers.map((s) => (
          <Row
            key={s.name}
            icon={Server}
            detail={[
              s.transport,
              s.plugin || s.source,
              s.tools + ' tools',
              s.needs_auth && 'Sign-in required',
            ]
              .filter(Boolean)
              .join(' · ')}
            right={<small>{pretty(s.status)}</small>}
          >
            {s.name}
          </Row>
        ))}
        {mcp.value && !servers.length && (
          <Row>{q ? uiText('No matching servers.') : 'No MCP servers configured.'}</Row>
        )}
        <Row
          icon={Plug}
          action={() => go('extensions', 'mcp')}
          detail={uiText('Browse the catalog, add a server, or test connections')}
        >
          {uiText('Manage MCP servers')}
        </Row>
        {!remote && (
          <Row icon={SquareTerminal} action={() => go('console', 'mcp')}>
            MCP commands
          </Row>
        )}
      </Section>
      <Feedback {...plugins} />
      <Section
        title={
          <span tabIndex={-1} data-setting-focus="Plugins">
            {'Plugins' + (plugins.value ? ' · ' + filtered.length : '')}
          </span>
        }
      >
        {!remote && (
          <Row
            icon={SquareTerminal}
            detail={uiText('Install, inspect, or manage plugin packages')}
            action={() => go('console', 'plugins')}
          >
            Plugin commands
          </Row>
        )}
        {!q && (
          <details className="agent-disclosure">
            <summary>{uiText('Install and update plugins')}</summary>
            <InstallPlugin
              key={bot.id}
              profile={bot.id}
              maintenance={() => go('system', 'maintenance')}
              done={() => {
                plugins.reload()
                mcp.reload()
              }}
            />
          </details>
        )}
        {plugins.value && !filtered.length && (
          <Row>{q ? 'No matching plugins.' : 'No plugins installed.'}</Row>
        )}
        {filtered.map((p) => {
          const id = p.key || p.name
          return (
            <details className="agent-disclosure" key={id}>
              <summary>
                {p.name}
                <small>
                  {p.enabled ? uiText('Enabled') : uiText('Disabled')}
                  {p.version ? ' · ' + p.version : ''}
                </small>
              </summary>
              <p>
                {[
                  p.tools != null && p.tools + ' tools',
                  p.hooks != null && p.hooks + ' hooks',
                  p.commands != null && p.commands + ' commands',
                ]
                  .filter(Boolean)
                  .join(' · ') || id}
              </p>
              {p.error && <p className="danger">{errorWords(p.error)}</p>}
              <div className="agent-actions left">
                <button className="secondary" onClick={() => go('extensions', 'plugin/' + id)}>
                  {uiText('Plugin settings')}
                </button>
                {!remote && (
                  <button
                    className="secondary"
                    onClick={() =>
                      go(
                        'console',
                        /^[\w.-]+(?:\/[\w.-]+)?$/.test(id)
                          ? '>plugins ' + (p.enabled ? 'disable ' : 'enable ') + id
                          : 'plugins',
                      )
                    }
                  >
                    {p.enabled ? 'Review disable command' : 'Review enable command'}
                  </button>
                )}
              </div>
            </details>
          )
        })}
      </Section>
      {!remote && (
        <Section title={uiText('More')}>
          <Row icon={BookOpen} action={() => go('console', 'skills')}>
            Skill installation and updates
          </Row>
          <Row icon={Layers} action={() => go('console', 'bundles')}>
            Skill bundles
          </Row>
          <Row icon={Clock3} action={() => go('console', 'curator')}>
            Skill curator
          </Row>
          <Row icon={Cable} action={() => go('console', 'hooks')}>
            Hooks
          </Row>
        </Section>
      )}
    </>
  )
}

function Channels({ bot, go, leave }: FeatureProps) {
  const local = useHQ((s) => thisComputer(s.host?.platform))
  const data = useResource(() => window.hq.call('gatewayInfo', { profile: bot.id }), [bot.id])
  return (
    <>
      <Section
        title={uiText('Messaging gateway')}
        action={<Refresh label={uiText('gateway')} refresh={data.reload} />}
      >
        <Row
          icon={Radio}
          detail={data.value?.version || uiText(local)}
          right={<small>{data.value?.status ? pretty(data.value.status) : 'No status'}</small>}
        >
          {bot.name}
        </Row>
        {(data.value?.platforms || []).map((p) => (
          <Row key={p.label} icon={MessagesSquare} right={<small>{pretty(p.state || 'Unknown')}</small>}>
            {pretty(p.label)}
          </Row>
        ))}
        {data.value && !data.value.platforms.length && <Row>{uiText('No messaging channels reported.')}</Row>}
      </Section>
      <Feedback {...data} />
      <Section title={uiText('Set up')}>
        <Row
          icon={Radio}
          detail={uiText('Credentials, required fields, advanced options, and availability')}
          action={() => go('channels', 'catalog')}
        >
          {uiText('Manage messaging platforms')}
        </Row>
        <Row
          icon={WandSparkles}
          detail={uiText('Telegram, Discord, Slack, and other supported platforms')}
          action={() => go('setup', 'gateway')}
        >
          Connect a messaging channel
        </Row>
        <Row
          detail={<code>hermes --profile {bot.id} gateway setup</code>}
          right={
            <Button
              plain
              icon={FileText}
              label={uiText('Copy setup command')}
              onClick={() => void copy('hermes --profile ' + bot.id + ' gateway setup')}
            />
          }
        >
          Set up messaging in Terminal
        </Row>
        <Row
          icon={Network}
          detail={uiText('Send matching messages to a specific Bot')}
          action={() => go('channels', 'field/gateway.profile_routes')}
        >
          {uiText('Messaging routes')}
        </Row>
        <Row icon={MessagesSquare} action={() => go('setup', 'whatsapp')}>
          WhatsApp
        </Row>
        <Row icon={SlidersHorizontal} action={() => go('settings', '#channels')}>
          Gateway and channel settings
        </Row>
        <Row icon={AudioLines} action={() => go('settings', '#voice')}>
          Voice and speech
        </Row>
      </Section>
      <Section title={uiText('Manage')}>
        <Row
          icon={Link2}
          detail={uiText('Inspect and approve pairing requests')}
          action={() => go('channels', 'pairing')}
        >
          {uiText('Direct message pairing')}
        </Row>
        <Row icon={Webhook} action={() => go('channels', 'webhooks')}>
          {uiText('Webhooks')}
        </Row>
        <Row icon={Users} action={() => go('setup', 'peer')}>
          Peer gateways
        </Row>
        <Row icon={Clock3} action={() => leave(() => navigate('jobs', bot.id))}>
          {uiText('Manage jobs')}
        </Row>
        <Row icon={SquareTerminal} action={() => go('setup', 'gateway-help')}>
          Gateway commands
        </Row>
      </Section>
    </>
  )
}

function System({ bot, go }: FeatureProps) {
  const host = useHQ((s) => s.host)
  const remote = isRemote(host)
  const [days, period] = useState(7)
  const data = useResource(
    async () => (remote ? undefined : window.hq.call('gatewayInfo', { profile: bot.id })),
    [bot.id, remote],
  )
  const stats = useResource(() => window.hq.rpc(bot.id, 'insights.get', { days }), [bot.id, days])
  const setup = useResource(() => modelReadiness(bot.id), [bot.id])
  return (
    <>
      <Section
        title={remote ? host?.gatewayName : uiText(thisComputer(host?.platform))}
        action={
          <Refresh
            label={uiText('status')}
            refresh={() => {
              stats.reload()
              data.reload()
              setup.reload()
            }}
          />
        }
      >
        {remote && (
          <Row
            icon={SlidersHorizontal}
            action={() => go('settings')}
            detail={uiText('Change any Hermes setting for this Bot')}
          >
            {uiText('Advanced settings')}
          </Row>
        )}
        {!remote && (
          <>
            <Row icon={HardDrive} detail={host?.machine} right={<small>HQ Bot {host?.version}</small>}>
              {host?.platform === 'darwin' ? 'macOS' : host?.platform} {host?.system}
            </Row>
            <Row
              icon={Server}
              detail={data.value?.version || uiText('Version unavailable')}
              right={<small>{data.value?.status && pretty(data.value.status)}</small>}
              action={() => go('channels')}
            >
              Hermes gateway
            </Row>
          </>
        )}
        <Row
          icon={WandSparkles}
          action={() => (remote ? go('model') : go('setup'))}
          detail={setup.value?.provider}
          right={
            setup.value && (
              <small>
                {setup.value.ready
                  ? uiText('Ready')
                  : setup.value.configured
                    ? uiText('Configured')
                    : 'Check setup'}
              </small>
            )
          }
        >
          Bot setup
        </Row>
      </Section>
      {!remote && <Feedback {...data} />}
      <Feedback {...setup} />
      <Row icon={Server} action={() => go('system', 'maintenance')}>
        {uiText('Gateway maintenance')}
      </Row>
      <Row icon={ShieldCheck} action={() => go('system', 'safety')}>
        {uiText('Tool rules')}
      </Row>
      <MachinesRow open={() => go('system', 'machines')} />
      <Row icon={Activity} action={() => go('system', 'gateway-usage')}>
        {uiText('Gateway usage history')}
      </Row>
      {remote && (
        <Row icon={ScrollText} action={() => go('system', 'logs')}>
          {uiText('Recent logs')}
        </Row>
      )}
      <Section
        title={uiText('Activity')}
        action={
          <Select
            label={uiText('Insights period')}
            value={String(days)}
            options={[
              [7, 'Last 7 days'],
              [30, 'Last 30 days'],
              [90, 'Last 90 days'],
            ].map(([n, label]) => [String(n), String(label)])}
            change={(s) => period(Number(s))}
          />
        }
      >
        {!remote && (
          <Row
            icon={Activity}
            detail={uiText('Daily tokens, costs, models, tools, and skills')}
            action={() => go('system', 'usage')}
          >
            {uiText('Usage analytics')}
          </Row>
        )}
        {stats.value && (
          <Row icon={Activity} detail={stats.value.sessions.toLocaleString() + ' conversations'}>
            {stats.value.messages.toLocaleString()} messages
          </Row>
        )}
      </Section>
      <Feedback {...stats} />
      {!remote && (
        <>
          <Section title={uiText('Setup and commands')}>
            <Row icon={WandSparkles} action={() => go('setup')}>
              {uiText('Interactive setup')}
            </Row>
            <Row icon={SquareTerminal} action={() => go('console')}>
              {uiText('Hermes Console')}
            </Row>
          </Section>
          <Section title={uiText('Maintenance')}>
            <Row
              icon={Stethoscope}
              detail={uiText('Review and run the built-in diagnostics')}
              action={() => go('console', '>doctor')}
            >
              Hermes Doctor
            </Row>
            <Row icon={ScrollText} action={() => go('system', 'logs')}>
              {uiText('Logs')}
            </Row>
            <Row icon={Archive} action={() => go('console', 'backup')}>
              Backups
            </Row>
            <Row icon={Users} action={() => go('console', 'profile')}>
              Profiles
            </Row>
            <Row icon={Globe} action={() => go('settings', '#browser')}>
              {uiText('Web & computer')}
            </Row>
            <Row icon={FileText} action={() => go('settings', '#sessions')}>
              {uiText('Conversations & storage')}
            </Row>
            <Row icon={Settings2} action={() => go('settings', '#system')}>
              System settings
            </Row>
            <Row icon={SquareTerminal} action={() => go('setup', 'help')}>
              Command-line reference
            </Row>
          </Section>
        </>
      )}
    </>
  )
}
