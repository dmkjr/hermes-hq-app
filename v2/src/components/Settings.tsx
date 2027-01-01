import { DiagnosticsDialog } from './Diagnostics'
import { normalVersion } from '../shared/hermesUpdate'
import { thisComputer, keysHere } from '../shared/computer'
import { uiText } from '../shared/localization'
import { allowance, planLeft, spentLine, usageBarsKey, usageDirection } from '../shared/allowance'
import { Background } from './Background'
import { forgetPicture } from '../wallpaper'
import { clearBackgrounds } from '../shared/wallpaper'
import { isNousSlug } from '../shared/usageLimits'
import { useUsage, useUsageProfile } from './useUsage'
import { jobsBadgeClear, jobsBadgeKey } from '../shared/jobAttention'
import { kanbanKey, kanbanMode, railAvailable } from '../shared/rail'
import { hqLinks, interfaceFonts, textSizes } from '../shared/desktop'
import { suggestMessageKey } from '../shared/promptSuggestion'
import { GatewayDirectory } from './Gateways'
import { bulkToolsets, sortedToolsets, toolSortKey } from '../shared/gatewayTools'
import { canOpenAgent, canOpenWork, canUseMicrophone, clawLook, engineName, isHQ, isRemote, isOpenClaw } from '../shared/availability'
import {
  autoReadKey,
  readsAloud,
  gatewayVoiceEnabled,
  memoSpeed,
  memoSpeedKey,
  micKey,
  replyKey,
} from '../shared/voicePreferences'
import { Vault } from './agent/Vault'
import { Billing } from './Billing'
import { ProviderDetails } from './UsageMeter'
import { AccountOffer } from './AccountOffer'
import { ToolOptions } from './agent/ServiceSettings'
import { EngineSetting } from './LiveVoice'
import { SpeechToTextSettings } from './SpeechToText'
import { liveEngines } from '../shared/liveVoice'
import { MacAccessSettings } from './MacAccess'
import { MacPushSettings } from './MacPushSettings'
import { AddOnReminder, RestartChoice } from './AddOnSheet'
import { MenuBarSettings } from './MenuBarSettings'
import { NotificationsBlocked, useNotificationAccess } from './NotificationAccess'
import { PhoneSettings } from './PhoneSettings'
import { ClawWordSettings, WordSettings } from './WordSettings'
import { AudioCheck } from './AudioCheck'
import { VoiceDiagnostics } from './VoiceDiagnostics'
import { VoiceHelp } from './VoiceHelp'
import { Fragment, useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  ArrowUpRight,
  Boxes,
  ChevronRight,
  Copy,
  Cpu,
  Grid2X2Plus,
  HardDrive,
  Keyboard,
  Monitor,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react'
import {
  cueVolume,
  playCompletionSound,
  completionChoices,
  completionSound,
  changeCue,
} from '../completionSound'
import { CheckIns } from './CheckIns'
import { DictationShortcut } from './DictationShortcut'
import { SyncSettings } from './SyncSettings'
import { TileModelSettings } from './TileModels'
import { categories, type Category } from '../shared/notifications'
import { MessageStyle, ThemePicker } from './MacTheme'
import { DesktopThemes } from './DesktopThemes'
import { GatewayThemeRows } from './GatewayTheme'
import { resetTheme } from '../shared/macTheme'
import { PageActionSettings } from './PageActionField'
import { MacAppearance } from './MacAppearance'
import { usePluginNotices } from '../pluginUpdates'
import {
  get,
  openAgent,
  modal,
  openOutside,
  pref,
  toast,
  useHQ,
  toggle,
  type Preferences,
  type SettingsTab,
} from '../store'
import { defaultAttachmentMB } from '../shared/attachmentLimit'
import { swatches } from '../shared/types'
import {
  Button,
  Dialog,
  Feedback,
  Row,
  Section,
  Select,
  Spinner,
  Toggle,
  copy,
  useMedia,
  useResource,
} from './ui'
import { ChatPlacement } from './BotChats'
import { UserFace } from './Face'
import { NewChatKeys } from './ChatKeys'
import { Backup } from './Backup'
import { GatewayBackup } from './GatewayBackup'
import { HQImport } from './HQImport'
import { HQPhones } from './HQPhones'
import { HQBackup } from './HQBackup'
import { HQStartup } from './HQStartup'
import { WhatsNew } from './WhatsNew'
import { BuildNotes } from './BuildNotes'
import { buildNotes } from '../buildNotes'
import { WordFixes } from './WordFixes'
import { sendMode } from '../store'
import { availableMode } from '../shared/busyMode'
import { VoiceSelector } from './Inspector'
import type { FeatureProps } from './agent/AgentHub'
import { changeCapabilities, changeCapability } from './Skills'
import { fill } from '../shared/modelFallback'

function Switch({
  title,
  field,
  detail,
  disabled,
}: {
  title: string
  field:
    | 'restoreBrowserTabs'
    | 'rememberBrowserLogins'
    | 'openBotPages'
    | 'linkPreviews'
    | 'richCards'
    | 'readableThoughts'
    | 'suggestPreviews'
    | 'showSteps'
    | 'offlineChats'
    | 'keepSteps'
    | 'spellcheck'
    | 'commandSend'
    | 'notifications'
    | 'showBody'
    | 'railUsage'
    | 'replyPeek'
    | 'outsideAlerts'
    | 'compact'
  detail?: string
  disabled?: boolean
}) {
  const on = useHQ((s) => s.prefs[field])
  return (
    <Row
      detail={detail}
      right={
        <Toggle
          label={uiText(title)}
          disabled={disabled}
          on={on}
          change={(value) => pref({ [field]: value })}
        />
      }
    >
      {title}
    </Row>
  )
}
type PageProps = FeatureProps & { tab: SettingsTab; focus?: string }

const attachmentOptions = Array.from({ length: defaultAttachmentMB }, (_, index): [string, string] => [
  String(index + 1),
  index + 1 + ' MB',
])
const launchOptions: [NonNullable<Preferences['launchPage']>, string][] = [
  ['chat', 'Chat'],
  ['sessions', 'Sessions'],
  ['tasks', 'Tasks'],
  ['inbox', 'Inbox'],
  ['jobs', 'Jobs'],
  ['last', 'Last page'],
]
// HQ's own Bots have no bill of their own and no plugins.
const gatewayAlerts = new Set<Category>(['billing', 'plugins'])
const hermesOnlyAlerts = new Set<Category>(['groups', 'computer', 'tasks', 'inbox'])
let cachedTimeZones: string[] | undefined
function timeZones() {
  return (cachedTimeZones ??= Intl.supportedValuesOf('timeZone'))
}

function General({ leave, bot, go }: PageProps) {
  const notices = usePluginNotices()
  const p = useHQ(
      useShallow((s) => ({
        launchPage: s.prefs.launchPage,
        avatar: s.prefs.avatar,
        displayName: s.prefs.displayName,
        skipIntroSplash: s.prefs.skipIntroSplash,
        checkPlugins: s.prefs.checkPlugins,
        language: s.prefs.language,
        timezone: s.prefs.timezone,
      })),
    ),
    host = useHQ((s) => s.host)
  const restart = host && host.hardware !== host.startupHardware
  const [busy, wait] = useState(false)
  const hardware = async (enabled: boolean) => {
    try {
      wait(true)
      await window.hq.call('hardware', { enabled })
    } catch (e) {
      toast(e)
    } finally {
      wait(false)
    }
  }
  const zones = timeZones()
  const allowedLaunch = launchOptions.filter(
    ([id]) => id === 'chat' || id === 'last' || canOpenWork(host, id),
  )
  const launchValue = allowedLaunch.some(([id]) => id === p.launchPage) ? p.launchPage! : 'chat'
  return (
    <>
      <GatewayDirectory />
      {notices.count > 0 && (
        <Section title={uiText('Plugin updates available')}>
          {notices.groups.map(({ bot: target, names }) => (
            <Row
              key={target.id}
              detail={names.join(', ')}
              action={() =>
                target.id === bot.id
                  ? go('extensions', 'updates')
                  : leave(() => openAgent('extensions', 'updates', target.id))
              }
            >
              {uiText('Review updates for %@').replace('%@', () => target.name)}
            </Row>
          ))}
          {notices.badgeCount > 0 && (
            <Row
              action={notices.dismiss}
              detail={uiText('Hidden until you check for plugin updates manually.')}
            >
              {uiText('Dismiss plugin update badge')}
            </Row>
          )}
        </Section>
      )}
      <Section title={uiText('Local profile')}>
        <Row
          settingFocus="My profile"
          action={() => leave(() => modal('profile'))}
          right={<ChevronRight size={16} />}
        >
          <span className="profile-row">
            <UserFace src={p.avatar} size={36} />
            <span>
              {p.displayName || host?.name || uiText('My profile')}
              <small>{uiText('Edit your name and photo on this Mac.')}</small>
            </span>
          </span>
        </Row>
      </Section>
      <Section title={uiText('Startup')}>
        {isHQ(host) && host?.ownBots && <HQStartup />}
        <Row
          detail={uiText('An unfinished new chat opens first.')}
          right={
            <Select
              label={uiText('Open at launch')}
              value={launchValue}
              options={allowedLaunch.map(([id, label]) => [id, uiText(label)])}
              change={(value) => pref({ launchPage: value as typeof p.launchPage })}
            />
          }
        >
          {uiText('Open at launch')}
        </Row>
        <Row
          right={
            <Toggle
              label={uiText('Show intro at launch')}
              on={!p.skipIntroSplash}
              change={(show) => pref({ skipIntroSplash: !show })}
            />
          }
        >
          {uiText('Show intro at launch')}
        </Row>
        {!isOpenClaw(host) && (
          <Row
            detail={uiText('List available updates for this gateway without installing them.')}
            right={
              <Toggle
                label={uiText('Check plugins at launch')}
                on={p.checkPlugins !== false}
                change={(checkPlugins) => pref({ checkPlugins })}
              />
            }
          >
            {uiText('Check plugins at launch')}
          </Row>
        )}
      </Section>
      <Section title={uiText('Language and region')}>
        <Row
          right={
            <Select
              label={uiText('Date language')}
              value={p.language}
              change={(language) => pref({ language })}
              options={[
                ['', uiText('Follow system')],
                ['en-US', uiText('English (US)')],
                ['en-GB', uiText('English (UK)')],
                ['de', 'Deutsch'],
                ['es', 'Español'],
                ['fr', 'Français'],
                ['it', 'Italiano'],
                ['pt-BR', 'Português'],
                ['ja', '日本語'],
                ['ko', '한국어'],
                ['zh', '中文'],
              ]}
            />
          }
        >
          {uiText('Date language')}
        </Row>
        <Row
          detail={
            isOpenClaw(host)
              ? uiText('Dates and times on this Mac.')
              : uiText('Dates and times on this Mac. Hermes keeps its own job schedule.')
          }
          right={
            <Select
              label={uiText('Time zone')}
              value={p.timezone}
              change={(timezone) => pref({ timezone })}
              options={[['', uiText('System default')], ...zones]}
            />
          }
        >
          {uiText('Time zone')}
        </Row>
      </Section>
      <Section title={uiText('Attachments')}>
        <Row
          detail={uiText(
            'For every Bot on this Mac. The default is 100 MB. Clipboard, image and group limits can be lower.',
          )}
          right={
            <Select
              label={uiText('Largest attachment')}
              value={String(host?.attachmentLimitMB ?? defaultAttachmentMB)}
              options={attachmentOptions}
              change={(value) => void window.hq.call('attachmentLimit', { mb: Number(value) }).catch(toast)}
            />
          }
        >
          {uiText('Largest attachment')}
        </Row>
      </Section>
      <Section title={uiText('Troubleshooting')}>
        <Row
          right={
            <Toggle
              disabled={busy || !host}
              on={host?.hardware ?? true}
              change={(value) => void hardware(value)}
              label={uiText('Hardware acceleration')}
            />
          }
          detail={
            restart
              ? uiText('Restart HQ Bot to apply this change.')
              : uiText('Applies to every HQ Bot window after restart.')
          }
        >
          {uiText('Hardware acceleration')}
        </Row>
        {restart && (
          <Row action={() => leave(() => void window.hq.call('relaunch', undefined))}>
            {uiText('Restart HQ Bot')}
          </Row>
        )}
      </Section>
    </>
  )
}
function platformName(platform?: string) {
  if (platform === 'darwin') return 'macOS'
  if (platform === 'win32') return 'Windows'
  if (platform === 'linux') return 'Linux'
  return platform
}
function Voice({ bot, focus, go, preferences }: PageProps) {
  const host = useHQ((s) => s.host)
  const localVoice = uiText(host?.platform === 'darwin' ? 'Continue with Mac voice' : 'Continue with local voice')
  const phone = focus === 'Phone calls'
  const showPhone = (open: boolean) => preferences('Voice & microphone', open ? 'Phone calls' : undefined)
  const useMacKeys = useHQ((s) => s.host?.platform === 'darwin')
  const p = useHQ(
    useShallow((s) => ({
      microphone: s.prefs.microphone,
      gatewayTranscription: s.prefs.gatewayTranscription,
      recognition: s.prefs.recognition,
      micMode: s.prefs.appearance[micKey],
      memoOnRelease: s.prefs.memoOnRelease,
      memoTranscription: s.prefs.memoTranscription,
      memoSpeed: memoSpeed(s.prefs.appearance[memoSpeedKey]),
      readsAloud: readsAloud(s.prefs),
      gatewayVoice: gatewayVoiceEnabled(s.prefs),
      recoverSpeech: s.prefs.recoverSpeech,
    })),
  )
  const remote = useHQ((s) => isRemote(s.host))
  const [devices, load] = useState<MediaDeviceInfo[]>([])
  const readOnly = useHQ((s) => s.host?.readOnly)
  const claw = useHQ((s) => isOpenClaw(s.host))
  const hq = useHQ((s) => isHQ(s.host))
  const enabled = useHQ((s) => canUseMicrophone(s.host, s.prefs))
  const [help, showHelp] = useState(false)
  const [checking, check] = useState(false)
  const [report, reportStatus] = useState('')
  async function diagnostics() {
    check(true)
    reportStatus('')
    try {
      const status = await window.hq.call('speechStatus', { profile: bot.id })
      const engines = status.engines
        .filter((engine) => engine.available)
        .map(({ id }) => (Object.hasOwn(liveEngines, id) ? liveEngines[id as keyof typeof liveEngines] : id))
      reportStatus(
        engines.length
          ? 'Available live voice engines · ' + engines.join(', ')
          : 'No live voice engine reported. Standard dictation and playback are separate.',
      )
    } catch {
      reportStatus('Couldn’t check live voice. Check your connection and the gateway’s voice settings.')
    } finally {
      check(false)
    }
  }
  const diagnosticsRow = (
    <Row
      label={uiText('Voice Diagnostics')}
      action={() => preferences('Voice & microphone', 'Voice Diagnostics')}
      detail={uiText(
        'Test the microphone, playback and transcription, and copy what macOS reports about audio.',
      )}
    >
      {uiText('Voice Diagnostics')}
    </Row>
  )
  const missing = !!p.microphone && !devices.some((d) => d.deviceId === p.microphone)
  useEffect(() => {
    if (!enabled) return
    const list = () =>
      void navigator.mediaDevices
        ?.enumerateDevices()
        .then((items) =>
          load(items.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default')),
        )
        .catch(() => {})
    list()
    navigator.mediaDevices?.addEventListener('devicechange', list)
    return () => navigator.mediaDevices?.removeEventListener('devicechange', list)
  }, [enabled])
  if (focus === 'Voice Diagnostics')
    return (
      <VoiceDiagnostics
        profile={bot.members ? 'default' : bot.id}
        back={() => preferences('Voice & microphone')}
      />
    )
  if (!bot.members && !claw && phone) return <PhoneSettings profile={bot.id} back={() => showPhone(false)} />
  return (
    <>
      {!claw && !readOnly && (
        <Section title={uiText('Voice input')}>
          <Row
            detail={
              remote
                ? uiText(
                    'Enable recording on this gateway. Dictation and transcription send audio to its speech service.',
                  )
                : uiText(
                    'Send recordings to the gateway for transcription instead of using the local Hermes installation.',
                  )
            }
            right={
              <Toggle
                label={uiText('Gateway transcription')}
                on={!!p.gatewayTranscription}
                change={(gatewayTranscription) =>
                  pref({
                    gatewayTranscription,
                    gatewayFallback: false,
                    ...(!gatewayTranscription && p.recognition === 'gateway'
                      ? {
                          recognition: 'clip' as const,
                          appearance: { ...get().prefs.appearance, 'hq.voice.liveWords': false },
                        }
                      : {}),
                  })
                }
              />
            }
          >
            {uiText('Gateway transcription')}
          </Row>
          {!bot.members && <SpeechToTextSettings bot={bot} />}
          {canOpenAgent(host, 'settings') && (
            <Row
              label={uiText('Speech to text')}
              action={() => go('settings', '#voice')}
              detail={uiText('Provider, model and language Hermes uses for voice messages and dictation.')}
            >
              {uiText('Speech to text')}
            </Row>
          )}
          <WordSettings remote={remote} />
          {!bot.members && <EngineSetting bot={bot} />}
          {!bot.members && (
            <Row
              label={uiText('How Voice Works')}
              action={() => showHelp(true)}
              detail={uiText('Talking with a bot, voice memos, and what to do when a conversation pauses.')}
            >
              {uiText('How Voice Works')}
            </Row>
          )}
        </Section>
      )}
      {claw && enabled && (
        <Section title={uiText('Voice input')}>
          <ClawWordSettings />
          <Row
            label={uiText('How Voice Works')}
            action={() => showHelp(true)}
            detail={uiText('Talking with a bot, voice memos, and what to do when a conversation pauses.')}
          >
            {uiText('How Voice Works')}
          </Row>
        </Section>
      )}
      {help && <VoiceHelp name={bot.name} close={() => showHelp(false)} />}
      {!claw && !bot.members && (
        <Section title={uiText('Calling')}>
          <Row
            label={uiText('Phone calls')}
            action={() => showPhone(true)}
            detail={uiText('samplehost account, number, assistant, recording and call history.')}
          >
            {uiText('Phone calls')}
          </Row>
        </Section>
      )}
      {enabled && (
        <Section title={uiText('Recording')}>
          <Row
            right={
              <Select
                label={uiText('Microphone')}
                value={p.microphone}
                change={(microphone) => pref({ microphone })}
                options={[
                  ['', uiText('System default')],
                  ...(missing ? [[p.microphone, 'Saved microphone unavailable'] as [string, string]] : []),
                  ...devices.map((d, i): [string, string] => [
                    d.deviceId,
                    d.label || 'Microphone ' + (i + 1),
                  ]),
                ]}
              />
            }
          >
            {uiText('Microphone')}
          </Row>
          <Row
            detail={uiText('Dictation puts words in your draft. A voice memo keeps the recording.')}
            right={
              <Select
                label={uiText('Microphone button')}
                value={p.micMode === 'memo' ? 'memo' : 'dictate'}
                options={[
                  ['dictate', uiText('Dictate')],
                  ['memo', uiText('Voice memo')],
                ]}
                change={(mode) => pref({ appearance: { ...get().prefs.appearance, [micKey]: mode } })}
              />
            }
          >
            {uiText('Microphone button')}
          </Row>
          <DictationShortcut mac={useMacKeys} />
          <Row
            detail={uiText('A short tap records hands-free. A draft always waits for you to send it.')}
            right={
              <Toggle
                label={uiText('Send memo on release')}
                on={p.memoOnRelease !== false}
                change={(memoOnRelease) => pref({ memoOnRelease })}
              />
            }
          >
            {uiText('Send memo on release')}
          </Row>
          <Row
            detail={uiText('You can change this for each memo before recording.')}
            right={
              <Toggle
                label={uiText('Include memo transcript')}
                on={p.memoTranscription !== false}
                change={(memoTranscription) => pref({ memoTranscription })}
              />
            }
          >
            {uiText('Include memo transcript')}
          </Row>
        </Section>
      )}
      {enabled && (
        <>
          <WordFixes />
          <p className="settings-note">
            {uiText(
              'Corrections apply to new dictation, memo transcripts and voice chat. They sync when you turn on library sync.',
            )}{' '}
            {uiText(
              'Words you fix in a voice memo before you send it are kept here, and written that way the next time you speak. Your Bots’ names, Hermes and Claude Code are always spelled right in live words, and “uh” and “um” are left out.',
            )}
          </p>
        </>
      )}
      <Section title={uiText('Speaking voice for %@').replace('%@', () => bot.name)}>
        <Row
          detail={uiText(
            'Read new replies in the active chat. Playback stops when you switch chats, send a message or hide the window.',
          )}
          right={
            <Toggle
              label={uiText('Read replies aloud')}
              on={p.readsAloud}
              change={(on) => pref({ appearance: { ...get().prefs.appearance, [autoReadKey]: on } })}
            />
          }
        >
          {uiText('Read replies aloud')}
        </Row>
        <Row
          right={
            <Select
              label={uiText('Memo playback speed')}
              value={String(p.memoSpeed)}
              options={[0.75, 1, 1.5, 2].map((n) => [String(n), n + '×'])}
              change={(value) =>
                pref({ appearance: { ...get().prefs.appearance, [memoSpeedKey]: Number(value) } })
              }
            />
          }
        >
          {uiText('Memo playback speed')}
        </Row>
        {!claw && !readOnly && (
          <Row
            detail={uiText(
              'Send text to this Bot’s speech service for Read aloud, automatic readings and voice chat.',
            )}
            right={
              <Toggle
                label={uiText('Gateway speech')}
                on={p.gatewayVoice}
                change={(gatewaySpeech) =>
                  pref({
                    gatewaySpeech,
                    appearance: { ...get().prefs.appearance, [replyKey]: gatewaySpeech ? 'computer' : 'iphone' },
                  })
                }
              />
            }
          >
            {uiText('Gateway speech')}
          </Row>
        )}
        {p.gatewayVoice && !claw && !readOnly && (
          <Row
            detail={uiText(
              'Request one sentence at a time. If gateway playback fails, continue from that sentence with a local voice.',
            )}
            right={
              <Toggle
                label={localVoice}
                on={p.recoverSpeech !== false}
                change={(recoverSpeech) => pref({ recoverSpeech })}
              />
            }
          >
            {localVoice}
          </Row>
        )}
        <VoiceSelector profile={bot.id} hint />
      </Section>
      <p className="settings-note">
        {uiText('The voice and speed apply to %@ on this Mac.').replace('%@', () => bot.name)}
        {!claw && ' ' + uiText('Gateway voices use the Bot’s configuration.')}
      </p>
      {!claw && (
        <Section title={uiText('Diagnostics')}>
          {enabled && <AudioCheck key={p.microphone} device={p.microphone} />}
          <Row
            label={uiText('Check live voice')}
            action={checking ? undefined : () => void diagnostics()}
            detail={report}
            right={checking ? <Spinner /> : <RefreshCw size={16} />}
          >
            {uiText('Check live voice')}
          </Row>
          {diagnosticsRow}
        </Section>
      )}
      {claw && enabled && <Section title={uiText('Diagnostics')}>{diagnosticsRow}</Section>}
      {claw && !hq ? (
        <Section title="OpenClaw">
          <Row action={() => go('system', 'speech')}>{uiText('OpenClaw voice and speech')}</Row>
        </Section>
      ) : null}
    </>
  )
}
function AppearanceTab(props: PageProps) {
  const p = useHQ(
    useShallow((s) => ({
      theme: s.prefs.theme,
      accent: s.prefs.accent,
      highContrastPref: s.prefs.appearance['hqn.theme.highContrast'],
      chatStyle: s.prefs.chatStyle,
      interfaceStyle: s.prefs.interfaceStyle,
      jobsBadge: jobsBadgeClear(s.prefs.appearance[jobsBadgeKey]),
      kanban: kanbanMode(s.prefs),
      sessionStrip: s.prefs.appearance['hqn.sessionStrip'],
      fileBrowser: s.prefs.appearance['hqn.fileBrowser'],
      hideChatIntro: s.prefs.hideChatIntro,
      hideChatTips: s.prefs.hideChatTips,
      toolbar: s.prefs.toolbar,
      usageDir: usageDirection(s.prefs.appearance[usageBarsKey]),
    })),
  )
  const claw = useHQ((s) => isOpenClaw(s.host))
  const look = useHQ((s) => clawLook(s.host))
  const hasThemes = useHQ((s) => s.host?.clawCatalogs?.themes)
  const systemContrast = useMedia('(prefers-contrast: more)')
  const boardAvailable = useHQ((s) => railAvailable('board', s.host))
  const macAppearance = useHQ((s) => s.host?.platform === 'darwin')
  const highContrast = systemContrast || (p.highContrastPref ?? p.chatStyle?.contrast) === true
  const { jobsBadge } = p
  return (
        <>
          <Section title={uiText('Theme and color')}>
            <Row
              right={
                <Select
                  label={uiText('Theme')}
                  value={p.theme}
                  change={(theme) => pref({ theme: theme as Preferences['theme'] })}
                  options={[
                    ['system', uiText('Follow system')],
                    ['light', uiText('Light')],
                    ['dark', uiText('Dark')],
                  ]}
                />
              }
            >
              {uiText('Theme')}
            </Row>
            <Row
              right={
                <span className="accent-select">
                  <i />
                  <Select
                    label={uiText('Accent color')}
                    value={p.accent}
                    change={(accent) => pref({ accent })}
                    options={[
                      ['bot', uiText('Bot color')],
                      ['theme', uiText('Theme accent')],
                      ...Object.entries(swatches).map(([name, value]): [string, string] => [value, name]),
                    ]}
                  />
                </span>
              }
            >
              {uiText('Accent color')}
            </Row>
            <ThemePicker claw={look} />
            {look && hasThemes && <GatewayThemeRows key={props.bot.id} profile={props.bot.id} />}
            <Row
              detail={systemContrast ? uiText('Increase Contrast is on in system settings.') : undefined}
              right={
                <Toggle
                  label={uiText('Increase contrast')}
                  on={highContrast}
                  disabled={systemContrast}
                  change={(contrast) =>
                    pref({
                      appearance: { ...get().prefs.appearance, 'hqn.theme.highContrast': contrast },
                      chatStyle: { ...p.chatStyle, contrast: undefined },
                    })
                  }
                />
              }
            >
              {uiText('Increase contrast')}
            </Row>
          </Section>
          {!claw && <DesktopThemes />}
          <Section title={uiText('Interface')}>
            {(
              [
                ['font', 'Interface font', interfaceFonts],
                ['scale', 'Interface text', textSizes],
                [
                  'density',
                  'Interface spacing',
                  [
                    ['standard', 'Standard'],
                    ['compact', 'Compact'],
                    ['relaxed', 'Relaxed'],
                  ],
                ],
                [
                  'corners',
                  'Interface corners',
                  [
                    ['standard', 'Standard'],
                    ['soft', 'Soft'],
                    ['square', 'Square'],
                  ],
                ],
              ] as const
            ).map(([key, title, options]) => (
              <Row
                key={key}
                detail={key === 'font' ? uiText('Nous pairs Mona Sans with Oswald titles.') : undefined}
                right={
                  <Select
                    label={uiText(title)}
                    value={options.find(([id]) => id === p.interfaceStyle?.[key])?.[0] ?? 'standard'}
                    options={options.map(([id, label]) => [id, uiText(label)])}
                    change={(value) => pref({ interfaceStyle: { ...p.interfaceStyle, [key]: value } })}
                  />
                }
              >
                {uiText(title)}
              </Row>
            ))}
          </Section>
          <Section title={uiText('Sidebar')}>
            <Switch title={uiText('Compact sidebar')} field="compact" />
            <Switch
              title={uiText('Usage on Bots & Sessions')}
              field="railUsage"
              detail={uiText('Show provider limits in the sidebar. When off, find them in More.')}
            />
            <ChatPlacement />
            <Row
              detail={uiText(
                jobsBadge === 'whenSeen'
                  ? 'The red number on Jobs counts failed runs, late runs and errors until Jobs has shown them. A new problem counts again. Paused jobs never count.'
                  : 'The red number on Jobs counts failed runs, late runs and errors until they clear. You can also dismiss a failed run. Paused jobs never count.',
              )}
              right={
                <Select
                  label={uiText('Jobs Badge')}
                  value={jobsBadge}
                  options={[
                    ['whenFixed', uiText('When Fixed')],
                    ['whenSeen', uiText('When Seen')],
                  ]}
                  change={(value) => pref({ appearance: { ...get().prefs.appearance, [jobsBadgeKey]: value } })}
                />
              }
            >
              {uiText('Jobs Badge')}
            </Row>
            {!claw && (
              <Row
                detail={
                  boardAvailable
                    ? uiText('Automatic follows your saved pins. Kanban stays available in More.')
                    : uiText('Your choice is saved until Kanban is available here.')
                }
                right={
                  <Select
                    label={uiText('Kanban in sidebar')}
                    value={p.kanban}
                    options={[
                      ['auto', uiText('Automatic')],
                      ['on', uiText('Always show')],
                      ['off', uiText('Hide')],
                    ]}
                    change={(value) => pref({ appearance: { ...get().prefs.appearance, [kanbanKey]: value } })}
                  />
                }
              >
                {uiText('Kanban in sidebar')}
              </Row>
            )}
          </Section>
          <Background place="app" />
          <Background place="chat" />
          <Section title={uiText('Chat layout')}>
            <Row
              detail={uiText('Keep Bot Chat and up to seven chats within reach.')}
              right={
                <Toggle
                  label={uiText('Other chats at the top')}
                  on={p.sessionStrip !== false}
                  change={(on) => pref({ appearance: { ...get().prefs.appearance, 'hqn.sessionStrip': on } })}
                />
              }
            >
              {uiText('Other chats at the top')}
            </Row>
            {!claw && (
              <Row
                detail={uiText('Show Files in the chat header when there’s a working folder.')}
                right={
                  <Toggle
                    label={uiText('Files in chat')}
                    on={p.fileBrowser === true}
                    change={(on) => pref({ appearance: { ...get().prefs.appearance, 'hqn.fileBrowser': on } })}
                  />
                }
              >
                {uiText('Files in chat')}
              </Row>
            )}
            <Row
              right={
                <Toggle
                  label={uiText('New chat introduction')}
                  on={!p.hideChatIntro}
                  change={(show) => pref({ hideChatIntro: !show })}
                />
              }
            >
              {uiText('New chat introduction')}
            </Row>
            <Row
              right={
                <Toggle
                  label={uiText('New chat tips')}
                  on={!p.hideChatTips}
                  change={(show) => pref({ hideChatTips: !show })}
                />
              }
            >
              {uiText('New chat tips')}
            </Row>
          </Section>
          <Section title={uiText('Messages and bubbles')}>
            {(
              [
                [
                  'size',
                  'Message size',
                  [
                    ['standard', 'Standard'],
                    ['large', 'Large'],
                    ['larger', 'Extra large'],
                  ],
                ],
                [
                  'density',
                  'Message spacing',
                  [
                    ['standard', 'Standard'],
                    ['compact', 'Compact'],
                    ['relaxed', 'Relaxed'],
                  ],
                ],
                [
                  'bubble',
                  'Bubble style',
                  [
                    ['rounded', 'Rounded'],
                    ['soft', 'Soft corners'],
                    ['square', 'Square'],
                    ['outline', 'Outlined'],
                  ],
                ],
              ] as const
            ).map(([key, title, options]) => (
              <Row
                key={key}
                right={
                  <Select
                    label={uiText(title)}
                    value={p.chatStyle?.[key] ?? options[0][0]}
                    options={options.map(([v, label]) => [v, uiText(label)])}
                    change={(value) => pref({ chatStyle: { ...p.chatStyle, [key]: value } })}
                  />
                }
              >
                {uiText(title)}
              </Row>
            ))}
            <MessageStyle claw={look} contrast={highContrast} profile={props.bot.id} name={props.bot.name} />
          </Section>
          <Section title={uiText('Message bar and buttons')}>
            <Row
              right={
                <Select
                  label={uiText('Composer shape')}
                  value={p.chatStyle?.composer ?? 'rounded'}
                  options={[
                    ['rounded', uiText('Rounded')],
                    ['soft', uiText('Soft corners')],
                    ['square', uiText('Square')],
                  ]}
                  change={(composer) => pref({ chatStyle: { ...p.chatStyle, composer } })}
                />
              }
            >
              {uiText('Composer shape')}
            </Row>
            {(
              [
                ['files', 'Attach files'],
                ['model', 'Model selector'],
                ['dictate', 'Dictation button'],
                ['voice', 'Voice chat button'],
              ] as const
            ).map(([key, title]) => (
              <Row
                key={key}
                right={
                  <Toggle
                    label={uiText(title)}
                    on={p.toolbar?.[key] ?? (key === 'dictate' || key === 'voice')}
                    change={(value) => pref({ toolbar: { ...p.toolbar, [key]: value } })}
                  />
                }
              >
                {uiText(title)}
              </Row>
            ))}
          </Section>
          <Section title={uiText('Usage')}>
            <Row
              detail={uiText('Choose what the plan bars and rings show. Warnings follow the amount left.')}
              right={
                <Select
                  label={uiText('Usage Bars')}
                  value={p.usageDir}
                  options={[
                    ['left', uiText('Show Left')],
                    ['used', uiText('Show Used')],
                  ]}
                  change={(value) => pref({ appearance: { ...get().prefs.appearance, [usageBarsKey]: value } })}
                />
              }
            >
              {uiText('Usage Bars')}
            </Row>
          </Section>
          <PageActionSettings />
          {macAppearance && <MacAppearance />}
          <Section title={uiText('Reset appearance')}>
            <Row
              label={uiText('Reset chat appearance')}
              action={() => {
                forgetPicture('chat')
                const current = get().prefs
                pref({
                  chatStyle: {},
                  wallpapers: clearBackgrounds(false, current.wallpapers),
                  appearance: resetTheme(current.appearance, look),
                })
              }}
              right={<RotateCcw size={16} />}
            >
              {uiText('Reset chat appearance')}
            </Row>
            <Row
              label={uiText('Reset interface and chat appearance')}
              detail={uiText(
                'Restores the theme, backgrounds, chat layout, font, text size, spacing and toolbar. Keeps your Dock icon and pins.',
              )}
              action={() => {
                forgetPicture('chat')
                forgetPicture('app')
                pref({
                  wallpapers: clearBackgrounds(true),
                  chatsUnder: 'off',
                  botChats: {},
                  interfaceStyle: {},
                  chatStyle: {},
                  theme: 'system',
                  accent: 'bot',
                  toolbar: {},
                  appearance: resetTheme(get().prefs.appearance, look, true),
                })
              }}
              right={<RotateCcw size={16} />}
            >
              {uiText('Reset interface and chat appearance')}
            </Row>
          </Section>
        </>
  )
}

function ChatBrowserTab() {
  const p = useHQ(
    useShallow((s) => ({
      reactions: s.prefs.appearance['hqn.reactions'] === true,
      fileChanges: s.prefs.fileChanges,
      showTaskProgress: s.prefs.showTaskProgress,
      showSteps: s.prefs.showSteps,
      toolLayout: s.prefs.toolLayout,
      openLinksIn: s.prefs.openLinksIn,
      linkBrowser: s.prefs.linkBrowser,
    })),
  )
  const claw = useHQ((s) => isOpenClaw(s.host))
  const hq = useHQ((s) => isHQ(s.host))
  const browsers = useResource(async () => window.hq.call('linkBrowsers', undefined), [])
  // A browser that was removed counts as the default one, and is taken up again if it comes back.
  const browser = browsers.value?.find((row) => row.id === p.linkBrowser)
  return (
        <>
          <Section title={uiText('Conversation')}>
            {!claw && (
              <Row
                detail={uiText('React to messages and let connected Bots react to yours.')}
                right={
                  <Toggle
                    label={uiText('Message reactions')}
                    on={p.reactions}
                    change={(on) =>
                      pref({
                        appearance: {
                          ...get().prefs.appearance,
                          'hqn.reactions': on,
                          'hqn.reactions.touched': true,
                        },
                      })
                    }
                  />
                }
              >
                {uiText('Message reactions')}
              </Row>
            )}
            <Switch
              field="richCards"
              title={uiText('Show result cards')}
              detail={uiText('Review drafts, choices, suggestions and results directly in the conversation.')}
            />
            {!claw && (
              <Switch
                field="suggestPreviews"
                title={uiText('Suggest previews')}
                detail={uiText('Show links above the message field when your Bot opens or creates a page.')}
              />
            )}
            <Row
              right={
                <Select
                  label={uiText('File changes')}
                  value={p.fileChanges}
                  change={(v) => pref({ fileChanges: v as Preferences['fileChanges'] })}
                  options={[
                    ['folded', uiText('Collapsed')],
                    ['expanded', uiText('Expanded')],
                    ['hidden', uiText('Hide')],
                  ]}
                />
              }
            >
              {uiText('File changes')}
            </Row>
            {claw && !hq && (
              <Row
                detail={uiText(
                  'Show active task progress above the message bar. It stays in the chat’s Info either way.',
                )}
                right={
                  <Toggle
                    label={uiText('Show Task Progress')}
                    on={p.showTaskProgress !== false}
                    change={(on) => pref({ showTaskProgress: on })}
                  />
                }
              >
                {uiText('Show Task Progress')}
              </Row>
            )}
            {!hq && (
              <Switch
                field="readableThoughts"
                title={uiText('Show thinking summaries')}
                detail={uiText('Show a separate disclosure for supported provider summaries.')}
              />
            )}
          </Section>
          <Section title={uiText('Tool calls')}>
            <Switch title={uiText('Show tool steps')} field="showSteps" />
            {p.showSteps && (
              <>
                <Row
                  right={
                    <Select
                      label={uiText('Live tool calls')}
                      value={p.toolLayout}
                      change={(value) => pref({ toolLayout: value as Preferences['toolLayout'] })}
                      options={[
                        ['line', uiText('One line')],
                        ['rows', uiText('Rows')],
                        ['bubbles', uiText('Bubbles')],
                        ['bottom', uiText('At the bottom')],
                        ['header', uiText('In header')],
                      ]}
                    />
                  }
                >
                  {uiText('Live tool calls')}
                </Row>
                <Switch
                  title={uiText('Show completed tool summaries')}
                  field="keepSteps"
                  detail={uiText('When off, reveal one turn at a time. Errors stay visible.')}
                />
              </>
            )}
          </Section>
          <Section title={uiText('Links and browser')}>
            <Row
              right={
                <Select
                  label={uiText('Open links in')}
                  value={p.openLinksIn === 'chat' ? 'chat' : (browser?.id ?? 'system')}
                  change={(v) =>
                    pref({
                      openLinksIn: v === 'chat' ? 'chat' : 'system',
                      ...(v !== 'chat' && { linkBrowser: v === 'system' ? undefined : v }),
                    })
                  }
                  options={[
                    ['system', uiText('Default browser')],
                    ...(browsers.value ?? []).map((row): [string, string] => [row.id, row.name]),
                    ['chat', uiText('Beside chat')],
                  ]}
                />
              }
              detail={
                browsers.error ? (
                  <span role="alert">{uiText('Couldn’t list the browsers on this Mac.')}</span>
                ) : undefined
              }
            >
              {uiText('Open links in')}
            </Row>
            <Switch
              field="openBotPages"
              title={uiText('Open pages a Bot shows you')}
              detail={uiText('Opens beside the chat you’re in. When off, HQ offers the page first.')}
            />
            <Switch
              field="restoreBrowserTabs"
              title={uiText('Restore browser tabs')}
              detail={uiText(
                'Keep encrypted page addresses for saved chats on this device. Pins stay with the Bot.',
              )}
            />
            <Switch
              field="rememberBrowserLogins"
              title={uiText('Keep website sign-ins')}
              detail={uiText(
                'Share site data across this Bot’s chats on this gateway. Applies to new browser workspaces.',
              )}
            />
            <Switch
              field="linkPreviews"
              title={uiText('Show link previews')}
              detail={uiText(
                'Request titles and icons for visible public HTTPS addresses without sending cookies.',
              )}
            />
          </Section>
        </>
  )
}

function TypingShortcutsTab({ bot, leave }: PageProps) {
  const p = useHQ(
    useShallow((s) => ({
      suggestMessage: s.prefs.appearance[suggestMessageKey] === true,
      commandSend: s.prefs.commandSend,
      busyMode: sendMode(s.prefs),
    })),
  )
  const claw = useHQ((s) => isOpenClaw(s.host))
  const hq = useHQ((s) => isHQ(s.host))
  return (
        <>
          <Section title={uiText('Typing and sending')}>
            <Switch title={uiText('Check spelling in messages')} field="spellcheck" />
            <Switch
              title={keysHere(uiText('Send with ⌘ Return'), get().host?.platform)}
              field="commandSend"
              detail={uiText('When enabled, Return inserts a new line.')}
            />
            {!claw && (
              <Row
                detail={uiText(
                  'After a reply, the empty message box can show what you might say next. Press Tab to use it. Nothing is sent for you. Not every reply or model offers one.',
                )}
                right={
                  <Toggle
                    label={uiText('Suggest next message')}
                    on={p.suggestMessage}
                    change={(on) =>
                      pref({ appearance: { ...get().prefs.appearance, [suggestMessageKey]: on } })
                    }
                  />
                }
              >
                {uiText('Suggest next message')}
              </Row>
            )}
            {!hq && <Row
              detail={uiText(
                claw
                  ? 'Steer adds a detail or correction to guide the current reply. Queue sends your message separately after the current reply finishes. Press %@ to switch once.'
                  : 'Auto can start background work. Auto and Steer send corrections to the current reply. Queue waits for the next turn. Press %@ to switch once.',
              ).replace('%@', keysHere(p.commandSend ? '⌥ ⌘ Return' : '⌘ Return', get().host?.platform))}
              right={
                <Select
                  label={uiText('Send while replying')}
                  value={availableMode(p.busyMode, claw)}
                  options={[
                    ...(claw ? [] : [['auto', uiText('Auto')] as [string, string]]),
                    ['steer', uiText('Steer')],
                    ['queue', uiText('Queue')],
                  ]}
                  change={(mode) => pref({ appearance: { ...get().prefs.appearance, 'hqn.sendWhileBusy': mode } })}
                />
              }
            >
              {uiText('Send while replying')}
            </Row>}
          </Section>
          <NewChatKeys bot={bot} showShortcuts={() => leave(() => modal('shortcuts'))} />
        </>
  )
}

function NotificationsTab(props: PageProps) {
  const p = useHQ(
    useShallow((s) => ({
      notifications: s.prefs.notifications,
      cue: completionSound(s.prefs),
      completionVolume: s.prefs.completionVolume,
      outsideEnabled: s.prefs.sessionSources?.outside !== false,
      disabledAlerts: s.prefs.disabledAlerts,
    })),
  )
  const claw = useHQ((s) => isOpenClaw(s.host))
  const hq = useHQ((s) => isHQ(s.host))
  const scheduled = useHQ((s) => s.host?.quitReminders)
  const push = useHQ((s) => s.host?.macPush)
  const macAppearance = useHQ((s) => s.host?.platform === 'darwin')
  const blocked = useNotificationAccess(macAppearance)
  const notify = p.notifications
  const alerting = notify && !blocked
  const cue = p.cue
  const volume = cueVolume(p.completionVolume)
  return (
        <>
          {blocked && <NotificationsBlocked app={blocked.app} />}
          <Section title={uiText('In the active chat')}>
            <Row
              detail={uiText('Plays when a reply finishes in the chat you’re viewing.')}
              right={
                <Select
                  label={uiText('Completion sound')}
                  value={cue}
                  options={completionChoices}
                  change={(choice) => {
                    pref(changeCue(get().prefs, choice))
                    void playCompletionSound(choice, volume).catch(toast)
                  }}
                />
              }
            >
              {uiText('Completion sound')}
            </Row>
            <Row
              right={
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="5"
                  aria-label={uiText('Completion volume')}
                  aria-valuetext={volume + '%'}
                  value={volume}
                  onChange={(e) => pref({ completionVolume: e.currentTarget.valueAsNumber })}
                />
              }
            >
              Completion volume · {volume}%
            </Row>
            {!!cue && (
              <Row action={() => void playCompletionSound(cue, volume).catch(toast)}>
                {uiText('Preview completion sound')}
              </Row>
            )}
          </Section>
          <Section title={uiText('Alerts on this Mac')}>
            <Switch
              field="notifications"
              title={uiText('Desktop notifications')}
              disabled={!!blocked}
              detail={
                blocked
                  ? uiText('Not in effect until notifications are allowed in System Settings.')
                  : push
                    ? uiText(hq ? 'Show alerts from your Bots on this Mac.' : 'Show alerts from this gateway on this Mac.')
                    : uiText(hq ? 'Show alerts from your Bots on this Mac.' : 'Keep this gateway’s window open and connected for reply and approval alerts.')
              }
            />
            {push && <MacPushSettings />}
            <AddOnReminder
              otherwise={
                !claw &&
                macAppearance && (
                  <Row
                    detail={uiText('Check the push add-on on this Bot’s gateway and review updates.')}
                    action={() => props.go('extensions', 'hq-updates')}
                  >
                    {uiText('HQ add-on updates')}
                  </Row>
                )
              }
            />
            <RestartChoice />
            <Switch
              field="replyPeek"
              title={uiText('Reply banners in HQ')}
              disabled={!notify}
              detail={uiText(
                'Show replies from other chats inside the active window. Preview settings still apply.',
              )}
            />
            {!claw && p.outsideEnabled && (
              <Switch
                field="outsideAlerts"
                title={uiText('Outside Chats')}
                disabled={!notify}
                detail={
                  uiText(
                    'Replies and approvals in Telegram, Discord and other apps. Off, these chats still show in Sessions without alerting. Approve or deny them in their own app.',
                  ) +
                  (push
                    ? ' ' + uiText('Alerts while HQ is closed need the latest HQ add-on on your gateway.')
                    : '')
                }
              />
            )}
            <Switch
              field="showBody"
              title={uiText('Show notification previews')}
              disabled={!notify}
              detail={
                claw
                  ? uiText('Include message text in alerts.')
                  : uiText('Include message text, task names and job updates in alerts.')
              }
            />
            {macAppearance && <MenuBarSettings />}
            <Row
              action={
                alerting
                  ? () =>
                      void window.hq
                        .call('notify', {
                          title: 'HQ Bot',
                          profile: props.bot.id,
                          detail: uiText('Desktop notifications are available on this Mac.'),
                          test: true,
                        })
                        .catch(toast)
                  : undefined
              }
            >
              {uiText('Send a test notification')}
            </Row>
          </Section>
          <Section title={uiText('Notify me about')}>
            {(Object.keys(categories) as Category[])
              .filter((key) => (!claw || !hermesOnlyAlerts.has(key) || (key === 'tasks' && canOpenWork(get().host, 'tasks'))) && (!hq || !gatewayAlerts.has(key)))
              .map((key) => (
                <Row
                  key={key}
                  detail={
                    key === 'inbox'
                      ? uiText('Turn on Inbox notifications separately for each Bot.')
                      : key === 'tasks'
                        ? scheduled
                          ? 'With permission, macOS can deliver the next 60 reminders after you close the window or quit.'
                          : uiText('Local reminders run while HQ Bot is open.')
                        : undefined
                  }
                  right={
                    <Toggle
                      label={uiText(categories[key])}
                      on={!p.disabledAlerts.includes(key)}
                      disabled={!alerting}
                      change={() => pref({ disabledAlerts: toggle(p.disabledAlerts, key) })}
                    />
                  }
                >
                  {uiText(categories[key])}
                </Row>
              ))}
          </Section>
        </>
  )
}

export function SettingsContent(props: PageProps) {
  const own = useHQ(s => isHQ(s.host) && !!s.host?.ownBots)
  const { tab, leave } = props
  const claw = useHQ((s) => isOpenClaw(s.host))
  const macAppearance = useHQ((s) => s.host?.platform === 'darwin')
  switch (tab) {
    case 'General':
      return <General {...props} />
    case 'Appearance':
      return <AppearanceTab {...props} />
    case 'Chat & browser':
      return <ChatBrowserTab />
    case 'Typing & shortcuts':
      return <TypingShortcutsTab {...props} />
    case 'Notifications':
      return <NotificationsTab {...props} />
    case 'Device Access':
      return <MacAccessSettings key={props.focus} focus={props.focus} protect={props.protect} />
    case 'Phones':
      return <HQPhones />
    case 'Voice & microphone':
      return <Voice key={props.bot.id} {...props} />
    case 'Backup & recovery':
      return (
        <>
          <Section title={uiText(thisComputer(macAppearance ? 'darwin' : undefined))}>
            <Backup />
            {!claw && <HQImport leave={props.leave} />}
            <Switch
              title={uiText('Keep recent chats offline')}
              field="offlineChats"
              detail={uiText(
                'Save encrypted copies of up to 24 recent chats for this gateway, with the chat list, jobs, boards and pictures you saw. Turning this off removes them and keeps your drafts.',
              )}
            />
            <Row
              action={() => leave(() => modal('recovery'))}
              detail={uiText('Check interrupted sends before trying again.')}
            >
              {uiText('Unconfirmed messages')}
            </Row>
          </Section>
          {own && <HQBackup />}
          {!claw && (
            <>
              <Section title="Hermes">
                <GatewayBackup key={props.bot.id} {...props} />
              </Section>
              <SyncSettings />
            </>
          )}
        </>
      )

    case 'About HQ Bot':
      return <About {...props} />
    case 'Tools & permissions':
      return <Permissions {...props} />
    case 'Tile Model':
      return <TileModelSettings key={props.bot.id} {...props} />
    case 'Check-ins':
      return <CheckIns key={props.bot.id} {...props} />
    case 'Vault & keys':
      return <Vault key={props.bot.id} {...props} />
    case 'Usage':
      return <Usage {...props} />
  }
}
function Permissions({ bot, leave, go }: FeatureProps) {
  const profile = useResource(() => window.hq.rpc(bot.id, 'profiles.describe', { name: bot.id }), [bot.id])
  const [query, type] = useState(''),
    [busy, wait] = useState('')
  const [overrides, remember] = useState<Record<string, boolean>>({})
  const visible = (s: string) => s.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  const change = async (kind: 'toolset' | 'server', name: string, value: boolean) => {
    const key = kind + name
    wait(key)
    try {
      await changeCapability(bot.id, kind, name, value)
      remember((items) => ({ ...items, [key]: value }))
    } catch (e) {
      toast(e)
    } finally {
      wait('')
    }
  }
  const control = (kind: 'toolset' | 'server', name: string, enabled: boolean) => {
    const key = kind + name
    return busy === key ? (
      <Spinner />
    ) : (
      <Toggle
        disabled={!!busy}
        label={'Use ' + name}
        on={overrides[key] ?? enabled}
        change={(v) => void change(kind, name, v)}
      />
    )
  }
  const on = (kind: 'toolset' | 'server', name: string, enabled: boolean) => overrides[kind + name] ?? enabled
  const every = bulkToolsets(profile.value?.toolsets ?? [])
  const allTools = every.length > 0 && every.every((t) => on('toolset', t.name, !!t.enabled))
  const [offAll, askOff] = useState(false)
  const changeAll = async (value: boolean) => {
    const names = every.filter((t) => on('toolset', t.name, !!t.enabled) !== value).map((t) => t.name)
    if (!names.length) return askOff(false)
    wait('*')
    try {
      await changeCapabilities(bot.id, 'toolset', names, value)
      remember((items) => ({
        ...items,
        ...Object.fromEntries(names.map((name) => ['toolset' + name, value])),
      }))
    } catch (e) {
      toast(e)
    } finally {
      wait('')
      askOff(false)
    }
  }
  const readOnly = useHQ((s) => s.host?.readOnly)
  const appearance = useHQ((s) => s.prefs.appearance)
  const counts = useResource(() => window.hq.call('toolsetUsage', { profile: bot.id }), [bot.id])
  const sort = appearance[toolSortKey]
  const tools = sortedToolsets(profile.value?.toolsets ?? [], counts.value ?? [], sort, query)
  const servers = profile.value?.mcp_servers?.filter((t) => visible(t.name)) || []
  return (
    <>
      <p className="settings-note">
        Changes take effect immediately for {bot.name} in every Hermes client. Hermes may still ask for
        approval before an action.
      </p>
      <label className="search-field">
        <Search size={15} />
        <input
          type="search"
          value={query}
          aria-label={uiText('Search tools')}
          placeholder={uiText('Search tools and servers')}
          onChange={(e) => type(e.target.value)}
        />
      </label>
      <Feedback {...profile} />
      {!query && (
        <Section>
          <Row icon={Grid2X2Plus} action={() => leave(() => modal('apps', bot.id))}>
            {uiText('Connected apps')}
          </Row>
          <Row icon={Boxes} action={() => leave(() => modal('skills', bot.id))}>
            {uiText('Skills')}
          </Row>
        </Section>
      )}
      {!query.trim() && !readOnly && every.length > 0 && (
        <Section>
          <Row
            detail={uiText('Changes apply to new chats.')}
            right={
              busy === '*' ? (
                <Spinner />
              ) : (
                <Toggle
                  label={uiText('All Tools')}
                  disabled={!!busy}
                  on={allTools}
                  change={(value) => (value ? void changeAll(true) : askOff(true))}
                />
              )
            }
          >
            {uiText('All Tools')}
          </Row>
        </Section>
      )}
      {offAll && (
        <Dialog
          header
          label={fill('Turn Off All Tools for %@?', bot.name)}
          onClose={() => {
            if (!busy) askOff(false)
          }}
          footer={
            <>
              <button className="secondary" data-focus disabled={!!busy} onClick={() => askOff(false)}>
                {uiText('Cancel')}
              </button>
              <button className="primary" disabled={!!busy} onClick={() => void changeAll(false)}>
                {uiText('Turn Off')}
              </button>
            </>
          }
        >
          <div className="dialog-body">
            {fill('%@ won’t be able to use any tools in new chats.', bot.name)}
          </div>
        </Dialog>
      )}
      {tools.length > 0 && (
        <Section
          title={uiText('Toolsets')}
          action={
            counts.value?.length ? (
              <Select
                label={uiText('Sort tools')}
                value={sort === 'name' || sort === 'least' ? sort : 'most'}
                options={[
                  ['most', uiText('Most used')],
                  ['least', uiText('Least used')],
                  ['name', uiText('A–Z')],
                ]}
                change={(value) => pref({ appearance: { ...appearance, [toolSortKey]: value } })}
              />
            ) : undefined
          }
        >
          {tools.map(({ item: t, calls, tools: members }) => (
            <Row
              key={t.name}
              detail={
                <>
                  {t.description}
                  {members && members.length > 0 && (
                    <details className="toolset-activity">
                      <summary>
                        {calls} {calls === 1 ? 'call' : 'calls'} in the past year
                      </summary>
                      {members.map((tool) => (
                        <span key={tool.name}>
                          {tool.name} · {tool.calls}
                        </span>
                      ))}
                    </details>
                  )}
                </>
              }
              right={
                <>
                  <ToolOptions profile={bot.id} name={t.name} label={t.label} go={go} />
                  {control('toolset', t.name, !!t.enabled)}
                </>
              }
            >
              {t.label || t.name}
            </Row>
          ))}
        </Section>
      )}
      {servers.length > 0 && (
        <Section title={uiText('MCP servers')}>
          {servers.map((s) => (
            <Row key={s.name} detail={s.transport} right={control('server', s.name, s.enabled !== false)}>
              {s.name}
            </Row>
          ))}
        </Section>
      )}
      {!tools.length && !servers.length && profile.value && (
        <div className="search-empty">{uiText('No matching tools or servers.')}</div>
      )}
    </>
  )
}
function Usage({ bot, t, go }: FeatureProps) {
  const direction = useHQ((s) => usageDirection(s.prefs.appearance[usageBarsKey]))
  const entry = useUsageProfile(bot.id)
  const { source, bars, stats, now, groups, limits } = useUsage(entry, {
    sid: t?.sid,
    current: t?.modelOverride?.provider || t?.provider,
    fallback: bot.provider,
    gauge: t?.usage?.plan_gauge,
    settings: true,
  })
  const claw = source !== 'providers'
  const remote = useHQ((s) => isRemote(s.host))
  const u = bars.value,
    s = stats.value
  const hasBars = !!(
    u?.available &&
    (u.plan_name?.trim() ||
      u.status?.trim() ||
      u.renews_display ||
      u.plan_bar ||
      u.topup_bar ||
      u.subscription_remaining_display ||
      u.topup_remaining_display ||
      u.total_spendable_display)
  )
  const reported = groups.filter((group) => !(hasBars && isNousSlug(group.slug) && !group.windows.length))
  const num = (n?: number | null) => (n == null ? '—' : new Intl.NumberFormat().format(n))
  const ready = !limits.loading && !limits.error && !stats.loading
  return (
    <>
      {t && (
        <Section title={bot.name + ' · Current chat'}>
          <Feedback {...stats} />
          <Row
            right={
              <small>
                {s?.model || t.model || bot.model || (claw ? (isHQ(get().host) ? uiText('Default model') : 'OpenClaw default') : uiText('Hermes default'))}
              </small>
            }
          >
            {uiText('Model')}
          </Row>
          <Row right={<small>{num(s?.input_tokens ?? t.usage?.input)}</small>}>{uiText('Input tokens')}</Row>
          <Row right={<small>{num(s?.output_tokens ?? t.usage?.output)}</small>}>
            {uiText('Output tokens')}
          </Row>
          <Row right={<small>{num(s?.total_tokens ?? t.usage?.total)}</small>}>{uiText('Total tokens')}</Row>
          <Row right={<small>{num(s?.api_calls ?? t.usage?.calls)}</small>}>{uiText('API calls')}</Row>
          {t.usage?.cost_usd != null && (
            <Row
              right={
                <small>
                  {Intl.NumberFormat('en-US', {
                    style: 'currency',
                    currency: 'USD',
                    maximumFractionDigits: 4,
                  }).format(t.usage.cost_usd)}
                </small>
              }
            >
              {uiText('Reported cost')}
            </Row>
          )}
        </Section>
      )}
      <Section
        title={'Provider usage · ' + bot.name}
        action={<Button plain icon={RefreshCw} label={uiText('Refresh usage')} onClick={limits.reload} />}
      >
        <Feedback {...limits} />
        {hasBars && u && (
          <>
            {u.plan_name?.trim() && <Row right={<small>{u.plan_name}</small>}>{uiText('Plan')}</Row>}
            {u.status?.trim() && <Row right={<small>{u.status}</small>}>{uiText('Status')}</Row>}
            {[u.plan_bar, u.topup_bar].map((bar, i) => {
              const remaining =
                bar?.remaining_display || (i ? u.topup_remaining_display : u.subscription_remaining_display)
              if (!remaining) return null
              const left = bar && !i ? planLeft(bar) : undefined
              const reading = left == null ? undefined : allowance(left * 100, 0, direction)
              return (
                <Row
                  key={i}
                  detail={
                    reading && (
                      <progress
                        aria-label={uiText('Plan usage')}
                        aria-valuetext={reading.text}
                        value={reading.fill / 100}
                        max={1}
                      />
                    )
                  }
                  right={
                    <small>
                      {direction === 'used' && left != null
                        ? spentLine(left, bar?.spent_display, bar?.total_display)
                        : remaining + ' remaining'}
                    </small>
                  }
                >
                  {i ? uiText('Top-up') : uiText('Plan allowance')}
                </Row>
              )
            })}
            {u.total_spendable_display && (
              <Row right={<small>{u.total_spendable_display}</small>}>{uiText('Available balance')}</Row>
            )}
            {u.renews_display && <Row right={<small>{u.renews_display}</small>}>{uiText('Renews')}</Row>}
          </>
        )}
        {reported.map((group, i) => (
          <Fragment key={JSON.stringify([group.slug, group.account, i])}>
            <ProviderDetails group={group} mode="single" now={now} />
            {!claw && <AccountOffer groups={reported} index={i} profile={bot.id} />}
          </Fragment>
        ))}
        {ready && !hasBars && !reported.length && (
          <Row>{uiText('No plan or allowance reported by this provider.')}</Row>
        )}
      </Section>
      {!claw && <Billing key={entry.id} profile={bot.id} />}
      {!remote && (
        <Section>
          <Row action={() => go('system', 'usage')}>{uiText('Usage analytics')}</Row>
        </Section>
      )}
    </>
  )
}
function About({ bot, leave }: FeatureProps) {
  const [page, show] = useState<'licenses' | 'notes' | 'privacy' | 'diagnostics' | 'builds'>()
  const licenses = useResource(
    async () => (page === 'licenses' ? window.hq.call('notices', undefined) : undefined),
    [page],
  )
  const link = (url: string) => () => openOutside(url)
  const host = useHQ((s) => s.host),
    online = useHQ((s) => s.status)
  const remote = isRemote(host)
  const gateway = useResource(
    async () => (remote ? undefined : window.hq.call('gatewayInfo', { profile: bot.id })),
    [bot.id, remote],
  )
  const running = useResource(
    async () => (remote && online === 'online' ? window.hq.call('gatewayVersion', undefined) : undefined),
    [remote, online],
    true,
  )
  const gatewayVersion = remote ? running.value && normalVersion(running.value) : gateway.value?.version
  return (
    <>
      <Section
        title={uiText('Version details')}
        action={
          (!remote || online === 'online') && (
            <Button
              plain
              icon={RefreshCw}
              size={15}
              label={uiText('Check installed versions')}
              onClick={remote ? running.reload : gateway.reload}
            />
          )
        }
      >
        <Row icon={HardDrive} right={<small>{host?.version}</small>}>
          HQ Bot
        </Row>
        <Row
          icon={Cpu}
          detail={
            remote ? [host?.gatewayName, online].filter(Boolean).join(' · ') : gateway.value?.status || online
          }
          right={<small>{gatewayVersion || uiText('Version unavailable')}</small>}
        >
          {isHQ(host) ? uiText('Bots on this Mac') : isOpenClaw(host) ? 'OpenClaw' : remote ? uiText('Remote gateway') : 'Hermes Agent'}
        </Row>
        <Row icon={Monitor} right={<small>{host?.system}</small>}>
          {platformName(host?.platform)}
        </Row>
      </Section>
      <Feedback {...gateway} />
      {page === 'notes' && <WhatsNew close={() => show(undefined)} />}
      {page === 'diagnostics' && <DiagnosticsDialog close={() => show(undefined)} />}
      {page === 'builds' && <BuildNotes close={() => show(undefined)} />}
      {page && page !== 'notes' && page !== 'diagnostics' && page !== 'builds' && (
        <Dialog
          header
          label={page === 'privacy' ? uiText('Privacy in HQ Bot') : uiText('Open source licenses')}
          onClose={() => show(undefined)}
        >
          <div className="dialog-body">
            {page === 'privacy' ? (
              <>
                <Section title={uiText(host?.platform === 'darwin' ? 'On this Mac' : 'On this computer')}>
                  <Row
                    detail={uiText(
                      'Unsent drafts and approval decisions stay on this device. Check notification previews before sharing your screen.',
                    )}
                  >
                    {uiText('Drafts and notifications')}
                  </Row>
                  <Row
                    detail={uiText(
                      'Review the support report before copying it. Remove any personal information you don’t want to share.',
                    )}
                  >
                    {uiText('Diagnostics')}
                  </Row>
                </Section>
                <Section title={uiText('Connected services')}>
                  <Row
                    detail={uiText(
                      'Messages and attachments you send go to the selected gateway. Its model providers and tools may also process them.',
                    )}
                  >
                    {uiText('Conversations')}
                  </Row>
                  <Row
                    detail={uiText(
                      'Dictation uses the selected transcription service. Live previews send audio while you record when enabled.',
                    )}
                  >
                    {uiText('Voice')}
                  </Row>
                  <Row action={link('https://gethermeshq.com/privacy')} icon={ArrowUpRight}>
                    {uiText('Privacy policy')}
                  </Row>
                </Section>
              </>
            ) : (
              <>
                <Feedback {...licenses} />
                <pre className="license-text">{licenses.value}</pre>
              </>
            )}
          </div>
        </Dialog>
      )}
      <Section title={uiText('Help')}>
        <Row label={uiText('What’s new')} action={() => show('notes')}>
          {uiText('What’s new')}
        </Row>
        {buildNotes.length > 0 && <Row action={() => show('builds')}>{uiText('What Changed')}</Row>}
        <Row label={uiText('Privacy in HQ Bot')} action={() => show('privacy')}>
          {uiText('Privacy in HQ Bot')}
        </Row>
        <Row
          label={uiText('Diagnostics')}
          action={() => show('diagnostics')}
          detail={uiText('Recent errors, startup and connection health, and HQ’s log')}
        >
          {uiText('Diagnostics')}
        </Row>
        <Row label={uiText('Support')} action={link('https://gethermeshq.com/support')} icon={ArrowUpRight}>
          {uiText('Support')}
        </Row>
        <Row label={uiText('Community on Discord')} action={link(hqLinks.discord)} icon={ArrowUpRight}>
          {uiText('Community on Discord')}
        </Row>
        <Row
          label={uiText('Privacy policy')}
          action={link('https://gethermeshq.com/privacy')}
          icon={ArrowUpRight}
        >
          {uiText('Privacy policy')}
        </Row>
        <Row label={uiText('Open source licenses')} action={() => show('licenses')}>
          {uiText('Open source licenses')}
        </Row>
        <Row action={() => leave(() => modal('shortcuts'))} icon={Keyboard}>
          {uiText('Keyboard shortcuts')}
        </Row>
        <Row
          right={
            <Button
              icon={Copy}
              plain
              label={uiText('Copy version details')}
              onClick={() =>
                void copy(
                  'HQ Bot ' +
                    host?.version +
                    ' · ' + engineName(host) + ' ' +
                    (gatewayVersion || (remote ? 'remote · ' + online : 'version unavailable')) +
                    ' · ' +
                    host?.platform +
                    ' ' +
                    host?.system,
                )
              }
            />
          }
        >
          {uiText('Version details')}
        </Row>
      </Section>
    </>
  )
}
