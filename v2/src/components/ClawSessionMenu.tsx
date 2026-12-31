import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import { useState } from 'react'
import {
  AlarmClock,
  CornerUpLeft,
  FolderInput,
  GitFork,
  Mail,
  MailOpen,
  MessageSquareText,
  Minimize2,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import type { ClawSessionInfo } from '../shared/clawSession'
import { snoozeTimes } from '../shared/clawSession'
import { clawFacts, snoozedUntil } from '../shared/clawSessionList'
import { canOpenAgent, isHQ } from '../shared/availability'
import { errorText, storedId } from '../shared/identity'
import { protectedChat } from '../shared/sessionReview'
import type { Bot, Thread } from '../shared/types'
import { changeClawSession, type SessionRow } from '../sessionActions'
import { useSessionChanges } from '../sessionChanges'
import { get, hasUnread, markSeen, markUnread, openAgent, openSide, selectBot, toast, useHQ } from '../store'
import { Dialog, Spinner, useResource, type Action } from './ui'
import { useGatewayScope } from './sessionDirectory'

const spot = (text: string, value: string) => uiText(text).replace('%@', () => value)

// Every open list asks for the same answer, so they share one request until the chats change.
// Groups and permissions can also change elsewhere, so a list opened later asks again.
const freshFor = 5000
const answers = new Map<string, Promise<ClawSessionInfo | undefined>>()
const asked = new Map<string, number>()
let lastGroups: { scope: string; groups: ClawSessionInfo['groups'] } | undefined
function readInfo(key: string, scope: string, profile: string) {
  const kept = answers.get(key)
  if (kept && Date.now() - (asked.get(key) ?? 0) < freshFor) return kept
  const answer = window.hq.call('clawSession', { action: 'info', profile }).then(({ info }) => {
    if (!info?.partial) {
      if (info) lastGroups = { scope, groups: info.groups }
      return info
    }
    // A failed read keeps the groups already on screen and is not remembered.
    if (answers.get(key) === answer) answers.delete(key)
    return lastGroups?.scope === scope ? { ...info, groups: lastGroups.groups } : info
  })
  answers.set(key, answer)
  asked.set(key, Date.now())
  if (answers.size > 4) {
    const oldest = answers.keys().next().value!
    answers.delete(oldest)
    asked.delete(oldest)
  }
  void answer.catch(() => {
    if (answers.get(key) === answer) answers.delete(key)
  })
  return answer
}
// The gateway's session groups and what this sign-in may do. One answer covers every Bot on the gateway.
export function useClawSessionInfo(revision?: unknown, on = true): ClawSessionInfo | undefined {
  const scope = useGatewayScope()
  const version = useSessionChanges((s) => s.version)
  const online = useHQ((s) => s.host?.engine === 'openclaw' && s.status === 'online')
  const profile = useHQ((s) => s.bots.find((b) => !b.members)?.id)
  const readOnly = useHQ((s) => !!s.host?.readOnly)
  const answer = useResource(
    async () => {
      if (!on || !online || !profile) return
      return {
        scope,
        info: await readInfo(JSON.stringify([scope, version, readOnly, revision]), scope, profile),
      }
    },
    [on, online, profile, scope, version, readOnly, revision],
    true,
  )
  return on && answer.value?.scope === scope ? answer.value.info : undefined
}

const nothing: ClawSessionInfo = {
  groups: [],
  can: {
    snooze: false,
    move: false,
    fork: false,
    compact: false,
    reset: false,
    delete: false,
    create: false,
  },
}
/** From a side chat, back to the chat it came from. */
export function clawParentActions({ parent, profile }: Pick<Thread, 'parent' | 'profile'>): Action[] {
  if (!parent) return []
  return [
    {
      label: spot('Open %@', parent.main ? uiText('Main chat') : parent.title || uiText('parent chat')),
      icon: CornerUpLeft,
      action: () => void selectBot(profile, parent.main ? undefined : parent.sid),
    },
  ]
}
export type ClawTarget = { bot: Bot; row: SessionRow; main?: boolean }
type Asked = ClawTarget & { action: 'reset' | 'delete' }

async function attempt(problem: string, run: () => Promise<void>) {
  try {
    await run()
  } catch (error) {
    toast(uiText(problem) + ' ' + errorWords(errorText(error)))
  }
}
/** Copies the open side chat, history and all, and opens the copy. */
export const forkClawChat = ({ profile, sid, title }: Pick<Thread, 'profile' | 'sid' | 'title'>) =>
  attempt('Couldn’t fork the chat.', async () => {
    if (!sid) return
    const made = await changeClawSession(profile, { id: sid, session_id: sid, title } as SessionRow, { action: 'fork' })
    if (made?.sid) await selectBot(profile, made.sid)
  })
async function sideChat({ bot, row, main }: ClawTarget) {
  await selectBot(bot.id, main ? undefined : storedId(row), false, row)
  const { key, threads } = get()
  if (threads[key]?.profile === bot.id && threads[key]?.sid) openSide(key)
}

export function useClawSessionMenu() {
  const claw = useHQ((s) => s.host?.engine === 'openclaw')
  const host = useHQ((s) => s.host)
  const online = useHQ((s) => s.status === 'online')
  const info = useClawSessionInfo(undefined, claw)
  const [asked, ask] = useState<Asked>()
  const name = ({ bot, row, main }: ClawTarget) => (main ? bot.name : row.title || uiText('Untitled chat'))

  function items(target: ClawTarget, disabled: boolean): Action[] {
    if (!claw) return []
    const { bot, row, main } = target
    const { can: allowed, groups } = info ?? nothing
    // HQ's own Bots have projects in place of groups, and a branch in place of a fork.
    const hq = isHQ(host)
    const can = hq ? { ...allowed, fork: false, move: false } : allowed
    const asleep = snoozedUntil(row)
    const current = clawFacts(row)?.group
    const change =
      (problem: string, request: Parameters<typeof changeClawSession>[2], done?: string | false) => () =>
        void attempt(problem, async () => {
          const result = await changeClawSession(bot.id, row, request, main)
          if (result && done !== false && (done || result.notice)) toast(done || result.notice)
        })
    const manage: Action[] = canOpenAgent(host, 'system', 'sessionWorkspace')
      ? [
          {
            label: uiText('Manage groups…'),
            divider: !current && groups.length > 0,
            action: () => openAgent('system', 'sessionWorkspace', bot.id),
          },
        ]
      : []
    const unread = !!row.unread || hasUnread(bot, get().prefs)
    const organize: Action[] = main
      ? [
          {
            // The main chat's unread mark is the Bot's own.
            label: unread ? uiText('Mark as read') : uiText('Mark as unread'),
            icon: unread ? MailOpen : Mail,
            action: () => (unread ? markSeen(bot.id, Date.now(), true) : markUnread(bot.id)),
          },
        ]
      : [
          ...(can.fork
            ? [
                {
                  label: uiText('Fork chat'),
                  icon: GitFork,
                  disabled,
                  action: () =>
                    void attempt('Couldn’t fork the chat.', async () => {
                      const made = await changeClawSession(bot.id, row, { action: 'fork' })
                      if (made?.sid) await selectBot(bot.id, made.sid)
                    }),
                },
              ]
            : []),
          ...(can.snooze
            ? [
                asleep
                  ? {
                      label: uiText('Unsnooze'),
                      icon: AlarmClock,
                      disabled,
                      action: change(
                        'Couldn’t unsnooze the chat.',
                        { action: 'snooze', until: null },
                        uiText('Unsnoozed'),
                      ),
                    }
                  : {
                      label: uiText('Snooze'),
                      icon: AlarmClock,
                      disabled,
                      sub: snoozeTimes().map(({ label, until }) => ({
                        label: uiText(label),
                        // The confirmation carries Undo. See SessionUndo.
                        action: change('Couldn’t snooze the chat.', { action: 'snooze', until }, false),
                      })),
                    },
              ]
            : []),
          ...(can.move && (groups.length || current || manage.length)
            ? [
                {
                  label: uiText('Move to group'),
                  icon: FolderInput,
                  disabled,
                  sub: [
                    ...groups.map((group) => {
                      const checked = current === group.id || current === group.name
                      return {
                        label: group.name,
                        choice: 'radio' as const,
                        checked,
                        action: checked
                          ? () => {}
                          : change(
                              'Couldn’t move the chat.',
                              { action: 'group', group: group.id },
                              spot('Moved to %@', group.name),
                            ),
                      }
                    }),
                    ...(current
                      ? [
                          {
                            label: uiText('Remove from group'),
                            divider: groups.length > 0,
                            action: change(
                              'Couldn’t move the chat.',
                              { action: 'group', group: null },
                              uiText('Removed from group'),
                            ),
                          },
                        ]
                      : []),
                    ...manage,
                  ],
                },
              ]
            : []),
        ]
    const history: Action[] = [
      ...(hq
        ? []
        : [
            {
              label: uiText('Side Chat'),
              icon: MessageSquareText,
              hint: '/btw',
              disabled: !online || protectedChat(row),
              action: () => void sideChat(target).catch(toast),
            },
          ]),
      ...(can.compact
        ? [
            {
              label: uiText('Compact session'),
              icon: Minimize2,
              disabled,
              action: change('Couldn’t compact the session.', { action: 'compact' }),
            },
          ]
        : []),
      ...(can.reset
        ? [
            {
              label: uiText('Reset session…'),
              icon: RotateCcw,
              disabled,
              action: () => ask({ ...target, action: 'reset' }),
            },
          ]
        : []),
    ]
    return [
      ...organize.map((item, i) => (i ? item : { ...item, divider: true })),
      ...history.map((item, i) => (i ? item : { ...item, divider: true })),
    ]
  }
  const remove = (target: ClawTarget, disabled: boolean): Action[] =>
    claw && info?.can.delete && !target.main
      ? [
          {
            label: uiText('Delete chat…'),
            icon: Trash2,
            danger: true,
            divider: true,
            disabled,
            action: () => ask({ ...target, action: 'delete' }),
          },
        ]
      : []
  return {
    items,
    remove,
    clear: () => ask(undefined),
    view: asked && online && !host?.readOnly && (
      <ConfirmSession target={asked} name={name(asked)} close={() => ask(undefined)} />
    ),
  }
}

function ConfirmSession({ target, name, close }: { target: Asked; name: string; close: () => void }) {
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const reset = target.action === 'reset'
  const run = async () => {
    wait(true)
    fail('')
    try {
      const result = await changeClawSession(
        target.bot.id,
        target.row,
        { action: target.action },
        target.main,
      )
      if (result) toast(uiText(reset ? 'Session reset' : 'Chat deleted'))
      close()
    } catch (problem) {
      fail(
        uiText(reset ? 'Couldn’t reset the session.' : 'Couldn’t delete the chat.') +
          ' ' +
          errorText(problem),
      )
      wait(false)
    }
  }
  const cancel = () => {
    if (!busy) close()
  }
  return (
    <Dialog
      header
      label={spot(reset ? 'Reset “%@”?' : 'Delete “%@”?', name)}
      onClose={cancel}
      footer={
        <>
          <button className="secondary" disabled={busy} onClick={cancel}>
            {uiText('Cancel')}
          </button>
          <button className="primary" data-focus disabled={busy} onClick={() => void run()}>
            {busy ? <Spinner /> : uiText(reset ? 'Reset' : 'Delete')}
          </button>
        </>
      }
    >
      <div className="dialog-body">
        <p>
          {uiText(
            reset
              ? isHQ(get().host)
                ? 'This clears the conversation so you can start fresh. The Bot’s notes and files stay.'
                : 'This clears the session’s conversation context on your OpenClaw gateway so you can start fresh.'
              : isHQ(get().host)
                ? 'This removes the chat and its history from this Mac. You can’t undo this.'
                : 'This removes the chat and its history from your OpenClaw gateway. You can’t undo this.',
          )}
        </p>
        {error && (
          <p role="alert" className="error">
            {errorWords(error)}
          </p>
        )}
      </div>
    </Dialog>
  )
}
