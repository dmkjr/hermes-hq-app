import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { agentOperations } from '../electron/agent'
import { localSource } from '../electron/connection'
import { Profiles } from '../electron/profiles'
import { buildProblem, reviewTitle } from '../src/shared/buildCard'

const card = { title: 'Fold guide', body: '', id: 'sample' }

test('Build choices are checked before Hermes sees them', () => {
  for (const fine of [{}, { hours: 1 }, { hours: 72 }, { repository: 'sample/print' }, { repository: 'sample/print.kit_2' }])
    assert.equal(buildProblem({ ...card, ...fine }), undefined)
  for (const hours of [0, -1, 1.5, 73, NaN]) assert.match(buildProblem({ ...card, hours })!, /time limit/)
  for (const repository of ['print', 'sample/', 'sample/..', 'a/b/c', 'https://github.com/sample/print', '-a/b', 'sample/pri nt'])
    assert.match(buildProblem({ ...card, repository })!, /owner\/name/)
  assert.equal(reviewTitle('x'.repeat(240)).length, 240)
})

test('A build card keeps its project, time limit and pull request, and its review waits for it', { skip: !localSource() }, async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'hq-build-')))
  const keys = ['HERMES_HOME', 'HERMES_KANBAN_HOME', 'HERMES_KANBAN_DB', 'HERMES_KANBAN_ATTACHMENTS_ROOT', 'HERMES_KANBAN_BOARD']
  const originals = keys.map((k) => process.env[k])
  try {
    for (const k of keys) delete process.env[k]
    process.env.HERMES_HOME = process.env.HERMES_KANBAN_HOME = home
    await writeFile(join(home, 'config.yaml'), 'agent:\n  max_turns: 1\n')
    const repo = join(home, 'print')
    await mkdir(repo)
    execFileSync('git', ['init', '-q', repo])
    const profiles = new Profiles(() => { throw Error('No live sessions in Kanban tests') })
    const profile = 'default'
    profiles.rows.set(profile, { name: profile, path: home })
    const ops = agentOperations(profiles)
    const source = localSource()!
    const project = execFileSync(source.python, ['-c',
      'import sys; from hermes_cli import projects_db as p\nwith p.connect_closing() as c: print(p.create_project(c, name="Print shop", folders=[sys.argv[1]], primary_path=sys.argv[1]))', repo],
      { cwd: source.root, env: { ...process.env, PYTHONPATH: source.root }, encoding: 'utf8' }).trim().split('\n').at(-1)!
    const plain = await ops.agentBoard({ profile, board: 'default' })
    assert.equal(plain.projects, undefined)
    const info = await ops.agentBoard({ profile, board: 'default', choices: true })
    assert.deepEqual(info.projects, [{ id: project, name: 'Print shop' }])
    assert.equal(info.contracts, true)

    const request = { profile, board: 'default' }
    const create = { instance: info.instance, id: randomUUID(), title: 'Fold guide', body: '', lane: 'blocked' as const,
      assignee: profile, reviewer: profile, project, hours: 2, repository: 'sample/print' }
    const made = await ops.agentBoard({ ...request, create })
    assert.equal(made.saved?.status, 'blocked')
    const again = await ops.agentBoard({ ...request, create })
    assert.equal(again.saved?.replayed, true)
    assert.equal(again.tasks.length, 2)
    await assert.rejects(ops.agentBoard({ ...request, create: { ...create, hours: 3 } }), /different card/)

    const db = new DatabaseSync(join(home, 'kanban.db'), { readOnly: true })
    const rows = db.prepare('select id,title,status,project_id,max_runtime_seconds,completion_contract,workspace_kind from tasks').all()
    const link = db.prepare('select parent_id,child_id from task_links').all()
    db.close()
    const build = rows.find((r) => r.title === 'Fold guide')!, review = rows.find((r) => r.title === 'Review: Fold guide')!
    assert.deepEqual([build.project_id, build.max_runtime_seconds, build.completion_contract, build.workspace_kind],
      [project, 7200, 'sample/print', 'worktree'])
    assert.deepEqual([review.status, review.project_id, review.max_runtime_seconds, review.completion_contract],
      ['todo', project, 7200, 'local-only'])
    assert.deepEqual(link.map((l) => [l.parent_id, l.child_id]), [[build.id, review.id]])

    for (const [change, problem] of [[{ hours: 0.5 }, /time limit/], [{ project: 'gone' }, /project/],
      [{ repository: '../x' }, /owner\/name/], [{ reviewer: 'a b' }, /existing Bot/]] as const)
      await assert.rejects(ops.agentBoard({ ...request, create: { ...create, id: randomUUID(), ...change } }), problem)
    assert.equal((await ops.agentBoard(request)).tasks.length, 2)
  } finally {
    keys.forEach((k, i) => originals[i] === undefined ? delete process.env[k] : (process.env[k] = originals[i]))
    await rm(home, { recursive: true, force: true })
  }
})
