import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import type WS from 'ws'
import { BoardEvents } from '../electron/boardEvents'
import {
  cardLine, cardsFor, cardSummary, chatWorking, indexCards, type ChatCard,
} from '../src/shared/kanbanCards'
import { allowsRead } from '../src/shared/readOnly'

const row: ChatCard = {
  id: 'proof', board: 'print', sessionId: 'studio', title: 'Review proof', status: 'running',
}

test('Cards follow stored chat ids across boards, with only active workers counting as working', () => {
  const index = indexCards([
    { ...row, sessionId: '' }, { ...row, sessionId: 'elsewhere' },
    { ...row, status: 'scheduled' }, { ...row, status: 'todo' },
    { ...row, status: 'ready', id: 'queue' },
    { ...row, status: 'scheduled', id: 'send', assignee: 'ivy' },
    { ...row, status: 'review', id: 'check', sessionId: 'original' },
    { ...row, startedAt: 60 }, { ...row, board: 'paper', startedAt: 10 },
  ])
  const chat = { sid: 'live', storedId: 'studio', requested: 'original' }
  const cards = cardsFor(index, chat)
  assert.deepEqual(cards.map((c) => c.board + '/' + c.id),
    ['paper/proof', 'print/proof', 'print/check', 'print/queue', 'print/send'])
  assert.equal(cardSummary(cards), '3 running · 2 waiting')
  assert.ok(chatWorking(index, chat))
  assert.ok(chatWorking(index, undefined, 'original'))
  assert.ok(!chatWorking(index, { sid: 'other' }))
  const waiting = indexCards(cards.slice(3))
  assert.equal(cardSummary(waiting.cards), '2 waiting')
  assert.ok(!chatWorking(waiting, chat))
  assert.equal(cardSummary([]), '')
  assert.ok(allowsRead('agentChatCards', { profile: 'ivy' }))
})

test('Card lines distinguish elapsed runs, assigned work and parent waits', () => {
  assert.equal(cardLine(row, '', 0), 'Running')
  for (const [age, expected] of [[-5, '0s'], [59, '59s'], [244, '4m'], [3600, '1h'], [3901, '1h 5m']] as const) {
    assert.equal(cardLine({ ...row, startedAt: 100 }, 'Otto', (100 + age) * 1000), 'Otto · Running ' + expected)
  }
  const child = { ...row, status: 'todo', waitingOn: 'Choose   the\ncover' } as const
  assert.equal(cardLine(child, 'Ivy', 0), 'Waiting on Choose the cover')
  assert.equal(cardLine({ ...child, status: 'ready' }, 'Ivy', 0), 'Waiting to start')
})

test('The read-only Kanban query uses current runs and unfinished parents, skipping legacy and idle tasks', () => {
  const output = execFileSync('python3', ['-c', `
import sqlite3, sys, types, tempfile, json, runpy
from pathlib import Path
from types import SimpleNamespace
read = runpy.run_path('electron/agent.py')['chat_cards']
read.__globals__['safe_text'] = lambda value: value or ''
with tempfile.TemporaryDirectory(**({'ignore_cleanup_errors': True} if sys.platform == 'win32' else {})) as directory:
    path = lambda board: Path(directory) / board
    db = SimpleNamespace(kanban_db_path=path, list_boards=lambda **kw: [{'slug':s} for s in ['legacy','print','missing']])
    sys.modules['hermes_cli'] = SimpleNamespace(kanban_db=db)
    sqlite3.connect(path('legacy')).execute('create table tasks(id)')
    conn = sqlite3.connect(path('print'))
    conn.executescript("""
      CREATE TABLE tasks(id,session_id,title,status,assignee,started_at,created_at,current_run_id);
      CREATE TABLE task_links(child_id,parent_id);
      CREATE TABLE task_runs(task_id,id,started_at);
      INSERT INTO tasks VALUES
        ('a','studio','Front','done','otto',1,1,NULL),
        ('b','studio','Back','running','otto',1,1,3),
        ('c','studio','Fold','todo','ivy',NULL,1,NULL),
        ('d','studio','Ship','blocked','ivy',NULL,1,NULL),
        ('e',NULL,'Ink','ready',NULL,NULL,1,NULL),
        ('f','studio','Park','scheduled',NULL,NULL,1,NULL);
      INSERT INTO task_links VALUES ('c','a'),('c','b');
      INSERT INTO task_runs VALUES ('b',3,99);
    """)
    first = read()
    conn.execute("UPDATE tasks SET status='done' WHERE id='b'")
    conn.commit()
    print(json.dumps([first,read()]))
    assert not path('missing').exists()
`], { encoding: 'utf8' })
  const [first, next]: ChatCard[][] = JSON.parse(output)
  assert.deepEqual(first.map((c) => c.id), ['b', 'c'])
  assert.equal(first[0].startedAt, 99)
  assert.equal(first[1].waitingOn, 'Back')
  assert.deepEqual(next.map((c) => c.id), ['c'])
  assert.equal(next[0].waitingOn, '')
})

test('Chat subscriptions follow active boards without taking over the open task', async () => {
  const live = new Set<string>()
  const stream = new BoardEvents(async (_, __, params) => {
    const board = params!.board
    live.add(board)
    return Object.assign(new EventEmitter(), { terminate: () => live.delete(board) }) as unknown as WS
  }, () => {})
  await stream.watch('paper')
  await stream.watchCards(['print', 'fold'])
  await stream.watchCards(['fold'])
  assert.deepEqual([...live], ['paper', 'fold'])
  await stream.watch()
  assert.deepEqual([...live], ['fold'])
  stream.close()
  assert.equal(live.size, 0)
})
