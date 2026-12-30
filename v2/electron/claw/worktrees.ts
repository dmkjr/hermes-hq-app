import { record } from '../../src/shared/identity'
import { date, label, parts, pick, rows, text, textField, type Data } from './fields'
import { body, row, screen, type Page } from './page'
import { projectList, projectRoot, projects } from './projects'
import { isConversation, openChat } from './sessions'

const title = (item: Data) => label(item, 'name', 'branch', 'id')
export function validWorktreeRef(value: string, field: string) {
  if (
    value.startsWith('-') ||
    value.includes('..') ||
    /[\s\\\x00-\x1f\x7f]/.test(value) ||
    value.startsWith('/') ||
    value.endsWith('/') ||
    value.includes('//')
  )
    throw Error('Enter a valid ' + field + '.')
  return value
}
const stamp = (d: Data) =>
  JSON.stringify([
    d.id,
    d.name,
    d.path,
    d.branch,
    d.repoFingerprint,
    d.repoRoot,
    d.ownerKind,
    d.ownerId,
    d.removedAt,
    d.snapshotRef,
    d.snapshotOid,
    d.gcProtection,
    d.lastActiveAt,
  ])
async function list(p: Page) {
  return rows((await p.call('worktrees.list')).worktrees).filter((d) => !!text(d.id))
}
async function validate(p: Page, d: Data) {
  const fresh = (await list(p)).filter((item) => item.id === d.id)
  if (fresh.length !== 1 || stamp(fresh[0]) !== stamp(d))
    throw Error('This worktree changed. Review the latest details before continuing.')
}
function remove(p: Page, d: Data, problem = '') {
  const caption = parts(title(d), d.path)
  const forced = !!problem
  return p.edit(
    forced ? 'Delete without snapshot' : 'Delete worktree',
    'worktrees.remove',
    [],
    forced
      ? 'Snapshot failed for ' +
          caption +
          '. ' +
          problem +
          ' Deleting without a snapshot permanently discards changes.'
      : 'Ask the gateway to snapshot and remove ' +
          caption +
          '. If the snapshot fails, you can decide whether to continue.',
    async () => {
      await validate(p, d)
      const result = await p.call(
        'worktrees.remove',
        { id: d.id, ...(forced ? { force: true } : {}) },
        'admin',
        45000,
      )
      if (result.removed === true)
        return {
          notice: parts('Worktree removed.', result.snapshotRef),
          next: forced ? ('back' as const) : undefined,
        }
      const error = text(result.snapshotError)
      if (!error || forced)
        throw Error('The gateway did not remove this worktree. Refresh to check its status.')
      return {
        notice: 'Worktree kept. The gateway could not save a snapshot.',
        next: screen('Snapshot failed', async (next) => {
          await validate(next, d)
          next.group(caption, [body('Changes could be lost', error, remove(next, d, error))])
        }),
      }
    },
    { danger: true },
  )
}
function addTree(root: string) {
  return screen('New worktree', async (p) => {
    let branches: string[] = []
    await p.part('Branches', async () => {
      const result = await p.optional('worktrees.branches', { repoRoot: root })
      branches = rows(result?.branches)
        .map((d) => text(d.name))
        .filter(Boolean)
    })
    p.group('Repository', [
      row(
        root,
        'Choose a branch or enter a custom base reference.',
        p.operation(
          'Create worktree',
          'worktrees.create',
          [
            textField('name', 'Name', undefined, true),
            ...(branches.length
              ? [
                  {
                    ...pick('branch', 'Base branch', [['', 'Repository default'], ...branches]),
                    optional: true,
                  },
                ]
              : []),
            textField('baseRef', 'Custom base reference', undefined, true, 'Overrides the selected branch.'),
          ],
          'Create a separate checkout in ' + root + '.',
          (v) => {
            const name = v.name ? validWorktreeRef(v.name, 'worktree name') : ''
            const rawRef = v.baseRef || v.branch
            const ref = rawRef ? validWorktreeRef(rawRef, 'base reference') : ''
            return { repoRoot: root, ...(name ? { name } : {}), ...(ref ? { baseRef: ref } : {}) }
          },
          { sensitive: true, timeout: 45000, done: () => ({ notice: 'Worktree created.', next: 'back' }) },
        ),
      ),
    ])
  })
}
function summary(result: Data) {
  const issues = Array.isArray(result.issues)
    ? result.issues.map((i) => text(i) || label(record(i), 'message', 'error')).filter(Boolean)
    : []
  const removed = Array.isArray(result.removed) ? result.removed.length : result.removed || 0
  return parts(
    result.outcome || 'Cleanup finished',
    removed + ' removed',
    (result.orphansDeleted ?? 0) + ' orphans deleted',
    (result.orphansRetired ?? 0) + ' retired',
    (result.snapshotsPruned ?? 0) + ' snapshots pruned',
    (result.protectedCount ?? 0) + ' protected',
    result.limitsSatisfied === false ? 'Limits not satisfied' : '',
    issues.join('\n'),
  )
}
const settle = <T,>(fn: () => Promise<T>) =>
  fn().then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
export async function worktrees(p: Page) {
  const roots = new Set<string>()
  let items: Data[] = []
  const canList = p.can('worktrees.list')
  const [worktreesRes, projectsRes] = await Promise.all([
    canList ? settle(() => list(p)) : Promise.resolve({ ok: true as const, value: [] as Data[] }),
    settle(() => projectList(p)),
  ])
  await p.part('Worktrees', async () => {
    if (!canList) return
    if (!worktreesRes.ok) throw worktreesRes.error
    items = worktreesRes.value.sort((a, b) => Number(b.lastActiveAt || 0) - Number(a.lastActiveAt || 0))
    items.forEach((d) => {
      if (text(d.repoRoot)) roots.add(text(d.repoRoot))
    })
  })
  await p.part('Projects', async () => {
    if (!projectsRes.ok) throw projectsRes.error
    const { registered, observed } = projectsRes.value
    for (const d of [...registered, ...observed]) if (projectRoot(d)) roots.add(projectRoot(d))
  })
  p.group('Manage worktrees', [
    p.can('projects.list') &&
      row('Projects', 'Register a repository or folder', p.link('Projects', screen('Projects', projects))),
    p.can('worktrees.create', 'admin') &&
      row(
        'New worktree',
        'Choose the repository on the gateway.',
        p.link(
          'Choose repository',
          (v) => {
            const root = v.path || v.repo
            if (!root) throw Error('Enter a repository path.')
            return addTree(root)
          },
          [
            ...(roots.size ? [pick('repo', 'Repository', [...roots])] : []),
            textField('path', 'Other repository path', undefined, !!roots.size),
          ],
        ),
      ),
    !!p.can('worktrees.gc', 'admin') &&
      row(
        'Cleanup',
        'Applies the gateway’s retention settings.',
        p.operation(
          'Clean up now',
          'worktrees.gc',
          [],
          'Remove stale checkouts and prune eligible snapshots across the gateway. Protected worktrees are retained.',
          {},
          { danger: true, timeout: 90000, done: summary },
        ),
      ),
  ])
  for (const removed of [false, true]) {
    p.group(
      removed ? 'Restorable worktrees' : 'Active worktrees',
      items
        .filter((d) => Number(d.removedAt) > 0 === removed)
        .map((d) => {
          const owner = { key: d.ownerId }
          return row(
            title(d),
            parts(
              d.branch,
              d.baseRef,
              d.path,
              d.ownerKind,
              d.ownerId,
              d.gcProtection,
              d.snapshotRef,
              date(removed ? d.removedAt : d.lastActiveAt),
            ),
            d.ownerKind === 'session' && isConversation(owner) && openChat(p, owner, 'worktrees.list'),
            removed
              ? p.edit(
                  'Restore worktree',
                  'worktrees.restore',
                  [],
                  'Recreate ' + title(d) + ' from ' + (text(d.snapshotRef) || 'the retained snapshot') + '.',
                  async () => {
                    await validate(p, d)
                    await p.call('worktrees.restore', { id: d.id }, 'admin', 45000)
                    return 'Worktree restore requested.'
                  },
                  { sensitive: true },
                )
              : remove(p, d),
          )
        }),
    )
  }
  if (!items.length) p.group('Worktrees', [row('No worktrees found')])
}
