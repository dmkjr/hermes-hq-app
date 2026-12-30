import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type * as W from '../vendor/hermes/gateway-contract.generated'
import {allowedWhileWorking,checkSnapshot,protectedChat} from '../src/shared/sessionReview'
import { storedId } from '../src/shared/identity'
import type { Ops } from '../src/shared/types'
import { localProfileAsync, withLocalHelperSlot } from './agent'
import { localCommand } from './connection'
import type { Profiles } from './profiles'

// The canonical picker omits archived chats and read markers. Use the installed
// Hermes read-only repository for those views. Never open or migrate a store
// on behalf of a CLI override pointing at another host.
const listScript = `
import contextlib, json, os, sys
from pathlib import Path
root, home, profile, scope, index = sys.argv[1:]
home = Path(home)
sys.path.insert(0, root)
with contextlib.redirect_stdout(sys.stderr):
    import hermes_bootstrap
    os.environ["HERMES_HOME"] = str(home)
    from hermes_constants import get_hermes_home
    if home != get_hermes_home().resolve():
        raise RuntimeError("Unexpected profile")
    from persistence_assembly import open_persistence_reader
    from persistence.conversation.sessions import SessionOrder, SessionQuery, SessionWindow, INTERNAL_LISTING_SOURCES
    search = sys.stdin.read().strip() or None
    selection = SessionQuery(
        archived_only=scope == "archived", exclude_sources=(*INTERNAL_LISTING_SOURCES, "api_server"),
        order=SessionOrder.LAST_ACTIVE, search_text=search)
    rows = []
    receipts = []
    index = int(index)
    more = False
    with open_persistence_reader(home) as reader:
        for _ in range(6):
            page = reader.sessions.list_sessions(selection, SessionWindow(limit=100, offset=index), compact_rows=True)
            for entry in page:
                index += 1
                s = entry.session
                if s.profile_name not in (None, "", profile) or s.hidden:
                    continue
                if scope == "unread" and not search and entry.unread is False and (getattr(s, "last_read_at", None) or 0) > 0:
                    receipts.append(dict(sid=str(s.session_id), at=s.last_read_at))
                if scope == "pinned" and not s.pinned or scope == "unread" and not entry.unread:
                    continue
                sid = str(s.session_id)
                rows.append(dict(session_id=sid, id=str(entry.lineage_root_id or sid), resolved_id=sid,
                                 title=s.title or "", preview=(entry.preview or "")[:180], source=s.source,
                                 started_at=s.started_at, last_active_at=entry.last_active, running=False,
                                 message_count=s.message_count, pinned=bool(s.pinned), unread=bool(entry.unread),
                                 cwd=getattr(s, "cwd", None), git_branch=getattr(s, "git_branch", None),
                                 last_read_at=getattr(s, "last_read_at", None)))
                if len(rows) == 50:
                    break
            more = len(rows) == 50 or len(page) == 100
            if len(rows) == 50 or not more:
                break
print(json.dumps(dict(sessions=rows, readReceipts=receipts, scope="stored", next_cursor=str(index) if more else None)))
`

const filteredFlights = new Map<string, Promise<W.CanonicalListResult>>()

export async function filteredSessions(
  profiles: Profiles,
  q: Ops['sessions'][0],
): Promise<W.CanonicalListResult> {
  const cursor = q.cursor ?? '0'
  const { profile, scope, query } = q
  if (
    !scope ||
    !['archived', 'unread', 'pinned'].includes(scope) ||
    !/^\d{1,10}$/.test(cursor) ||
    (query !== undefined && (typeof query !== 'string' || query.length > 200))
  )
    throw new Error('Refresh the session list and try again.')
  if (process.env.HQ_BOT_HERMES && !process.env.HERMES_HOME)
    throw new Error('The selected gateway has no local history index.')
  const { python, home, root } = await localProfileAsync(profiles, profile)
  const key = JSON.stringify([home, profile, scope, cursor, query ?? ''])
  const existing = filteredFlights.get(key)
  if (existing) return existing
  const flight = withLocalHelperSlot(async () => {
    const { env, cwd } = localCommand()
    delete (env as NodeJS.ProcessEnv).HERMES_HOME
    try {
      const running = promisify(execFile)(
        python,
        ['-I', '-c', listScript, root, home, profile, scope, cursor],
        {
          env: { ...env, HERMES_DISABLE_LAZY_INSTALLS: '1' },
          cwd,
          timeout: 16000,
          maxBuffer: 2 * 1024 * 1024,
        },
      )
      running.child.stdin?.on('error', () => {})
      running.child.stdin?.end(query ?? '')
      const response = JSON.parse((await running).stdout)
      if (Array.isArray(response.sessions)) return response
    } catch {
      // Never forward a subprocess error or any of its output to the renderer.
    }
    throw new Error('Hermes could not read this Bot’s history index.')
  }).finally(() => {
    if (filteredFlights.get(key) === flight) filteredFlights.delete(key)
  })
  filteredFlights.set(key, flight)
  return flight
}

type Request = Ops['sessionAction'][0]

export function checkSessionEdit(
  q: Pick<Request, 'profile' | 'sid' | 'listed'> & { action?: Request['action'] },
  snapshot: W.CanonicalSnapshot,
) {
  const { sid } = q
  if (
    (snapshot.info.profile_name && snapshot.info.profile_name !== q.profile) ||
    snapshot.session_id !== sid ||
    !Number.isSafeInteger(snapshot.revision) ||
    !Number.isSafeInteger(snapshot.execution_generation)
  )
    throw new Error('The conversation changed. Refresh and try again.')
  checkSnapshot(q.listed,snapshot,q.action)
  if (protectedChat(snapshot.info))
    throw new Error('The main chat and task conversations are protected.')
  if (!allowedWhileWorking(q.action) && (
    snapshot.running ||
    snapshot.queue_held ||
    snapshot.pending?.length ||
    snapshot.prompts?.length ||
    snapshot.pending_connection ||
    snapshot.open_requests?.length
  ))
    throw new Error('Finish the current reply, queue or request before changing this chat.')
}

// Transcript rows can carry a string or an array of plain text parts. Refuse
// annotated blocks and media before removing anything from the conversation.
function replayText(row: W.TranscriptMessage) {
  const content = row.content ?? row.text
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return
  let text = ''
  for (const part of content) {
    if (typeof part === 'string') text += part
    else if (part && typeof part === 'object' && Object.keys(part).length === 2 &&
             ['text', 'input_text', 'output_text'].includes(part.type) && typeof part.text === 'string')
      text += part.text
    else return
  }
  return text
}

export function actionPayload(
  q: Request,
  snapshot: W.CanonicalSnapshot,
  primary?: W.CanonicalSessionListRow,
) {
  const { action, sid } = q
  checkSessionEdit(q, snapshot)
  if (action === 'delete' || action === 'rewind') {
    if (q.revision !== snapshot.revision || q.generation !== snapshot.execution_generation)
      throw new Error('The conversation changed. Refresh and review it before trying again.')
  }
  if (action === 'rewind') {
    if (snapshot.info.archived || !Number.isSafeInteger(q.row) || q.row < 1)
      throw new Error('Select a saved turn in an active conversation.')
    if (q.replay) {
      const { count, text } = q.replay
      const turns = snapshot.messages?.filter(row =>
        row.role === 'user' && !row.archived && (!row.display_kind || row.display_kind === 'steer') &&
        !/\[CONTEXT COMPACTION|\[CONTEXT SUMMARY\]:|\[END OF PRIOR CONTEXT/.test(replayText(row) ?? ''))
      const target = turns?.at(-count)
      const history = snapshot as W.CanonicalSnapshot & {
        has_more?: boolean; messages_truncated?: boolean; pagination?: { has_more?: boolean }
      }
      if (history.has_more || history.messages_truncated || history.pagination?.has_more ||
          snapshot.messages_omitted || snapshot.message_count > snapshot.messages?.length ||
          !Number.isSafeInteger(count) || count < 1 || !target || target.row_id !== q.row ||
          target.truncated || (Array.isArray(target.attachments) ? target.attachments.length : target.attachments) ||
          !text.trim() || replayText(target) !== text)
        throw Error('The full saved turn could not be confirmed. Refresh and review it again.')
    }
    return { operation: 'rewind', payload: { target_message_id: q.row } }
  }
  if (
    [primary?.id, primary?.session_id, storedId(primary)].includes(sid) ||
    snapshot.info.title === 'Bot Chat'
  )
    throw new Error('The main chat and task conversations are protected.')
  if (action === 'restore') {
    if (snapshot.info.archived !== true) throw new Error('This chat is no longer archived. Refresh the list.')
    return { operation: 'archive', payload: { archived: false } }
  }
  if (snapshot.info.archived && (action === 'archive' || q.archived !== true)) throw new Error('Restore this chat before changing it.')
  if (action === 'archive') return { operation: 'archive', payload: { archived: true } }
  if (action === 'read' || action === 'unread')
    return { operation: 'sidebar', payload: { unread: action === 'unread' } }
  if (action === 'pin' || action === 'unpin')
    return { operation: 'sidebar', payload: { pinned: action === 'pin' } }
  if (action === 'delete') return { operation: 'delete', payload: {} }
  if (action === 'prepareDelete') return
  throw new Error('Unknown session action.')
}
