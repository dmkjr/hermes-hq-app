import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { MenuItemConstructorOptions as Item } from 'electron'
import { uiText } from '../src/shared/localization'
import {
  elapsed,
  type LiveChoice,
  type LiveProgress,
  type LiveRow,
  type LiveTalk,
} from '../src/shared/liveProgress'

export type BarItem = {
  setTitle(text: string): void
  setToolTip(text: string): void
  /** Called with a fresh menu each time it opens, so its times are current. */
  onOpen(open: () => Item[] | (() => void)): void
  destroy(): void
}
type Window = {
  name: string
  open(row: LiveRow): void
  command(action: 'desk.talkMute' | 'desk.talkEnd'): void
  show(): void
}
const rowLimit = 8,
  itemLimit = 4
const fill = (key: string, ...values: string[]) =>
  uiText(key)
    .split('%@')
    .map((part, i) => part + (values[i] ?? ''))
    .join('')
const cut = (text: string, max: number) => (text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text)

export function progressLine(row: LiveRow, now: number) {
  const what =
    row.state === 'done'
      ? uiText('Done')
      : row.state === 'failed'
        ? uiText('Failed')
        : row.step || uiText(row.kind === 'job' ? 'Running' : 'Working')
  return (
    cut([row.name, row.title, what].filter(Boolean).join(' · '), 90) +
    ' · ' +
    elapsed((row.ended ?? now) - row.since)
  )
}

type PowerSource = {
  on(event: string, listener: () => void): unknown
  off?(event: string, listener: () => void): unknown
  removeListener?(event: string, listener: () => void): unknown
}

function defaultPowerMonitor(): PowerSource | undefined {
  if (!process.versions.electron) return undefined
  try {
    const mod = createRequire(import.meta.url)('electron') as { powerMonitor?: PowerSource }
    return mod.powerMonitor
  } catch {
    return undefined
  }
}

type Entry = { key: string; gateway: string; row?: LiveRow; talk?: LiveTalk }
type RenderedItem = { item: BarItem; title?: string; tip?: string }
/** The menu bar's live progress: running replies and jobs from every HQ window, with a voice call on top. */
export class MenuBarProgress {
  private windows = new Map<string, { progress: LiveProgress; window: Window }>()
  private items = new Map<string, RenderedItem>()
  private timer?: ReturnType<typeof setInterval>
  private choice: LiveChoice = { on: true, grouped: true }
  private paused = false
  private power?: PowerSource
  private readonly onSleep = () => {
    this.paused = true
    clearInterval(this.timer)
    this.timer = undefined
  }
  private readonly onWake = () => {
    if (!this.paused) return
    this.paused = false
    this.draw()
  }
  constructor(
    private file: string,
    private create: () => BarItem,
    private quit: () => void,
    power: PowerSource | undefined = defaultPowerMonitor(),
  ) {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as Partial<LiveChoice>
      this.choice = { on: saved?.on !== false, grouped: saved?.grouped !== false }
    } catch {
      /* On and grouped until someone chooses. */
    }
    this.power = power
    if (this.power) {
      this.power.on('lock-screen', this.onSleep)
      this.power.on('suspend', this.onSleep)
      this.power.on('unlock-screen', this.onWake)
      this.power.on('resume', this.onWake)
    }
  }
  settings(change?: Partial<LiveChoice>): LiveChoice {
    if (change) {
      for (const value of [change.on, change.grouped])
        if (value !== undefined && typeof value !== 'boolean')
          throw Error('Choose how progress shows in the menu bar.')
      const next = { on: change.on ?? this.choice.on, grouped: change.grouped ?? this.choice.grouped }
      writeFileSync(this.file, JSON.stringify(next), { mode: 0o600 })
      this.choice = next
      this.draw()
    }
    return { ...this.choice }
  }
  publish(gateway: string, progress: LiveProgress, window: Window) {
    this.windows.set(gateway, { progress, window })
    this.draw()
  }
  forget(gateway: string) {
    if (this.windows.delete(gateway)) this.draw()
  }
  dispose() {
    if (this.power) {
      const off = this.power.off?.bind(this.power) ?? this.power.removeListener?.bind(this.power)
      if (off) {
        off('lock-screen', this.onSleep)
        off('suspend', this.onSleep)
        off('unlock-screen', this.onWake)
        off('resume', this.onWake)
      }
      this.power = undefined
    }
    this.windows.clear()
    this.draw()
  }
  private rows() {
    if (!this.choice.on) return []
    return [...this.windows]
      .flatMap(([gateway, { progress }]) =>
        progress.rows.map((row) => ({ key: gateway + '\n' + row.id, gateway, row })),
      )
      .sort(
        (a, b) =>
          Number(b.row.state === 'running') - Number(a.row.state === 'running') || a.row.since - b.row.since,
      )
  }
  /** A voice call shows whatever the choice is. Its controls are not progress. */
  private talks(): Entry[] {
    return [...this.windows].flatMap(
      ([
        gateway,
        {
          progress: { talk },
        },
      ]) => (talk ? [{ key: gateway + '\ntalk', gateway, talk }] : []),
    )
  }
  private groups(): Map<string, Entry[]> {
    const rows: Entry[] = this.rows(),
      talks = this.talks()
    if (this.choice.grouped) return new Map(rows.length || talks.length ? [['all', [...talks, ...rows]]] : [])
    return new Map([...talks, ...rows.slice(0, itemLimit)].map((entry) => [entry.key, [entry]]))
  }
  private title(entries: Entry[], now: number) {
    const talk = entries.find((entry) => entry.talk)?.talk
    if (talk) return (talk.muted ? uiText('Muted') : uiText('Talk')) + ' ' + elapsed(now - talk.since)
    const running = entries.filter((entry) => entry.row?.state === 'running')
    if (running.length > 1) return String(running.length)
    const row = (running[0] ?? entries[0]).row!
    return (
      (this.choice.grouped ? '' : cut(row.name, 14) + ' ') +
      (row.state === 'running' ? elapsed(now - row.since) : uiText(row.state === 'done' ? 'Done' : 'Failed'))
    )
  }
  private menu(key: string): Item[] | (() => void) {
    const entries = this.groups().get(key) ?? [],
      now = Date.now()
    const several = this.windows.size > 1
    const [only] = entries
    if (!this.choice.grouped && only?.row) return () => this.windows.get(only.gateway)?.window.open(only.row!)
    const talks = entries.filter((entry) => entry.talk),
      rows = entries.filter((entry) => entry.row)
    const command = (gateway: string, action: 'desk.talkMute' | 'desk.talkEnd') => () =>
      this.windows.get(gateway)?.window.command(action)
    return [
      ...talks.flatMap(({ gateway, talk }): Item[] => [
        {
          label: fill(
            talk!.muted ? 'Muted · %@ · %@' : 'Talking with %@ · %@',
            talk!.name,
            elapsed(now - talk!.since),
          ),
          click: () => this.windows.get(gateway)?.window.show(),
        },
        {
          label: uiText(talk!.muted ? 'Unmute Talk' : 'Mute Talk'),
          click: command(gateway, 'desk.talkMute'),
        },
        { label: uiText('End Talk'), click: command(gateway, 'desk.talkEnd') },
        { type: 'separator' },
      ]),
      ...rows.slice(0, rowLimit).map(({ gateway, row }): Item => ({
        // Two gateways can have Bots of the same name.
        label:
          progressLine(row!, now) + (several ? ' — ' + cut(this.windows.get(gateway)!.window.name, 30) : ''),
        click: () => this.windows.get(gateway)?.window.open(row!),
      })),
      ...(rows.length > rowLimit
        ? [{ label: fill('+%@ more', String(rows.length - rowLimit)), enabled: false }]
        : []),
      ...(rows.length ? [{ type: 'separator' as const }] : []),
      {
        label: uiText('Open HQ'),
        click: () =>
          (entries[0] ? this.windows.get(entries[0].gateway) : [...this.windows.values()][0])?.window.show(),
      },
      { label: uiText('Quit HQ'), click: () => this.quit() },
    ]
  }
  private draw() {
    const groups = this.groups(),
      now = Date.now()
    for (const [key, slot] of this.items)
      if (!groups.has(key)) {
        this.items.delete(key)
        slot.item.destroy()
      }
    for (const [key, entries] of groups) {
      let slot = this.items.get(key)
      if (!slot) {
        const item = this.create()
        item.onOpen(() => this.menu(key))
        slot = { item }
        this.items.set(key, slot)
      }
      const nextTitle = this.title(entries, now)
      if (nextTitle !== slot.title) {
        slot.title = nextTitle
        slot.item.setTitle(nextTitle)
      }
      const nextTip = entries
        .slice(0, rowLimit)
        .map(({ row, talk }) =>
          row
            ? progressLine(row, now)
            : fill('Talking with %@ · %@', talk!.name, elapsed(now - talk!.since)),
        )
        .join('\n')
      if (nextTip !== slot.tip) {
        slot.tip = nextTip
        slot.item.setToolTip(nextTip)
      }
    }
    const ticking =
      !this.paused && [...groups.values()].flat().some(({ row, talk }) => talk || row?.state === 'running')
    if (ticking && !this.timer) {
      this.timer = setInterval(() => this.draw(), 1000)
      this.timer.unref?.()
    } else if (!ticking) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }
}
