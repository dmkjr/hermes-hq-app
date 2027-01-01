import { useId, useState } from 'react'
import { Plus, Server } from 'lucide-react'
import type { HQMcpDraft, HQMcpRequest, HQMcpStatus } from '../shared/hqMcp'
import { errorText } from '../shared/identity'
import { uiText } from '../shared/localization'
import { useHQ } from '../store'
import './hqMcp.css'
import { Face } from './Face'
import { Field } from './GatewaySignIn'
import { Dialog, Feedback, Row, Section, Select, Spinner, Toggle, useResource } from './ui'

const fill = (message: string, value: string) => uiText(message).replace('%@', () => value)
async function ask(query: HQMcpRequest) {
  const { mcp } = await window.hq.call('hqHost', { action: 'mcp', query })
  if (!mcp) throw Error('HQ couldn’t read this. Try again.')
  return mcp
}

/** Search only the local index. Opening Connect Apps never starts a program or contacts a server. */
export function useMcpDirectory(own: boolean, locked: boolean, query: string) {
  const data = useResource(async () => own ? ask({ op: 'list' }) : undefined, [own], true)
  const [selected, open] = useState('')
  const word = query.trim().toLowerCase()
  const all = ['MCP servers', 'Add MCP server', 'Streamable HTTP', 'stdio'].some((s) =>
    s.toLowerCase().includes(word) || uiText(s).toLowerCase().includes(word))
  const servers = data.value?.servers.filter((s) => all || s.name.toLowerCase().includes(word) || s.origin?.includes(word)) ?? []
  const add = all && !locked
  const visible = own && (add || servers.length > 0 || !!data.error || data.loading)
  const section = visible && (
    <Section title={uiText('MCP servers')} className="mcp-servers">
      <Feedback {...data} />
      {servers.map((s) => <Row key={s.id} icon={Server} detail={s.origin ?? uiText('Local program (stdio)')}
        action={() => open(s.id)}>{s.name}</Row>)}
      {add && data.value && <Row icon={Plus} action={() => open('new')}>{uiText('Add MCP server')}</Row>}
      {selected && data.value && <Editor status={data.value} locked={locked || !!data.error || data.loading}
        id={selected} open={open} update={data.reloadWith} refresh={data.reload} />}
    </Section>
  )
  return { section, visible, reload: data.reload }
}

function Editor({ status, id, open, update, locked, refresh }: {
  status: HQMcpStatus
  id: string
  open: (id: string) => void
  update: (value: HQMcpStatus) => void
  locked: boolean
  refresh: () => void
}) {
  const bots = useHQ((s) => s.bots)
  const [name, rename] = useState('')
  const [address, setAddress] = useState('')
  const [token, setToken] = useState('')
  const [local, setLocal] = useState(false)
  const [executable, setExecutable] = useState('')
  const [args, setArgs] = useState('')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [tested, show] = useState<HQMcpStatus['tested']>()
  const [confirm, review] = useState<'discard' | 'remove'>()
  const form = useId()
  const server = status.servers.find((s) => s.id === id)
  const adding = id === 'new'
  const disabled = locked || busy
  const close = () => {
    if (busy) return
    if (adding && (name || address || token || executable || args)) review('discard')
    else open('')
  }
  const submit = async (query: HQMcpRequest) => {
    if (disabled) return
    wait(true)
    fail('')
    try {
      const result = await ask(query)
      update(result)
      if (query.op === 'remove') open('')
      if (result.tested) {
        setToken('')
        show(result.tested)
        open(result.tested.id)
      }
    } catch (e) {
      fail(errorText(e))
      show(undefined)
      refresh()
    } finally {
      review(undefined)
      wait(false)
    }
  }
  const revision = status.revision
  const add = () => {
    const draft: HQMcpDraft = local
      ? { transport: 'stdio', name, executable, args: args ? args.split(/\r?\n/) : [] }
      : { transport: 'http', name, url: address, token }
    void submit({ op: 'add', revision, server: draft })
  }
  return (
    <Dialog header className="hq-mcp" label={adding ? uiText('Add MCP server') : server?.name ?? uiText('MCP servers')} onClose={close}
      footer={<>
        <button className="secondary" onClick={close} disabled={busy}>{uiText(adding ? 'Cancel' : 'Done')}</button>
        {adding && <button className="primary" type="submit" form={form} disabled={disabled || !name.trim() || !(local ? executable : address).trim()}>
          {busy ? <Spinner /> : uiText('Test and save')}
        </button>}
      </>}>
      <div className="dialog-body">
        {adding ? <form id={form} onSubmit={(e) => { e.preventDefault(); add() }}>
          <Field label={uiText('Name')} value={name} change={rename} disabled={disabled} data-focus maxLength={80} />
          <Row right={<Select label={uiText('Connection type')} disabled={disabled} value={local ? 'stdio' : 'http'}
            options={[['http', uiText('Streamable HTTP')], ['stdio', uiText('Local program (stdio)')]]}
            change={(value) => setLocal(value === 'stdio')} />}>{uiText('Connection type')}</Row>
          {local ? <>
            <Field label={uiText('Full path to program')} value={executable} dir="ltr" change={setExecutable} disabled={disabled} />
            <label className="field-label" htmlFor={form + '-args'}>{uiText('Arguments (one per line)')}</label>
            <textarea className="field" dir="ltr" id={form + '-args'} value={args} disabled={disabled} spellCheck={false}
              onChange={(e) => setArgs(e.target.value)} />
            <p className="hint">{uiText('Use only trusted programs. They run with your permissions. Keep secrets out of arguments.')}</p>
          </> : <>
            <Field label={uiText('MCP address')} type="url" value={address} change={setAddress} disabled={disabled} dir="ltr"
              placeholder="https://example.com/mcp" />
            <Field label={uiText('Bearer token (optional)')} type="password" dir="ltr" required={false} value={token}
              change={setToken} disabled={disabled} maxLength={8192} />
            <p className="hint">{uiText('Use HTTPS or a local address. HQ encrypts the token on this computer.')}</p>
          </>}
          <p className="hint">{uiText('Testing lists the tools. You choose Bot access after saving.')}</p>
        </form> : server ? <>
          <Row detail={server.origin ?? uiText('Local program (stdio)')} right={<button className="secondary" disabled={disabled}
            onClick={() => void submit({ op: 'test', id, revision })}>{busy ? <Spinner /> : uiText('Test connection')}</button>}>
            {uiText('MCP server')}
          </Row>
          {tested?.id === id && <p className="hint" role="status">
            {fill('Connection verified. Tools found: %@', String(tested.tools.length))} {tested.tools.slice(0, 20).join(', ')}
          </p>}
          <Section title={uiText('Bot access')}>
            {status.bots.map((item) => {
              const bot = bots.find((b) => b.id === item.id)
              return <Row key={item.id} leading={bot && <Face bot={bot} size={28} still />}
                detail={uiText(item.automatic ? 'This Bot auto-approves requests.' : 'Ask before each call')}
                right={<Toggle label={fill('MCP access for %@', item.name)} on={server.bots.includes(item.id)} disabled={disabled}
                  change={(on) => void submit({ op: 'access', id, revision, agentId: item.id, on })} />}>{item.name}</Row>
            })}
          </Section>
          <p className="hint">{uiText('The server receives tool arguments. Results go to the Bot’s model. New access starts with the next reply.')}</p>
          {!server.managed && <button className="secondary danger" disabled={disabled} onClick={() => review('remove')}>
            {uiText('Remove server')}
          </button>}
        </> : <p role="status">{uiText('MCP servers changed. Refresh and try again.')}</p>}
        <Feedback loading={false} error={error} />
      </div>
      {confirm && <Dialog header label={confirm === 'remove' ? fill('Remove %@?', server?.name ?? '') : uiText('Discard changes?')}
        onClose={() => !busy && review(undefined)} footer={<>
          <button className="secondary" data-focus disabled={busy} onClick={() => review(undefined)}>{uiText('Cancel')}</button>
          <button className="secondary danger" disabled={busy} onClick={() => confirm === 'remove'
            ? void submit({ op: 'remove', id, revision }) : open('')}>{uiText(confirm === 'remove' ? 'Remove server' : 'Discard changes')}</button>
        </>}>
        <div className="dialog-body">{uiText(confirm === 'remove'
          ? 'HQ will forget this server and its credentials. All Bots lose access.' : 'Your changes will be lost.')}</div>
      </Dialog>}
    </Dialog>
  )
}
