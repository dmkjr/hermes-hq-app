/**
 * HQ's own Bots for a phone in a simulator, without a window, a model or a network:
 *
 *   npx tsx scripts/hq-phone-dev.ts --port 18931 --dir <empty folder>
 *
 * It writes the code for a phone to `<dir>/code.txt`, allows every phone by itself, and writes what happens to
 * `<dir>/state.json`. Never use it with real Bots: only a phone on this Mac can connect, and codes hold 127.0.0.1, which
 * HQ itself never puts in one (`loopback`).
 *
 * Commands, one per line on stdin or as an empty file `<dir>/do/<command>` (removed once done; words joined by `+`):
 *
 *   code              a new code in code.txt
 *   down | up         close the door, and open it again
 *   sleep             as if this Mac slept and woke
 *   allow | deny      answer the open request on this Mac
 *   answer <text>     answer the open question on this Mac
 *   say <text>        a message from this Mac to otto
 *   say wren <text>   the same to wren
 *   stop              stop the reply in otto's chat
 *   mark | read       otto's Garden plan as unread, or as read, on this Mac
 *   delete | over     delete Garden plan, or start it over
 *   write <text>      a message from this Mac into Garden plan
 *   photos            a chat "Garden photos" with four photos of about 5 MB
 *   name <text>       give the Mac another name
 *   phone <text>      rename the phone
 *   full on | off     let the phone use Bots with Full access
 *   access ask | folder | full     what otto may do
 *   readonly on | off
 *   certificate       a new certificate for the same Mac, then a new code
 *   remove            remove every phone
 *   refuse | accept   what the dialog answers from now on
 *   quit
 *
 * A message with `run` asks before a command, `send` asks as a connected app does, `ask` asks a question and `slow`
 * takes ten seconds. `--dead-name` puts an address that doesn't work first in the code. To make the Mac go silent
 * without a goodbye, stop this process with `kill -STOP <pid>` and go on with `kill -CONT <pid>`.
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { parseArgs, promisify } from 'node:util'
import { makeCertificate } from '../electron/hqHost/certificate'
import type { Fields, ShrinkPicture } from '../electron/hqHost/types'
import { localPrincipal } from '../electron/hqHost/wire'
import { fakeMac, plainCipher } from '../tests/support/fake-phone'
import type { HQAccess } from '../src/shared/hqHost'

const { values: args } = parseArgs({ options: { port: { type: 'string', default: '18931' }, dir: { type: 'string' }, 'dead-name': { type: 'boolean', default: false } } })
const dir = args.dir ? resolve(args.dir) : mkdtempSync(join(tmpdir(), 'hq-phone-dev-'))
const doing = join(dir, 'do')
mkdirSync(doing, { recursive: true })
const file = (name: string, text: string) => {
  writeFileSync(join(dir, name + '.new'), text, { mode: 0o600 })
  renameSync(join(dir, name + '.new'), join(dir, name))
}

/** A JPEG made by macOS's own `sips`, which stands in for the copies HQ makes of pictures (`electron/phonePicture.ts`). */
async function jpeg(from: string | Buffer, edge: number, quality: number) {
  const [source, out] = ['in', 'out'].map((end) => join(dir, `picture-${randomUUID()}.${end}`))
  try {
    if (typeof from !== 'string') writeFileSync(source, from, { mode: 0o600 })
    await promisify(execFile)('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), '-Z', String(edge), typeof from === 'string' ? from : source, '--out', out])
    return readFileSync(out)
  } finally {
    for (const path of [source, out]) rmSync(path, { force: true })
  }
}
const shrink: ShrinkPicture = async ({ path, data }, edge) => ({ data: await jpeg(path ?? data!, edge, 80), mime: 'image/jpeg' })
/** As large as a photo of a phone: a sky, a hill and a sun in its own colour, with the grain of a camera. */
function photo(hue: number[]) {
  const [width, height] = [4032, 3024]
  const bitmap = Buffer.alloc(54 + width * height * 3)
  bitmap.write('BM')
  bitmap.writeUInt32LE(bitmap.length, 2)
  for (const [value, at] of [[54, 10], [40, 14], [width, 18], [height, 22]]) bitmap.writeUInt32LE(value, at)
  bitmap.writeUInt16LE(1, 26)
  bitmap.writeUInt16LE(24, 28)
  for (let y = 0, at = 54; y < height; y++)
    for (let x = 0; x < width; x++) {
      const hill = y < 900 + 300 * Math.sin(x / 640)
      const sun = (x - 2900) ** 2 + (y - 2200) ** 2 < 340 ** 2
      const grain = Math.random() * 26
      for (const part of hue) bitmap[at++] = Math.min(255, (sun ? 225 : hill ? part * 0.45 : part * (0.6 + y / height / 2.5)) + grain)
    }
  return bitmap
}

const now = { name: 'Studio Mac', accept: true, code: '', number: '', last: 'starting' }
const mac = await fakeMac(join(dir, 'mac'), {
  confirm: async (kind, number) => {
    now.number = number
    console.log(`${now.accept ? 'Allowing' : 'Refusing'} an ${kind} that shows ${number}`)
    // Long enough for the number to be seen on the phone.
    await new Promise((next) => setTimeout(next, 1500))
    return now.accept
  },
  confirmFull: async () => true,
  macName: () => now.name,
  localName: () => (args['dead-name'] ? 'hqphone-nobody' : ''),
  port: Number(args.port),
}, plainCipher, undefined, { shrink })

const host = (method: string, params: Fields = {}) => mac.host().request(method, params, localPrincipal) as Promise<Record<string, never>>
const say = (bot: string, message: string) => host('chat.send', { sessionKey: `agent:${bot}:main`, message, idempotencyKey: 'mac-' + randomUUID() })
const garden = 'agent:otto:hq-garden'
const phones = async () => (await mac.ask({ action: 'phones' })).phones!

async function newCode() {
  const { phoneCode } = await mac.ask({ action: 'addPhone' })
  now.code = phoneCode!.id
  file('code.txt', phoneCode!.code)
  console.log('A new code is in ' + join(dir, 'code.txt'))
}
async function resolveApproval(decision: string) {
  const [open] = (await host('exec.approval.list')).approvals as Fields[]
  if (!open) throw Error('Nothing is waiting for an answer.')
  await host('approval.resolve', { id: open.id, revision: open.revision, decision })
}
async function answerQuestion(text: string) {
  const [open] = (await host('question.list')).questions as { id: string; questions: { questionId: string }[] }[]
  if (!open) throw Error('No question is open.')
  await host('question.resolve', { id: open.id, answers: Object.fromEntries(open.questions.map(({ questionId }) => [questionId, [text]])) })
}
async function newCertificate() {
  const saved = join(mac.data, 'hq-host', 'mac-certificate')
  await mac.again(() => {
    const before = JSON.parse(plainCipher.decryptString(readFileSync(saved))) as Fields
    writeFileSync(saved, plainCipher.encryptString(JSON.stringify({ ...before, ...makeCertificate(['hq-new.local'], Date.now()) })), { mode: 0o600 })
  })
  listen()
  await newCode()
}
const commands: Record<string, (text: string) => unknown> = {
  code: newCode,
  down: () => mac.ask({ action: 'phonesOn', on: false }),
  up: () => mac.ask({ action: 'phonesOn', on: true }),
  sleep: () => { mac.service.phoneSleep(); mac.service.phoneWake() },
  allow: () => resolveApproval('allow-once'),
  deny: () => resolveApproval('deny'),
  answer: answerQuestion,
  say: (text) => (text.startsWith('wren ') ? say('wren', text.slice(5)) : say('otto', text)),
  stop: () => host('chat.abort', { sessionKey: 'agent:otto:main' }),
  mark: () => host('sessions.patch', { key: garden, unread: true }),
  read: () => host('sessions.patch', { key: garden, unread: false }),
  delete: () => host('sessions.delete', { key: garden }),
  over: () => host('sessions.reset', { key: garden }),
  write: (message) => host('chat.send', { sessionKey: garden, message, idempotencyKey: 'mac-' + randomUUID() }),
  photos: async () => {
    const key = 'agent:otto:hq-photos'
    await host('sessions.create', { key, label: 'Garden photos' })
    const attachments = []
    for (const [i, hue] of [[230, 190, 120], [120, 170, 240], [150, 220, 150], [210, 130, 200]].entries()) {
      const content = await jpeg(photo(hue), 4032, 90)
      console.log(`Photo ${i + 1} has ${content.length} bytes`)
      attachments.push({ type: 'image', mimeType: 'image/jpeg', fileName: `garden-${i + 1}.jpg`, content: content.toString('base64') })
    }
    await host('chat.send', { sessionKey: key, message: 'Four photos of the garden', attachments, idempotencyKey: 'photos' })
  },
  name: async (text) => { now.name = text; await phones() },
  phone: async (name) => mac.ask({ action: 'renamePhone', id: (await phones()).phones[0].id, name }),
  full: async (text) => mac.ask({ action: 'phoneFull', id: (await phones()).phones[0].id, full: text === 'on' }),
  access: async (text) => {
    const { bot } = await mac.ask({ action: 'bot', profile: 'otto' })
    await mac.ask({ action: 'saveBot', profile: 'otto', revision: bot!.revision, change: { access: text as HQAccess } })
  },
  readonly: (text) => {
    mac.flags.readOnly = text === 'on'
    if (mac.flags.readOnly) mac.service.halt()
    else mac.service.accessChanged()
  },
  certificate: newCertificate,
  remove: async () => { for (const { id } of (await phones()).phones) await mac.ask({ action: 'removePhone', id }) },
  refuse: () => void (now.accept = false),
  accept: () => void (now.accept = true),
  quit: () => quit(),
}
/** One after the other, in the order they were given. */
let work = Promise.resolve()
function run(line: string) {
  const [, name, text] = /^\s*(\S+)\s*(.*?)\s*$/.exec(line) ?? []
  if (!name) return work
  return (work = work.then(async () => {
    try {
      if (!Object.hasOwn(commands, name)) throw Error('There is no command with this name.')
      await commands[name](text)
      now.last = line + ': done'
    } catch (error) {
      now.last = line + ': ' + (error instanceof Error ? error.message : 'failed')
    }
    console.log(now.last)
    await tell()
  }))
}
/** For a test that looks from outside. */
async function tell() {
  const list = await phones()
  const [approvals, questions] = [(await host('exec.approval.list')).approvals as Fields[], (await host('question.list')).questions as Fields[]]
  const chats = (await host('sessions.list')).sessions as Fields[]
  file('state.json', JSON.stringify({
    pid: process.pid, port: Number(args.port), up: !!mac.service['door'] && !list.problem, mac: list.mac, number: now.number, last: now.last, phones: list.phones,
    approvals: approvals.length, questions: questions.length, replies: mac.model.runs.length,
    chats: chats.map(({ key, unread }) => ({ key, unread })),
  }, null, 2))
}
function listen() {
  mac.host().listen((event, payload) => {
    if (event !== 'agent' && payload.state !== 'delta') console.log(event, String(payload.state ?? payload.decision ?? payload.reason ?? ''))
  })
}
async function quit() {
  clearInterval(watch)
  await mac.service.close()
  rmSync(join(dir, 'code.txt'), { force: true })
  process.exit(0)
}

listen()
await say('otto', 'Good morning')
await say('wren', 'What is on the list for today?')
await host('sessions.create', { key: garden, label: 'Garden plan' })
await host('chat.send', { sessionKey: garden, message: 'Tomatoes go beside the fence', idempotencyKey: 'garden' })
await newCode()
await tell()
const watch = setInterval(() => {
  // The sheet asks once a second, and a code whose sheet is gone stops working.
  void mac.ask({ action: 'phoneCode', id: now.code }).catch(() => {})
  if (existsSync(doing))
    for (const name of readdirSync(doing).sort()) {
      rmSync(join(doing, name), { force: true })
      void run(name.replaceAll('+', ' '))
    }
  void (work = work.then(tell).catch(() => {}))
}, 500)
createInterface({ input: process.stdin }).on('line', (line) => void run(line))
process.once('SIGTERM', () => void quit())
process.once('SIGINT', () => void quit())
console.log(`Ready on 127.0.0.1:${args.port}. Commands on stdin or in ${doing}`)
