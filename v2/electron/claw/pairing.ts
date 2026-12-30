import { isDeepStrictEqual } from 'node:util'
import { record, string } from '../../src/shared/identity'
import { thisComputer } from '../../src/shared/computer'
import { date, label, ours, parts, pick, pretty, rows, strings, text, textField, toggle, type Data } from './fields'
import { body, row, screen, type Page } from './page'

const roles = (d: Data) => [...new Set([...strings(d.roles), text(d.role)].filter(Boolean))]
const name = (d: Data) => label(d, 'operatorLabel', 'displayName', 'clientId', 'deviceId', 'nodeId', 'id')
const setupMethod = 'device.pair.setupCode'
// The command a person runs on the machine they are connecting. The code sits inside
// double quotes, so one the shell would read differently gets no command.
export function nodeCommand(access: string, code: string, joinUrl: string) {
  const pair = joinUrl || code
  if (!['node', 'voice-node'].includes(access) || !pair || /[\x00-\x20\x7f"$`\\!]/.test(pair)) return
  return 'openclaw node run --pair "' + pair + '"'
}
function setup(p: Page) {
  return (
    !!p.host.reveal &&
    p.edit(
      'Pair a new device',
      setupMethod,
      [
        pick('access', 'Access', [
          ['limited', 'Limited'],
          ['node', 'Node'],
          ['voice-node', 'Voice node'],
          ['full', 'Full administrator'],
        ]),
        toggle('remote', 'Prefer the remote gateway address'),
        toggle(
          'link',
          'Show a join link for nodes',
          false,
          'Only applies to Node access. Other types use the setup code.',
        ),
      ],
      'Create an invitation for the selected access level. Anyone with the code may be able to connect. Share it only with the intended device.',
      async (v) => {
        const join = v.access === 'node' && v.link === 'true'
        const result = await p.call(
          setupMethod,
          {
            includeQr: true,
            preferRemoteUrl: v.remote === 'true',
            ...(join ? { joinUrl: true } : {}),
            ...(v.access === 'full' ? {} : { bootstrapProfile: v.access }),
          },
          'pairing',
        )
        const code = (join && text(result.joinUrl)) || text(result.setupCode)
        if (!code || code.length > 16384 || /[\x00-\x1F\x7f]/.test(code))
          throw Error('The gateway did not return a valid setup code.')
        const title = parts(
          join && code === result.joinUrl ? 'Node join link' : 'Device setup code',
          result.accessDowngraded ? 'Access reduced by gateway' : '',
          date(result.expiresAtMs),
        )
        const command = nodeCommand(v.access, text(result.setupCode) || code, text(result.joinUrl))
        await p.host.reveal!(title, code, string(result.qrDataUrl), command)
        const until = Number(result.expiresAtMs) > 0 ? Number(result.expiresAtMs) : undefined
        const setupId = text(result.setupId)
        if (!setupId || !p.can('device.pair.setupStatus', 'pairing'))
          return 'Refresh this list to check for new devices.'
        return {
          notice: 'Invitation created.',
          next: screen('Pairing status', async (page) => {
            const state = await page.call('device.pair.setupStatus', { setupId }, 'pairing')
            const waiting = !state.completion && !state.deliveryUncertain
            if (waiting && until && until <= Date.now())
              return page.group('Device setup', [
                ours(row('Expired', 'This setup link has expired. Create a new one.')),
              ])
            if (waiting) page.refreshAfter = 4000
            const item = record(state.completion ?? state.deliveryUncertain)
            const progress = row(
              state.completion
                ? 'Device connected'
                : state.deliveryUncertain
                  ? 'Delivery uncertain'
                  : 'Waiting for a device',
              parts(
                label(item, 'deviceName', 'displayName', 'deviceId'),
                title,
                state.completion ? 'Return to the list to view the new device.' : 'Refresh to check again.',
              ),
            )
            page.group('Device setup', [{ ...progress, until: waiting ? until : undefined }])
          }),
        }
      },
      { grant: 'pairing', sensitive: true, approval: 'pairing' },
    )
  )
}

function pending(p: Page, kind: 'device' | 'node', items: Data[]) {
  const isNode = kind === 'node'
  p.group(
    isNode ? 'Node requests' : 'Device requests',
    items.map((d) => {
      const requestId = label(d, 'requestId', 'id')
      if (!requestId) return false
      const info = parts(
        d.isRepair ? 'Repair' : '',
        d.platform,
        d.remoteIp,
        roles(d).join(', '),
        strings(d.scopes).join(', '),
        d.nodeId ?? d.deviceId,
        date(d.ts),
      )
      // The row stays readable. The review repeats every permission and the whole ID.
      const id = text(d.nodeId ?? d.deviceId)
      const access = [...new Set(strings(d.scopes).map((s) => s.replace(/^operator\./, '')))]
      const summary = parts(
        d.isRepair ? 'Repair' : '',
        d.platform,
        d.remoteIp,
        access.length ? 'Wants access to: ' + access.join(', ') : roles(d).join(', '),
        id.length > 12 ? 'ID ' + id.slice(0, 8) + '…' : id,
        date(d.ts),
      )
      const decision = (yes: boolean) => {
        const method = kind + '.pair.' + (yes ? 'approve' : 'reject')
        const title = yes ? 'Approve' : 'Reject'
        return p.edit(
          title,
          method,
          [],
          title + ' the ' + kind + ' request for ' + (name(d) || requestId) + ' · ' + info,
          async () => {
            const fresh = await p.call(kind + '.pair.list')
            const item = rows(fresh.pending).find((i) => label(i, 'requestId', 'id') === requestId)
            if (!isDeepStrictEqual(item, d))
              throw Error('This request changed. Check the device and permissions again.')
            await p.call(method, { requestId }, 'pairing')
            return yes ? 'Pairing approved.' : 'Request rejected.'
          },
          { grant: 'pairing', danger: !yes, sensitive: true },
        )
      }
      const approve = decision(true)
      return {
        ...row(name(d) || requestId, summary, approve && { ...approve, main: true }, decision(false)),
        tone: 'wait' as const,
      }
    }),
  )
}
type Machine = { id: string; device?: Data; node?: Data; presence?: Data }
function inventory(devices: Data[], nodes: Data[], presence: Data[]) {
  const entries = new Map<string, Machine>()
  for (const device of devices) {
    const id = label(device, 'deviceId', 'id')
    if (id) entries.set(id, { id, device })
  }
  for (const node of nodes) {
    const id = label(node, 'nodeId', 'id')
    if (id) entries.set(id, { ...entries.get(id), id, node })
  }
  for (const item of presence) {
    const machine = entries.get(text(item.deviceId)) || entries.get(text(item.instanceId))
    if (machine) machine.presence = item
  }
  return Array.from(entries.values())
    .map(({ id, device, node, presence }) => {
      const displayName = text(device?.displayName) || text(node?.displayName)
      const client = text(device?.clientId) || text(node?.clientId)
      const mode = text(device?.clientMode) || text(node?.clientMode)
      const key = displayName
        ? 'name/' + displayName.toLowerCase()
        : client || mode
          ? 'client/' + parts(client, mode).toLowerCase()
          : 'id/' + id
      const title = text(device?.operatorLabel) || displayName || client || id
      const connected = !!(node?.connected || device?.connected)
      const lastSeen =
        Math.max(
          ...[device?.lastSeenAtMs, node?.lastSeenAtMs, node?.connectedAtMs, presence?.ts].map((x) =>
            typeof x === 'number' ? x : 0,
          ),
        ) || Number(device?.approvedAtMs || node?.approvedAtMs || 0)
      const roleList = roles(device || {})
      const removeNode = node?.paired === true || roleList.includes('node')
      const removeDevice = !!device && (roleList.length === 0 || roleList.some((r) => r !== 'node'))
      return { id, device, node, presence, key, title, connected, lastSeen, removeDevice, removeNode }
    })
    .sort(
      (a, b) =>
        Number(b.connected) - Number(a.connected) || b.lastSeen - a.lastSeen || a.id.localeCompare(b.id),
    )
}
type Entry = ReturnType<typeof inventory>[number]
function older(list: Entry[], self?: string) {
  const seen = new Set<string>()
  return list.filter((item) => {
    const duplicate = seen.has(item.key)
    seen.add(item.key)
    return (
      duplicate &&
      !item.connected &&
      item.id !== self &&
      item.device &&
      ['', 'silent', 'trusted-cidr', 'ssh-verified'].includes(text(item.device.approvedVia))
    )
  })
}
function canRemove(p: Page, entry: Entry) {
  return (
    (entry.removeDevice || entry.removeNode) &&
    !!p.host.deviceId?.() &&
    entry.id !== p.host.deviceId() &&
    (!entry.removeDevice || p.can('device.pair.remove', 'pairing')) &&
    (!entry.removeNode || p.can('node.pair.remove', 'pairing'))
  )
}
function remove(p: Page, entries: Entry[], bulk = false) {
  if (!entries.length || !entries.every((e) => canRemove(p, e))) return
  const method = entries[0].removeNode ? 'node.pair.remove' : 'device.pair.remove'
  return p.edit(
    bulk ? 'Remove older pairings' : 'Remove pairing',
    method,
    [],
    bulk
      ? 'Remove these older offline pairings. Manually approved devices are kept.'
      : 'Remove the listed pairing and disconnect this machine.',
    async () => {
      const current = await refreshed(p)
      const candidates = bulk ? older(current, p.host.deviceId?.()) : current
      for (const entry of entries) {
        const now = candidates.find((item) => item.id === entry.id)
        if (
          !now ||
          !canRemove(p, now) ||
          now.title !== entry.title ||
          now.removeDevice !== entry.removeDevice ||
          now.removeNode !== entry.removeNode ||
          (now.connected && !entry.connected) ||
          now.device?.approvedAtMs !== entry.device?.approvedAtMs ||
          now.node?.approvedAtMs !== entry.node?.approvedAtMs
        )
          throw Error('Pairings changed. Refresh before removing anything.')
      }
      let done = 0
      for (const e of entries) {
        try {
          if (e.removeNode) await p.call('node.pair.remove', { nodeId: e.id }, 'pairing')
          if (e.removeDevice) await p.call('device.pair.remove', { deviceId: e.id }, 'pairing')
          done++
        } catch {
          return done + ' of ' + entries.length + ' confirmed. Check the remaining records before retrying.'
        }
      }
      return {
        notice: done === 1 ? 'Pairing removed.' : done + ' pairings removed.',
        next: bulk ? undefined : ('back' as const),
      }
    },
    {
      grant: 'pairing',
      danger: true,
      summarize: () =>
        entries.map((e) => [
          e.title,
          parts(e.id, e.removeNode ? 'Node' : '', e.removeDevice ? 'Device' : ''),
        ]),
    },
  )
}
async function refreshed(p: Page) {
  const [devices, nodes, present] = await Promise.all([
    p.optional('device.pair.list'),
    p.optional('node.list'),
    p.optional('system-presence'),
  ])
  return inventory(rows(devices?.paired), rows(nodes?.nodes), rows(present?.items ?? present?.presence))
}
function deviceDetails(selection: Entry) {
  return screen(selection.title, async (p) => {
    const entry = (await refreshed(p)).find((e) => e.id === selection.id)
    if (!entry) throw Error('This device is no longer paired. Refresh the list.')
    const { id, device: d, node: n, presence, title } = entry
    const self = p.host.deviceId?.() === id
    const access = d && parts(roles(d).join(', '), strings(d.scopes).join(', '), d.approvedVia, date(d.approvedAtMs))
    p.group('Pairing', [
      row(
        self ? thisComputer(process.platform) : title,
        id,
        !!d &&
          p.operation(
            'Rename device',
            'device.pair.rename',
            [textField('label', 'Device label', title)],
            'Rename this device · ' + id,
            (v) => ({ deviceId: id, label: v.label }),
            { grant: 'pairing' },
          ),
        !!n &&
          p.operation(
            'Rename node',
            'node.rename',
            [textField('label', 'Node name', n.displayName || title)],
            'Rename this node · ' + id,
            (v) => ({ nodeId: id, displayName: v.label }),
            { grant: 'pairing' },
          ),
        remove(p, [entry]),
      ),
      !!access && row('Device access', access),
      row(
        'Connection',
        parts(
          entry.connected ? 'Online' : 'Offline',
          date(entry.lastSeen),
          d?.remoteIp ?? n?.remoteIp,
          presence?.version ?? d?.version ?? n?.version,
        ),
      ),
      !!n && !!(n.caps || n.commands || n.permissions || n.hostStats || n.workerSlots) &&
        body(
          'Node capabilities',
          pretty({
            caps: n.caps,
            commands: n.commands,
            permissions: n.permissions,
            hostStats: n.hostStats,
            workerSlots: n.workerSlots,
          }),
        ),
    ])
    const tokens = Array.isArray(d?.tokens)
      ? rows(d.tokens)
      : Object.entries(record(d?.tokens)).map(([role, data]): Data => ({ ...record(data), role }))
    p.group(
      'Device tokens',
      tokens.map((t) => {
        const role = text(t.role)
        if (!role) return false
        const own = self && role === 'operator'
        return row(
          role,
          parts(
            t.revokedAtMs ? 'Revoked' : 'Active',
            strings(t.scopes).join(', '),
            date(t.lastUsedAtMs ?? t.rotatedAtMs ?? t.createdAtMs),
          ),
          p.operation(
            'Rotate token',
            'device.token.rotate',
            [],
            own
              ? 'Replace this Mac’s operator token. OpenClaw may reconnect immediately.'
              : 'Replace the ' + role + ' token on ' + title + '. The device may need to sign in again.',
            { deviceId: id, role },
            {
              grant: 'pairing',
              danger: true,
              done: (res) =>
                res.tokenDelivery === 'withheld-cross-device'
                  ? 'Token rotated. The other device must sign in again.'
                  : 'Token rotated.',
            },
          ),
          !own &&
            !t.revokedAtMs &&
            p.operation(
              'Revoke token',
              'device.token.revoke',
              [],
              'Immediately revoke the ' + role + ' token on ' + title + '.',
              { deviceId: id, role },
              { grant: 'pairing', danger: true },
            ),
        )
      }),
    )
    if (n)
      await p.part('Node information', async () => {
        const detail = await p.optional('node.describe', { nodeId: id })
        if (detail) p.group('Node information', [body('Description', pretty(detail))])
      })
  })
}
const settle = <T,>(fn: () => Promise<T>) =>
  fn().then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
export async function pairing(p: Page) {
  let devices: Data[] = [],
    nodes: Data[] = [],
    presence: Data[] = []
  const [deviceRes, nodeReqRes, nodeListRes, presenceRes] = await Promise.all([
    settle(() => p.optional('device.pair.list')),
    settle(() => p.optional('node.pair.list')),
    settle(() => p.optional('node.list')),
    settle(() => p.optional('system-presence')),
  ])
  await p.part('Paired devices', async () => {
    if (!deviceRes.ok) throw deviceRes.error
    const res = deviceRes.value
    pending(p, 'device', rows(res?.pending))
    devices = rows(res?.paired)
  })
  await p.part('Node requests', async () => {
    if (!nodeReqRes.ok) throw nodeReqRes.error
    pending(p, 'node', rows(nodeReqRes.value?.pending))
  })
  await p.part('Connected nodes', async () => {
    if (!nodeListRes.ok) throw nodeListRes.error
    nodes = rows(nodeListRes.value?.nodes)
  })
  await p.part('Gateway presence', async () => {
    if (!presenceRes.ok) throw presenceRes.error
    const res = presenceRes.value
    presence = rows(res?.items ?? res?.presence)
  })
  const self = p.host.deviceId?.()
  const list = inventory(devices, nodes, presence)
  const stale = older(list, self)
  p.group('Connections', [
    row(
      'Device pairing',
      parts(list.length + ' machines', stale.length ? stale.length + ' older pairings' : ''),
      setup(p),
      remove(p, stale, true),
    ),
  ])
  const entries = (connected: boolean) =>
    list
      .filter((e) => e.connected === connected)
      .map((e) => ({
        ...row(
          e.title,
          parts(
            e.id === self ? thisComputer(process.platform) : '',
            e.node ? 'Node' : '',
            e.presence?.platform ?? e.device?.platform ?? e.node?.platform,
            e.device?.remoteIp ?? e.node?.remoteIp,
            date(e.lastSeen),
            stale.includes(e) ? 'Older pairing' : '',
          ),
          p.link('View ' + e.title, deviceDetails(e)),
        ),
        tone: connected ? ('good' as const) : ('idle' as const),
      }))
  p.group('Connected', entries(true))
  p.group('Offline', entries(false))
}
