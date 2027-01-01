import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { configurationResults, gatewayResults, hqWork } from '../src/settingsSearch'
import { canOpenAgent, clawLook, engineName, isHQ, isOpenClaw } from '../src/shared/availability'
import catalog from '../src/shared/chinese.json'
import { botActions, workRoute } from '../src/shared/gatewayActions'
import { scheduleWords } from '../src/shared/hqSetup'
import { hqKeepWords } from '../src/shared/gatewayRemoval'
import { forThisComputer, uiText } from '../src/shared/localization'
import { defaultRail, visibleRail } from '../src/shared/rail'
import type { HostInfo, Thread } from '../src/shared/types'
import { sessionFacts } from '../src/shared/sessionFacts'
import { errorWords, valueMessages } from '../src/shared/errorWords'
import { errorText } from '../src/shared/identity'
import { outcome } from '../src/shared/questions'
import { refusedTitle, toolTitle } from '../src/shared/messages'
import { HostError } from '../electron/hqHost/types'
import ts from 'typescript'

const hq = { engine: 'openclaw', harness: 'hq', gatewayName: 'On this Mac', platform: 'darwin' } as HostInfo
const jobs = { ...hq, clawCatalogs: { jobs: true, skills: true, plugins: true, themes: true, agentManager: true } } as unknown as HostInfo
const claw = { engine: 'openclaw', gatewayName: 'Studio', platform: 'darwin' } as HostInfo
const hermes = { platform: 'darwin', ownBots: true } as HostInfo

test('a window of HQ’s own Bots is told apart, and names itself', () => {
  assert.deepEqual([hq, claw, hermes].map(isHQ), [true, false, false])
  assert.deepEqual([hq, claw, hermes].map(isOpenClaw), [true, true, false])
  assert.deepEqual([hq, claw, hermes].map(engineName), ['HQ', 'OpenClaw', 'Hermes'])
  assert.deepEqual([hq, claw, hermes].map(clawLook), [false, true, false])
  assert.equal(engineName(undefined), 'Hermes')
})

test('only listed pages open for HQ’s own Bots, also before the first catalog', () => {
  for (const host of [hq, jobs]) {
    assert.equal(canOpenAgent(host, 'model'), true)
    assert.equal(canOpenAgent(host, 'model', 'custom-endpoints'), false)
    for (const page of ['settings', 'profile', 'extensions', 'channels', 'memory', 'console', 'board', 'projects', 'system'] as const)
      assert.equal(canOpenAgent(host, page), false, page)
    for (const section of ['agentManager', 'agentFiles', 'skillManager', 'plugins', 'providers', 'approvals', 'speech', 'about'])
      assert.equal(canOpenAgent(host, 'system', section), false, section)
  }
  assert.equal(canOpenAgent(hq, 'system', 'schedules'), false)
  assert.equal(canOpenAgent(jobs, 'system', 'schedules'), true)
})

test('Bot Info and the rail offer what HQ’s own Bots have', () => {
  assert.deepEqual(botActions(hq), { defaultModel: 'agent', instructions: 'hq', advanced: false, skills: { page: 'skills' }, memory: { page: 'memory' }, connections: 'hq' })
  assert.equal(botActions({ ...hq, readOnly: true }).defaultModel, 'readOnly')
  assert.ok(workRoute(jobs, 'jobs'))
  assert.ok(!workRoute(jobs, 'terminal'))
  const pins = visibleRail(defaultRail(jobs), jobs)
  assert.ok(pins.includes('bots') && pins.includes('sessions') && pins.includes('jobs'))
  assert.ok(!pins.some((id) => id.startsWith('openclaw:')))
})

test('search finds Run Bots on this Mac and Models & keys', () => {
  for (const words of ['run bots', 'ollama', 'claude code', 'codex', 'without hermes'])
    assert.ok(gatewayResults(words, hermes).some((row) => row.entry === 'hq'), words)
  assert.deepEqual(configurationResults('api key', hq).map((row) => row.route), [{ page: 'model' }])
  for (const words of ['permissions', 'access', 'ask first'])
    assert.ok(configurationResults(words, hq).some((row) => row.edit && row.name === 'Edit Bot'), words)
  assert.ok(!configurationResults('memory', claw).some((row) => row.edit))
  assert.deepEqual(configurationResults('dreaming', jobs), [])
  assert.ok(!configurationResults('api key', claw).some((row) => row.section === 'HQ'))
})

const source = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
/** Every sentence literal of the setup screens, whichever helper shows it. */
const sentences = (text: string) =>
  [...text.matchAll(/'([A-Z%][^'\n]*)'/g)].map((match) => match[1]).filter((words) => /[a-z].* |%@ /.test(words) || uiCalls.has(words))
const setup = source('src/components/HQSetup.tsx')
const knowledge = source('src/components/HQKnowledge.tsx')
const uiCalls = new Set([...(setup + knowledge).matchAll(/(?:uiText|fill)\(\s*'([^'\n]+)'/g)].map((match) => match[1]))

test('every sentence of the new screens has both Chinese scripts', () => {
  const words = new Set([
    ...uiCalls,
    ...sentences(setup),
    // A product's name stays as it is.
    ...sentences(knowledge).filter((words) => words !== 'Claude Code'),
    scheduleWords,
    ...Object.values(hqWork).map((page) => page.detail),
    'All Bots', 'No Bot uses it', 'When it can run',
    'Used a skill', 'Read a file of a skill', 'Saved a skill', 'Searched its chats', 'Read an earlier chat',
    hqKeepWords,
    'Run Bots on this Mac', 'No gateway to install', 'Models & keys', 'What runs your Bots', 'Bots on this Mac',
    'Use Claude Code, Codex, a local model or an API key.', 'HQ couldn’t start your Bots', 'Opening your Bots', 'Starting your Bots…',
    'Your chats and files are still on this Mac.', 'Start your Bots again.', 'Bots you make here show up in this list.',
    'Run Bots on this Mac, or connect to Bots that already run somewhere else.',
    'HQ found Hermes on this Mac. Start it to open your chats, run Bots with HQ, or connect to a Bot elsewhere.',
    'HQ couldn’t find Hermes. Choose “Set up Hermes” for installation help.',
    'Allow in this chat', 'Bot request', 'Restored after HQ restarted', 'No model yet', 'New chats start with it',
    'Add a key, a local server or an installed app to choose a model.', 'This Bot’s name, photo and face are kept on this Mac.',
    'Bots that run in HQ don’t have this tool yet.', 'No Bots are available on this computer yet.', 'Default model',
    'Keep chat commands separate from messages and attachments.', 'Use a plain text follow-up or wait for the reply to finish.',
    'This Mac turns your speech into words. Your Bot receives the words.', 'Chat commands',
    'Start a new chat with /new to start fresh. Notes your Bot saved stay.',
    'This removes the chat and its history from this Mac. You can’t undo this.',
    'This clears the conversation so you can start fresh. The Bot’s notes and files stay.',
    'Browse without sending messages, decisions or changes. Saved drafts stay here.', 'Read-only', 'Refresh', 'View', 'Connecting…',
    'Quit while Bots are working?', 'Their work stops here. What they have written so far is saved.', 'Keep open', 'Quit anyway',
    'Choose a folder for this Bot', 'Choose', 'Show all %@ lines',
    'Give “%@” full access?', 'It will never ask first. It can read, change and delete anything you can on this Mac.', 'Give Full Access',
    'A schedule finished', 'A schedule failed', 'Review an approval request', 'A question needs your reply',
    'This file is no longer there.', 'Open this file from the chat that names it.', 'This file changed or is missing. Open it again.',
    'HQ only opens files in this Bot’s own folder. Ask the Bot to put a copy there.', 'Reopen the file in its original chat.',
    'Full access wasn’t given, so nothing changed.', 'Change a file that can run programs', 'Create a file that can run programs', 'Save a note',
    'Save a new skill', 'Change a skill', 'Change a file of a skill', 'Add a file to a skill', 'Choose a folder with skills',
    'This chat holds text from web pages. Every Bot that has this skill follows what it says from now on.',
    ...[...source('electron/hqHost/skills.ts').split('const say = {')[1].split('\n}')[0].matchAll(/: '([^'\n]+)'/g)].map((match) => match[1]),
    'Use a connected app',
    ...['policy', 'tools', 'jobs', 'host', 'apps'].flatMap((name) => {
      const text = source('electron/hqHost/' + name + '.ts')
      return [...text.matchAll(/(?:note|Note)(?:: | = )'([^']+)'|'(“Allow in this chat” covers [^']+)'/g)].map((match) => match[1] ?? match[2])
    }),
  ])
  assert.ok(uiCalls.size > 50, 'the scan reads the screens')
  for (const key of words) {
    assert.ok(Object.hasOwn(catalog, key), key)
    for (const language of ['zh-Hans', 'zh-Hant'] as const)
      assert.match(uiText(key, language), /[\u4e00-\u9fff]/, key)
    assert.doesNotMatch(key, /\b(harness|engine|host|protocol|daemon)\b/i, key)
    // Windows and Linux never hear about a Mac.
    assert.doesNotMatch(forThisComputer(key, true, false), /\bMac\b/, key)
    assert.doesNotMatch(forThisComputer(key, false, true), /\bMac\b|Keychain/, key)
  }
})

/** Sentences of one file, with `%@` where a value goes. */
function literals(path: string) {
  const file = ts.createSourceFile(path, source(path), ts.ScriptTarget.Latest, true)
  const found: { text: string; node: ts.Node }[] = []
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node)) found.push({ text: node.text, node })
    else if (ts.isTemplateExpression(node)) found.push({ text: node.head.text + node.templateSpans.map((part) => '%@' + part.literal.text).join(''), node })
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found.filter(({ text }) => /^[A-Z%“].* .*[.?!]$/.test(text) && !/^(?:SELECT|INSERT|UPDATE|DELETE|CREATE|AND) /.test(text))
}
test('what HQ’s own Bots answer with has both Chinese scripts too', () => {
  const words = new Set<string>()
  // These files only write to the person.
  for (const name of ['chat', 'host', 'service', 'files', 'alerts', 'providers', 'store'])
    for (const { text, node } of literals('electron/hqHost/' + name + '.ts'))
      // A key of the table that rewords OpenClaw's sentences is never shown.
      // “The person” is how HQ speaks to the Bot.
      if (!(ts.isPropertyAssignment(node.parent) && node.parent.name === node) && !text.startsWith('The person ')) words.add(text)
  // The rest also write to the Bot, in the same kind of sentence, so only what clearly goes to the person counts.
  for (const name of ['claude', 'codex', 'model'])
    for (const { text, node } of literals('electron/hqHost/drivers/' + name + '.ts')) {
      let up = node.parent
      while (up && !ts.isStatement(up)) {
        const shown = ts.isPropertyAssignment(up) ? up.name.getText() === 'text' && /type: 'notice'/.test(up.parent.getText())
          : ts.isCallExpression(up) && /^(?:failure|this\.finish)$/.test(up.expression.getText())
        if (shown) words.add(text)
        up = up.parent
      }
    }
  for (const name of readdirSync(new URL('../electron/hqHost', import.meta.url), { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.ts')))
    for (const { text, node } of literals('electron/hqHost/' + name.replaceAll('\\', '/')))
      if (ts.isNewExpression(node.parent) && node.parent.expression.getText() === 'HostError' && !text.startsWith('The person ')) words.add(text)
  for (const words_ of ['Signed in through %@.', 'Uses the service in your own %@ settings.', 'Uses the key helper in your %@ settings. Each reply may be billed.'])
    words.add(words_)
  assert.ok(words.size > 80, 'the scan reads the sentences')
  const missing = [...words].filter((key) => !Object.hasOwn(catalog, key))
  assert.deepEqual(missing, [])
  assert.deepEqual([...words].filter((key) => key.includes('%@') && !/^(?:Signed|Uses|“)/.test(key) && !valueMessages.includes(key)), [])
  assert.match(errorWords('Uses your Claude Max plan.', 'zh-Hans'), /Max 套餐/)
})

test('a refusal reaches the person as its sentence alone', () => {
  const sentence = 'HQ needs at least one Bot. Create another one before you delete this one.'
  // Electron writes an error's name before its message.
  assert.equal(errorText(Error("Error invoking remote method 'hq:call': " + new HostError('INVALID_REQUEST', sentence))), sentence)
})

test('session details name things a person knows, and leave ids out', () => {
  const chat = { profile: 'otto', sid: 'agent:otto:main', storedId: 'x', source: 'OpenClaw', provider: 'custom-0a1b2c3d', model: 'sample', prompts: [], rows: [] } as unknown as Thread
  const facts = Object.fromEntries(sessionFacts(chat, undefined, 'HQ', 0, String, { Bot: 'Otto', Provider: 'Studio' }))
  assert.deepEqual(facts, { Bot: 'Otto', Status: 'Idle', Model: 'sample', Provider: 'Studio' })
  assert.equal(Object.fromEntries(sessionFacts(chat, undefined, 'Studio')).Source, 'OpenClaw')
})

test('a decision that reached the Bot is not left waiting for a confirmation', () => {
  const answer = { profile: 'otto', sid: 'agent:otto:main', id: 'q', type: 'approval', rpc: true, value: 'deny' } as never
  const asked = { id: 'q', type: 'approval', rpc: true, title: 'Run a command', choices: [] } as never
  assert.equal(outcome({ ...(asked as object), settled: true } as never, answer)?.text, 'Denied')
  assert.equal(outcome(asked, answer)?.text, 'Response sent · Awaiting confirmation')
})

test('a step the person refused never reads as done', () => {
  assert.equal(refusedTitle(true, 'The person said no to this. Do not try to do the same thing another way.'), 'Not allowed, so it didn’t run')
  assert.equal(refusedTitle(true, 'This was not allowed.'), 'Not allowed, so it didn’t run')
  for (const why of ['Nobody answered this request in time.', 'The person wrote a message instead of answering this request.', 'This was stopped before anyone answered.'])
    assert.equal(refusedTitle(true, why), 'Not allowed, so it didn’t run')
  assert.equal(refusedTitle(true, 'The disk is full.'), undefined)
  assert.equal(refusedTitle(false, 'The person said no in the letter.'), undefined)
  assert.equal(toolTitle('ask_person'), 'Asked you a question')
})

test('the setup screens keep to the published rules for Claude Code and Codex', () => {
  assert.match(setup, /billed to your own account/)
  assert.doesNotMatch(setup, /ProviderMark|<img/)
  for (const [, url] of setup.matchAll(/'(https:\/\/[^']+)'/g))
    assert.match(new URL(url).hostname, /(^|\.)(claude\.com|openai\.com|ollama\.com|lmstudio\.ai|openrouter\.ai)$/)
})
