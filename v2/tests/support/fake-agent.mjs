import { createInterface } from 'node:readline'
const send = packet => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n')
const answer = (id, result) => send({ id, result })
const text = (sessionId, text) => send({ method: 'session/update', params: {
  sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
} })
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, error, result } = JSON.parse(line)
  if (method === 'initialize' && !Object.keys(params.clientCapabilities).length) answer(id, { protocolVersion: 1 })
  else if (method === 'session/new' && !params.mcpServers.length && params.cwd === process.cwd()) answer(id, { sessionId: 'fixture' })
  else if (method === 'session/prompt' && params.sessionId === 'fixture' && params.prompt.length === 1) {
    const brief = params.prompt[0].text
    if (brief === 'wait') continue
    if (brief === 'too much') {
      text('fixture', 'X'.repeat(64001))
      answer(id, { stopReason: 'end_turn' })
      continue
    }
    text('other', 'wrong session')
    text('fixture', brief + ' ')
    send({ id: 'request', method: 'session/request_permission', params: { sessionId: 'fixture' } })
  } else if (id === 'request' && result?.outcome?.outcome === 'cancelled')
    send({ id: 'file', method: 'fs/read_text_file', params: { sessionId: 'fixture' } })
  else if (id === 'file' && error?.code === -32601) {
    text('fixture', process.env.HQ_ACCOUNT_SECRET || 'report')
    answer(3, { stopReason: 'end_turn' })
  } else if (method === 'session/cancel') break
  else process.exit(3)
}
