import { record } from '../../src/shared/identity'
import { optionalConfig, patch } from './config'
import { at, chip, count, date, dated, label, parts, rows, sentence, size, strings, text, type Data } from './fields'
import { row, screen, worded, type Page } from './page'

export const envParams = { includeDesktopSetup: true, includePreparedDetails: true }
export const environmentName = (d: Data) => label(d, 'displayName', 'label', 'name', 'id')
export const bytes = size
export const duration = (n: unknown) => {
  if (typeof n !== 'number' || n < 0) return ''
  const minutes = Math.floor(n / 60000)
  return [Math.floor(minutes / 1440) + 'd', (Math.floor(minutes / 60) % 24) + 'h', (minutes % 60) + 'm']
    .filter((v, i) => i === 2 || v[0] !== '0')
    .join(' ')
}
function ratio(total: unknown, free: unknown) {
  if (typeof total !== 'number' || total <= 0 || typeof free !== 'number' || free < 0 || free > total) return
  return 100 * (1 - free / total)
}
export function meters(p: Page, key: string, d: Data) {
  const total = d.memoryTotalBytes ?? d.memTotal
  const free = d.memoryFreeBytes ?? d.memFree
  const loads = d.loadAverage ?? d.loadAvg
  const load = Array.isArray(loads) ? loads.filter((n) => Number.isFinite(n)).slice(0, 3) : []
  const cpu = d.cpuPercent ?? d.cpu
  const disks = rows(d.disks)
  if (!disks.length && d.diskTotalBytes)
    disks.push({ totalBytes: d.diskTotalBytes, availableBytes: d.diskAvailableBytes })
  function meter(name: string, n: unknown, description: string, suffix = '%') {
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0)
      return description ? row(name, description) : undefined
    const value = Number((suffix === '%' ? Math.min(100, n) : n).toFixed(1))
    const id = key + '\n' + name
    const points = [...(p.samples.get(id) || []), { label: new Date().toLocaleTimeString(), value }].slice(
      -120,
    )
    if (p.samples.has(id) || p.samples.size < 256) p.samples.set(id, points)
    return {
      ...row(name, parts(value + suffix, description)),
      ...(suffix === '%' && { meter: value }),
      chart: points.length > 1 ? { points, line: true } : undefined,
    }
  }
  return [
    meter(
      'CPU',
      cpu,
      parts(
        d.cpuCount ? count(d.cpuCount, 'core') : '',
        load.length ? 'Load ' + load.map((n) => n.toFixed(2)).join(' / ') : '',
      ),
    ),
    cpu === undefined && load.length > 0 ? meter('One-minute load', load[0], '', '') : undefined,
    meter(
      'Memory',
      ratio(total, free),
      parts(bytes(free) ? bytes(free) + ' free' : '', bytes(total) ? bytes(total) + ' total' : ''),
    ),
    ...disks.map((m) =>
      meter(
        parts('Disk', m.mount || m.path),
        m.usedPercent ?? ratio(m.totalBytes, m.freeBytes ?? m.availableBytes),
        parts(
          bytes(m.freeBytes ?? m.availableBytes) ? bytes(m.freeBytes ?? m.availableBytes) + ' free' : '',
          bytes(m.totalBytes) ? bytes(m.totalBytes) + ' total' : '',
        ),
      ),
    ),
  ]
}
async function backups(p: Page) {
  let locations: Data[] = []
  await p.part('Backups', async () => {
    const snapshot = await p.optional('backup.status')
    if (!snapshot) return
    const targets = rows(snapshot.targets)
    locations = rows(snapshot.locations)
    p.group(
      'Backups',
      targets.length
        ? targets.map((t) => {
            const last = record(t.latest)
            const stored = bytes(at(last, 'location', 'storedBytes') ?? last.storedBytes)
            return {
              ...row(
              parts(t.target, t.namespace),
              parts(
                sentence(t.kind),
                date(last.createdAt),
                last.pushFailed ? 'Push failed' : '',
                last.error,
                bytes(last.bytes),
                stored ? stored + ' stored' : '',
                at(t, 'latestOk', 'createdAt')
                  ? dated('Last successful backup', at(t, 'latestOk', 'createdAt'))
                  : '',
              ),
              ),
              status: chip(last.status),
            }
          })
        : [row('No backup targets')],
    )
    p.group(
      'Backup schedules',
      rows(snapshot.schedules).map((s) => ({
        ...row(
          parts(s.target, s.namespace),
          parts(
            sentence(s.mode),
            s.everyMs ? 'Every ' + duration(s.everyMs) : '',
            dated('Next', s.nextRunAtMs),
          ),
        ),
        status: chip(s.enabled ? 'on' : 'off'),
      })),
    )
  })
  await p.part('Storage locations', async () => {
    if (!locations.length) locations = rows((await p.optional('storage.locations.list'))?.locations)
    p.group(
      'Storage',
      locations.map((l) => {
        const name = text(l.name)
        return (
          !!name &&
          row(
            name,
            parts(l.provider, l.displayTarget, l.encrypted === true ? 'Encrypted' : ''),
            p.operation(
              'Check storage',
              'storage.locations.probe',
              [],
              'Test access to ' + name + ' from the gateway.',
              { name },
              {
                done: (d) =>
                  parts(name, d.state, bytes(d.freeBytes) ? bytes(d.freeBytes) + ' free' : '', d.message) ||
                  'Storage checked.',
              },
            ),
          )
        )
      }),
    )
  })
}
function machine(type: 'node' | 'worker', id: string) {
  return screen(type === 'node' ? 'Connected node' : 'Worker', async (p) => {
    p.refreshAfter = 6000
    p.watch('node.hostStats', 'node.presence')
    const node = type === 'node'
    const data = node ? await p.call('node.list') : await p.call('environments.list', envParams)
    const device = rows(node ? data.nodes : data.environments).find((d) => (node ? d.nodeId : d.id) === id)
    if (!device) {
      p.group('Systems', [row('Machine no longer listed')])
      return
    }
    const stats = record(device.hostStats ?? at(device, 'worker', 'hostStats'))
    p.group(node ? 'Paired node' : 'Worker', [
      {
        ...row(
          environmentName(device) || id,
          parts(device.platform, device.version, id, date(stats.updatedAtMs)),
        ),
        status: chip(node ? (device.connected ? 'connected' : 'offline') : device.status),
      },
      ...meters(p, id, stats),
      row('Capabilities', strings(device.capabilities ?? device.caps).join(', ') || 'None reported'),
      !!strings(device.commands).length && row('Commands', strings(device.commands).join(', ')),
    ])
    await p.part('Related sessions', async () => {
      const response = node ? await p.optional('environments.list', envParams) : data
      if (!response) return
      const bound = rows(response.environments).find((d) => d.id === (node ? 'node:' + id : id))
      const attached = at(bound, 'worker', 'attachedSessionIds')
      const count = Array.isArray(attached) ? attached.length : 0
      const detail = worded('Related sessions', [
        count ? ['Attached sessions: %@', String(count)] : ['No related sessions in the loaded list.'],
        ['Bindings from the loaded session list. A binding is not proof that a turn executed here.'],
      ])
      p.group('Related sessions', [{ ...detail, ours: true }], true)
    })
  })
}
const settle = <T,>(fn: () => Promise<T>) =>
  fn().then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
export async function systems(p: Page) {
  p.watch('node.hostStats', 'node.presence')
  p.refreshAfter = 8000
  const [infoRes, envRes, nodesRes] = await Promise.all([
    settle(() => p.optional('system.info')),
    settle(async () => {
      const response = await p.optional('environments.list', envParams)
      const list = rows(response?.environments)
      const local = list.find((e) => e.type === 'local')
      const setup = record(local?.desktopSetup)
      const base =
        local && local.desktopSetup && setup.supported !== false && !setup.enabled
          ? await optionalConfig(p)
          : undefined
      return { list, local, setup, base }
    }),
    settle(() => p.optional('node.list')),
  ])
  await p.part('Gateway host', async () => {
    if (!infoRes.ok) throw infoRes.error
    const info = infoRes.value
    if (!info) return
    p.group('Gateway host', [
      row(
        label(info, 'machineName', 'hostname') || 'Host',
        parts(
          info.osLabel || info.platform,
          info.arch,
          info.lanAddress,
          info.nodeVersion ? 'Node ' + info.nodeVersion : '',
          info.uptimeMs !== undefined ? 'Uptime ' + duration(info.uptimeMs) : '',
        ),
      ),
      ...meters(p, 'host', info),
    ])
  })
  await p.part('Environments', async () => {
    if (!envRes.ok) throw envRes.error
    const { list, local, setup, base } = envRes.value
    if (local && local.desktopSetup && setup.supported !== false) {
      p.group('Desktop', [
        row(
          setup.enabled ? 'Desktop access on' : 'Desktop access off',
          parts(local.platform, sentence(setup.state)),
          !setup.enabled &&
            patch(
              p,
              base,
              'Enable host desktop',
              'Allow desktop access to the gateway machine.',
              [],
              () => ({ desktop: { host: { enabled: true } } }),
              undefined,
              true,
            ),
        ),
      ])
    }
    p.group(
      'Workers',
      list
        .filter((d) => d.type === 'worker' && text(d.id))
        .map((d) => ({
          ...row(
            environmentName(d),
            text(d.platform),
            p.link('Worker details', machine('worker', text(d.id))),
          ),
          status: chip(d.status),
        })),
    )
  })
  await p.part('Nodes', async () => {
    if (!nodesRes.ok) throw nodesRes.error
    const response = nodesRes.value
    const list = rows(response?.nodes)
    if (response)
      p.group(
        'Paired nodes',
        list.length
          ? list.map(
              (d) =>
                !!text(d.nodeId) && {
                  ...row(
                    label(d, 'displayName', 'nodeId'),
                    parts(
                      d.platform,
                      typeof at(d, 'hostStats', 'cpuPercent') === 'number'
                        ? 'CPU ' + Math.round(Number(at(d, 'hostStats', 'cpuPercent'))) + '%'
                        : '',
                    ),
                    p.link('Node details', machine('node', text(d.nodeId))),
                  ),
                  status: chip(d.connected ? 'connected' : 'offline'),
                },
            )
          : [row('No paired nodes')],
      )
  })
  if (p.can('backup.status') || p.can('storage.locations.list'))
    p.group('Data protection', [
      row(
        'Backups and storage',
        'Targets, schedules, encryption and storage checks',
        p.link('Backups and storage', screen('Backups and storage', backups)),
      ),
    ])
}
