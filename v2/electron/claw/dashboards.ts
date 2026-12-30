import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { millis, record } from '../../src/shared/identity'
import type { ClawAction, ClawField, ClawRow, ClawWidget } from '../../src/shared/clawTools'
import {
  at,
  date,
  integer,
  label,
  longField,
  ours,
  numberField,
  parts,
  pick,
  rows,
  strings,
  text,
  textField,
  toggle,
  type Data,
  type Values,
} from './fields'
import { row, screen, type Choice, type Page } from './page'
import { agentOf, isConversation, keyOf, openChat, sessionTitle } from './sessions'
import { matches, readable, sameWidget, widgetView, type BoardRef } from './widget'
import { progress, progressRows, readProgressCard } from './progress'
import { report } from './report'
import { openLink } from './wizard'
const read = 'board.get'
const update = 'board.update'
const grant = 'board.widget.grant'
const put = 'board.widget.put'
const pos = (a: Data, b: Data) => (Number(a.position) || 0) - (Number(b.position) || 0)
const scope = (session: Data, p: Page) => ({
  sessionKey: keyOf(session),
  agentId: agentOf(session) || p.profile,
})
const tabTitle = (tab: Data) => label(tab, 'title', 'tabId')
const widgetTitle = (widget: Data) => label(widget, 'title', 'name')
const blocks = (widget: Data) => (readable(widget) ? rows(at(widget, 'props', 'blocks')) : [])
async function snapshot(p: Page, ref: BoardRef) {
  const data = await p.call(read, ref)
  if (!matches(ref, data) || !Array.isArray(data.widgets))
    throw Error('OpenClaw did not return this dashboard. Refresh and try again.')
  const tabs = rows(data.tabs)
    .filter((d) => text(d.tabId))
    .sort(pos)
  const widgets = rows(data.widgets)
    .filter((d) => text(d.name))
    .sort(pos)
  return { ref, revision: data.revision, tabs, widgets }
}
type Board = Awaited<ReturnType<typeof snapshot>>
async function verify(p: Page, b: Board) {
  const current = await snapshot(p, b.ref)
  if (
    current.revision !== b.revision ||
    !isDeepStrictEqual(b.tabs, current.tabs) ||
    current.widgets.length !== b.widgets.length ||
    current.widgets.some(
      (d, i) =>
        !sameWidget(d, b.widgets[i]) ||
        ['tabId', 'sizeW', 'sizeH', 'position'].some((k) => d[k] !== b.widgets[i][k]),
    )
  )
    throw Error('The dashboard changed. Refresh and check your edit.')
  return current
}
export function tabId(title: string, used: Set<string>) {
  const base =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 34)
      .replace(/^-+|-+$/g, '') || 'tab-' + randomUUID().slice(0, 6)
  if (!used.has(base)) return base
  for (let i = 2; i < 10000; i++) if (!used.has(base + '-' + i)) return base + '-' + i
  throw Error('Choose another tab title.')
}
function change(
  p: Page,
  b: Board,
  name: string,
  reason: string,
  fields: ClawField[],
  build: (v: Values) => Data,
  danger = false,
) {
  const validate = (v: Values) => {
    build(v)
  }
  return p.edit(
    name,
    update,
    fields,
    parts(reason, b.ref.sessionKey),
    async (v) => {
      await verify(p, b)
      const result = await p.call(update, { ...b.ref, ops: [build(v)] }, 'write')
      if (!matches(b.ref, result)) throw Error('Reopen this session to check the change.')
      return 'Dashboard updated.'
    },
    { grant: 'write', danger, validate },
  )
}
function addWidget(p: Page, b: Board, tab: string) {
  const name = (value: string) => {
    const id = value
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .slice(0, 64)
      .replace(/^[._-]+|[._-]+$/g, '')
    if (!id || b.widgets.some((w) => w.name === id)) throw Error('Choose a unique widget name.')
    return id
  }
  return p.edit(
    'Add HTML widget',
    put,
    [
      textField('name', 'Name'),
      textField('title', 'Title', '', true),
      longField('html', 'HTML', '', false, 'Only add code that you trust.', 128000),
    ],
    'Add an interactive HTML widget to ' +
      b.ref.sessionKey +
      '. It will be visible to people using this dashboard.',
    async (v) => {
      await verify(p, b)
      await p.call(
        put,
        {
          ...b.ref,
          name: name(v.name),
          content: { kind: 'html', html: v.html.trim() },
          ...(v.title ? { title: v.title.slice(0, 80) } : {}),
          ...(tab ? { placement: { tabId: tab } } : {}),
        },
        'write',
      )
      return 'Widget added.'
    },
    {
      grant: 'write',
      sensitive: true,
      validate: (v) => {
        name(v.name)
      },
      summarize: (v) => [['Widget ID', name(v.name)]],
    },
  )
}
function permissions(p: Page, b: Board, w: Data) {
  const name = text(w.name),
    instanceId = text(w.instanceId),
    revision = Number(w.revision)
  const declared = record(w.declared)
  const details = parts(
    ...strings(w.declaredSummary),
    ...strings(declared.tools),
    ...strings(declared.netOrigins),
  )
  const valid = instanceId && Number.isSafeInteger(revision) && revision >= 1
  const decide = (allow: boolean) =>
    valid
      ? p.edit(
          allow ? 'Grant access' : 'Reject access',
          grant,
          [],
          parts(
            allow ? 'Grant the requested widget capabilities' : 'Reject the requested widget capabilities',
            b.ref.sessionKey,
            name,
            details,
          ),
          async () => {
            await verify(p, b)
            await p.call(
              grant,
              { ...b.ref, name, instanceId, revision, decision: allow ? 'granted' : 'rejected' },
              'approvals',
            )
            return allow ? 'Access granted.' : 'Access rejected.'
          },
          { grant: 'approvals', sensitive: allow },
        )
      : undefined
  return row(
    widgetTitle(w),
    parts(
      w.grantState,
      details,
      !valid ? 'Missing widget revision or instance ID. Refresh before deciding.' : '',
    ),
    w.grantState === 'pending' && decide(true),
    w.grantState === 'pending' && decide(false),
  )
}
const found = (current: Board, w: Data) => {
  const matches = current.widgets.filter(
    (d) => d.name === text(w.name) && isDeepStrictEqual(d.instanceId, w.instanceId),
  )
  const entry = matches.length === 1 ? matches[0] : undefined
  if (!entry || !sameWidget(w, entry) || !readable(entry))
    throw Error('This widget changed. Reopen the dashboard.')
  return entry
}
const linkedProgress = (b: Board, w: Data) => {
  const props = readable(w) ? record(w.props) : {}
  const other = text(props.sessionKey)
  return w.pluginKind === 'session:progress' && !!other && !matches(b.ref, props)
    ? { sessionKey: other, agentId: agentOf({ key: other }) || b.ref.agentId }
    : undefined
}
// What a dashboard card shows: a progress card, a report, a link or the live widget.
async function card(
  p: Page,
  b: Board,
  w: Data,
  tab: string,
  rowsOfWidget: ClawRow[],
  latest: () => Promise<Board>,
  loadProgress: (target: BoardRef) => Promise<Data>,
): Promise<ClawWidget> {
  const actions = rowsOfWidget.flatMap((r) => r.actions ?? [])
  const id = createHash('sha256')
    .update(
      JSON.stringify([p.wire.epoch, b.ref, w.name, w.instanceId, w.revision, w.viewGeneration, w.grantState]),
    )
    .digest('hex')
    .slice(0, 32)
  const base = {
    id,
    key: JSON.stringify([w.name, w.instanceId ?? w.revision]),
    tab,
    width: Math.min(12, Math.max(6, Number(w.sizeW) || 6)),
    detail: parts(
      w.kindLabel ?? w.pluginKind ?? w.contentKind,
      text(w.sizeW ?? 6) + ' × ' + text(w.sizeH ?? 4),
      w.revision !== undefined ? 'Revision ' + text(w.revision) : '',
    ),
  }
  // Until access is granted only its request is shown, never its contents.
  if (!readable(w))
    return {
      ...base,
      state: w.grantState === 'pending' ? 'Waiting' : w.grantState === 'rejected' ? 'Rejected' : 'Restricted',
      body: rowsOfWidget.slice(0, 1),
      menu: rowsOfWidget.slice(1).flatMap((r) => r.actions ?? []),
    }
  const website = (a: ClawAction) => a.label === 'Open website'
  const content: ClawRow[] = []
  let live = false
  const linked = linkedProgress(b, w)
  if (w.pluginKind === 'session:progress') {
    if (p.can('progressCard.get')) {
      try {
        const shown = await progressRows(p, linked ?? b.ref, !!linked, 'Session progress', loadProgress)
        content.push(...shown.main, ...shown.checklist)
      } catch (e) {
        if (p.signal.aborted || !p.wire.valid()) throw e
        content.push(ours(row('Progress is unavailable', e instanceof Error ? e.message : '')))
      }
    } else content.push(ours(row('This gateway does not keep progress cards.')))
  } else if (blocks(w).length) content.push(...blocks(w).flatMap((block) => report(p, block)))
  else if (w.pluginKind === 'session:website' && actions.some(website))
    content.push(row(text(at(w, 'props', 'title')) || 'Website', '', actions.find(website)))
  else if (w.frameUrl && w.viewTicket && p.host.frame) {
    live = true
    p.widgets.set(id, async () => widgetView(p, b.ref, found(await latest(), w), true))
  } else
    content.push(ours(row('This widget has no displayable content.', parts(...strings(w.declaredSummary)))))
  return {
    ...base,
    ...(live ? { live } : {}),
    ...(w.pluginKind === 'session:progress' && !linked ? { progress: true } : {}),
    body: content,
    menu: actions.filter((a) => !content.some((r) => r.actions?.includes(a))),
  }
}
function widget(p: Page, b: Board, w: Data) {
  const name = text(w.name)
  const title = widgetTitle(w)
  const ref = b.ref
  const props = readable(w) ? record(w.props) : {}
  const tab = text(w.tabId) || text(b.tabs[0]?.tabId)
  const choices = b.tabs
    .filter((t) => t.tabId !== tab)
    .map((d): [string, string] => [text(d.tabId), tabTitle(d)])
  const other = linkedProgress(b, w)
  const linked = !!other
  const progressRef = other ?? ref
  const canView = readable(w) && !!w.frameUrl && !!w.viewTicket && !!p.host.widget
  const list = blocks(w)
  return [
    !readable(w) && permissions(p, b, w),
    readable(w) &&
      row(
        title,
        parts(
          w.kindLabel ?? w.pluginKind ?? w.contentKind,
          w.grantState,
          text(w.sizeW ?? 6) + ' × ' + text(w.sizeH ?? 4),
        ),
        w.pluginKind === 'session:progress' &&
          p.can('progressCard.get') &&
          p.link(linked ? 'Linked progress' : 'View progress', progress(progressRef, linked)),
        w.pluginKind === 'session:website' &&
          !!props.url &&
          openLink(p, text(props.url), read, 'write', 'Open website'),
        canView &&
          p.edit(
            'Open widget',
            read,
            [],
            'Open ' +
              title +
              ' in an isolated window. The widget can request its approved capabilities and record state.',
            async () => {
              const current = await verify(p, b)
              await p.host.widget!(widgetView(p, ref, found(current, w)))
              return 'Widget opened.'
            },
            { grant: 'write' },
          ),
        !!list.length &&
          p.link(
            'Read report',
            screen(title, (page) => {
              const latest = async () => {
                const entry = found(await snapshot(page, ref), w)
                for (const block of blocks(entry)) page.group(text(block.title) || title, report(page, block))
              }
              return latest()
            }),
          ),
      ),
    p.can(update, 'write') &&
      row(
        'Widget layout',
        title,
        !!choices.length &&
          change(p, b, 'Move widget', 'Move ' + title, [pick('target', 'Destination tab', choices)], (v) => ({
            kind: 'widget_move',
            name,
            tabId: v.target,
          })),
        change(
          p,
          b,
          'Resize widget',
          'Resize ' + title,
          [numberField('width', 'Width', w.sizeW ?? 6), numberField('height', 'Height', w.sizeH ?? 4)],
          (v) => ({
            kind: 'widget_resize',
            name,
            sizeW: integer(v.width, 1, 12),
            sizeH: integer(v.height, 1, 20),
          }),
        ),
        change(
          p,
          b,
          'Remove widget',
          'Remove ' + title + ' from this dashboard.',
          [],
          () => ({ kind: 'widget_remove', name }),
          true,
        ),
      ),
  ]
}

function board(session: Data) {
  return screen(sessionTitle(session), async (p) => {
    const ref = scope(session, p)
    const b = await snapshot(p, ref)
    const used = new Set(b.tabs.map((t) => text(t.tabId)))
    const tabFor = (w: Data) => (used.has(text(w.tabId)) ? text(w.tabId) : text(b.tabs[0]?.tabId))
    const current = b.tabs.find((t) => b.widgets.some((w) => tabFor(w) === t.tabId)) || b.tabs[0]
    const tab = text(current?.tabId)
    const watchedProgress = [ref]
    for (const w of b.widgets) {
      const linked = linkedProgress(b, w)
      if (linked) watchedProgress.push(linked)
    }
    p.watchWhen((name, payload) => {
      if (name === 'board.changed') return !payload.sessionKey || matches(ref, payload)
      if (name === 'progressCard.changed')
        return !payload.sessionKey || watchedProgress.some((target) => matches(target, payload))
      return true
    }, 'board.changed', 'progressCard.changed')
    const off = p.wire.listen?.((name, d) => {
      const command = record(d.command)
      if (
        name === 'board.command' &&
        d.sessionKey &&
        matches(ref, d) &&
        command.kind === 'focus_tab' &&
        used.has(text(command.tabId))
      )
        p.host.live?.({ page: p.id, data: { kind: 'tab', tab: text(command.tabId) } })
    })
    if (off) p.signal.addEventListener('abort', off, { once: true })
    const open = openChat(p, session) || undefined
    const newTab =
      change(p, b, 'New tab', 'Create a dashboard tab', [textField('title', 'Tab title')], (v) => ({
        kind: 'tab_create',
        tabId: tabId(v.title, used),
        title: v.title.slice(0, 80),
      })) || undefined
    p.group('Dashboard', [
      row(
        sessionTitle(session),
        parts('@' + ref.agentId, ref.sessionKey, b.revision !== undefined ? 'Revision ' + text(b.revision) : ''),
        open,
        p.can('progressCard.get') && p.link('Task progress', progress(ref)),
        newTab,
      ),
    ])
    const tabs = b.tabs.map((t) => {
      const id = text(t.tabId)
      return {
        id,
        title: tabTitle(t),
        add: addWidget(p, b, id),
        menu: [
          change(
            p,
            b,
            'Rename tab',
            'Rename ' + tabTitle(t),
            [textField('title', 'Title', tabTitle(t))],
            (v) => ({
              kind: 'tab_update',
              tabId: id,
              title: v.title.slice(0, 80),
            }),
          ),
          // The last tab stays, as on the iPhone.
          b.tabs.length > 1 &&
            change(
              p,
              b,
              'Delete tab',
              'Delete ' + tabTitle(t) + ' and its layout.',
              [],
              () => ({ kind: 'tab_delete', tabId: id }),
              true,
            ),
        ].filter((a: Choice): a is ClawAction => !!a),
      }
    })
    if (!tabs.length) tabs.push({ id: '', title: 'Widgets', add: addWidget(p, b, ''), menu: [] })
    p.group(
      'Tabs',
      tabs.map((t) => row(t.title, t.id === tab ? 'Selected' : '', ...t.menu, t.add)),
    )
    // Several cards open at once. One fresh read gives each of them its ticket.
    let read: { at: number; board: Promise<Board> } | undefined
    const latest = () => {
      if (!read || Date.now() - read.at > 3000) {
        const next = { at: Date.now(), board: snapshot(p, ref) }
        read = next
        next.board.catch(() => {
          if (read === next) read = undefined
        })
      }
      return read.board
    }
    const progressCards = new Map<string, Promise<Data>>()
    const loadProgress = (target: BoardRef) => {
      const key = target.agentId + '\0' + target.sessionKey
      let pending = progressCards.get(key)
      if (!pending) {
        pending = readProgressCard(p, target)
        progressCards.set(key, pending)
      }
      return pending
    }
    const drawn: Array<{ title: string; rows: ClawRow[]; widget: ClawWidget }> = new Array(b.widgets.length)
    let cursor = 0
    const workers = Array.from({ length: Math.min(4, b.widgets.length) }, async () => {
      while (cursor < b.widgets.length) {
        const idx = cursor++
        const w = b.widgets[idx]
        const widgetRows = widget(p, b, w).filter((r): r is ClawRow => !!r)
        drawn[idx] = {
          title: widgetTitle(w),
          rows: widgetRows,
          widget: await card(p, b, w, tabFor(w), widgetRows, latest, loadProgress),
        }
      }
    })
    await Promise.all(workers)
    for (const d of drawn) {
      p.group(d.title, d.rows)
      if (d.rows.length) p.groups.at(-1)!.widget = d.widget
    }
    let beside: ClawRow[] | undefined
    if (p.can('progressCard.get'))
      try {
        const shown = await progressRows(p, ref, false, 'Session progress', loadProgress)
        beside = [...shown.main, ...shown.checklist]
      } catch (e) {
        if (p.signal.aborted || !p.wire.valid()) throw e
        beside = [ours(row('Progress is unavailable', e instanceof Error ? e.message : ''))]
      }
    p.dashboard = {
      key: ref.agentId + ' ' + ref.sessionKey,
      author: author(session),
      updated: updated(session) ? date(updated(session)) : '',
      running: session.status === 'running',
      bot: ref.agentId,
      tab,
      tabs,
      open,
      newTab,
      progress: beside,
    }
    p.refreshAfter = 15000
  })
}
function author(s: Data) {
  const person = s.createdActor ?? at(s, 'owner', 'actor')
  return label(record(person), 'label', 'id') || text(person) || agentOf(s)
}
function updated(d: Data) {
  return millis(d.updatedAt ?? d.lastActivityAt)
}
function preview(b: Board) {
  const visible = b.widgets.filter(readable)
  const first = visible.find((w) => blocks(w).length) || visible[0]
  const block = first && blocks(first)[0]
  const metrics =
    block &&
    rows(block.items)
      .slice(0, 2)
      .map((it) => parts(it.label, it.value))
  return parts(
    b.tabs.length + (b.tabs.length === 1 ? ' tab' : ' tabs'),
    b.widgets.length + (b.widgets.length === 1 ? ' widget' : ' widgets'),
    first?.title,
    block?.text,
    ...(metrics || []),
  ).slice(0, 400)
}
async function gallery(
  p: Page,
  offset = 0,
  v: Values = { query: '', sort: 'recent', author: '', all: 'false' },
) {
  const result = await p.call('sessions.list', {
    hasBoard: true,
    archived: 'all',
    rowMode: 'compact',
    includeDerivedTitles: true,
    includeLastMessage: true,
    limit: 50,
    ...(offset ? { offset } : {}),
  })
  const raw = rows(result.sessions)
  const available = raw.filter((s) => keyOf(s) && s.hasBoard !== false)
  const seen = new Set<string>()
  const list = available
    .filter((s) => {
      if ((v.all !== 'true' && !isConversation(s)) || seen.has(keyOf(s))) return false
      seen.add(keyOf(s))
      return (
        (!v.author || author(s) === v.author) &&
        parts(sessionTitle(s), author(s), agentOf(s), s.lastMessagePreview)
          .toLowerCase()
          .includes(v.query.toLowerCase())
      )
    })
    .sort((a, b) =>
      v.sort === 'name' ? sessionTitle(a).localeCompare(sessionTitle(b)) : updated(b) - updated(a),
    )
  const authors = [...new Set([...available.map(author), v.author].filter(Boolean))]
  p.group('Dashboard gallery', [
    row(
      'Filter dashboards',
      parts(v.query, v.author, v.sort === 'name' ? 'By name' : 'Most recent first'),
      p.link(
        'Filter dashboards',
        (input) =>
          screen('Dashboards', (page) =>
            gallery(page, offset, { ...input, author: input.author === '*' ? '' : input.author }),
          ),
        [
          textField('query', 'Find on this page', v.query, true),
          pick('author', 'Author', [['*', 'Anyone'], ...authors], v.author),
          pick(
            'sort',
            'Sort by',
            [
              ['recent', 'Most recent'],
              ['name', 'Name'],
            ],
            v.sort,
          ),
          toggle('all', 'Include scheduled and background runs', v.all === 'true'),
        ],
      ),
    ),
  ])
  // Only request a few previews. The full board loads when selected, using a fresh ticket.
  const previews = await Promise.all(
    list.slice(0, 4).map((s) =>
      snapshot(p, scope(s, p))
        .then(preview)
        .catch(() => ''),
    ),
  )
  p.group(
    'Dashboards',
    list.length
      ? list.map((s, i) => {
          const archived = s.archived || s.isArchived || s.archivedAt || s.status === 'archived'
          return row(
            sessionTitle(s),
            parts(
              author(s) === agentOf(s) ? '@' + agentOf(s) : author(s),
              date(updated(s)),
              archived ? 'Archived' : s.status,
              previews[i] || s.lastMessagePreview,
            ),
            p.link('Open dashboard', board(s)),
          )
        })
      : [row('No matching dashboards')],
  )
  const next = Number(result.nextOffset ?? offset + raw.length)
  if ((result.hasMore ?? next < Number(result.total)) && Number.isSafeInteger(next) && next > offset)
    p.group('More', [
      row(
        'Next dashboards',
        '',
        p.link(
          'Next dashboards',
          screen('Dashboards', (page) => gallery(page, next, v)),
        ),
      ),
    ])
}
export async function dashboards(p: Page) {
  if (p.can('sessions.list') && p.can(read)) await gallery(p)
}
