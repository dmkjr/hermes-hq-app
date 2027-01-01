/** The desktop sends credentials once. A server summary never contains credentials, paths or arguments. */
export type HQMcpDraft =
  | { transport: 'http'; name: string; url: string; token?: string }
  | { transport: 'stdio'; name: string; executable: string; args: string[] }

export type HQMcpRequest =
  | { op: 'list' }
  | { op: 'add'; revision: string; server: HQMcpDraft }
  | { op: 'test' | 'remove'; revision: string; id: string }
  | { op: 'access'; revision: string; id: string; agentId: string; on: boolean }

export type HQMcpServer = {
  id: string
  name: string
  transport: 'http' | 'stdio'
  origin?: string
  managed: boolean
  bots: string[]
}
export type HQMcpStatus = {
  revision: string
  servers: HQMcpServer[]
  bots: { id: string; name: string; automatic: boolean; barred: boolean }[]
  tested?: { id: string; tools: string[] }
}
