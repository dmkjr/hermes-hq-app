import test from 'node:test'
import assert from 'node:assert/strict'
import { emptyGuiSession, hasUnreadSideChat, ordinaryChat, runKind, sessionOrderKey } from '../src/shared/sessionVisibility'
import { allowsProjectAlert, owningFolder } from '../src/shared/projectChats'

test('scheduled lineage IDs and internal sources are hidden regardless of title or state', () => {
  for (const id of ['id', 'session_id', 'resolved_id'])
    assert.equal(runKind({ [id]: 'cron_nightly' }), 'scheduled')
  for (const source of ['Cron', 'tool', 'subagent', 'kanban', 'oneshot'])
    assert.equal(ordinaryChat({ source }), false)
  assert.equal(ordinaryChat({ id: 'human-cron_chat', source: 'gui' }), true)
  assert.notEqual(sessionOrderKey('one', 'chat'), sessionOrderKey('two', 'chat'))
})
test('project notification scope honors nested roots and keeps requests visible', () => {
  assert.equal(owningFolder('/demo/sub/docs', ['/demo', '/demo/sub']), '/demo/sub')
  assert.equal(owningFolder('/demonstration', ['/demo']), undefined)
  assert.equal(allowsProjectAlert('mute', 'replies'), false)
  assert.equal(allowsProjectAlert('needsMe', 'work'), false)
  assert.equal(allowsProjectAlert('needsMe', 'errors'), true)
  assert.equal(allowsProjectAlert('mute', 'questions'), true)
  assert.equal(allowsProjectAlert('mute', 'approvals'), true)
})

test('live continuations preserve scheduled provenance', async () => {
  const { mergeSession } = await import('../src/shared/sessionVisibility')
  const stored = { id: 'cron_run', source: 'gui' }
  const live = { id: 'continuation', source: 'gui' }
  assert.equal(runKind(mergeSession(stored, live)), 'scheduled')
  assert.equal(runKind(mergeSession({ id: 'job', source: 'tool' }, live)), 'background')
  assert.equal(runKind(live), undefined)
})
test('recent project preferences honor nested overrides without filtering unrelated paths', async () => {
  const { projectInRecent } = await import('../src/shared/projectChats')
  const keep = { '/Book': true, '/Book/Press': false }
  assert.equal(projectInRecent({ cwd: '/Book/Print' }, keep, true), false)
  assert.equal(projectInRecent({ cwd: '/Book/Press' }, keep, true), true)
  assert.equal(projectInRecent({ cwd: '/Bookstore' }, keep, true), true)
  assert.equal(projectInRecent({ workspace: '/Other' }, keep, false), false)
  assert.equal(projectInRecent({}, keep, false), true)
})

test('an internal first page does not hide human chats, looped cursors stop and explicit runs stay available', async () => {
  const { sessionPage } = await import('../src/sessionPage')
  const root = globalThis as unknown as { window?: unknown }
  const old = root.window
  const pages: string[] = []
  let loop = false
  root.window = {
    hq: {
      call: async (_method: string, q: { cursor?: string }) => {
        pages.push(q.cursor || 'first')
        return q.cursor
          ? { sessions: [{ id: 'normal' }], next_cursor: loop ? 'next' : null }
          : { sessions: [{ id: 'cron_nightly' }], next_cursor: 'next' }
      },
    },
  }
  try {
    const mixed = await sessionPage({ profile: 'jasper' })
    assert.deepEqual(mixed.sessions.map((r) => r.id), ['normal', 'cron_nightly'])
    assert.deepEqual(pages, ['first', 'next'])
    assert.equal((await sessionPage({ profile: 'jasper' }, true)).sessions[0].id, 'cron_nightly')
    loop = true
    await assert.rejects(sessionPage({ profile: 'jasper' }), /session list changed/)
  } finally {
    if (old === undefined) delete root.window
    else root.window = old
  }
})

test('project unread index keeps picker metadata and includes older chats once', async () => {
  const { addProjectUnreads } = await import('../src/sessionPage')
  const root = globalThis as unknown as { window?: unknown }
  const old = root.window
  const calls: string[] = []
  root.window = { hq: { call: async (_method: string, q: {scope: string; cursor?: string}) => {
    calls.push(q.scope + '/' + (q.cursor ?? 'first'))
    return { sessions: q.cursor ? [{id:'older'}, {id:'cron_nightly'}] : [{id:'proof', running:false}], next_cursor:'next' }
  } } }
  try {
    const rows = new Map<string, import('../src/sessionActions').SessionRow>()
    const proof = {id:'proof', session_id:'proof', title:'Proof', source:'gui', started_at:1,
      message_count:1, running:true, cwd:'/Studio'}
    rows.set(proof.id, proof)
    await addProjectUnreads('jasper', rows, new AbortController().signal)
    assert.deepEqual(calls, ['unread/first', 'unread/next'])
    assert.deepEqual([...rows.keys()], ['proof', 'older'])
    assert.deepEqual(rows.get('proof'), {...proof, unread:true})
    assert.equal(rows.get('older')?.unread, true)
  } finally {
    if (old === undefined) delete root.window
    else root.window = old
  }
})

test('project unread index bounds pagination to avoid scanning thousands of sessions', async () => {
  const { addProjectUnreads } = await import('../src/sessionPage')
  const root = globalThis as unknown as { window?: unknown }
  const old = root.window
  let page = 0
  root.window = { hq: { call: async () => ({ sessions: [], next_cursor: 'c' + (++page) }) } }
  try {
    const rows = new Map<string, import('../src/sessionActions').SessionRow>()
    await addProjectUnreads('jasper', rows, new AbortController().signal)
    assert.equal(page, 10)
  } finally {
    if (old === undefined) delete root.window
    else root.window = old
  }
})

test('project membership uses profile and project identity when the gateway omits paths',async()=>{
 const {projectAlertKey,projectInRecent,projectEmoji}=await import('../src/shared/projectChats')
 const prefs={projectRoots:{'id:bot/p':'/studio'},projectMembership:{'["bot","s"]':'id:bot/q'}}
 assert.equal(projectAlertKey({profile:'bot',projectId:'p'},prefs,{}),'/studio')
 assert.equal(projectAlertKey({profile:'bot',sid:'s'},prefs,{}),'id:bot/q')
 assert.equal(projectAlertKey({profile:'other',sid:'s'},prefs,{}),undefined)
 assert.equal(projectInRecent({}, {'id:bot/q':true},true,'id:bot/q'),false)
 assert.equal(projectInRecent({}, {},false,'/studio'),false)
 assert.equal(projectEmoji('🌱👩🏽‍💻','🌱'),'👩🏽‍💻')
 assert.equal(projectEmoji('🪴📚','📚'),'🪴')
 assert.equal(projectEmoji('  ','📚'),'')
})

import {sessionSource} from '../electron/claw/sessions'
test('OpenClaw keeps scheduled and internal session metadata through source and channel changes',()=>{
 const key='agent:maple:chat'
 for(const source of [' tool ','SubAgent','Oneshot',' CRON ','Kanban','scheduled','job']){
  assert.equal(ordinaryChat({source:sessionSource({source,kind:'direct',channel:'webchat'},key)}),false,source)
 }
 for(const sid of ['agent:maple:cron:press','agent:maple:SUBAGENT:worker','agent:maple:cron_daily']){
   assert.equal(ordinaryChat({source:sessionSource({source:'gui'},sid)}),false)
 }
 assert.equal(ordinaryChat({source:sessionSource({title:'Cron jobs planning',channel:'webchat'},key)}),true)
})

test('open runs keep their own unread state without creating a sidebar badge', () => {
  const side = { sid: 'turn', requested: 'turn', profile: 'jasper', unread: true }
  const threads = {
    job: { ...side, source: ' CRON ' },
    old: { ...side, storedId: 'cron_archive' },
    alias: { ...side, requested: 'cron_root' },
    current: { ...side, sid: 'cron_today' },
    helper: { ...side, source: 'subagent' },
    archived: { ...side, archived: true },
    other: { ...side, profile: 'other' },
  }
  assert.equal(hasUnreadSideChat('jasper', threads), false)
  assert.equal(hasUnreadSideChat('other', threads), true)
  assert.equal(hasUnreadSideChat('jasper', { ...threads, side }), true)
  assert.equal(threads.job.unread, true)
})

test('QA04 only quiet, unpinned work moves to Done on a confirmed merge or after the selected interval', async () => {
  const {projectAutoDone}=await import('../src/shared/projectChats')
  const now=Date.UTC(2026,11,16)
  const rule={days:3,pinned:false,merged:true,attention:false}
  const row={id:'side',last_active:(now-4*86400000)/1000}
  assert.ok(projectAutoDone(row,rule,now))
  assert.ok(projectAutoDone({id:'side'},rule,now))
  for(const flags of [{is_active:true},{running:true},{status:'working'},{status:'needs_input'},{unread:true},{pinned:true}])
    assert.equal(projectAutoDone({...row,...flags},rule,now),false)
  for(const local of [{pinned:true},{attention:true}])
    assert.equal(projectAutoDone(row,{...rule,...local},now),false)
  for(const days of [3,7,14]) {
    const boundary=now-days*86400000
    const quiet={...rule,days,merged:false}
    assert.equal(projectAutoDone({id:'side',started_at:boundary},quiet,now),false)
    assert.equal(projectAutoDone({id:'side',last_active:boundary-1},quiet,now),true)
  }
  assert.equal(projectAutoDone(row,{...rule,days:2,merged:false},now),false)
})

test('explicit project assignment and execution state outrank folder and attachment hints', async () => {
  const {projectWorking, projectConversations} = await import('../src/shared/projectChats')
  const row = {id:'chat',session_id:'chat',project_id:'second',cwd:'/first',title:'Note',source:'gui',
    started_at:1,message_count:1,running:false,is_active:true}
  assert.equal(projectWorking(row), false)
  assert.equal(projectWorking({...row,status:'working'}), true)
  assert.deepEqual(projectConversations('ivy','/first',['/first'],[row],[],{},undefined,undefined,['first']), [])
  assert.equal(projectConversations('ivy','/second',['/first'],[row],[],{},undefined,undefined,['second']).length,1)
})

test('omit only confirmed empty GUI placeholders and retain work and incomplete summaries', () => {
  const row = {source: 'gui', message_count: 0, title: ' ', preview: ''}
  assert.equal(emptyGuiSession(row, false), true)
  assert.equal(emptyGuiSession(row, true), false)
  for (const change of [{source: 'local'}, {title: 'Notes'}, {preview: 'Reply'}, {message_count: 1}, {message_count: undefined}])
    assert.equal(emptyGuiSession({...row, ...change}, false), false)
})

test('project detail shows the overview unread marker even when the tree and picker omit it', async () => {
  const { projectDetailUnreads } = await import('../src/sessionPage')
  const root = globalThis as unknown as {window?: unknown}
  const old = root.window
  let unread = true
  const calls: string[] = []
  root.window = {hq:{call:async (method:string,q:{profile:string;scope:string})=>{
    calls.push([method,q.profile,q.scope].join('/'))
    return {sessions:unread?[{id:'other'},{id:'proof',title:'Index title'}]:[]}
  }}}
  try {
    const rows = [{id:'proof', title:'Proof', running:true}, {id:'known', unread:true}]
    const signal = new AbortController().signal
    const result = await projectDetailUnreads('jasper',rows,signal)
    assert.deepEqual(result,[{...rows[0],unread:true},rows[1]])
    unread = false
    assert.deepEqual(await projectDetailUnreads('jasper',rows,signal),rows)
    assert.deepEqual(calls,['sessions/jasper/unread','sessions/jasper/unread'])
  } finally {
    if (old === undefined) delete root.window
    else root.window = old
  }
})

test('project pages follow the project cursor past the gateway cap and reject loops', async () => {
  const { projectPage } = await import('../src/sessionPage')
  const root = globalThis as unknown as {window?: unknown}
  const old = root.window
  const calls: unknown[] = []
  root.window = {hq:{rpc:async (profile:string,method:string,q:{limit:number;cursor?:string})=>{
    calls.push([profile,method,q])
    const start = q.cursor ? 200 : 0
    const sessions = Array.from({length:Math.min(200,q.limit)},(_,i)=>({id:String(i+start)}))
    return {project:{id:'book',repos:[{groups:[{sessions}]}],hasMore:true,nextCursor:'next'}}
  }}}
  try {
    const result = await projectPage('jasper','book',232)
    assert.equal(result.chats.length,232)
    assert.equal(result.more,true)
    assert.deepEqual(calls,[
      ['jasper','projects.project_sessions',{project_id:'book',limit:200}],
      ['jasper','projects.project_sessions',{project_id:'book',limit:32,cursor:'next'}],
    ])
    await assert.rejects(projectPage('jasper','book',450),/changed/)
  } finally {
    if (old === undefined) delete root.window
    else root.window = old
  }
})

test('project membership trusts profile-scoped lineage, never titles or branch parents', async () => {
  const { projectConversations } = await import('../src/shared/projectChats')
  const listed = ['previous','tip','branch','other'].map(id => ({
    id, session_id:id, source:'local', title:id==='tip'?'Final':'Proof', message_count:2, started_at:1,
    running:id==='previous', cwd:'/book',
  }))
  const current = {id:'tip',title:'Final',_lineage_ids:['previous','tip'],parent_session_id:'branch'}
  const result = projectConversations('ivy','/book',['/book'],listed,[
    current, {id:'foreign',profile:'otto',_lineage_ids:['other']},
  ],{})
  assert.deepEqual(result.map(r=>r.id),['tip','branch','other'])
  assert.equal(result[0].title,'Final')
  assert.equal(result[0].running,true)
  assert.deepEqual(projectConversations('ivy','/book',['/book'],listed.slice(0,1),
    [{...current,archived:true}],{}),[])
})

test('a gateway from before project paging is asked again the old way', async () => {
  const { projectPage } = await import('../src/sessionPage')
  const root = globalThis as unknown as {window?: unknown}
  const old = root.window
  const calls: unknown[] = []
  root.window = {hq:{rpc:async (_profile:string,_method:string,q:Record<string,unknown>)=>{
    calls.push(q)
    if ('limit' in q) throw Error('limit: Extra inputs are not permitted')
    return {project:{id:'book',repos:[{groups:[{sessions:[{id:'one'}]}]}]}}
  }}}
  try {
    assert.deepEqual((await projectPage('jasper','book',24)).chats.map(row=>row.id),['one'])
    assert.deepEqual(calls,[{project_id:'book',limit:24},{project_id:'book',session_limit:24}])
  } finally {
    if (old === undefined) delete root.window
    else root.window = old
  }
})

test('active first lifts working projects under favorites and those waiting, and is off by default', async () => {
  const { placedProjects, homeProject } = await import('../src/shared/sessionProjects')
  const item = (key: string, more = {}) => ({ key, favorite: false, waiting: false, working: false, time: 0, ...more })
  const items = [
    item('a'), item('b', { working: true }), item('c', { waiting: true }), item('d', { favorite: true }),
    item('e', { favorite: true, working: true }), item(homeProject),
  ]
  const keys = (options?: { activeFirst?: boolean }) =>
    placedProjects(items, ['a', 'b', 'c'], ['d', 'e'], options).map((i) => i.key)
  assert.deepEqual(keys(), ['d', 'e', 'c', 'a', 'b', homeProject])
  assert.deepEqual(keys({ activeFirst: true }), ['e', 'd', 'c', 'b', 'a', homeProject])
})
