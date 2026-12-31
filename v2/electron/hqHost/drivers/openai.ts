import type { Fields, HostUsage } from '../types'
import {
  isFields,
  newCallID,
  num,
  parseCall,
  problemFrom,
  ProviderProblem,
  str,
  type ModelAdapter,
  type Sink,
  type Step,
  type StepCall,
  type StepReader,
  type StepRequest,
  type Turn,
} from './model'

export function bearer(key: string | undefined): Record<string, string> {
  return key ? { authorization: 'Bearer ' + key } : {}
}
const dataURL = (image: { mime: string; data: string }) => `data:${image.mime};base64,${image.data}`

function parse(data: string): Fields | undefined {
  try {
    const value: unknown = JSON.parse(data)
    return isFields(value) ? value : undefined
  } catch {
    throw new ProviderProblem('shape')
  }
}

function usageOf(usage: Fields): HostUsage {
  const inside = (...keys: string[]) => keys.map((key) => usage[key]).find(isFields) ?? {}
  const cached = num(inside('prompt_tokens_details', 'input_tokens_details').cached_tokens)
  const reasoning = num(inside('completion_tokens_details', 'output_tokens_details').reasoning_tokens)
  const cost = num(usage.cost)
  return {
    input: num(usage.prompt_tokens) ?? num(usage.input_tokens) ?? 0,
    output: num(usage.completion_tokens) ?? num(usage.output_tokens) ?? 0,
    ...(cached === undefined ? {} : { cached }),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(cost === undefined ? {} : { cost }),
  }
}

// ------------------------------------------------------------ Chat Completions

/** Every compatible server. `openrouter` only changes how effort is asked for. */
export function chatAdapter(flavour: 'openrouter' | 'compatible' = 'compatible'): ModelAdapter {
  return {
    path: '/chat/completions',
    headers: bearer,
    body: ({ model, effort, instructions, turns, tools, without }) => ({
      model: model.id,
      messages: [
        ...(instructions.trim() ? [{ role: 'system', content: instructions }] : []),
        ...turns.flatMap(chatMessages),
      ],
      stream: true,
      ...(without.usage ? {} : { stream_options: { include_usage: true } }),
      ...(tools.length
        ? {
            tools: tools.map((tool) => ({
              type: 'function',
              function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
            })),
          }
        : {}),
      ...(effort ? (flavour === 'openrouter' ? { reasoning: { effort } } : { reasoning_effort: effort }) : {}),
    }),
    reader: (sink, ids) => new ChatReader(sink, ids),
  }
}

function chatMessages(turn: Turn): Fields[] {
  if (turn.role === 'user') return [{ role: 'user', content: chatContent(turn.text || (turn.images.length ? '' : '(empty)'), turn.images) }]
  if (turn.role === 'results') {
    const images = turn.results.flatMap((result) => result.images)
    return [
      ...turn.results.map((result) => ({
        role: 'tool',
        tool_call_id: result.id,
        // This shape has no field for a failure.
        content: (result.error ? 'Error: ' : '') + (result.text || '(no output)'),
      })),
      // Tool answers hold text only, so pictures follow as a message.
      ...(images.length ? [{ role: 'user', content: chatContent('Pictures from the tools above:', images) }] : []),
    ]
  }
  const native = isFields(turn.native) ? turn.native : {}
  return [
    {
      role: 'assistant',
      content: turn.text || (turn.calls.length ? null : ''),
      ...(turn.calls.length
        ? {
            tool_calls: turn.calls.map((call) => ({
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: JSON.stringify(call.input) },
            })),
          }
        : {}),
      ...(Array.isArray(native.reasoning_details) ? { reasoning_details: native.reasoning_details } : {}),
      // Servers that send this want it back while the same tools run, and some refuse it afterwards.
      ...(turn.fresh && turn.calls.length && str(native.reasoning_content)
        ? { reasoning_content: native.reasoning_content }
        : {}),
    },
  ]
}
const chatContent = (text: string, images: { mime: string; data: string }[]) =>
  images.length
    ? [
        ...(text ? [{ type: 'text', text }] : []),
        ...images.map((image) => ({ type: 'image_url', image_url: { url: dataURL(image) } })),
      ]
    : text

type PartialCall = { index?: number; id?: string; name: string; json: string }

class ChatReader implements StepReader {
  complete = false
  closed = false
  private readonly calls: PartialCall[] = []
  private readonly split: ThinkSplitter
  private finish = ''
  private text = ''
  private reasoning = ''
  private readonly details: Fields[] = []
  private usage?: HostUsage

  constructor(
    sink: Sink,
    private readonly ids: ReadonlySet<string>,
  ) {
    this.split = new ThinkSplitter(
      (delta) => {
        this.text += delta
        sink.text(delta)
      },
      (delta) => sink.thinking(delta),
    )
    this.think = (delta) => sink.thinking(delta)
  }
  private readonly think: (delta: string) => void

  event({ event, data }: { event?: string; data: string }) {
    if (data.trim() === '[DONE]') {
      this.closed = this.complete = true
      return
    }
    const chunk = parse(data)
    if (!chunk) return
    if (chunk.error || event === 'error') throw problemFrom('stream', chunk)
    // The last chunk may carry counts and no choices at all.
    if (isFields(chunk.usage)) this.usage = usageOf(chunk.usage)
    const choice: unknown = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined
    if (!isFields(choice)) return
    if (isFields(choice.delta)) this.delta(choice.delta)
    const finish = str(choice.finish_reason)
    if (finish === 'error') throw problemFrom('stream', choice)
    if (finish) {
      this.finish = finish
      this.complete = true
    }
  }

  whole(body: unknown) {
    if (!isFields(body)) throw new ProviderProblem('shape')
    if (body.error) throw problemFrom('stream', body)
    const choice: unknown = Array.isArray(body.choices) ? body.choices[0] : undefined
    if (!isFields(choice) || !isFields(choice.message)) throw new ProviderProblem('shape')
    if (isFields(body.usage)) this.usage = usageOf(body.usage)
    this.delta(choice.message)
    this.finish = str(choice.finish_reason) ?? 'stop'
    this.complete = true
  }

  private delta(delta: Fields) {
    // Servers use one name or the other. Some send both with the same words.
    const reasoning = str(delta.reasoning_content) ?? str(delta.reasoning)
    if (reasoning) {
      if (str(delta.reasoning_content)) this.reasoning += reasoning
      this.think(reasoning)
    }
    if (Array.isArray(delta.reasoning_details))
      for (const detail of delta.reasoning_details) if (isFields(detail)) this.detail(detail)
    const content = str(delta.content)
    if (content) this.split.push(content)
    const refusal = str(delta.refusal)
    if (refusal) this.split.push(refusal)
    if (Array.isArray(delta.tool_calls))
      for (const call of delta.tool_calls) if (isFields(call)) this.call(call)
  }

  private detail(detail: Fields) {
    const last = this.details.at(-1)
    if (!last || last.type !== detail.type || last.index !== detail.index || (last.id && detail.id && last.id !== detail.id)) {
      this.details.push({ ...detail })
      return
    }
    for (const [key, value] of Object.entries(detail)) {
      if ((key === 'text' || key === 'summary' || key === 'data') && typeof value === 'string')
        last[key] = (str(last[key]) ?? '') + value
      else if (value !== null && value !== undefined) last[key] = value
    }
  }

  private call(delta: Fields) {
    const fn = isFields(delta.function) ? delta.function : {}
    const id = str(delta.id)
    const name = str(fn.name)
    const index = num(delta.index)
    const last = this.calls.at(-1)
    let call =
      index === undefined
        ? id
          ? this.calls.find((one) => one.id === id)
          : name
            ? undefined
            : last
        : this.calls.findLast((one) => one.index === index)
    // Some servers number every call 0. A new id with a name is a new call.
    if (call && id && call.id && id !== call.id && name) call = undefined
    if (!call) {
      call = { index, name: '', json: '' }
      this.calls.push(call)
    }
    call.id ??= id
    call.name ||= name ?? ''
    if (typeof fn.arguments === 'string') call.json += fn.arguments
    else if (isFields(fn.arguments)) call.json = JSON.stringify(fn.arguments)
  }

  step(): Step {
    this.split.end()
    if (!this.complete) throw new ProviderProblem('cut')
    const used = new Set(this.ids)
    const calls: StepCall[] = this.calls
      .filter((call) => call.name || call.json)
      .map((call) => {
        const id = call.id && !used.has(call.id) ? call.id : newCallID()
        used.add(id)
        return parseCall(id, call.name, call.json)
      })
    const native = {
      ...(this.details.length ? { reasoning_details: this.details } : {}),
      ...(this.reasoning ? { reasoning_content: this.reasoning } : {}),
    }
    const step = {
      text: this.text,
      calls,
      native: Object.keys(native).length ? native : undefined,
      usage: this.usage,
    }
    if (this.finish === 'length') return { ...step, stop: 'length' }
    if (this.finish === 'content_filter') return { ...step, calls: [], native: undefined, stop: 'refused' }
    // Many servers say “stop” after making calls, so the calls themselves decide.
    return { ...step, stop: calls.length ? 'tools' : 'done' }
  }
}

/** Some local servers leave a model's reasoning in the text as `<think>…</think>` at the very start. */
class ThinkSplitter {
  private state: 'start' | 'think' | 'gap' | 'text' = 'start'
  private held = ''
  constructor(
    private readonly text: (delta: string) => void,
    private readonly think: (delta: string) => void,
  ) {}

  push(delta: string) {
    if (this.state === 'text') return this.text(delta)
    this.held += delta
    if (this.state === 'start') {
      const body = this.held.trimStart()
      if ('<think>'.startsWith(body)) return
      if (!body.startsWith('<think>')) {
        this.state = 'text'
        return this.flush(this.text)
      }
      this.held = body.slice(7)
      this.state = 'think'
    }
    if (this.state === 'think') {
      const end = this.held.indexOf('</think>')
      if (end < 0) {
        // Holds back what could be the start of the closing tag.
        let keep = Math.min(7, this.held.length)
        while (keep && !'</think>'.startsWith(this.held.slice(-keep))) keep--
        const ready = this.held.slice(0, this.held.length - keep)
        if (ready) this.think(ready)
        this.held = this.held.slice(this.held.length - keep)
        return
      }
      if (end) this.think(this.held.slice(0, end))
      this.held = this.held.slice(end + 8)
      this.state = 'gap'
    }
    this.held = this.held.trimStart()
    if (this.held) {
      this.state = 'text'
      this.flush(this.text)
    }
  }
  end() {
    if (this.held && this.state !== 'gap') this.flush(this.state === 'think' ? this.think : this.text)
    this.held = ''
  }
  private flush(to: (delta: string) => void) {
    const held = this.held
    this.held = ''
    to(held)
  }
}

// ------------------------------------------------------------ Responses

/**
 * OpenAI itself. Its current models take tools together with reasoning only here, not in Chat Completions:
 * https://developers.openai.com/api/docs/guides/migrate-to-responses
 */
export const responsesAdapter: ModelAdapter = {
  path: '/responses',
  headers: bearer,
  body: responsesBody,
  reader: (sink) => new ResponsesReader(sink),
}

function responsesBody({ model, effort, instructions, turns, tools, without }: StepRequest): Fields {
  const reasoning = {
    ...(effort ? { effort } : {}),
    ...(without.summary ? {} : { summary: 'auto' }),
  }
  return {
    model: model.id,
    ...(instructions.trim() ? { instructions } : {}),
    input: turns.flatMap(responseItems),
    stream: true,
    // HQ keeps the chat itself.
    store: false,
    ...(tools.length
      ? {
          tools: tools.map((tool) => ({
            type: 'function',
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema,
            strict: false,
          })),
        }
      : {}),
    ...(model.reasoning
      ? {
          include: ['reasoning.encrypted_content'],
          ...(Object.keys(reasoning).length ? { reasoning } : {}),
        }
      : {}),
  }
}

function responseItems(turn: Turn): Fields[] {
  const picture = (image: { mime: string; data: string }) => ({ type: 'input_image', image_url: dataURL(image) })
  if (turn.role === 'user')
    return [
      {
        role: 'user',
        content: [
          ...(turn.text || !turn.images.length ? [{ type: 'input_text', text: turn.text || '(empty)' }] : []),
          ...turn.images.map(picture),
        ],
      },
    ]
  if (turn.role === 'results')
    return turn.results.map((result) => {
      const text = (result.error ? 'Error: ' : '') + (result.text || '(no output)')
      return {
        type: 'function_call_output',
        call_id: result.id,
        output: result.images.length ? [{ type: 'input_text', text }, ...result.images.map(picture)] : text,
      }
    })
  if (Array.isArray(turn.native) && turn.native.length) return turn.native.filter(isFields)
  return [
    ...(turn.text.trim() ? [{ role: 'assistant', content: turn.text }] : []),
    ...turn.calls.map((call) => ({
      type: 'function_call',
      call_id: call.id,
      name: call.name,
      arguments: JSON.stringify(call.input),
    })),
  ]
}

class ResponsesReader implements StepReader {
  complete = false
  closed = false
  private readonly items = new Map<number, Fields>()
  private response: Fields = {}
  private end = ''
  private text = ''
  private thought = false
  private message?: number

  constructor(private readonly sink: Sink) {}

  event({ data }: { data: string }) {
    if (data.trim() === '[DONE]') return void (this.closed = true)
    const event = parse(data)
    if (!event) return
    const index = num(event.output_index) ?? 0
    const delta = str(event.delta) ?? ''
    switch (event.type) {
      case 'response.output_text.delta':
      case 'response.refusal.delta':
        // A second message in the same answer starts a new paragraph.
        if (this.message !== undefined && this.message !== index && this.text) this.say('\n\n')
        this.message = index
        this.say(delta)
        break
      case 'response.reasoning_summary_part.added':
        if (this.thought) this.sink.thinking('\n\n')
        break
      case 'response.reasoning_summary_text.delta':
      case 'response.reasoning_text.delta':
        this.thought = true
        this.sink.thinking(delta)
        break
      case 'response.output_item.done':
        if (isFields(event.item)) this.items.set(index, event.item)
        break
      case 'response.completed':
      case 'response.incomplete':
        if (isFields(event.response)) this.response = event.response
        this.end = event.type === 'response.completed' ? 'completed' : 'incomplete'
        this.complete = this.closed = true
        break
      case 'response.failed':
        throw problemFrom('stream', event.response)
      case 'error':
        throw problemFrom('stream', event)
    }
  }

  private say(delta: string) {
    this.text += delta
    this.sink.text(delta)
  }

  step(): Step {
    if (!this.end) throw new ProviderProblem('cut')
    const output = Array.isArray(this.response.output) ? this.response.output.filter(isFields) : []
    const items = output.length ? output : [...this.items].sort((a, b) => a[0] - b[0]).map(([, item]) => item)
    const calls: StepCall[] = []
    const native = items.map((item) => {
      if (item.type !== 'function_call') return item
      const call = parseCall(str(item.call_id) ?? '', str(item.name) ?? '', str(item.arguments) ?? '')
      calls.push(call)
      return call.problem ? { ...item, arguments: '{}' } : item
    })
    const usage = isFields(this.response.usage) ? usageOf(this.response.usage) : undefined
    const step = { text: this.text, calls, native: native.length ? native : undefined, usage }
    if (this.end === 'incomplete') {
      const why = isFields(this.response.incomplete_details) ? this.response.incomplete_details.reason : undefined
      if (why === 'content_filter') return { ...step, calls: [], native: undefined, stop: 'refused' }
      // Unfinished reasoning cannot be sent back, so the plain text stands for this answer.
      return { ...step, native: undefined, stop: 'length' }
    }
    return { ...step, stop: calls.length ? 'tools' : 'done' }
  }
}
