// Only a fictional tool, on stdin/stdout. No external services.
import { createInterface } from 'node:readline'

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (!id) continue
  const result = method === 'initialize'
    ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} } }
    : method === 'tools/list'
      ? { tools: [{ name: 'water', inputSchema: { type: 'object' } }] }
      : { content: [{ type: 'text', text: JSON.stringify({ name: params.name, args: params.arguments,
        inherited: !!process.env.HQ_MCP_TEST_KEY, flag: process.argv[2] }) }] }
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
}
