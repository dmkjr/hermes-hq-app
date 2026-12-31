export type ServerEvent = { event?: string; data: string }

/** Nothing arrived for too long. */
export class IdleError extends Error {
  constructor() {
    super('idle')
    this.name = 'IdleError'
  }
}

const maxEvent = 32 * 1024 * 1024

/** Turns any split of a text/event-stream into whole events. Feed it decoded text. */
export class EventParser {
  private rest = ''
  private event = ''
  private data: string[] = []
  private size = 0

  push(text: string): ServerEvent[] {
    const out: ServerEvent[] = []
    this.rest += text
    let from = 0
    for (;;) {
      let end = from
      while (end < this.rest.length && this.rest[end] !== '\n' && this.rest[end] !== '\r') end++
      // A final \r may be half of \r\n, so it waits for the next piece.
      if (end >= this.rest.length || (this.rest[end] === '\r' && end + 1 === this.rest.length)) break
      this.line(this.rest.slice(from, end), out)
      from = end + (this.rest[end] === '\r' && this.rest[end + 1] === '\n' ? 2 : 1)
    }
    this.rest = this.rest.slice(from)
    if (this.rest.length + this.size > maxEvent) throw new Error('event too large')
    return out
  }

  /** Servers that hang up without the last blank line still get their last event read. */
  end(): ServerEvent[] {
    const out: ServerEvent[] = []
    if (this.rest) this.line(this.rest.replace(/\r$/, ''), out)
    this.rest = ''
    this.line('', out)
    return out
  }

  private line(line: string, out: ServerEvent[]) {
    if (!line) {
      if (this.data.length)
        out.push({ ...(this.event ? { event: this.event } : {}), data: this.data.join('\n') })
      this.event = ''
      this.data = []
      this.size = 0
      return
    }
    // Lines that start with a colon only keep the connection open.
    if (line.startsWith(':')) return
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
    if (field === 'data') {
      this.data.push(value)
      this.size += value.length
    } else if (field === 'event') this.event = value
  }
}

/**
 * Reads a response body as events. `idle` is asked before each read, so it can shrink once the answer is complete.
 * Leaving the loop early lets go of the connection.
 */
export async function* serverEvents(
  body: ReadableStream<Uint8Array>,
  options: { signal: AbortSignal; idle: () => number },
): AsyncGenerator<ServerEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const parser = new EventParser()
  try {
    for (;;) {
      const part = await read(reader, options.signal, options.idle())
      if (part.done) break
      yield* parser.push(decoder.decode(part.value, { stream: true }))
    }
    yield* parser.push(decoder.decode())
    yield* parser.end()
  } finally {
    // Never awaited: some servers hold the connection open.
    reader.cancel().catch(() => {})
  }
}

function read(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal, ms: number) {
  return new Promise<{ done: boolean; value?: Uint8Array }>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const stop = () => finish(() => reject(signal.reason))
    const timer = setTimeout(() => finish(() => reject(new IdleError())), ms)
    const finish = (act: () => void) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      act()
    }
    signal.addEventListener('abort', stop, { once: true })
    reader.read().then(
      (part) => finish(() => resolve(part)),
      (error) => finish(() => reject(error)),
    )
  })
}
