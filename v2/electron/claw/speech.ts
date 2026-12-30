import { record, string } from '../../src/shared/identity'
import {
  at,
  label,
  longField,
  parts,
  pathPatch,
  pick,
  rows,
  secretField,
  strings,
  text,
  textField,
  sentence,
  setupChip,
  chip,
  some,
} from './fields'
import { row, screen, type Page } from './page'
import { patch, optionalConfig } from './config'

export function wakePhrases(value: string) {
  const triggers = value
    .split(/\r?\n/)
    .map((v) => v.trim())
    .filter(Boolean)
  if (triggers.length > 32 || triggers.some((t) => t.length > 64))
    throw Error('Use up to 32 wake phrases, each at most 64 characters.')
  return triggers
}
const settle = <T,>(fn: () => Promise<T>) =>
  fn().then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
export async function speech(p: Page) {
  p.watch('voicewake.changed', 'voicewake.routing.changed', 'config.changed', 'talk.mode', 'talk.voice.change')
  const canWake = p.can('voicewake.get')
  const [baseRes, ttsRes, catalogRes, currentRes, voiceRes, wakeRes, routingRes] = await Promise.all([
    settle(() => optionalConfig(p)),
    settle(() => p.optional('tts.status')),
    settle(() => p.optional('talk.catalog')),
    settle(() => p.optional('talk.config')),
    settle(() => p.optional('talk.voice.get')),
    settle(() => p.optional('voicewake.get')),
    canWake ? settle(() => p.optional('voicewake.routing.get')) : Promise.resolve({ ok: true as const, value: undefined }),
  ])
  if (!baseRes.ok) throw baseRes.error
  const base = baseRes.value
  await p.part('Speech', async () => {
    if (!ttsRes.ok) throw ttsRes.error
    const data = ttsRes.value
    if (!data && !base) return
    const speech = record(base?.value.tts)
    const provider = text(speech.provider || data?.provider)
    const auto = text(speech.auto ?? data?.auto)
    const fallbacks = strings(data?.fallbackProviders).join(', ')
    p.group('Speak replies', [
      { ...row(
        'Spoken replies',
        parts(
          provider || 'Gateway voice',
          { always: 'Every reply', inbound: 'After a voice message', tagged: 'When the bot asks to speak' }[auto],
          fallbacks && 'Falls back to ' + fallbacks,
        ),
        patch(
          p,
          base,
          'Change spoken replies',
          'Change when this gateway speaks and which provider and persona it uses.',
          [
            pick(
              'auto',
              'Speak replies',
              ['off', 'always', 'inbound', 'tagged'],
              text(speech.auto ?? data?.auto),
            ),
            textField('provider', 'Speech provider', speech.provider, true),
            textField('persona', 'Persona', speech.persona, true),
          ],
          (v) => ({ tts: { auto: v.auto, provider: v.provider || null, persona: v.persona || null } }),
        ),
        p.operation(
          'Preview speech',
          'tts.speak',
          [{ ...textField('text', 'Preview text', 'Hello from OpenClaw.'), limit: 500 }],
          'Send the preview text to the configured speech provider. Usage charges may apply.',
          (v) => ({ text: v.text }),
          {
            grant: 'write',
            done: (r) => {
              const audio = string(r.audioBase64)
              if (!audio || audio.length > 10 * 1024 * 1024 || !/^[a-z0-9+/]+={0,2}$/i.test(audio))
                throw Error('OpenClaw returned no playable audio.')
              return {
                notice: '',
                next: screen('Speech preview', (page) =>
                  page.group('Preview', [{ ...row(text(r.provider) || 'Gateway voice'), audio }]),
                ),
              }
            },
          },
        ),
      ), status: chip(auto === 'off' ? 'off' : auto && 'on') },
      ...rows(data?.providerStates).map((item) =>
        ({ ...row(label(item, 'label', 'id')), status: setupChip(item) }),
      ),
      ...rows(data?.personas).map((item) =>
        row(label(item, 'label', 'id'), parts(item.provider, item.description)),
      ),
    ])
  })
  await p.part('Talk', async () => {
    if (!catalogRes.ok) throw catalogRes.error
    if (!currentRes.ok) throw currentRes.error
    if (!voiceRes.ok) throw voiceRes.error
    const catalog = catalogRes.value
    const current = currentRes.value
    const voice = voiceRes.value
    if (!catalog && !base && !current && !voice) return
    const talk = record(base?.value.talk ?? at(current, 'config', 'talk')),
      rt = record(talk.realtime)
    const providers = rows(at(catalog, 'realtime', 'providers'))
    const active = providers.find(item => item.id === (rt.provider ?? at(catalog, 'realtime', 'activeProvider')))
    const currentVoice = text(voice?.voice ?? voice?.speakerVoice ?? rt.speakerVoice)
    const model = text(rt.model ?? active?.defaultModel)
    const choices = strings(record(active?.voicesByModel)[model])
    const voices = choices.length ? choices : strings(active?.voices)
    p.group('Live voice', [
      row(
        text(voice?.voice ?? voice?.speakerVoice ?? rt.speakerVoice) || 'Default voice',
        parts(rt.provider, rt.model, rt.mode, rt.brain, talk.speechLocale) || 'The voice you hear when you talk to a bot out loud.',
        p.operation(
          'Set live voice',
          'talk.voice.set',
          [voices.length ? pick('voice', 'Voice', voices, currentVoice) : textField('voice', 'Voice', currentVoice)],
          'Change the active voice for Talk.',
          (v) => ({ voice: v.voice }),
          { grant: 'talk' },
        ),
        patch(
          p,
          base,
          'Configure Talk',
          'Change the gateway’s spoken language and real-time assistant.',
          [
            textField('provider', 'Talk provider', talk.provider, true),
            textField('locale', 'Speech locale', talk.speechLocale, true),
            textField('live', 'Real-time provider', rt.provider, true),
            textField('model', 'Real-time model', rt.model, true),
            textField('voice', 'Speaker voice', rt.speakerVoice, true),
            textField('brain', 'Brain', rt.brain, true),
            textField('mode', 'Mode', rt.mode, true, strings(catalog?.modes).join(', ')),
          ],
          (v) => ({
            talk: {
              provider: v.provider || null,
              speechLocale: v.locale || null,
              realtime: {
                provider: v.live || null,
                model: v.model || null,
                speakerVoice: v.voice || null,
                brain: v.brain || null,
                mode: v.mode || null,
              },
            },
          }),
        ),
      ),
      ...providers.map((item) =>
        ({ ...row(
          label(item, 'label', 'id'),
          parts(
            some(strings(item.models).length, 'model'),
            some(strings(item.voices).length, 'voice'),
          ),
        ), status: setupChip(item) }),
      ),
    ])
    for (const provider of providers) {
      const id = text(provider.id)
      if (!id || !base) continue
      const map = record(provider.voicesByModel)
      p.group(label(provider,'label','id') + ' models',
        [...new Set([...strings(provider.models), ...Object.keys(map)])].map(name => {
          const options = strings(map[name]).length ? strings(map[name]) : strings(provider.voices)
          return !!options.length && row(name, options.join(', '), patch(p, base, 'Choose model and voice',
            'Use ' + id + ' with ' + name + ' for real-time speech.',
            [pick('voice','Speaker voice',options, currentVoice)],
            v=>({talk:{realtime:{provider:id,model:name,speakerVoice:v.voice}}})))
        }))
    }
    if (base)
      p.group('Talk accounts', [
        row(
          'Provider credentials',
          'Credentials stay on the gateway.',
          patch(
            p,
            base,
            'Set Talk key',
            'Save the key for this Talk provider.',
            [textField('provider', 'Provider ID'), secretField('key', 'API key')],
            (v) => pathPatch(['talk', 'providers', v.provider, 'apiKey'], v.key),
          ),
        ),
        ...Object.keys(record(talk.providers)).map((key) =>
          row(
            key,
            'Configured',
            patch(
              p,
              base,
              'Remove provider',
              'Remove the configuration for ' + key + '.',
              [],
              () => pathPatch(['talk', 'providers', key], null),
              undefined,
              true,
            ),
          ),
        ),
      ])
  })
  await p.part('Voice wake', async () => {
    if (!wakeRes.ok) throw wakeRes.error
    const wake = wakeRes.value
    if (!wake) return
    if (!routingRes.ok) throw routingRes.error
    const routing = record(routingRes.value?.config)
    const phrases = strings(wake.triggers)
    p.group('Wake words', [
      row(
        phrases.join(', ') || 'Default phrases',
        parts(
          sentence(routing.mode || routing.strategy),
          text(routing.agentId || routing.defaultAgentId) && '@' + text(routing.agentId || routing.defaultAgentId),
        ) || 'Say one of these to start talking.',
        p.edit(
          'Edit wake words',
          'voicewake.set',
          [
            longField(
              'phrases',
              'Wake phrases',
              phrases.join('\n'),
              true,
              'One per line. Clear to restore the gateway defaults.',
            ),
          ],
          'Update wake phrases for devices using this gateway.',
          async (v) => {
            const before = await p.call('voicewake.get')
            if (JSON.stringify(strings(before.triggers)) !== JSON.stringify(phrases))
              throw Error('Wake phrases changed. Refresh and review them again.')
            await p.call('voicewake.set', { triggers: wakePhrases(v.phrases) }, 'write')
            return 'Wake phrases updated.'
          },
          { grant: 'write', validate: (v) => wakePhrases(v.phrases) },
        ),
      ),
    ])
  })
}
