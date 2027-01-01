/** Run with Node 24 from v2. No registration, background launch or network access on import of the service modules. */
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { Writable } from 'node:stream'
import { provision, providers, type Provider, SetupError } from '../electron/hqHost/dedicated'
import { control, serve } from '../electron/hqHost/dedicatedControl'
import { dedicatedUnit } from '../electron/hqHost/dedicatedUnit'
import pkg from '../package.json' with { type: 'json' }

const usage = `node --import tsx scripts/hq-service.ts COMMAND
  init PROVIDER MODEL [BOT_NAME]   Create a Bot with Ask first
  restore FILE                     Restore an encrypted backup on an empty account
  unit                             Print the launchd or systemd user service definition
  serve                            Run until SIGINT or SIGTERM
  status                           Show schedules, replies and device IDs
  pair                             Pair one iPhone or iPad over Tailscale
  phones-off | phones-on           Disconnect or resume saved devices
  remove DEVICE_ID                 Revoke one paired device
  backup FILE                      Create an encrypted backup
Providers: ${providers.join(', ')}. See docs/hq-service.md. Keep secrets out of arguments.`

function terminal() {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new SetupError('Use an interactive terminal for this command.')
}

/** Never echo secrets or accept them on a command line or in an environment variable. */
async function secret(label: string, signal?: AbortSignal) {
  terminal()
  process.stderr.write(label + ' ')
  const muted = new Writable({ write(_chunk, _encoding, done) { done() } })
  const input = createInterface({ input: process.stdin, output: muted, terminal: true, historySize: 0 })
  const stop = new AbortController()
  input.once('SIGINT', () => stop.abort())
  input.once('close', () => stop.abort())
  try {
    return await input.question('', { signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal })
  } finally {
    input.close()
    process.stderr.write('\n')
  }
}

async function main([action, ...args]: string[]) {
  if (!action || action === 'help' || action === '--help') return console.log(usage)
  process.umask(0o077)
  const machine = { home: homedir(), version: pkg.version, platform: process.platform }
  if (!['darwin', 'linux'].includes(machine.platform)) throw new SetupError('Use a dedicated Mac or Linux computer.')
  if (action === 'unit' && !args.length)
    return process.stdout.write(dedicatedUnit(machine.platform, process.execPath, fileURLToPath(new URL('..', import.meta.url))))
  if (action === 'init' && (args.length === 2 || args.length === 3) && providers.includes(args[0] as Provider)) {
    const provider = args[0] as Provider
    const local = provider === 'ollama' || provider === 'lmstudio'
    const recipient = provider === 'openrouter' ? 'OpenRouter and its model provider' : provider
    const notice = local
      ? 'HQ sends messages and file contents to ' + provider + ' on this computer. Check whether the model forwards data or charges for replies.'
      : 'HQ checks your key with ' + provider + '. Replies can send chat history and file contents to ' + recipient + ' and incur charges.'
    if (await secret(notice + '\nType yes to continue (input hidden).') !== 'yes') throw new SetupError('Setup cancelled.')
    const key = local ? undefined : await secret('Provider API key')
    await provision(machine, { action, provider, key, model: args[1], name: args[2] ?? 'Otto' })
    return console.log('Bot saved with Ask first. Start the service when ready. Phones are off.')
  }
  if (action === 'restore' && args.length === 1) {
    const backup = await provision(machine, { action, file: resolve(args[0]), password: await secret('Backup password') })
    console.log(JSON.stringify(backup))
    return console.log('Restored with schedules paused. Start HQ, pair again, reconnect providers and review jobs before resuming.')
  }
  if (action === 'serve' && !args.length) {
    const runner = await serve(machine)
    console.log('HQ service running. Use status to check schedules and phones.')
    const stop = () => {
      void runner.close().then(() => process.exit(0), () => process.exit(1))
    }
    process.on('SIGTERM', stop)
    process.on('SIGINT', stop)
    return
  }
  const run = (command: Parameters<typeof control>[1]) => control(machine.home, command)
  if (action === 'pair' && !args.length) {
    terminal()
    const result = await control(machine.home, { action }, {
      code(code) {
        process.stderr.write('Paste this private code in HQ on your own phone or tablet within ten minutes. Press Control-C to cancel.\n' + code + '\n')
      },
      number: (kind, signal) => secret('To allow this ' + kind + ', enter the six digits it shows. Enter nothing to deny.', signal),
    })
    if (!result.paired) throw new SetupError('Pairing did not finish.')
    return console.log('Paired device ' + result.paired + '. Open a chat on the device to check the connection.')
  }
  if (action === 'backup' && args.length === 1) {
    const password = await secret('New backup password (12 or more characters)')
    if (password.trim().length < 12 || password.length > 4096 || password !== await secret('Repeat backup password'))
      throw new SetupError('Enter the same password twice, between 12 and 4,096 characters.')
    const { backup } = await run({ action, file: resolve(args[0]), password })
    return console.log(JSON.stringify(backup))
  }
  if (action === 'remove' && args.length === 1)
    return console.log(JSON.stringify((await run({ action, id: args[0] })).status, null, 2))
  if (['status', 'phones-off', 'phones-on'].includes(action) && !args.length) {
    const { status } = await run({ action: action as 'status' | 'phones-off' | 'phones-on' })
    console.log(JSON.stringify(status, null, 2))
    if (status?.access === 'retrying') process.exitCode = 2
    return
  }
  throw new SetupError(usage)
}

// Never pass through a provider response, URL, exception or stack trace to the supervisor.
main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof SetupError ? error.message : 'HQ could not finish. Check the provider, backup, storage and permissions.')
  process.exitCode = 1
})
