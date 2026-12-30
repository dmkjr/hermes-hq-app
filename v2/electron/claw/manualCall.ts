import type { ClawField } from '../../src/shared/clawTools'
import { longField, ours, pick, scrub, text, textField, type Data, type Values } from './fields'
import { body, refusal, row, screen, type Page } from './page'

export function rpcParams(raw: string): Data {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw Error('Invalid JSON in params.')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Params must be a JSON object, such as {}.')
  return value as Data
}
const visible = 128000
const copyInlineLimit = 768 * 1024
const response = (method: string, answer: unknown) => {
  const whole = JSON.stringify(scrub(answer, 0, true) ?? null, null, 2)
  return screen(method, (page) => {
    const large = whole.length > copyInlineLimit
    const copyAction =
      large && page.host.copy
        ? page.edit(
            'Copy response',
            method,
            [],
            'Copy the full scrubbed response to the clipboard.',
            async () => {
              await page.host.copy!(whole)
              return 'Response copied.'
            },
            { grant: 'read' },
          )
        : undefined
    page.group('Response', [
      {
        ...body('Response', whole.slice(0, visible), copyAction),
        detail:
          whole.length > visible
            ? copyAction || !large
              ? 'Secrets hidden. This is the first part. Copy response takes all of it.'
              : 'Secrets hidden. This response was truncated to fit.'
            : 'Secrets hidden',
        ours: true,
        ...(!large
          ? { copy: { label: 'Copy response', text: whole } }
          : !copyAction
            ? { copy: { label: 'Copy response', text: whole.slice(0, visible) } }
            : {}),
      },
    ])
  })
}
export function manualCall(
  p: Page,
  reads: string[][],
  inspect: (method: string, title: string) => ReturnType<typeof screen>,
) {
  const read = (v: Values) => {
    const method = text(v.method)
    if (!/^[a-z][\w.:-]{0,199}$/i.test(method)) throw Error('Enter a gateway method name.')
    const params = rpcParams(v.params)
    const reason = refusal(method, params)
    if (reason) throw Error(reason)
    return { method, params }
  }
  const method: ClawField = {
    ...textField('method', 'Method', 'health'),
    limit: 200,
    complete: p.wire.methods?.(),
  }
  const call = p.edit(
    'Call a method',
    'health',
    [method, longField('params', 'Params (JSON)', '{}', false, undefined, 128000)],
    'Send this method to the gateway exactly as written. It can change or remove things that HQ’s own pages would check first.',
    async (v) => {
      const { method, params } = read(v)
      const result = await p.exact(method, params, 'admin', 30000)
      return { notice: '', next: response(method, result) }
    },
    {
      sensitive: (v) => v.params.trim() !== '{}' || !reads.some(([name]) => name === v.method),
      validate: (v) => {
        p.assert(read(v).method, 'admin')
      },
    },
  )
  const choose =
    !!reads.length &&
    p.link(
      'Run diagnostic',
      (v) => {
        const match = reads[Number(v.index)]
        if (!match) throw Error('Choose an available diagnostic.')
        return inspect(match[0], match[1])
      },
      [
        pick(
          'index',
          'Method',
          reads.map(([name], i) => [String(i), name]),
        ),
      ],
    )
  return (
    (!!call || !!choose) &&
    ours(
      row(
        'Manual RPC',
        call ? 'Send a raw gateway method with JSON params.' : 'Read-only diagnostic methods',
        choose,
        call,
      ),
    )
  )
}
