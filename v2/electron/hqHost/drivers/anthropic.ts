import type { Fields, HostUsage } from '../types'
import {
  isFields,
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

export const anthropicVersion = '2026-10-21'
const maxOutput = 64_000

export function anthropicHeaders(key: string | undefined): Record<string, string> {
  return { 'anthropic-version': anthropicVersion, ...(key ? { 'x-api-key': key } : {}) }
}

export const anthropicAdapter: ModelAdapter = {
  path: '/messages',
  headers: anthropicHeaders,
  body: anthropicBody,
  reader: (sink) => new AnthropicReader(sink),
}

function anthropicBody({ model, effort, instructions, turns, tools }: StepRequest): Fields {
  return {
    model: model.id,
    max_tokens: Math.min(model.output ?? 32_000, maxOutput),
    stream: true,
    ...(instructions.trim() ? { system: instructions } : {}),
    messages: messages(turns),
    ...(tools.length
      ? {
          tools: tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.inputSchema,
            // Long inputs arrive as they are written. HQ checks them itself before running anything.
            eager_input_streaming: true,
          })),
        }
      : {}),
    cache_control: { type: 'ephemeral' },
    ...(model.adaptive ? { thinking: { type: 'adaptive', display: 'summarized' } } : {}),
    ...(effort ? { output_config: { effort } } : {}),
  }
}

const picture = (image: { mime: string; data: string }) => ({
  type: 'image',
  source: { type: 'base64', media_type: image.mime, data: image.data },
})

function messages(turns: Turn[]): Fields[] {
  const out: { role: string; content: unknown[] }[] = []
  const add = (role: string, content: unknown[]) => {
    const last = out.at(-1)
    // Results and a message sent meanwhile belong in one user turn, results first.
    if (last?.role === role && role === 'user') last.content.push(...content)
    else out.push({ role, content })
  }
  for (const turn of turns) {
    if (turn.role === 'user')
      add('user', [
        ...turn.images.map(picture),
        ...(turn.text.trim() || !turn.images.length ? [{ type: 'text', text: turn.text.trim() ? turn.text : '(empty)' }] : []),
      ])
    else if (turn.role === 'results')
      add(
        'user',
        turn.results.map((result) => ({
          type: 'tool_result',
          tool_use_id: result.id,
          content: result.images.length
            ? [{ type: 'text', text: result.text.trim() ? result.text : '(no output)' }, ...result.images.map(picture)]
            : result.text.trim()
              ? result.text
              : '(no output)',
          ...(result.error ? { is_error: true } : {}),
        })),
      )
    else if (Array.isArray(turn.native) && turn.native.length) add('assistant', turn.native)
    else
      add('assistant', [
        ...(turn.text.trim() ? [{ type: 'text', text: turn.text }] : []),
        ...turn.calls.map((call) => ({ type: 'tool_use', id: call.id, name: call.name, input: call.input })),
      ])
  }
  return out.filter((message) => message.content.length)
}

class AnthropicReader implements StepReader {
  complete = false
  closed = false
  private readonly blocks = new Map<number, { block: Fields; json: string }>()
  private stop = ''
  private text = ''
  private usage: Fields = {}

  constructor(private readonly sink: Sink) {}

  event({ data }: { data: string }) {
    let event: unknown
    try {
      event = JSON.parse(data)
    } catch {
      throw new ProviderProblem('shape')
    }
    if (!isFields(event)) return
    const index = num(event.index) ?? 0
    switch (event.type) {
      case 'message_start':
        if (isFields(event.message) && isFields(event.message.usage)) this.usage = { ...event.message.usage }
        break
      case 'content_block_start':
        if (isFields(event.content_block)) {
          // Text that comes later starts a new paragraph.
          if (event.content_block.type === 'text' && this.text) this.say('\n\n')
          this.blocks.set(index, { block: { ...event.content_block }, json: '' })
          if (event.content_block.type === 'text') this.say(str(event.content_block.text) ?? '')
          if (event.content_block.type === 'thinking') this.sink.thinking(str(event.content_block.thinking) ?? '')
        }
        break
      case 'content_block_delta': {
        const entry = this.blocks.get(index)
        if (!entry || !isFields(event.delta)) break
        const { block } = entry
        const { delta } = event
        if (delta.type === 'text_delta') {
          block.text = (str(block.text) ?? '') + (str(delta.text) ?? '')
          this.say(str(delta.text) ?? '')
        } else if (delta.type === 'thinking_delta') {
          block.thinking = (str(block.thinking) ?? '') + (str(delta.thinking) ?? '')
          this.sink.thinking(str(delta.thinking) ?? '')
        } else if (delta.type === 'signature_delta')
          block.signature = (str(block.signature) ?? '') + (str(delta.signature) ?? '')
        else if (delta.type === 'input_json_delta') entry.json += str(delta.partial_json) ?? ''
        break
      }
      case 'message_delta':
        if (isFields(event.delta)) this.stop = str(event.delta.stop_reason) ?? this.stop
        // These counts are totals so far, not additions.
        if (isFields(event.usage))
          for (const [key, value] of Object.entries(event.usage)) if (value !== null) this.usage[key] = value
        if (this.stop) this.complete = true
        break
      case 'message_stop':
        this.closed = true
        break
      case 'error':
        throw problemFrom('stream', event)
    }
  }

  private say(delta: string) {
    this.text += delta
    this.sink.text(delta)
  }

  step(): Step {
    if (!this.stop) throw new ProviderProblem('cut')
    const calls: StepCall[] = []
    const native: Fields[] = []
    for (const [, { block, json }] of [...this.blocks].sort((a, b) => a[0] - b[0])) {
      if (block.type === 'tool_use') {
        const started = isFields(block.input) && Object.keys(block.input).length ? JSON.stringify(block.input) : ''
        const call = parseCall(str(block.id) ?? '', str(block.name) ?? '', json || started)
        calls.push(call)
        native.push({ ...block, input: call.input })
      } else if (block.type !== 'text' || str(block.text)?.trim()) native.push(block)
    }
    const step = { text: this.text, calls, native, usage: usageOf(this.usage) }
    switch (this.stop) {
      case 'tool_use':
        return { ...step, stop: 'tools' }
      case 'max_tokens':
      case 'model_context_window_exceeded':
        return { ...step, stop: 'length' }
      case 'refusal':
        return { ...step, calls: [], native: undefined, stop: 'refused' }
      case 'schema_enforcement_failed':
        return { ...step, calls: [], native: undefined, stop: 'discard' }
      case 'pause_turn':
        return { ...step, stop: 'continue' }
      default:
        // Calls run only when the model stopped to make them.
        return { ...step, calls: [], native: calls.length ? undefined : native, stop: 'done' }
    }
  }
}

function usageOf(usage: Fields): HostUsage {
  const cached = num(usage.cache_read_input_tokens) ?? 0
  const details = isFields(usage.output_tokens_details) ? usage.output_tokens_details : {}
  const reasoning = num(details.thinking_tokens) ?? num(details.reasoning_tokens)
  return {
    input: (num(usage.input_tokens) ?? 0) + cached + (num(usage.cache_creation_input_tokens) ?? 0),
    output: num(usage.output_tokens) ?? 0,
    cached,
    ...(reasoning === undefined ? {} : { reasoning }),
  }
}
