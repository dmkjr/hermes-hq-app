import type { ElectronApplication, Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { HQTask, TaskFields } from '../../src/shared/tasks'
import { localSource } from '../../electron/connection'

const local = localSource()
const plugin = 'hermes-hq-push'
const source = join(local?.base ?? '', 'plugins', plugin)
export const hasTasks = Boolean(local && existsSync(join(source, 'tasks.py')))
// From 0.9.115 a monthly task due on the 31st goes back to the 31st after February. Older add-ons leave it on the 28th.
export const keepsRepeatDay = hasTasks && readFileSync(join(source, 'tasks.py'), 'utf8').includes('repeat_day')

// Run the real add-on against a disposable store. No configuration, database,
// messaging hooks or model calls from the development machine participate.
export async function prepareTasks(home: string, proposals: boolean | 'cards' | 'documents' = false) {
  if (!local || !hasTasks) throw new Error('Install the HQ Tasks add-on to run this check.')
  const target = join(home, 'plugins', plugin)
  const data = join(home, 'plugin-data', plugin)
  await mkdir(target, { recursive: true })
  await mkdir(data, { recursive: true })
  for (const file of ['tasks.py', 'task_titles.py', 'ideas.py', 'goals.py', 'task_page.py', 'config_yaml.py']) {
    if (existsSync(join(source, file))) await copyFile(join(source, file), join(target, file))
  }
  execFileSync(
    local.python,
    [
      '-I',
      '-c',
      `
import sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
import tasks
class FixtureStore(tasks.Store):
    def _schedule_title_work(self):
        pass
store = FixtureStore(Path(sys.argv[2]) / 'tasks.db')
store.put_sections([{'name':'Design','id':'design'}])
def create(title, **fields):
    return store.create(dict(title=title,**fields), created_by='you',source={'kind':'app'})
def assign(title, who, bot, status, note):
    task=create(title, who=who, bot=bot)
    store.update_route(task['id'], task['rev'], {'status':status,'status_note':note}, by='you')
create('Print the review drawings',section='design',priority=2,tags=['studio'])
assign('Choose the finish for the prototype','together','jasper','needs_you','Brushed or satin brass?')
assign('Confirm the delivery date','bot','atlas','working','Waiting for the supplier.')
create('Pick up the samples',section='design',notes='Two sizes of each finish.')
if sys.argv[3]=='documents':
    store.put_sections(store.get_sections()+[{'name':'Studio','id':'studio','bot':'atlas'}])
    create('Review the studio proof',who='me',section='studio',_section_by_id=True)
    row=create('Review the studio notes',who='together',bot='jasper')
    store.update_route(row['id'],row['rev'],{'status':'needs_you','status_note':'How many samples?',
      'chat':{'profile':'jasper','session_id':'jasper-main'}, 'choices':['Two samples','Five samples'],
      'made':[{'title':'Studio brief','kind':'note','by':'jasper','ref':'Fictional launch notes.'}]},by='jasper')
if sys.argv[3]=='cards':
    for title in ['Keep these sketches','Complete this model','Review changed rendering']:
        row=create(title)
        store.update_bot(row['id'],'jasper',offer_done='All files arrived')
    row=create('Recurring paper check',repeat='daily',due='2026-03-07T09:15:00-06:00')
    store.update_bot(row['id'],'jasper',offer_done='Today’s samples arrived')
    store.offer('jasper','jasper-main','Archives',[{'title':'Review prototype notes'}],[])
    store.offer('jasper','jasper-other','Other chat',[{'title':'Return the binder'}],[])
if sys.argv[3]=='proposals':
    import ideas
    store.put_settings({'ideas':True})
    ideas.suggest(store,[{'title':'Obtain inventory records'},{'title':'Sort sample labels'}],'jasper',bots=['jasper'])
    store.offer('jasper','fictional-session','Archives',[{'title':'Review prototype notes'}],[])
`,
      target,
      data,
      typeof proposals === 'string' ? proposals : proposals ? 'proposals' : 'manual',
    ],
    { timeout: 10000 },
  )
}

// A different process opens the same disposable file using the unmodified
// add-on. It never imports the desktop Store or receives the calendar zone.
export function addonTask(
  home: string,
  id: string,
  fields?: TaskFields | { note: string; status?: 'done' },
  count = 1,
): { task: HQTask; listRev: number } {
  if (!local || !hasTasks) throw new Error('Install the HQ Tasks add-on to run this check.')
  const output = execFileSync(
    local.python,
    [
      '-I',
      '-c',
      `
import json, sys
from pathlib import Path
home = Path(sys.argv[1])
sys.path.insert(0, str(home / "plugins/hermes-hq-push"))
import tasks
store = tasks.Store(home / "plugin-data/hermes-hq-push/tasks.db")
request = json.load(sys.stdin)
row = store.get(request["id"])
if "note" in request.get("fields", {}):
    change = request["fields"]
    row = store.update_bot(row["id"], "jasper", note=change["note"], status=change.get("status"),
                           owner_asked=change.get("status") == "done")
elif "fields" in request:
    for _ in range(request["count"]):
        row = store.update_route(row["id"], row["rev"], request["fields"], by="you")
print(json.dumps({"task": row, "listRev": store.rev()}))
`,
      home,
    ],
    {
      input: JSON.stringify({ id, fields, count }),
      env: { HOME: home, HERMES_HOME: home, TZ: 'Asia/Tokyo' },
      encoding: 'utf8',
      timeout: 10000,
    },
  )
  return JSON.parse(output)
}

// The fixture gateway answers only its socket. These are the add-on's HTTP routes that Tasks uses on this Mac,
// answered by the real store in the disposable home.
export async function answerTasks(app: ElectronApplication, dir: string) {
  if (!local || !hasTasks) throw new Error('Install the HQ Tasks add-on to run this check.')
  const home = join(dir, '.hermes')
  await app.evaluate(
    (_, { python, home }) => {
      const { execFileSync } = process.getBuiltinModule('node:child_process')
      const root = '/api/plugins/hermes-hq-push'
      const previous = globalThis.fetch
      globalThis.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input)
        const path =
          url.hostname === '127.0.0.1' && url.pathname.startsWith(root) ? url.pathname.slice(root.length) : ''
        if (path === '/tasks/ideas' && (init?.method ?? 'GET') === 'GET')
          return Response.json({ on: true, at: '07:30', ran_at: '', looking: false })
        const goal = init?.method === 'PATCH' && /^\/goals\/([^/]+)$/.exec(path)
        if (!goal) return previous(input, init)
        const saved = execFileSync(
          python,
          [
            '-I',
            '-c',
            `
import json, sys
from pathlib import Path
home = Path(sys.argv[1])
sys.path.insert(0, str(home / "plugins/hermes-hq-push"))
import tasks
store = tasks.Store(home / "plugin-data/hermes-hq-push/tasks.db")
patch = json.load(sys.stdin)
print(json.dumps(store.update_goal(sys.argv[2], patch.pop("rev"), patch)))
`,
            home,
            decodeURIComponent(goal[1]),
          ],
          {
            input: String(init.body),
            env: { HOME: home, HERMES_HOME: home },
            encoding: 'utf8',
            timeout: 10_000,
          },
        )
        return Response.json(JSON.parse(saved))
      }
    },
    { python: local.python, home },
  )
}

export async function taskAction(page: Page, name: string) {
  await page.getByRole('button', { name: 'Task actions', exact: true }).press('Enter')
  await page.getByRole('menuitem', { name, exact: true }).click()
}
