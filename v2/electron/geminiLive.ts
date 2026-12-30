import WS from 'ws'
import { GeminiCaptions } from '../src/shared/geminiCaptions'
import { record, string } from '../src/shared/identity'
import {
  callId, voiceLost as lost, wireHistory, type Handoff, type LiveEvent, type VoiceControl,
} from '../src/shared/liveVoice'
import { maskSecrets } from '../src/shared/maskSecrets'
import { SpokenResult } from '../src/shared/spokenResult'

type Answer = Extract<VoiceControl, { action: 'answer' }>
type Turn = ReturnType<typeof wireHistory>[number]
type Notice = { text: string; kind: 'status' | 'system' | 'result'; repeat?: boolean }
type Body = Record<string, unknown>
export type GeminiLink = {
  /** Asks the gateway for a one-time token. Rejects when it refuses. */
  mint: (body: Body) => Promise<Body>
  connect: (url: string) => WS
  emit: (event: LiveEvent) => void
}

const address =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained'
const fallbackModel = 'gemini-2.5-flash-native-audio-latest'
const handoffs = ['ask_hermes', 'steer_hermes', 'cancel_hermes']
const setupTime = 15000
const quotaMessage =
  'This Gemini key is out of quota for this model. Pick another Live model or check billing at aistudio.google.com.'
/** Loudness of the microphone that is a voice, and the quiet after which it is a new start. The same on iPhone. */
const voiceLoudness = (0.06 * 42) / 128
const voicePause = 900
/** Sound that ends sooner than this is a click, not a word. */
const click = 100
/** Seconds of speech handed to the window before it is due. The rest waits here. */
const lead = 6
/** Minimum spacing between sustained speech:on IPC updates (ms). */
const speechOnInterval = 250
const maxPcmChunkBytes = 96000

/** A close Google explained, in words the caller can act on. */
export class GeminiClosed extends Error {
  constructor(
    message: string,
    readonly quota = false,
    readonly final = false,
  ) {
    super(message)
  }
}

export function geminiEndpoint(raw: unknown, token: string) {
  if (raw !== address) throw Error('The gateway returned an invalid Gemini Live address.')
  if (!/^[A-Za-z0-9_./-]{1,8192}$/.test(token)) throw Error('Unavailable')
  return `${address}?access_token=${encodeURIComponent(token)}`
}

export function geminiClosed(code: number, reason: string) {
  const words = maskSecrets(reason.replace(/\s+/g, ' ').trim()).slice(0, 300)
  if (/quota|rate limit|resource.?exhausted|billing/i.test(words)) return new GeminiClosed(quotaMessage, true, true)
  const final = code === 1007 || code === 1008
  if (code === 1008 && /api key|permission|auth|token/i.test(words))
    return new GeminiClosed('Gemini rejected the key or token. Check the Gemini API key in Vault & keys.', false, true)
  return new GeminiClosed(words && final ? 'Gemini closed the call: ' + words : lost, false, final)
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** One Gemini Live call. Google ends each connection after about ten minutes, so this reconnects
 * by itself, at a pause when it can, and keeps the conversation going. */
export class GeminiLive {
  private socket?: WS
  private opening?: WS
  private closed = false
  private live = false
  private reconnecting = false
  private model = ''
  private voice = ''
  private handle = ''
  private plain = false
  private fallback = 0
  private heardModel = false
  private seed: Turn[] = []
  private said: { role: 'user' | 'assistant'; text: string }[] = []
  private captions = new GeminiCaptions()

  private turnOpen = false
  private skipTurn = false
  private audio: { data: string; seconds: number }[] = []
  private playedUntil = 0
  private lastAudioAt = -Infinity
  private playTimer?: NodeJS.Timeout
  private quietTimer?: NodeJS.Timeout
  private leaving = false
  private leaveTimer?: NodeJS.Timeout

  private notices: Notice[] = []
  private noticesSince = 0
  private noticeTimer?: NodeJS.Timeout
  private askedAt = -Infinity
  private userUntil = 0
  private voiceHeardAt = -Infinity
  private voiceBeganAt = -Infinity
  private speechOnAt = -Infinity
  private speechPending = false
  /** All that was heard since the last start is one short sound. */
  private brief = false

  private heard = false
  private waiting: { event: LiveEvent; timer: NodeJS.Timeout }[] = []
  private seen = new Set<string>()
  private asked = new Set<string>()
  private working = new Set<string>()
  private result = new SpokenResult()

  constructor(private link: GeminiLink) {}

  /** Opens the call and resolves once Gemini is ready to listen. */
  async start(first: Body, history: Turn[], greeting: string) {
    this.seed = history
    let response: Body | undefined = first
    for (;;) {
      try {
        await this.open(response ?? (await this.mint({ history })))
        break
      } catch (error) {
        response = undefined
        if (this.closed || !(error instanceof GeminiClosed) || !error.quota || !this.cheaper()) throw error
      }
    }
    this.live = true
    if (greeting)
      this.tell({
        kind: 'system',
        text: `The call just connected. Greet the user now with one short line in your own words, like "${greeting}", then listen.`,
      }, 150)
  }
  mic(data: ArrayBuffer) {
    this.listen(data)
    // Sound captured while the call moves to a new connection has nowhere to go.
    if (this.live) this.send({ realtimeInput: { audio: { data: Buffer.from(data).toString('base64'), mimeType: 'audio/pcm;rate=16000' } } })
  }
  /** Gemini reports the person only when they cut its voice off, and transcribes them late. */
  private listen(data: ArrayBuffer) {
    const samples = new Int16Array(data)
    let sum = 0
    for (const sample of samples) sum += (sample / 32768) ** 2
    const loud = !!samples.length && Math.sqrt(sum / samples.length) > voiceLoudness
    if (this.playing) {
      if (loud) this.emit({ kind: 'speech', is: 'over' })
      return
    }
    const now = Date.now()
    const paused = now - this.voiceHeardAt >= voicePause
    if (paused) this.speechPending = false
    if (this.brief && paused) {
      this.brief = false
      this.emit({ kind: 'speech', is: 'noise' })
    }
    if (!loud) {
      if (!paused && this.speechPending && this.live) {
        this.speechPending = false
        this.speechOnAt = now
        this.emit({ kind: 'speech', is: 'on' })
      }
      return
    }
    if (paused) {
      this.voiceBeganAt = now
      this.speechOnAt = now
      this.speechPending = false
    }
    this.voiceHeardAt = now
    this.brief = paused || (this.brief && now - this.voiceBeganAt < click)
    if (paused) this.emit({ kind: 'speech' })
    if (!this.live) this.emit({ kind: 'speech', is: 'lost' })
    else if (!paused) {
      if (now - this.speechOnAt >= speechOnInterval) {
        this.speechOnAt = now
        this.speechPending = false
        this.emit({ kind: 'speech', is: 'on' })
      } else {
        this.speechPending = true
      }
    }
  }
  pauseInput() {
    if (this.live) this.send({ realtimeInput: { audioStreamEnd: true } })
  }
  /** Gemini has no command to stop talking, so the rest of this reply is not played. */
  interrupt() {
    this.skipTurn = this.turnOpen
    this.silence()
    this.later(450)
  }
  answer(call: string, text: string, status?: Answer['status']) {
    const active = this.working.has(call)
    if (!callId(call) || typeof text !== 'string' || (active ? !!status : !this.asked.delete(call)))
      throw Error('Check the active voice request.')
    this.working.delete(call)
    const words = maskSecrets(text).replace(/\s+/g, ' ').trim().slice(0, 4000)
    if (status === 'working') {
      this.working.add(call)
      return this.tell({ kind: 'status', text: 'Hermes is working on the request.' })
    }
    if (status === 'steered' || status === 'cancelled') {
      // A result that predates this change would be heard as if it included it.
      this.notices = this.notices.filter((n) => n.kind !== 'result')
      return this.tell({ kind: 'status', text: status === 'steered' ? 'The request was updated.' : 'The request was stopped.' })
    }
    if (status === 'not_sent')
      return this.tell({ kind: 'system', text: 'The request was not sent. ' + words + ' Tell the user in one short line.' })
    this.report(words)
  }
  /** Long results go out in parts, so Gemini says all of them. */
  private report(words: string) {
    for (let at = 0; at < words.length; ) {
      let end = Math.min(at + 1400, words.length)
      if (end < words.length) {
        const cut = Math.max(...['. ', '! ', '? '].map((mark) => words.lastIndexOf(mark, end - 1)))
        if (cut > at + 200) end = cut + 1
        else if (/[\uD800-\uDBFF]/.test(words[end - 1])) end--
      }
      this.tell({ kind: 'result', text: words.slice(at, end).trim() })
      at = end
    }
  }
  /** Words of HQ itself, such as a request for approval. `result`: the Bot's reply, after its call was settled. */
  say(text: string, result = false) {
    const all = maskSecrets(text).replace(/\s+/g, ' ').trim()
    if (result) return this.report(all.slice(0, 4000))
    const words = all.slice(0, 1400).replace(/[\uD800-\uDBFF]$/, '')
    if (words) this.tell({ kind: 'system', text: 'Say this to the user now, word for word, then listen: ' + words })
  }
  close() {
    this.closed = true
    this.live = false
    for (const timer of [this.playTimer, this.quietTimer, this.leaveTimer, this.noticeTimer]) clearTimeout(timer)
    for (const { timer } of this.waiting) clearTimeout(timer)
    this.waiting = []
    this.audio = []
    this.notices = []
    this.opening?.terminate()
    this.socket?.terminate()
    this.opening = this.socket = undefined
  }

  private emit(event: LiveEvent) {
    if (this.closed) return
    this.link.emit(event)
    const again = this.result.accept(event)
    if (again) this.tell({ kind: 'result', text: again, repeat: true })
  }
  private send(frame: unknown) {
    if (this.closed || this.socket?.readyState !== WS.OPEN) return
    if (this.socket.bufferedAmount > 512000) return this.fail(lost)
    this.socket.send(JSON.stringify(frame))
  }
  private fail(message: string) {
    this.emit({ kind: 'error', message })
  }
  private mint({ history, handle }: { history?: Turn[]; handle?: string }) {
    return this.link.mint({
      ...(handle ? { resume_handle: handle } : history?.length ? { history } : {}),
      ...(this.fallback > 1 ? { model: fallbackModel } : this.model ? { model: this.model } : {}),
      ...(this.voice ? { voice: this.voice } : {}),
      ...(this.plain ? { no_search: true } : {}),
    })
  }
  /** A new key often has no quota for Google Search or the newest model. Try without them. */
  private cheaper() {
    if (this.heardModel || this.fallback >= 2) return false
    this.plain = true
    this.handle = ''
    this.fallback++
    if (this.fallback === 2 && this.model === fallbackModel) return false
    return true
  }
  private async open(response: Body) {
    if (this.closed) throw Error(lost)
    const model = string(response.model).replace(/^models\//, '')
    const expires = Date.parse(string(response.expires_at))
    if (response.ok === false || !/^[a-z0-9][a-z0-9.-]{1,80}$/.test(model) || expires <= Date.now()) throw Error('Unavailable')
    this.model = model
    this.voice = string(response.voice).slice(0, 64)
    const socket = this.link.connect(geminiEndpoint(response.ws_url, string(response.token)))
    this.opening = socket
    await new Promise<void>((resolve, reject) => {
      let ready = false
      const timer = setTimeout(() => {
        reject(new GeminiClosed('Gemini did not answer in time. Try the call again.'))
        socket.terminate()
      }, setupTime)
      socket.once('open', () => socket.send(JSON.stringify({ setup: { model: 'models/' + model } })))
      socket.on('message', (raw) => {
        const frame = this.parse(raw)
        if (!frame || this.closed) return
        if (ready) {
          if (socket === this.socket) this.receive(frame)
          return
        }
        if (!frame.setupComplete) return
        ready = true
        clearTimeout(timer)
        const old = this.socket
        this.socket = socket
        this.opening = undefined
        old?.terminate()
        this.captions.reset()
        resolve()
      })
      // The close that follows an error decides what happens next.
      socket.on('error', () => {
        if (!ready) reject(new GeminiClosed('Could not connect to Gemini Live.'))
      })
      socket.on('close', (code: number, reason: Buffer) => {
        clearTimeout(timer)
        const why = geminiClosed(code, String(reason ?? ''))
        if (!ready) return reject(why)
        if (socket !== this.socket || this.closed) return
        this.socket = undefined
        if (why.quota && this.cheaper()) void this.reconnect()
        else if (why.final) this.fail(why.message)
        else void this.reconnect()
      })
    })
  }
  private parse(raw: WS.RawData) {
    // Google sends its JSON as binary frames.
    const text = Array.isArray(raw) ? Buffer.concat(raw).toString() : Buffer.from(raw as Buffer).toString()
    try {
      return record(JSON.parse(text))
    } catch {
      return undefined
    }
  }
  private receive(frame: Body) {
    const resume = record(frame.sessionResumptionUpdate)
    const handle = string(resume.newHandle)
    if (resume.resumable === true && /^[A-Za-z0-9_\-./=+:]{8,2048}$/.test(handle)) this.handle = handle
    const cancelled = record(frame.toolCallCancellation).ids
    if (Array.isArray(cancelled))
      for (const id of cancelled) if (callId(id)) this.drop(id)
    const calls = record(frame.toolCall).functionCalls
    if (Array.isArray(calls)) for (const call of calls.slice(0, 20)) this.ask(record(call))
    if (frame.serverContent) this.content(record(frame.serverContent))
    if (frame.goAway && !this.reconnecting) {
      this.leaving = true
      clearTimeout(this.leaveTimer)
      this.leaveTimer = setTimeout(() => void this.reconnect(), 4000)
      this.settle()
    }
  }
  private content(data: Body) {
    if (data.interrupted) {
      this.turnOpen = this.skipTurn = false
      this.captions.reset()
      // The microphone's sound after this is the same speech.
      this.voiceHeardAt = Date.now()
      this.speechOnAt = -Infinity
      this.speechPending = false
      this.brief = false
      this.silence(true)
      this.settle()
    }
    const input = string(record(data.inputTranscription).text).slice(0, 8000)
    if (input) {
      this.userUntil = Date.now() + 2500
      this.heard = true
      this.remember('user', input)
      this.emit({ kind: 'input', text: input })
      this.release()
    }
    const parts = record(data.modelTurn).parts
    const sound = (Array.isArray(parts) ? parts : [])
      .map((part) => record(record(part).inlineData))
      .filter((part) => string(part.mimeType).startsWith('audio/pcm') && string(part.data))
    if (data.interrupted || data.turnComplete || data.modelTurn) this.askedAt = -Infinity
    if (data.modelTurn) {
      this.turnOpen = true
      this.userUntil = 0
    }
    for (const part of sound) this.play(string(part.data))
    const words = string(record(data.outputTranscription).text).slice(0, 8000)
    if (words && !this.skipTurn) this.caption(this.captions.push(words, !!sound.length))
    if (data.turnComplete) {
      if (!this.skipTurn) this.caption(this.captions.end())
      this.captions.reset()
      this.turnOpen = this.skipTurn = false
      if (!this.playing) this.emit({ kind: 'ended' })
      this.settle()
    }
  }
  private caption(text: string) {
    if (!text) return
    this.remember('assistant', text)
    this.emit({ kind: 'output', text })
  }
  private remember(role: 'user' | 'assistant', text: string) {
    const last = this.said.at(-1)
    if (last?.role === role) last.text = (last.text + text).slice(-4000)
    else this.said.push({ role, text })
    if (this.said.length > 24) this.said.shift()
  }

  private get playing() {
    return !!this.audio.length || this.playedUntil > Date.now()
  }
  private play(data: string) {
    if (!/^[a-z0-9+/]+=*$/i.test(data)) return
    this.lastAudioAt = Date.now()
    this.heardModel = true
    if (this.skipTurn) return
    if (data.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
      const pad = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
      const byteLength = (data.length / 4) * 3 - pad
      if (byteLength <= maxPcmChunkBytes) {
        if (byteLength >= 2) this.audio.push({ data, seconds: byteLength / 48000 })
        this.pump()
        return
      }
    }
    const pcm = Buffer.from(data, 'base64')
    for (let at = 0; at + 1 < pcm.length; at += maxPcmChunkBytes) {
      const part = pcm.subarray(at, at + maxPcmChunkBytes)
      this.audio.push({ data: part.toString('base64'), seconds: part.length / 48000 })
    }
    this.pump()
  }
  /** Gemini sends speech faster than it plays. The window only holds a few seconds of it. */
  private pump() {
    clearTimeout(this.playTimer)
    clearTimeout(this.quietTimer)
    while (this.audio.length && this.playedUntil - Date.now() < lead * 1000) {
      const { data, seconds } = this.audio.shift()!
      this.playedUntil = Math.max(this.playedUntil, Date.now()) + seconds * 1000
      this.emit({ kind: 'audio', data })
    }
    if (this.closed) return
    if (this.audio.length) this.playTimer = setTimeout(() => this.pump(), 500)
    else
      this.quietTimer = setTimeout(() => {
        if (!this.turnOpen) this.emit({ kind: 'ended' })
        this.settle()
      }, Math.max(0, this.playedUntil - Date.now()))
  }
  private silence(speech = false) {
    clearTimeout(this.playTimer)
    clearTimeout(this.quietTimer)
    this.audio = []
    this.playedUntil = 0
    this.emit({ kind: 'interrupt', ...(speech && { speech }) })
  }
  /** Nobody is being read to: move to a new connection if Google asked, else say what is waiting. */
  private settle() {
    if (this.leaving && !this.turnOpen && !this.playing) void this.reconnect()
    else this.later(450)
  }

  private ask(call: Body) {
    const id = call.id
    if (!callId(id) || this.seen.has(id)) return
    const name = string(call.name)
    if (this.seen.size >= 500) return this.fail('This voice session has ended.')
    this.seen.add(id)
    const args = record(call.args)
    const request =
      name === 'cancel_hermes'
        ? 'Stop the current spoken request'
        : string(name === 'steer_hermes' ? args.message || args.request : args.request).trim().slice(0, 6000)
    const known = handoffs.includes(name)
    // Answered at once and silently: Gemini has already said a short acknowledgement, and would
    // otherwise speak again, or invent a result, before Hermes has one.
    this.send({
      toolResponse: {
        functionResponses: [
          known && request
            ? { id, name, response: { status: 'received' }, scheduling: 'SILENT' }
            : { id, name, response: { error: known ? 'The request was empty.' : 'Unknown tool.' } },
        ],
      },
    })
    if (!known || !request) return
    this.asked.add(id)
    const event: LiveEvent = { kind: 'ask', call: id, request, tool: name as Handoff }
    // The caption of what the user said can trail the request made from it.
    this.waiting.push({ event, timer: setTimeout(() => this.release(true), 2000) })
    this.release()
  }
  private release(late = false) {
    if (!this.heard && !late) return
    for (const { event, timer } of this.waiting.splice(0)) {
      clearTimeout(timer)
      this.heard = false
      this.emit(event)
    }
  }
  /** The user talked over the request before it reached them. */
  private drop(id: string) {
    this.seen.add(id)
    this.waiting = this.waiting.filter(({ event, timer }) => {
      if (event.kind !== 'ask' || event.call !== id) return true
      clearTimeout(timer)
      this.asked.delete(id)
      return false
    })
  }

  private tell(notice: Notice, delay = 0) {
    if (!notice.text) return
    if (!this.notices.length) this.noticesSince = Date.now()
    if (notice.kind === 'status') this.notices = this.notices.filter((n) => n.kind !== 'status')
    this.notices.push(notice)
    this.later(delay)
  }
  private later(delay: number) {
    clearTimeout(this.noticeTimer)
    if (this.notices.length && !this.closed) this.noticeTimer = setTimeout(() => this.flush(), delay)
  }
  private flush() {
    if (!this.live || !this.notices.length) return
    const now = Date.now()
    const modelBusy = now - this.askedAt < 3000 || this.turnOpen || this.playing || now - this.lastAudioAt < 600
    const userBusy =
      !this.notices.some((n) => n.kind === 'system') && now - this.noticesSince < 8000 && now < this.userUntil
    if (modelBusy || userBusy) return this.later(500)
    const notices = this.notices.splice(0)
    const status = notices.find((n) => n.kind === 'status')
    // Status is context only. As ordinary text it would make Gemini guess at a result out loud.
    if (status)
      this.send({
        clientContent: { turnComplete: false, turns: [{ role: 'user', parts: [{ text: '[Task status] ' + status.text }] }] },
      })
    const text = notices
      .filter((n) => n.kind !== 'status')
      .map((n) => (n.kind === 'result' ? '[Task result] ' : '[System] ') + n.text)
      .join('\n\n')
    if (!text) return
    const results = notices.filter((n) => n.kind === 'result' && !n.repeat)
    if (results.length) this.result.say(results.map((n) => n.text).join(' '))
    this.askedAt = now
    this.send({ realtimeInput: { text } })
  }

  private carryOver(): Turn[] {
    const turns = this.said
      .map(({ role, text }) => ({ role, text: text.replace(/\s+/g, ' ').trim().slice(-1200) }))
      .filter(({ text }) => text)
    let budget = 12000
    const recent: typeof turns = []
    for (const turn of turns.slice(-20).reverse()) if ((budget -= turn.text.length) >= 0) recent.unshift(turn)
    return recent.length ? wireHistory(recent) : this.seed
  }
  private async reconnect() {
    if (this.reconnecting || this.closed) return
    this.reconnecting = true
    this.live = this.leaving = this.turnOpen = this.skipTurn = false
    this.userUntil = 0
    // The words of a sentence under way may never be transcribed.
    this.emit({ kind: 'speech', is: 'lost' })
    clearTimeout(this.leaveTimer)
    if (this.playing) this.silence()
    let last: unknown
    for (let attempt = 1; attempt <= 4 && !this.closed; attempt++) {
      const { handle } = this
      try {
        await this.open(await this.mint(handle ? { handle } : { history: this.carryOver() }))
        if (this.closed) return
        this.live = true
        this.reconnecting = false
        return this.later(200)
      } catch (error) {
        last = error
        if (handle) this.handle = ''
        if (error instanceof GeminiClosed && error.quota && !this.cheaper()) break
        if (attempt < 4) await wait(600 * attempt)
      }
    }
    this.reconnecting = false
    this.fail(last instanceof GeminiClosed && last.final ? last.message : lost)
  }
}
