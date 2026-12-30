import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { agentOperations } from '../electron/agent'
import { Profiles } from '../electron/profiles'
import { taskCalendar } from '../src/shared/taskSchedule'
import { addonTask, hasTasks, keepsRepeatDay, prepareTasks } from './support/tasks'

const profile = 'default'
const timezone = 'America/Chicago'

test('the named calendar sent with a task matches the editor’s clock', () => {
  const dates = taskCalendar('en-US', timezone)
  assert.equal(dates.timezone, timezone)
  assert.equal(dates.stamp('2027-03-13', '09:15'), '2027-03-13T09:15:00-06:00')
  assert.equal(dates.stamp('2027-03-14', '09:15'), '2027-03-14T09:15:00-05:00')
  assert.equal(taskCalendar('en-US', '').timezone, new Intl.DateTimeFormat().resolvedOptions().timeZone)
})

async function fixture(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'hq-recurrence-')))
  const data = join(home, 'plugin-data', 'hermes-hq-push')
  const env = { HERMES_HOME: home, HERMES_HQ_PUSH_DATA_DIR: data, TZ: 'Pacific/Honolulu' }
  const before = Object.keys(env).map((key) => [key, process.env[key]] as const)
  t.after(async () => {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  })
  Object.assign(process.env, env)
  await prepareTasks(home)
  // Exercise both versions against the same throwaway database, even on a
  // developer Mac which has already upgraded. Never patch the installed copy.
  const cwd = join(home, 'plugins')
  const path = join(cwd, 'hermes-hq-push/tasks.py')
  const patch = resolve('native/hermes-hq-recurrence.patch')
  const useUpdatedGateway = async (updated: boolean) => {
    const applied = (await readFile(path, 'utf8')).includes('def _calendar_roll(')
    if (applied === updated) return
    execFileSync('git', ['apply', ...(!updated ? ['--reverse'] : []), patch], {
      cwd,
      env: { PATH: process.env.PATH, HOME: home },
    })
    await rm(join(cwd, 'hermes-hq-push/__pycache__'), { recursive: true, force: true })
  }
  await useUpdatedGateway(false)
  const profiles = new Profiles(() => {
    throw Error('No network in the task calendar fixture')
  })
  profiles.rows.set(profile, { name: profile, path: home })
  const ops = agentOperations(profiles)

  const other = addonTask.bind(null, home)
  const create = (due: string, repeat = 'daily', zone = timezone) =>
    ops.taskCreate({ profile, timezone: zone, fields: { title: 'Review paper', due, repeat, alert: 15 } })
  const read = async (id: string) => (await ops.tasks({ profile })).tasks.find((task) => task.id === id)!
  return { ops, other, create, read, useUpdatedGateway }
}

test(
  'the gateway returns and stores the local clock immediately for old app and Bot completion requests',
  {
    skip: !keepsRepeatDay && 'The recurrence patch applies to HQ push 0.9.115 and later.',
  },
  async (t) => {
    const { ops, create, other, read, useUpdatedGateway } = await fixture(t)
    const earlier = await create('2027-03-13T09:15:00-06:00')
    assert.equal(other(earlier.id, { status: 'done' }, 2).task.due, '2027-03-15T09:15:00-06:00')
    await useUpdatedGateway(true)
    assert.equal(other(earlier.id, { status: 'done' }).task.due, '2027-03-16T09:15:00-05:00')
    for (const [repeat, original, expected] of [
      ['daily', '2027-03-13T09:15:00-06:00', '2027-03-14T09:15:00-05:00'],
      ['weekdays', '2027-11-05T09:15:00-05:00', '2027-11-08T09:15:00-06:00'],
      ['weekly', '2027-03-07T09:15:00-06:00', '2027-03-14T09:15:00-05:00'],
      ['monthly', '2027-02-28T09:15:00-06:00', '2027-03-28T09:15:00-05:00'],
      ['monthly', '2027-10-31T09:15:00-05:00', '2027-11-30T09:15:00-06:00'],
      ['yearly', '2026-03-10T09:15:00-05:00', '2027-03-10T09:15:00-06:00'],
      ['daily', '2027-03-13', '2027-03-14'],
    ]) {
      for (const byBot of [true, false]) {
        const task = await create(original, repeat)
        const result = other(
          task.id,
          byBot ? { note: 'Review complete', status: 'done' } : { status: 'done' },
        )
        assert.equal(result.task.due, expected)
        assert.equal(result.task.log?.at(-1)?.text, 'repeats: due ' + expected)
        assert.equal(result.task.rev, task.rev + 1)
        assert.equal(other(task.id).task.due, expected)
        assert.equal((await read(task.id)).due, expected)
        await assert.rejects(
          ops.taskUpdate({ profile, id: task.id, rev: task.rev, fields: { status: 'done' } }),
          /changed in HQ/,
        )
      }
    }
    const lastDay = await create('2027-01-31T09:15:00-06:00', 'monthly')
    assert.equal(other(lastDay.id, { status: 'done' }).task.due, '2027-02-28T09:15:00-06:00')
    assert.equal(other(lastDay.id, { status: 'done' }).task.due, '2027-03-31T09:15:00-05:00')
    const gap = await create('2027-03-13T02:30:00-06:00')
    assert.equal(other(gap.id, { status: 'done' }, 2).task.due, '2027-03-15T02:30:00-05:00')
    const moved = await create('2027-03-13T09:15:00-06:00')
    other(moved.id, { due: '2027-03-20T09:15:00-06:00' })
    assert.equal(other(moved.id, { status: 'done' }).task.due, '2027-03-21T09:15:00-06:00')
    const island = await create('2027-04-03T09:15:00+11:00', 'daily', 'Australia/Lord_Howe')
    const completed = await ops.taskUpdate({
      profile,
      id: island.id,
      timezone: 'Asia/Tokyo',
      rev: island.rev,
      fields: { status: 'done' },
    })
    assert.equal(completed.due, '2027-04-04T09:15:00+10:30')
    assert.equal(other(island.id).task.due, completed.due)
  },
)

test(
  'independent fixed-offset completions keep the scheduled clock in Tasks and private reminders',
  {
    skip: !hasTasks,
  },
  async (t) => {
    const { ops, other, create, read } = await fixture(t)
    const dates = taskCalendar('en-US', timezone)
    for (const [repeat, due, expected, count] of [
      ['daily', '2027-03-13T09:15:00-06:00', '2027-03-14T09:15:00-05:00', 1],
      ['weekdays', '2027-11-05T09:15:00-05:00', '2027-11-08T09:15:00-06:00', 1],
      ['daily', '2027-02-12T09:15:00-06:00', '2027-03-14T09:15:00-05:00', 30],
      ['weekly', '2027-03-07T09:15:00-06:00', '2027-03-14T09:15:00-05:00', 1],
      ['monthly', '2027-01-31T09:15:00-06:00', `2027-03-${keepsRepeatDay ? 31 : 28}T09:15:00-05:00`, 2],
      ['yearly', '2026-03-10T09:15:00-05:00', '2027-03-10T09:15:00-06:00', 1],
    ] as const) {
      const task = await create(due, repeat)
      const legacy = other(task.id, { status: 'done' }, count)
      assert.equal(legacy.task.due, expected.slice(0, -6) + due.slice(-6))
      const reminders = await ops.taskReminders({ profile, previews: false })
      assert.deepEqual(
        reminders.find((row) => row.id === task.id),
        { id: task.id, title: '', due: expected, alert: 15 },
      )
      const next = await read(task.id)
      assert.equal(next.due, expected)
      assert.equal(next.rev, legacy.task.rev)
      assert.equal(next.log?.at(-1)?.text, 'repeats: due ' + expected)
      assert.equal(dates.time(next.due), '09:15')
      assert.equal(dates.time(new Date(dates.reminder(next)).toISOString()), '09:00')
      assert.deepEqual(other(task.id), legacy, 'neither read may write back or advance a revision')
      if (count === 30) {
        other(task.id, { note: 'Here are the paper samples' })
        assert.equal((await read(task.id)).due, expected)
      }
    }
  },
)

test(
  'the next Mac completion uses the original zone even after changing the display zone',
  {
    skip: !hasTasks,
  },
  async (t) => {
    const { ops, other, create, read } = await fixture(t)
    const first = await create('2027-03-13T23:45:00-06:00')
    // A note can look exactly like the generated line in the same update.
    const note = 'repeats: due 2027-03-14T23:45:00-06:00'
    const bot = other(first.id, { status: 'done', note })
    assert.equal(bot.task.due, '2027-03-14T23:45:00-06:00')
    const { task } = other(first.id, { note: 'Paper is ready' })
    const noted = await read(first.id)
    assert.equal(noted.due, '2027-03-14T23:45:00-05:00')
    assert.equal(noted.log?.at(-3)?.text, note)
    assert.equal(noted.log?.at(-2)?.text, 'repeats: due 2027-03-14T23:45:00-05:00')
    assert.equal(noted.log?.at(-1)?.text, 'Paper is ready')
    const changed = await ops.taskUpdate({
      profile,
      timezone: 'UTC',
      id: task.id,
      rev: task.rev,
      fields: { notes: 'Keep the note' },
    })
    assert.equal(changed.due, '2027-03-14T23:45:00-05:00')
    const next = await ops.taskUpdate({
      profile,
      timezone: 'UTC',
      id: task.id,
      rev: changed.rev,
      fields: { status: 'done' },
    })
    assert.equal(next.due, '2027-03-15T23:45:00-05:00')
    assert.equal(next.notes, 'Keep the note')
    assert.equal(other(task.id).task.due, next.due)

    const shared = await ops.taskCreate({
      profile,
      timezone,
      fields: {
        title: 'Choose a cover',
        who: 'together',
        bot: profile,
        due: '2027-11-05T09:15:00-05:00',
        repeat: 'weekdays',
        starts: '2027-11-03',
        alert: 45,
        steps: [{ id: 'a', title: 'Read', who: 'me', done: true }],
      },
    })
    const rolled = other(shared.id, { status: 'done' })
    const ref = { id: shared.id, rev: rolled.task.rev, fields: { status: 'done' as const } }
    const batch = (items: (typeof ref)[]) =>
      ops.taskChange({ profile, timezone: 'UTC', change: { kind: 'batch', items } })
    await assert.rejects(batch([ref, { ...ref, id: task.id, rev: first.rev }]), /changed in HQ/)
    assert.deepEqual(other(shared.id), rolled)
    const result = (await batch([ref])).tasks.find((t) => t.id === shared.id)!
    assert.equal(result.due, '2027-11-09T09:15:00-06:00')
    assert.equal(result.starts, '2027-11-07')
    assert.equal(result.alert, 45)
    assert.equal(result.status, 'open')
    assert.equal(result.steps?.[0].done, false)
    assert.equal(other(shared.id).task.due, result.due)
  },
)

test(
  'missing zones, foreign stamps and explicit edits never inherit the reader’s time zone',
  {
    skip: !hasTasks,
  },
  async (t) => {
    const { ops, other, create, read } = await fixture(t)
    const due = '2027-03-13T09:15:00-06:00'
    process.env.TZ = timezone // even a coincidentally matching host offset is not a supplied calendar
    await assert.rejects(create(due, 'daily', 'Invalid/Place'), /valid time zone/)
    const unzoned = await ops.taskCreate({
      profile,
      fields: { title: 'From another host', due, repeat: 'daily' },
    })
    for (const row of [
      unzoned,
      await create(due, 'daily', 'America/Mexico_City'),
      await create('2027-03-13T09:15:00+09:00'),
      await create('2027-03-13'),
    ]) {
      const legacy = other(row.id, { status: 'done' })
      assert.equal((await read(row.id)).due, legacy.task.due)
    }
    const row = await create(due)
    other(row.id, { status: 'done' })
    // Still the old clock and offset, but a new, explicitly chosen date.
    const edited = other(row.id, { due: '2027-03-21T09:15:00-06:00' })
    assert.equal((await read(row.id)).due, edited.task.due)
    const reminders = await ops.taskReminders({ profile, previews: true })
    assert.equal(reminders.find((r) => r.id === row.id)?.due, edited.task.due)
    assert.deepEqual(other(row.id), edited)
    // A later completion is based on the edit, not the original Chicago schedule.
    const moved = other(row.id, { status: 'done' })
    assert.equal((await read(row.id)).due, moved.task.due)
    // An edit can fall outside the add-on’s bounded activity window.
    const truncated = other(row.id, { status: 'done' }, 30)
    assert.equal((await read(row.id)).due, truncated.task.due)
    const rescheduled = await ops.taskChange({
      profile,
      timezone: 'Australia/Lord_Howe',
      change: {
        kind: 'batch',
        items: [{ id: row.id, rev: truncated.task.rev, fields: { due: '2027-04-03T09:15:00+11:00' } }],
      },
    })
    assert.equal(rescheduled.tasks.find((r) => r.id === row.id)?.due, '2027-04-03T09:15:00+11:00')
    other(row.id, { status: 'done' })
    assert.equal((await read(row.id)).due, '2027-04-04T09:15:00+10:30')
  },
)

test(
  'an ambiguous occurrence keeps its offset and a skipped hour does not move subsequent days',
  {
    skip: !hasTasks,
  },
  async (t) => {
    const { ops, other, create, read } = await fixture(t)
    const first = await create('2027-11-06T01:30:00-05:00')
    other(first.id, { status: 'done' })
    assert.equal((await read(first.id)).due, '2027-11-07T01:30:00-05:00')
    other(first.id, { due: '2027-11-07T01:30:00-06:00' })
    assert.equal((await read(first.id)).due, '2027-11-07T01:30:00-06:00')
    const gap = await create('2027-03-13T02:30:00-06:00')
    const skipped = await ops.taskUpdate({
      profile,
      timezone: 'UTC',
      id: gap.id,
      rev: gap.rev,
      fields: { status: 'done' },
    })
    assert.equal(taskCalendar('en-US', timezone).time(skipped.due), '03:30')
    other(gap.id, { status: 'done' })
    const normal = await read(gap.id)
    assert.equal(normal.due, '2027-03-15T02:30:00-05:00')
    const noRepeat = await ops.taskUpdate({
      profile,
      timezone,
      id: gap.id,
      rev: normal.rev,
      fields: { repeat: null },
    })
    assert.equal(noRepeat.due, normal.due)
    assert.equal(other(gap.id).task.due, normal.due)
  },
)

test('gateway calendar edits preserve provenance and verify the new revision, offset and rule', async () => {
  // Exercise the overlay helpers even on a Mac without a local Hermes installation.
  const patch = await readFile(resolve('native/hermes-hq-recurrence.patch'), 'utf8')
  const helpers = patch.slice(patch.indexOf('+def _edited_calendar'), patch.indexOf(' _FILLER ='))
    .split('\n').filter(line => line.startsWith('+')).map(line => line.slice(1)).join('\n')
  execFileSync('python3', ['-IB', '-c', `
from __future__ import annotations
from datetime import datetime, timedelta
from typing import Callable
import re
CUSTOM_REPEAT = re.compile(r"(every|after):([1-9][0-9]{0,2}):(day|week|month|year)s?")
REPEATS = {"daily"}
def roll_forward(due, repeat, now=None, day=None):
    return (datetime.fromisoformat(due) + timedelta(days=1)).isoformat()
${helpers}
task = dict(rev=3, who="me", due="2027-03-10T09:15:00-06:00", repeat="daily",
            source=dict(kind="chat", session_id="original", hq_recurrence={"rev": 3}))
for rule in ("daily", "after:1:days", "every:1:days"):
    due = "2027-03-13T09:15:00-06:00"
    anchor = dict(rev=4, zone="America/Chicago", due=due, repeat=rule)
    for offer in (anchor, None, dict(anchor, rev=3), dict(anchor, zone="Asia/Tokyo"), dict(anchor, repeat="wrong")):
        patch = dict(due=due, repeat=rule, source=dict(kind="app", hq_recurrence=offer))
        updated = {**task, **patch}
        _edited_calendar(task, updated, patch)
        assert updated["source"]["session_id"] == "original"
        if offer is not anchor:
            assert "hq_recurrence" not in updated["source"]
        else:
            assert updated["source"]["hq_recurrence"] == anchor
            updated["rev"] = 4
            assert _calendar_roll(updated, lambda: datetime.fromisoformat(due).timestamp()) == "2027-03-14T09:15:00-05:00"
            assert updated["source"]["hq_recurrence"]["rev"] == 5
assert task["source"]["hq_recurrence"] == {"rev": 3}
`])
})
