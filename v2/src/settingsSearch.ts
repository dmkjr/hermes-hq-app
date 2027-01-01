import { macOrWindows } from './shared/computer'
import { uiText } from './shared/localization'
import {categories as notificationCategories} from './shared/notifications'
import { agentResults, categories, knownFields, fieldLabel, matchWords, pages, settingsPageLabels, words } from './shared/agent'
import { canOpenAgent, canOpenPreference, canOpenWork, canUseMicrophone, clawLook, isHQ, isOpenClaw, isRemote } from './shared/availability'
import { paymentsAvailable } from './shared/payments'
import { clawSearchText, clawSections, type ClawSection } from './shared/clawSections'
import type { HostInfo } from './shared/types'
import { destinations } from './workspace'
import type { GatewayEntry } from './shared/utilityWindows'
import { themesFor } from './shared/macTheme'
import { interfaceFonts } from './shared/desktop'
import { fieldMatches, type FieldInfo } from './shared/settingsIndex'
import type { Preferences, SettingsTab, SettingsRoute } from './store'

type Section = {
  aliases: string
  bot?: boolean
  controls?: [label: string, aliases: string][]
}

// Control names match an accessible label or data-setting-focus in the owning page.
const sections: Record<SettingsTab, Section> = {
  General: {
    aliases: 'this Mac app HQ Bot preferences account',
    controls: [
      ['My profile', 'local account photo display name avatar'],
      ['Check plugins at launch', 'plugin update reminders startup'],
      ['Show intro at launch','splash screen welcome'],
      ['Run Bots while you’re away', 'always on dedicated computer Mac Linux server VPS Tailscale headless transfer migrate laptop'],
      ['Start HQ at login', 'start at login launch sign in automatically startup background run Bots close window quit sleep awake schedules'],
      ['Open at launch','startup destination last chat tasks jobs inbox sessions'],
      ['Date language', 'locale date format language and region'],
      ['Hardware acceleration', 'GPU graphics'],
      ['Largest attachment', 'maximum file size attachment limit upload paste megabytes MB'],
      ['Time zone', 'timezone clock'],
    ],
  },
  Appearance: {
    aliases: 'display look and feel style personalize layout',
    controls: [
      ['Follow gateway theme','OpenClaw theme sync save to gateway load from gateway'],
      ['Theme', 'dark light mode follow system theme and color'],
      ['Accent color', 'colour'],
      ['App look','paper cool gray skin palette hermes OpenClaw portal nous'],
      ['Browse themes','theme gallery cards colors preview light dark only'],
      ['Desktop look','hermes OpenClaw palette'],
      ['Desktop radius','desktop look corners'],
      ['Desktop composer','desktop look glass box'],
      ['Interface font', 'font family typeface typography serif mona sans oswald ' + interfaceFonts.map(([, label]) => label).join(' ')],
      ['Interface text','scale font size larger'],
      ['Interface spacing','density compact relaxed'],
      ['Interface corners','square rounded'],
      ['Attach files','composer toolbar'],
      ['Model selector','composer toolbar'],
      ['Dictation button','composer toolbar'],
      ['Voice chat button','composer toolbar'],
      ['Message size','font text scale'],
      ['Message spacing','density compact relaxed'],
      ['Chat background','wallpapers gallery built-in pictures solids custom color contour lines wallpaper dots grid accent tint plain none remove clear reset no background dim blur photo use app background'],
      ['App background','wallpapers gallery built-in pictures solids custom color wallpaper dots grid accent tint plain none remove clear dim blur photo'],
      ['Soft Cards','tinted glass solid off'],
      ['Bubble style','corners rounded square outline'],
      ['Bubble finish','glass solid card tinted'],
      ['Bubble corners','radius size'],
      ['Message color','custom colour outgoing'],
      ['Bot message color','custom colour face outgoing'],
      ['Plain replies','assistant decoration'],
      ['Composer shape','corners rounded square message bar bottom text input field box'],
      ['Increase contrast','accessibility'],
      ['Usage Bars', 'usage limits allowance quota show used remaining percentage'],
      ['Working Ring', 'outline busy bot activity'],
      ['Thinking Bar', 'reasoning effort motion lightspeed afterburner calm'],
      ['HQ Themes for Desktop','add to Hermes Desktop app nous high contrast plugin another computer'],
      ['Dock icon', 'app icon macOS artwork'],
      ['Dock icon appearance', 'macOS dark light automatic'],
      ['Reset chat appearance','restore chat style'],
      ['Show Quick Action Field','quick actions by page show bottom text field show input outside chats bottom input nav bar'],
      ['Kanban in sidebar','board pin tab automatic show hide'],
      ['Jobs Badge','red number count failed late overdue scheduled jobs sidebar when fixed when seen'],
      ['Usage on Bots & Sessions','provider limits rings sidebar rate remaining More'],
      ['Compact sidebar', 'collapse hide Bot list sidebar and tabs'],
      ['New chat introduction','bot description intro splash greeting on empty chats'],
      ['New chat tips','chat actions in app hints'],
      ['Files in chat','file browser working folder chat header files button in chats'],
      ['Other chats at the top','tabs session strip switch chats'],
      ['Chats under Bots','sidebar placement sessions'],
      ['Line beside chats','line style connector elbow arrows metro rail dividers chats under bots'],
      ['Pinned Bots','faces rows pinned sidebar'],
      ['Reset interface and chat appearance', 'restore defaults'],
    ],
  },
  'Chat & browser': {
    aliases: 'conversation replies web browsing',
    controls: [
      ['Message reactions','emoji like reply'],
      ['Show tool steps', 'inline steps'],
      ['Open links in','web URL default browser Safari browser beside chat links and browser'],
      ['Open pages a Bot shows you','preview browser automatic page suggestion'],
      ['Restore browser tabs','browser history pinned pages'],
      ['Keep website sign-ins','account browser cookies persist logins'],
      ['Show link previews','titles site icons favicon links'],
      ['Show result cards', 'rich cards drafts choices suggestions'],
      ['Suggest previews', 'web page html links local server above message field'],
      ['File changes', 'patches diffs edits collapsed expanded'],
      ['Show Task Progress','checklist active tasks steps above message bar'],
      ['Show thinking summaries', 'provider reasoning summaries'],
      ['Live tool calls', 'tool layout placement bubbles rows header bottom'],
      ['Show completed tool summaries', 'keep completed steps finished tool calls'],
    ],
  },
  'Typing & shortcuts': {
    aliases: 'input',
    controls: [
      ['Send while replying', 'auto steer queue busy'],
      ['Keyboard shortcuts', 'hotkeys commands'],
      ['Default project folder','new chat working directory cwd'],
      ['New chat shortcut','cmd n command n'],
      ['Ask in Sessions','new chat asks for a project session list'],
      ['Ask for a project','new chat project prompt keyboard'],
      ['Wait for models','refresh catalog model picker'],
      ['Bot for Apple Shortcuts','Siri voice shortcut default Bot'],
      ['Main Bot','local gateway main chat star ask every time'],
      ['Bot for new chats','shortcut default bot ask every time'],
      ['System-wide New Chat','global shortcut hotkey command control option n'],
      ['Recent chats in Dock','dock menu shortcuts favorites memo'],
      ['Share Menu','sharing extensions mac system settings share service'],
      ['Check spelling in messages', 'spellcheck spell check typing and sending'],
      ['Send with ⌘ Return', 'command cmd enter shortcut newline'],
      ['Suggest next message', 'autocomplete autopredict predict prediction ghost text tab next prompt'],
    ],
  },
  Notifications: {
    aliases: 'texting restart hermes myself after add-on update',
    controls: [
      ['Completion sound','reply finished tone bell'],
      ['Completion volume','reply sound loudness quieter louder'],
      ['Desktop notifications', 'alerts banners'],
      ['Reply banners in HQ','peek in app notifications replies'],
      ['Outside Chats','other apps replies alerts'],
      ['Show Progress in Menu Bar','live activity running replies jobs status item'],
      ['Group Into One Item','menu bar live activity'],
      ['Show notification previews', 'show message previews notification text'],
      ...Object.values(notificationCategories).map((label):[string,string]=>[label,'alert notifications for '+label]),
    ],
  },
  'Device Access': {
    aliases: 'Mac permissions device access recent requests privacy',
    controls: [
      ['Contacts','address book phone numbers birthdays'],
      ['Location','coordinates street address while locked'],
      ['Reminders','Apple Reminders lists'],
      ['Calendar','Apple Calendar events'],
      ['Photos','library photos videos JPEG favorites'],
      ['Music','now playing play pause skip songs'],
      ['Alarms & timers','alarm clock timer ring wake reminder sound'],
      ['Email & text drafts','mail email drafts attachments text message SMS iMessage Messages'],
    ],
  },
  Phones: {
    aliases: 'iPhone iPad mobile phone pair connect scan QR code remote relay away from home',
    controls: [['Add a Phone', 'iPhone iPad pair connect scan QR code']],
  },
  'Voice & microphone': {
    aliases: 'voice chat speaking speed read aloud',
    controls: [['Read replies aloud','automatic speech read aloud'],['Microphone button','voice memo dictate'],['Memo playback speed','voice memo rate'],['Default voice engine','GPT Live Grok Live realtime'],['Live words','preview dictation partial audio transcript recognition'],['Voice chat engine','GPT Live Grok Live realtime'],['Phone calls','samplehost assistant recording number call history'],['Dictation shortcut','record voice keyboard'],['Microphone', 'audio input device'], ['Gateway transcription', 'speech to text dictate'],['Speech to text', 'transcription provider model language recording length'],
      ['Gateway speech','text to speech synthesis'],['Test microphone','check input level'],['Play test sound','speaker diagnostics'], ['Send memo on release','record audio message'],
      ['Include memo transcript','voice note transcription'], ['Dictation corrections','word fixes heard as replace with'], ['Check live voice','speech diagnostics engines'],['Voice Diagnostics','test record play transcribe audio events copy report support'], ['How Voice Works','help talk interrupt pause memo dictation guide']],
  },
  'Backup & recovery': { aliases: 'restore import export reset layout sync gateway devices',controls:[['Back up Bots','restore encrypted backup move transfer migrate'],['Sync Hermes Desktop models','model preferences favorites web app'],['Keep recent chats offline','cache encrypted local history'],['Gateway settings backup','Hermes import export reset restore defaults'],['Import from HQ','migrate previous app drafts history parked messages Favorites']] },
  'About HQ Bot': { aliases: 'updates version help', controls:[
    ['What’s new','release notes changelog'],['Support','help website'],['Community on Discord','join chat'],
    ['Diagnostics','crash reports errors share logs bug report app log connection health detailed logging debug verbose send performance logs timings mark a slow moment lag stutter'],
    ['Privacy policy','privacy policy'],['Open source licenses','legal notices acknowledgements']
  ] },
  'Tools & permissions': { aliases: 'manage access toolsets MCP servers', bot: true },
  'Tile Model':{aliases:'dashboard tiles scheduled jobs default fallback model pause resume automatic updates',bot:true},
  'Check-ins':{aliases:'proactivity proactive suggestions check ins nudges quiet hours schedule find items teammates watch',bot:true},
  'Vault & keys': { aliases: 'passwords', bot: true },
  Usage: { aliases: 'usage & billing plan cost allowance tokens Nous OpenRouter invoices credits payment method renewal auto reload', bot: true },
}

type Match = { tab: SettingsTab; name: string; bot?: boolean; focus?: string; open?: 'skills' | 'connectors' }

const checkIns = [
  ['Advanced', 'Bring up open items during chats', 'overdue urgent first hourly chat check small model lookback open items per message stale nudge repeated requests mail calendar command line cli teammate bots'],
  ['Morning check-in', 'Morning check-in', 'check-in time quiet morning all clear daily brief'],
  ['Quiet hours', 'Quiet hours start', 'night do not disturb'],
  ['What it may read', 'Read recent chats', 'sources connected apps 1:1 chats other bots GBrain knowledge base'],
  ['Where it tells you', 'Send suggestions to', 'delivery ideas dashboard only look into it first'],
  ['Watch for & leave alone', 'Watch for', 'guidance ignore highlight'],
  ['Open items & history', 'Check-in history', 'check-in history past items cards dashboard page'],
] as const

function settingsMatches(
  query: string,
  prefs: Pick<Preferences, 'showSteps' | 'notifications'> & Partial<Pick<Preferences, 'appearance' | 'wallpapers' | 'sessionSources'>>,
  remote = false,
  openClaw = false,
) {
  const term = words(query) === words(uiText('Settings')) ? '' : words(query)
    .replace(/\bsettings?\b/g, '')
    .trim()
  const matches: Match[] = []
  if (term) {
    for (const theme of themesFor(openClaw)) {
      const name = theme.id === 'nous' ? 'HQ' : theme.label
      if (matchWords([name, theme.label, theme.id, 'theme skin app look'].join(' '), term)
          && term.split(' ').some(part => words(name + ' ' + theme.id).includes(part)))
        matches.push({ tab: 'Appearance', name, focus: 'App look' })
    }
    if (!openClaw) {
      // A category-only search should open its overview, not the first detail page.
      const checkTerm = term.replace(/\b(?:proactivity|check[ -]?ins?)\b/g,'').trim()
      for (const [name, focus, aliases] of checkIns)
        if (checkTerm && matchWords([name, uiText(name), aliases].join(' '), checkTerm))
          matches.push({ tab: 'Check-ins', name, focus, bot: true })
      for (const [name, aliases, open] of [
        ['Skills', 'installed skills', 'skills'],
        ['Tools', 'toolsets web search terminal video image generation make a video computer use', undefined],
        ['Connectors', 'mcp servers shopify' + (paymentsAvailable() ? ' shop pay stripe link' : ''), 'connectors'],
      ] as const)
        if (matchWords([name, uiText(name), aliases, 'capabilities'].join(' '), term))
          matches.push({ tab: 'Tools & permissions', name, bot: true, open, focus: open ? undefined : 'Search tools' })
    }
  }
  for (const tab of Object.keys(sections) as SettingsTab[]) {
    if (openClaw && tab === 'Device Access') continue
    const { aliases, controls, bot } = sections[tab]
    if ((remote || openClaw) && tab === 'Voice & microphone') {
      if (term) {
        for (const [name, aliases] of controls ?? []) {
          if (openClaw && !clawVoiceControls.has(name)) continue
          if (matchWords(name + ' ' + uiText(name) + ' ' + aliases, term)) matches.push({ tab, name, focus: name })
        }
      }
      if (
        !term ||
        matchWords(
          openClaw
            ? 'Read aloud speaking voice speed voice input memo dictation corrections word fixes'
            : 'Read aloud speaking voice speed gateway transcription gateway speech voice memo dictation corrections word fixes diagnostics',
          term,
        )
      )
        matches.push({ tab, name: 'Read aloud' })
      continue
    }
    if (remote && tab === 'Vault & keys') {
      if (!term || matchWords('Vault passwords ' + uiText('Vault'), term)) matches.push({ tab, name: 'Vault', bot })
      continue
    }
    if (!term || words(tab) === term || words(uiText(tab)) === term) {
      matches.push({
        tab,
        name: tab,
        bot,
        focus: tab === 'Notifications' ? 'Desktop notifications' : undefined,
      })
      continue
    }
    const fields = controls?.filter(([label, other]) =>
      matchWords(
        label + ' ' + uiText(label) + ' ' + (openClaw && label === 'Open at launch' ? 'startup destination last chat sessions' : other),
        term,
      ),
    )
    if (fields?.length) {
      for (const [name] of fields) {
        if (name === 'Follow gateway theme' && !openClaw) continue
        if (name === 'Show Task Progress' && !openClaw) continue
        if (name === 'HQ Themes for Desktop' && openClaw) continue
        if (name === 'Import from HQ' && !remote) continue
        if (name === 'Outside Chats' && prefs.sessionSources?.outside === false) continue
        if (
          openClaw &&
          [
            'Default project folder',
            'Ask in Sessions',
            'Ask for a project',
            'Kanban in sidebar',
            'Files in chat',
            'Check plugins at launch',
            'Import from HQ',
            'Message reactions',
            'Suggest previews',
            'Suggest next message',
            'Gateway settings backup',
            'Sync Hermes Desktop models',
            'Outside Chats',
            notificationCategories.groups,
            notificationCategories.computer,
            notificationCategories.tasks,
            notificationCategories.inbox,
          ].includes(name)
        )
          continue
        let focus = name
        if (name === 'Soft Cards' && !prefs.wallpapers?.app?.photo && !prefs.wallpapers?.app?.preset && !prefs.wallpapers?.app?.color && (!prefs.wallpapers?.app?.pattern || prefs.wallpapers.app.pattern === 'plain')) focus = 'App background'
        const desktop = prefs.appearance?.['hqn.theme.desktopLook'] === true
        if (
          (!desktop && ['Desktop radius', 'Desktop composer'].includes(name)) ||
          (desktop && ['Bubble finish', 'Message color'].includes(name))
        )
          focus = 'Desktop look'
        if (!prefs.showSteps && (name === 'Live tool calls' || name === 'Show completed tool summaries'))
          focus = 'Show tool steps'
        if (!prefs.notifications && tab === 'Notifications' && name !== 'Completion sound' && name !== 'Completion volume')
          focus = 'Desktop notifications'
        matches.push({ tab, name, focus })
      }
    } else if (matchWords(tab + ' ' + uiText(tab) + ' ' + aliases, term)) matches.push({ tab, name: tab, bot })
  }
  // Direct control and page names beat keywords on a different page.
  if (term) {
    const parts = term.split(/\s+/)
    const direct = (match: Match) => {
      const tokens = words(match.name + ' ' + uiText(match.name)).split(' ')
      return Number(parts.every((part) => tokens.includes(part)))
    }
    matches.sort((a, b) => direct(b) - direct(a))
  }
  return matches
}

// Everything else on the page depends on a Hermes speech service.
const clawVoiceControls = new Set([
  'Read replies aloud', 'Memo playback speed', 'Microphone', 'Microphone button', 'Dictation shortcut',
  'Send memo on release', 'Include memo transcript', 'Dictation corrections', 'How Voice Works', 'Voice Diagnostics',
])

// The palette and the Settings sidebar resolve to the same control and prerequisite.
export function preferenceResults(query: string, prefs: Preferences, host?: HostInfo) {
  const recording = canUseMicrophone(host, prefs)
  const matches = settingsMatches(query, prefs, isRemote(host), clawLook(host))
  return matches.filter(({ tab, name }) => {
    // HQ's own Bots take a message at any time, so there is nothing to choose.
    if (['Send while replying', 'Show thinking summaries'].includes(name) && isHQ(host)) return false
    if ((name === 'Start HQ at login' || name === 'Run Bots while you’re away' || name === 'Back up Bots') && (!isHQ(host) || !host?.ownBots)) return false
    if (name === 'Follow gateway theme' && !host?.clawCatalogs?.themes) return false
    if (tab === 'Voice & microphone') {
      if (
        host?.readOnly &&
        [
          'Gateway transcription',
          'Speech to text',
          'Gateway speech',
          'Live words',
          'Default voice engine',
          'Voice chat engine',
          'How Voice Works',
        ].includes(name)
      )
        return false
      if (
        !recording &&
        [
          'Microphone',
          'Microphone button',
          'Dictation shortcut',
          'Send memo on release',
          'Include memo transcript',
          'Dictation corrections',
          'Test microphone',
          'Play test sound',
        ].includes(name)
      )
        return false
    }
    if (!canOpenPreference(host, tab)) return false
    if (host?.readOnly && name === 'Default project folder') return false
    if (name === 'Ask for a project' && prefs.newChatKey?.mode === 'botChat') return false
    return (
      host?.platform === 'darwin' ||
      ![
        'Working Ring',
        'Thinking Bar',
        'Dock icon',
        'Dock icon appearance',
        'Share Menu',
        'Recent chats in Dock',
        'System-wide New Chat',
        'Bot for Apple Shortcuts',
      ].includes(name)
    )
  })
}

type GatewayResult = { name: string; detail: string; entry?: GatewayEntry }
export function gatewayResults(query: string, host?: HostInfo) {
  const term = words(query) === words(uiText('Settings')) ? '' : words(query)
    .replace(/\bsettings?\b/g, '')
    .replace(/\badding\b/g, 'add')
    .replace(/\bchanging\b/g, 'change')
    .replace(/\bswitching\b/g, 'switch')
    .trim()
  const matches: GatewayResult[] = []
  if (!term) return matches
  const translated = (key: string) => uiText(key) !== key && words(uiText(key)) === term
  if (translated('Add gateway') || (
      /\b(add|new|another|second|address)\b/.test(term) &&
      /(gateway|server|connection)/.test(term) &&
      matchWords('add new another connect to second remote hermes gateways servers connections address', term)
  ))
    matches.push({ name: 'Add gateway', detail: 'Connect to a Hermes address', entry: 'add' })
  if (translated('Gateways') ||
    matchWords(
      'gateways change switch choose open saved other manage edit rename remove remote connect sign in nous servers accounts connections read only background all together',
      term,
    )
  )
    matches.push({ name: 'Gateways', detail: 'Switch gateways or manage saved connections' })
  if (macOrWindows(host?.platform)) {
    if (
      /cloud|hosted/.test(term) &&
      matchWords(
        'Hermes Cloud hosted agents Desktop compute storage spending team Nous Portal gateway connect add',
        term,
      )
    )
      matches.push({ name: 'Hermes Cloud', detail: 'Manage hosted agents and desktops', entry: 'cloud' })
  }
  if (
    (macOrWindows(host?.platform) || host?.platform === 'linux') &&
    (translated('Connect with SSH') || (/ssh|tunnel|forward/.test(term) &&
    matchWords('Connect with SSH key tunnel forwarded private previews remote gateway add', term)))
  )
    matches.push({
      name: 'Connect with SSH',
      detail: 'Connect to a private Hermes dashboard',
      entry: 'ssh',
    })
  if (
    host?.ownBots &&
    (translated('Run Bots on this Mac') ||
    (/\b(?:run|local|own|without|codex|claude|ollama|studio|api|harness|key)\b/.test(term) &&
      matchWords('Run Bots on this Mac computer locally local own HQ without Hermes OpenClaw gateway harness API key Claude Code Codex Ollama LM Studio', term)))
  )
    matches.push({ name: 'Run Bots on this Mac', detail: 'No gateway to install', entry: 'hq' })
  if (
    translated('Connect to OpenClaw') || (/open ?claw/.test(term) &&
    matchWords('Connect to OpenClaw Open Claw gateway setup code token password sign in chat add', term))
  )
    matches.push({ name: 'Connect to OpenClaw', detail: 'Open Bots and chats in HQ', entry: 'openclaw' })
  return matches
}

type ConfigurationResult = {
  fieldKey?: string
  name: string
  detail: string
  route: Exclude<SettingsRoute, { page: 'preferences' }>
  /** Opens Edit Bot instead of a page. */
  edit?: true
  /** Opens a page of More. */
  work?: 'memory' | 'skills' | 'tiles'
  section: 'HQ' | 'OpenClaw' | 'Interactive setup' | 'Hermes' | 'Advanced settings' | 'Settings' | 'Chat'
}

export function fieldRoute(query: string): ConfigurationResult['route'] {
  return { page: 'settings', query: query || undefined }
}

/** What Files, Memory and Skills hold when HQ runs the Bots. */
export const hqWork: Record<'files' | 'memory' | 'skills' | 'tiles', { detail: string; aliases: string }> = {
  files: { detail: 'What your Bots made, and what you sent them', aliases: 'documents pictures attachments made downloads' },
  memory: { detail: 'What your Bots remember, and what they know about you', aliases: 'notes remember forget about you facts' },
  skills: { detail: 'Steps your Bots follow when a task calls for them', aliases: 'instructions abilities add install new SKILL.md Claude Code Codex' },
  tiles: { detail: 'Pages your Bots make for you, on one board', aliases: 'dashboard widgets board live data' },
}
export function configurationResults(query: string, host?: HostInfo, fields?: FieldInfo[]) {
  const matches: ConfigurationResult[] = []
  const remote = isRemote(host)
  if (isHQ(host)) {
    if (matchWords(uiText('Models & keys') + ' Models & keys providers API key Claude Code Codex Ollama LM Studio OpenAI Anthropic OpenRouter local custom address', query))
      matches.push({ section: 'HQ', name: 'Models & keys', detail: 'What runs your Bots', route: { page: 'model' } })
    if (matchWords(uiText('What it may do') + ' ' + uiText('Bot instructions') + ' What it may do permissions access approvals ask first full access folder instructions personality', query))
      matches.push({ section: 'HQ', name: 'Edit Bot', detail: 'Instructions, folder and what it may do', route: { page: 'profile' }, edit: true })
    if (canOpenAgent(host, 'system', 'gateway-usage') && matchWords(uiText('Token Usage') + ' Token Usage history replies statistics how much', query))
      matches.push({ section: 'HQ', name: 'Token Usage', detail: 'Tokens your Bots used', route: { page: 'system', query: 'gateway-usage' } })
    for (const work of ['memory', 'skills', 'tiles'] as const) {
      if (!canOpenWork(host, work)) continue
      const name = destinations[work].label
      if (matchWords([uiText(name), name, hqWork[work].aliases].join(' '), query))
        matches.push({ section: 'HQ', name, detail: hqWork[work].detail, route: { page: work === 'skills' ? 'extensions' : 'memory' }, work })
    }
    return matches
  }
  if (isOpenClaw(host)) {
    for (const [key, name] of Object.entries(clawSections))
      if (canOpenAgent(host, 'system', key) && matchWords(uiText(name) + ' ' + clawSearchText(key as ClawSection, host?.clawCatalogs?.skillSearch), query))
        matches.push({
          section: 'OpenClaw',
          name,
          detail: 'OpenClaw tools',
          route: { page: 'system', query: key },
        })
    return matches
  }
  if (words(query).length > 1) {
    for (const { key } of fieldMatches(fields ?? knownFields, query).slice(0, 60))
      matches.push({
        fieldKey: key,
        section: 'Advanced settings',
        name: fieldLabel(key),
        detail: key,
        route: fieldRoute(key),
      })
    if (remote) {
      for (const [key, target] of [
        ['agent.reasoning_effort', 'reasoning'],
        ['model_context_length', 'context'],
        ['approvals.mode', 'approvals'],
      ] as const) {
        if (matchWords(key + ' ' + fieldLabel(key), query))
          matches.push({section:'Chat', name:fieldLabel(key), detail:'This conversation', route:{page:'session',query:target}})
      }
    }
    if (matchWords('Capabilities Plugins add-ons addons extensions find install plugin catalog', query))
      matches.push({section:'Hermes', name:'Plugins', detail:'Apps & extensions', route:{page:'extensions', query:'plugins'}})
  }
  for (const [page, key, name, detail] of agentResults(query)) {
    if (!canOpenAgent(host, page, key)) continue
    matches.push({
      section: page === 'setup' ? 'Interactive setup' : 'Hermes',
      name: page === 'setup' && key === 'config' ? 'Agent behavior setup' : name,
      detail,
      route: { page, query: key },
    })
  }
  for (const [page, label, description] of pages) {
    if (Object.hasOwn(destinations, page) || !canOpenAgent(host, page)) continue
    const chat = page === 'session' || page === 'slash'
    const name = remote && page === 'system' ? 'System status' : (settingsPageLabels[page] ?? label)
    const detail =
      remote && page === 'system'
        ? 'Gateway status and activity'
        : remote && page === 'model'
          ? 'Provider accounts and API keys'
          : description
    const alias = page === 'session' ? 'Conversation details' : ''
    if (matchWords(['Hermes', alias, label, uiText(label), name, uiText(name), detail].join(' '), query))
      matches.push({ section: chat ? 'Chat' : 'Settings', name, detail, route: { page } })
  }
  for (const [id, label, detail] of categories) {
    const name = id === 'models' ? 'Model & reasoning' : id === 'memory' ? 'Memory settings' : label
    if (matchWords([name, uiText(name), label, uiText(label), detail].join(' '), query))
      matches.push({
        section: name === label ? 'Advanced settings' : 'Settings',
        name,
        detail,
        route: { page: 'settings', query: '#' + id },
      })
  }
  return matches
}
