import { uiText } from '../shared/localization'
import { type usePluginNotices } from '../pluginUpdates'
import { openRail } from '../rail'
import { isHQ, isOpenClaw } from '../shared/availability'
import { openAgent, toast, useHQ, workProfile } from '../store'
import { navigationIcons } from './NavigationIcon'
import { useResource } from './ui'
import { openAddOns, useAddOnReminder } from '../addOns'
import { addOnHeadline, addOnTitle } from '../shared/addOns'

type Props = {
  open: boolean
  close: () => void
  addOns: ReturnType<typeof usePluginNotices>['addOns']
  groups: ReturnType<typeof usePluginNotices>['groups']
}

export function MoreUpdates({ open, close, groups, addOns }: Props) {
  const host = useHQ((s) => s.host)
  const online = useHQ((s) => s.status === 'online')
  const claw = isOpenClaw(host)
  const profile = claw ? workProfile() : undefined
  const active = open && online && !!host && !host.readOnly
  const { value } = useResource(async () => {
    if (!active) return
    if (profile) return window.hq.call('clawUpdates', { profile })
    const check = await window.hq.call('maintenanceCheck', { summary: true })
    return { gateway: check.available, plugins: [] }
  }, [active, profile])

  const app = host?.appUpdate
  const pending = active ? value : undefined
  const plugins = pending?.plugins ?? []
  const bots = host?.readOnly ? [] : groups
  const reminder = useAddOnReminder()
  const own = active && !claw ? reminder : undefined
  // One sheet updates every Bot's copy, so the separate rows step aside for it.
  const hq = active && !claw && !own ? addOns : []
  if (!own && !hq.length && !app && !pending?.gateway && !plugins.length && !bots.length) return null

  function action(
    id: string,
    icon: 'about' | 'status' | 'plugins',
    label: string,
    review: () => void,
    pluginNames?: string[],
  ) {
    const Icon = navigationIcons[icon]
    return (
      <div key={id} className="place-option">
        <button
          title={pluginNames?.join(', ') ?? label}
          aria-label={pluginNames && `${label}, ${pluginNames.length} available`}
          onClick={() => {
            close()
            review()
          }}
        >
          <Icon size={17} />
          <span className="ellipsis">{label}</span>
          {pluginNames && <small className="muted">{pluginNames.length}</small>}
        </button>
      </div>
    )
  }
  return (
    <section className="more-updates" aria-labelledby="more-updates-title">
      <h3 id="more-updates-title">{uiText("Updates available")}</h3>
      <div className="inset-group">
        {app === 'downloading' && <div role="status">{uiText("Downloading HQ update…")}</div>}
        {app === 'ready' &&
          action('app', 'about', 'Restart to update HQ…', () => {
            void window.hq.call('reviewAppUpdate', undefined).catch(toast)
          })}
        {pending?.gateway && !isHQ(host) &&
          (claw
            ? action('gateway', 'status', 'Update OpenClaw', () => openRail('openclaw:about'))
            : action('gateway', 'status', 'Update Hermes', () => openAgent('system', 'maintenance')))}
        {own && action('hq-add-ons', 'plugins', own.state.run && own.state.run.phase !== 'asking' && own.state.run.phase !== 'checking'
          ? addOnHeadline(own.state.run, uiText)
          : addOnTitle(own.state, uiText) ?? addOnHeadline(own.state.run!, uiText), () => void openAddOns())}
        {hq.map(bot => action('hq-' + bot.id, 'plugins', 'Update HQ add-on · ' + bot.name,
          () => openAgent('extensions', 'hq-updates', bot.id)))}
        {plugins.length > 0 &&
          action('plugins', 'plugins', 'Plugin updates', () => openRail('openclaw:plugins'), plugins)}
        {bots.map(({ bot, names }) =>
          action(
            'bot-' + bot.id,
            'plugins',
            'Plugin updates · ' + bot.name,
            () => openAgent('extensions', 'updates', bot.id),
            names,
          ),
        )}
      </div>
    </section>
  )
}
