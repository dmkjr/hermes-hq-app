import { createHash } from 'node:crypto'
import { TestDisplay } from './display'
import { prepareTasks } from './tasks'
import { parseVoiceRecord } from '../../src/shared/voiceRecord'
import {
  test as base,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, realpath, writeFile } from 'node:fs/promises'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { WebSocketServer, type WebSocket } from 'ws'

const profiles = [
  // The pinned example in Mac previews is the legacy black cloud. White is a separate saved choice.
  ['default', 'Hermes', 'cloud', '#000000', 'Unassigned', 'Here’s your briefing for today.'],
  ['scout', 'Scout', 'pill', '#298cff', 'Unassigned', 'A few options for your trip.'],
  ['jasper', 'Jasper', 'hexagon', '#a06b39', 'Work', 'All set for Friday.'],
  ['atlas', 'Atlas', 'square', '#f59312', 'Work', 'The next release is ready to review.'],
  ['tulip', 'Tulip', 'flower', '#fb3191', 'Work', 'The draft is in your shared folder.'],
  ['orbit', 'Orbit', 'drop', '#9854ff', 'Work', 'Four new sources for the reading list.'],
  ['cove', 'Cove', 'blob', '#13b8a5', 'Home', 'We can take the 8:40 train.'],
  ['sage', 'Sage', 'clover', '#14c16f', 'Home', 'Rosemary will do well by that window.'],
  ['toast', 'Toast', 'sun', '#ffd400', 'Home', 'I added chickpeas to the list.'],
  ['frank', 'Frank', 'heart', '#fb2b3e', 'Unassigned', 'Want to try a second version?'],
  ['milo', 'Milo', 'triangle', '#fd690f', 'Unassigned', 'The notes are ready.'],
]
const script = [
  ['user', 'Can you check the plan for Friday’s design review?'],
  [
    'assistant',
    'You have the studio from 10 to 11. We can use the first 15 minutes for a walkthrough and save the rest for feedback.',
  ],
  ['user', 'I want to show the new brass finish too.'],
  [
    'assistant',
    'I’d show the two finishes next to each other, under the same light. That makes the difference easier to see.',
  ],
  ['assistant', 'Do you want me to put together a short agenda?'],
  ['user', 'Yes. Start with the samples and keep the last ten minutes free.'],
  [
    'assistant',
    '**Friday · Studio review**\n\n• 10:00 — Compare the two samples\n• 10:15 — Walk through the new drawings\n• 10:35 — Collect feedback\n• 10:50 — Open questions',
  ],
  ['user', 'Can we give the drawings a little more time?'],
  [
    'assistant',
    'Sure. Ten minutes with the samples should be enough. That leaves 25 minutes for the drawings.',
  ],
  ['user', 'Perfect. What should I bring?'],
  [
    'assistant',
    'Bring both samples, a printed set of the drawings and a pencil for marking changes. I’d also pack a piece of white card to compare the finishes against.',
  ],
  ['user', 'Great. Let’s go with that.'],
  ['assistant', 'All set for Friday.'],
]
type Data = Record<string, any>
// Optional authority history is deliberately separate from the paged display view.
export const authorityHistory = new WeakMap<Data[], Data[]>()
const stamp = Date.now() / 1000 - 3600
function row(role: string, text: string, i: number) {
  return { role, text, content: text, row_id: i + 1, timestamp: stamp + 90 * i }
}
export class Fixture {
  uploadRoot?: string
  clarifyBatch = false
  offline = false
  modelReady: boolean | 'legacy' = true
  souls = new Map<string, string>()
  gateway = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  profiles: Data[] = profiles.map(([name, title, shape, color, sectionName], i) => ({
    name,
    path: '',
    provider: 'fixture',
    model: 'studio',
    ui_meta: {
      'hermes-bots': { title, color, shape, custom: true, pinned: i < 2, sectionName },
      'hq-bot': { shape },
    },
    ui_meta_revisions: { 'hermes-bots': 1, 'hq-bot': 1 },
  }))
  calls: { profile: string; method: string; params: Data }[] = []
  errors: string[] = []
  seq = new Map<string, number>()
  threads = new Map<string, Data[]>(
    profiles.map(([name, , , , , preview]) => [
      name + '-main',
      name === 'jasper'
        ? script.map(([role, text], i) => row(role, text, i))
        : [row('assistant', preview, 0)],
    ]),
  )
  sockets = new Map<string, WebSocket>()
  active = new Map<string, string>()
  /** Chats waiting for a person, by stored id. */
  waiting = new Set<string>()
  rooms: Data[] = []
  roomLogs = new Map<string, Data[]>()
  roomDrivers=new Map<string,Data>()
  roomContexts=new Map<string,Data>()
  groupModes=new Map<string,string>()
  roomFiles = new Map<string, Data>()
  avatars = new Map<string, string>()
  titles = new Map<string, string>()
  liveSessions = new Set<string>()
  pendingQuestions = new Map<string, Data>()
  /** Server requests still open in a chat. Every resume lists them again under the same id. */
  openRequests = new Map<string, Data[]>()
  archivedSessions = new Set<string>()
  hostedAvailable=true
  hiddenGroupSessions=new Set<string>()
  loseGroupReceipt=false
  queueReceipts=new Map<string,Data>()
  /** Chats that Hermes no longer accepts messages in. */
  locked = new Set<string>()
  /** The next answer arrives after its question timed out. */
  lateClarify = false
  queueCancellation='cancelled'
  groupReply?: (profile:string,text:string,sid:string)=>string|undefined
  projectChatSupport=true
  folderChatSupport=true
  projectLists=new Map<string,Data[]>()
  projectRows=new Map<string,Data[]>()
  projectFolders = new Map<string, { cwd?: string; project?: { id: string } }>()
  sessionSources = new Map<string,string>()
  sessionPreviews = new Map<string, string>()
  pinnedSessions = new Set<string>()
  unreadSessions = new Set<string>()
  sessionRevisions = new Map<string, number>()
  sessionGenerations = new Map<string, number>()
  failLiveList = false
  display = new TestDisplay()
  failNext = false
  interruptSubmit?:'after'|'before'|'unidentified'
  unread = true
  worker = false
  child = false
  subgoals: string[] = []
  /** Give each chat an active goal. */
  goal = false
  goalState = 'running'
  goalRevision = 2
  pluginEnabled = true
  pluginLimit = 4
  jobs = new Map<string, Data[]>([
    [
      'jasper',
      [
        ['Morning briefing', '0 8 * * 1-5', 'Collect the studio calendar and delivery notes for today.'],
        ['Studio review', '30 10 * * 5', 'Prepare the agenda and gather feedback on the sample finishes.'],
        ['Material availability', '0 14 * * 2', 'Check lead times for the bronze and brass samples.'],
        ['Friday recap', '0 17 * * 5', 'Summarize the decisions and open questions from this week.'],
        ['Archive design notes', '0 18 1 * *', 'Collect the previous month’s review notes for the archive.'],
      ].map(([name, schedule, prompt_preview], i) => ({
        name,
        schedule,
        prompt_preview,
        job_id: 'studio-' + i,
        enabled: i !== 2,
        state: i === 2 ? 'paused' : 'scheduled',
        last_status: 'ok',
        deliver: 'bot-chat',
        last_run_at: '2026-12-11T14:00:00Z',
        next_run_at: [
          '2036-12-14T14:00:00Z',
          '2036-12-18T16:30:00Z',
          null,
          '2036-12-18T23:00:00Z',
          '2037-01-02T00:00:00Z',
        ][i],
      })),
    ],
  ])
  servers = ['local-notes']
  constructor() {
    this.gateway.on('connection', (ws, req) => {
      if (req.url?.startsWith('/api/display/ws')) return this.display.connect(ws, req.url)
      if(req.url?.startsWith('/api/plugins/hermes-hq-push/terminal?'))return
      const profile = req.url!.slice(1)
      this.sockets.set(profile, ws)
      ws.on('message', (msg) => {
        const { method, id, params = {} } = JSON.parse(String(msg))
        if (!method) return
        this.calls.push({ profile, method, params })
        const reply = (result: unknown) => ws.send(JSON.stringify({ jsonrpc: '2.0', id, result }))
        try {
          const result = this.answer(profile, method, params)
          if(result instanceof Promise)void result.then(reply,()=>ws.send(JSON.stringify({jsonrpc:'2.0',id,error:{code:-32000,message:'Fixture request failed'}})))
          else reply(result)
        } catch (e) {
          const code = typeof (e as { code?: unknown })?.code === 'number' ? (e as { code: number }).code : -32000
          const message = e instanceof Error && (e as { code?: unknown }).code !== undefined ? e.message : String(e)
          ws.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }))
        }
      })
    })
  }
  send(profile: string, sid: string, type: string, payload: Data, run?: string) {
    if (type === 'approval.request' || type === 'clarify.request')
      this.pendingQuestions.set(sid, {
        ...payload,
        kind: type.split('.')[0],
        execution_generation: this.sessionGenerations.get(sid) ?? 1,
      })
    if (type === 'message.complete' || type.endsWith('.settled')) this.pendingQuestions.delete(sid)
    const seq = (this.seq.get(sid) || 0) + 1
    this.seq.set(sid, seq)
    const frame = {
      type,
      session_id: sid,
      payload,
      seq,
      replay_epoch: 'epoch',
      execution_generation: this.sessionGenerations.get(sid) ?? 1,
      admission_id: run || this.active.get(sid),
    }
    const socket = this.sockets.get(profile)
    if (socket?.readyState === 1)
      socket.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: frame }))
  }
  complete(profile: string, text: string, sid = profile + '-main') {
    const list = this.threads.get(sid)!
    list.push(row('assistant', text, list.length))
    this.send(profile, sid, 'message.complete', { text, status: 'completed' })
    this.active.delete(sid)
  }
  answer(profile: string, method: string, p: Data): unknown {
    if(method.startsWith('groups.')&&!this.hostedAvailable)throw Error('Method not found')
    if (method.startsWith('display.')) return this.display.answer(method, p)
    const sid = p.session_id || profile + '-main'
    const snapshot = (id: string) => ({
      session_id: id,
      stored_session_id: id,
      authority_epoch: 1,
      messages: p.omit_messages ? [] : authorityHistory.get(this.threads.get(id)!) ?? [],
      display_messages: p.display_projection ? this.threads.get(id) ?? [] : undefined,
      message_count: authorityHistory.get(this.threads.get(id)!)?.length ?? this.threads.get(id)?.length ?? 0,
      running: this.active.has(id),
      replay_epoch: 'epoch',
      execution_generation: this.sessionGenerations.get(id) ?? 1,
      last_sequence: this.seq.get(id) || 0,
      subscription_id: 'sub-' + id,
      revision: this.sessionRevisions.get(id) ?? 1,
      ...(this.openRequests.has(id) ? { open_requests: this.openRequests.get(id) } : {}),
      prompts: this.pendingQuestions.has(id) ? [this.pendingQuestions.get(id)] : [],
      pending:[...this.queueReceipts.values()].filter(q=>q.ref.session_id===id).concat(
        this.active.has(id) ? { admission_id: this.active.get(id), status: 'started', text: '', ref: { session_id: id } } : []),
      info: {
        ...this.projectFolders.get(id),
        profile_name: profile,
        archived: this.archivedSessions.has(id),
        title: this.titles.get(id) ?? (id.endsWith('-main') ? 'Bot Chat' : 'Other chat'),
        model: 'studio',
        provider: 'fixture',
        source: 'gui',
      },
    })
    const session = (id: string) => ({
      session_id: id,
      id,
      pinned: this.pinnedSessions.has(id),
      preview: this.sessionPreviews.get(id),
      unread: this.unreadSessions.has(id),
      title: this.titles.get(id) ?? (id.endsWith('-main') ? 'Bot Chat' : 'Other chat'),
      source: this.sessionSources.get(id) ?? 'gui',
      started_at: stamp,
      message_count: this.threads.get(id)?.length || 0,
      running: this.active.has(id),
    })
    switch (method) {
      case 'runtime.describe':
        return {
          capabilities: this.clarifyBatch ? ['clarify-batch-v1'] : [],
          session_create: {
            sources: ['gui', 'tui'],
            parameters: ['client', 'source', 'request_id', 'title','hidden', 'follow_profile_config',...(this.folderChatSupport?['cwd','cwd_explicit']:[]),...(this.projectChatSupport?['project_id']:[])],
          },
        }
      case 'gateway.ping':
        return { ok: true }
      case 'profiles.list':
        return { profiles: this.offline ? [] : this.profiles }
      case 'profiles.create':
        this.profiles.push({ name: p.name, ui_meta: {}, model: 'studio', path: '' })
        return { name: p.name, ok: true }
      case 'profiles.get_asset':
        return { found: this.avatars.has(p.name), data: this.avatars.get(p.name) }
      case 'profiles.set_asset': {
        const item = this.profiles.find((x) => x.name === p.name)!
        if (p.clear) this.avatars.delete(p.name)
        else this.avatars.set(p.name, p.data)
        item.has_avatar = this.avatars.has(p.name)
        return { ok: true, asset: 'avatar' }
      }
      case 'profiles.configure': {
        const item = this.profiles.find((x) => x.name === p.name)!
        for(const [key,revision] of Object.entries(p.ui_meta_expected_revisions??{}))
          if((item.ui_meta_revisions?.[key]??0)!==revision)return {ok:false,applied:{ui_meta_conflicts:{[key]:true}}}
        item.ui_meta = { ...item.ui_meta, ...p.ui_meta }
        for (const key of Object.keys(p.ui_meta ?? {})) {
          item.ui_meta_revisions ??= {}
          item.ui_meta_revisions[key] = (item.ui_meta_revisions[key] ?? 0) + 1
        }
        if (p.description) item.description = p.description
        if (typeof p.soul === 'string') this.souls.set(p.name, p.soul)
        return {
          ok: true,
          applied: {
            ui_meta: true,
            ui_meta_revisions:item.ui_meta_revisions,
            description: true,
            model: true,
            soul: true,
            skills: true,
            toolsets: true,
            mcp_servers: true,
          },
        }
      }
      case 'profiles.describe':
        return {
          name: p.name,
          soul: this.souls.get(p.name) ?? 'You are a helpful studio assistant.',
          model: { default: 'studio', provider: 'fixture' },
          skills: [
            { name: 'notes', enabled: true },
            { name: 'calendar', enabled: false },
          ],
          toolsets: [
            {
              name: 'files',
              enabled: true,
              label: 'Files',
              description: 'Work with documents in your project.',
            },
          ],
          mcp_servers: [{ name: 'Local notes', enabled: true }],
        }
      case 'session.list': {
        const live = p.scope === 'live'
        if (live && this.failLiveList) throw Error('Session service unavailable')
        const sessions = [...this.threads.keys()]
          .filter((id) => !this.archivedSessions.has(id)&&(!this.hiddenGroupSessions.has(id)||p.include_hidden))
          .filter((id) => id.startsWith(profile + '-') && (p.title || this.liveSessions.has(id) === live))
          .map(session)
          .filter(
            (r) =>
              (!p.title || r.title === p.title) &&
              (!p.query || [r.id, r.title].some((s) => s.toLowerCase().includes(p.query.toLowerCase()))),
          )
        const start = Number(p.cursor || 0)
        const end = start + (p.limit || 200)
        return {
          scope: live ? 'live' : 'stored',
          sessions: sessions.slice(start, end),
          next_cursor: !live && end < sessions.length ? String(end) : null,
        }
      }
      case 'session.active_list':
        // One Hermes answers for every Bot's chats.
        return {
          sessions: [...new Set([...this.active.keys(), ...this.waiting, ...this.liveSessions])].map((id) => ({
            id: 'live-' + id, session_key: id, title: this.titles.get(id) ?? '', current: false,
            status: this.waiting.has(id) || (this.liveSessions.has(id) && (this.pendingQuestions.has(id) || this.openRequests.get(id)?.length)) ? 'waiting'
              : this.active.has(id) ? 'working' : 'idle',
          })),
        }
      case 'session.transcript': {
        const rows = this.threads.get(sid) ?? []
        const end = p.cursor ? Number(p.cursor) : rows.length
        const start = Math.max(0, end - p.limit)
        return { session_id: sid, rows: rows.slice(start, end), next_cursor: start ? String(start) : null, reset: !p.cursor, order: 'latest' }
      }
      case 'session.resume':
        return snapshot(sid)
      case 'session.mutate': {
        if (p.expected_revision !== (this.sessionRevisions.get(sid) ?? 1)) throw Error('Revision mismatch')
        if (['archive', 'sidebar', 'delete', 'rewind'].includes(p.operation)) {
          const rows = this.threads.get(sid)
          if (
            !rows ||
            !sid.startsWith(profile + '-') ||
            p.expected_generation !== (this.sessionGenerations.get(sid) ?? 1) ||
            !p.request_id
          )
            throw Error('Invalid session mutation')
          if (p.operation === 'rewind') {
            const start = rows.findIndex((r) => r.row_id === p.payload.target_message_id && r.role === 'user')
            if (start === -1) throw Error('Invalid rewind boundary')
            rows.splice(start)
            this.sessionGenerations.set(sid, p.expected_generation + 1)
          } else if (p.operation === 'delete') {
            this.threads.delete(sid)
          } else {
            for (const [flag, entries] of [
              ['archived', this.archivedSessions],
              ['pinned', this.pinnedSessions],
              ['unread', this.unreadSessions],
            ] as const) {
              if (p.payload[flag] === true) entries.add(sid)
              if (p.payload[flag] === false) entries.delete(sid)
            }
          }
          const revision = p.expected_revision + 1
          this.sessionRevisions.set(sid, revision)
          return {
            operation: p.operation,
            revision,
            session_id: sid,
            execution_generation: this.sessionGenerations.get(sid) ?? 1,
          }
        }
        if (p.operation === 'compress')
          return {
            status: p.payload.preview ? 'preview' : 'ok',
            lines: ['Summarize three messages'],
            revision: 1,
            session_id: sid,
          }
        if (p.operation === 'reasoning') return { status: 'ok', session_id: sid, revision: 1 }
        if (p.operation === 'rename') {
          if ([...this.titles.entries()].some(([id, title]) => id !== sid && id.startsWith(profile + '-') && title === p.payload.title)) {
            throw Object.assign(new Error('internal error'), { code: -32603 })
          }
          this.titles.set(sid, p.payload.title)
          return { title: p.payload.title, revision: 2, session_id: sid }
        }
        if (p.operation !== 'branch' || p.expected_generation !== (this.sessionGenerations.get(sid) ?? 1))
          throw Error('Unsupported mutation')
        const child = profile + '-fork-' + p.request_id
        this.titles.set(child, p.payload.title)
        if (!this.threads.has(child))
          this.threads.set(
            child,
            this.threads
              .get(sid)!
              .filter(
                (row) => p.payload.through_message_id == null || row.row_id <= p.payload.through_message_id,
              )
              .map((r) => ({ ...r })),
          )
        return { session_id: sid, branched_session_id: child, revision: 2 }
      }
      case 'session.create': {
        const fresh = p.title === 'Bot Chat' ? profile + '-main' : profile + '-' + p.request_id
        if (!this.threads.has(fresh)) this.threads.set(fresh, [])
        if(p.hidden){this.titles.set(fresh,p.title);this.hiddenGroupSessions.add(fresh)}
        if(p.project_id){
          this.projectFolders.set(fresh, { cwd: p.cwd, project: { id: p.project_id } })
          const key=profile+'/'+p.project_id
          const list=this.projectRows.get(key)??[]
          if(!list.some(s=>s.id===fresh))list.push({id:fresh,title:'Project follow-up'})
          this.projectRows.set(key,list)
        }
        return snapshot(fresh)
      }
      case 'prompt.submit': {
        if(this.interruptSubmit){
          const stage=this.interruptSubmit
          this.interruptSubmit=undefined
          if(stage==='after'||stage==='unidentified'){
            const list=this.threads.get(sid)!
            list.push({...row('user',p.text,list.length),input_id:stage==='after'?p.input_id:undefined,timestamp:Date.now()/1000})
            list.push({...row('assistant','I received the notes.',list.length),timestamp:Date.now()/1000})
          }
          throw Error('Connection lost while sending.')
        }
        if (this.locked.has(sid)) throw Object.assign(new Error('profile_mismatch'), { code: 4001 })
        if (this.failNext) {
          this.failNext = false
          throw new Error('Please try again')
        }
        if (p.interrupt_admission_id && p.interrupt_admission_id === this.active.get(sid)) {
          this.send(profile, sid, 'message.complete', { text: '', status: 'interrupted' })
          this.active.delete(sid)
        }
        const list = this.threads.get(sid)!
        const id = 'run-' + p.input_id
        list.push({ ...row('user', p.text, list.length), admission_id: id, input_id: p.input_id, ...(p.display_kind && { display_kind: p.display_kind }) })
        if (p.queued) {
          this.queueReceipts.set(id,{admission_id:id,status:'queued',input_id:p.input_id,text:p.text,ref:{session_id:sid},controls:p.attachments?.length||p.text.includes('@file:')?[]:['replace','steer']})
          this.send(profile, sid, 'session.info', {
            running: true,
            pending: [...this.queueReceipts.values()].filter((q) => q.ref.session_id === sid),
          })
          return {
            status: 'queued',
            admission_id: id,
            execution_generation: this.sessionGenerations.get(sid) ?? 1,
            ref: { session_id: sid, profile_id: profile },
          }
        }
        this.active.set(sid, id)
        // Intentionally deliver frames before the submit response.
        this.send(profile, sid, 'message.start', {})
        if(this.hiddenGroupSessions.has(sid)){
          const suffix=p.text.includes('Revise it.')?'revised':'checked'
          const result=this.groupReply?this.groupReply(profile,p.text,sid):profile==='jasper'?'Jasper '+suffix+' the drawing.':'(pass)'
          if(result)setTimeout(()=>this.complete(profile,result,sid),50)
          if(this.loseGroupReceipt){this.loseGroupReceipt=false;throw Error('Connection closed after submission')}
        }else if (p.text === 'approval demo')
          this.send(profile, sid, 'approval.request', {
            prompt_id: 'p1',
            description: 'Read the sample notes?',
            choices: ['once', 'deny'],
          })
        else if (p.text === 'pick several')
          this.send(profile, sid, 'clarify.request', {
            prompt_id: 'p3',
            reason: 'The sample board has space for several colors.',
            question: 'Which colors?',
            choices: ['Blue', 'Green', 'Brown'],
            multi_select: true,
          })
        else if (p.text === 'clarify demo')
          this.send(profile, sid, 'clarify.request', {
            prompt_id: 'p2',
            reason: 'The studio is available for a review on either day.',
            question: 'Which day?',
            choices: ['Friday', 'Monday'],
          })
        else if (p.text === 'tool demo') {
          this.send(profile, sid, 'tool.start', {
            tool_id: 'tool-1',
            name: 'read_file',
            args: { file: 'notes.txt' },
          })
          this.send(profile, sid, 'tool.complete', {
            tool_id: 'tool-1',
            name: 'read_file',
            result_text: 'Sample notes',
          })
          this.complete(profile, 'Here are the [notes](https://example.org/notes).', sid)
        } else if (typeof p.text === 'string' && parseVoiceRecord(p.text)) {
          // The transcript asks for a silent completion. Echoing it as a new
          // assistant message would display the history-only instructions.
          this.complete(profile, 'NO_REPLY', sid)
        } else if (p.text === 'Which lighting should we use?') {
          this.complete(
            profile,
            'Try daylight by the north window first. Then use the warm desk lamp to check how the brass will look in the evening.',
            sid,
          )
        } else {
          this.send(profile, sid, 'message.delta', { text: 'Received ', segment: 1, offset: 0 })
          if (!p.text.includes('hold'))
            setTimeout(() => this.complete(profile, typeof p.text==='string'&&p.text.startsWith('MEDIA:"')&&p.text.includes('\nVoice memo transcript: ')?'Received your voice memo.':'Received ' + p.text, sid), 100)
        }
        return {
          status: 'started',
          admission_id: id,
          execution_generation: this.sessionGenerations.get(sid) ?? 1,
          ref: { session_id: sid, profile_id: profile },
        }
      }
      case 'session.interrupt':
        this.send(profile, sid, 'message.complete', { text: '', status: 'interrupted' })
        this.active.delete(sid)
        return { ok: true }
      case 'prompt.replace_queued': {
        const admission_id = 'revised-' + p.submission_id
        const known = this.queueReceipts.delete(p.admission_id)
        const updated = {
          admission_id,
          status: 'queued',
          execution_generation: this.sessionGenerations.get(sid) ?? 1,
          ref: { session_id: sid, profile_id: profile },
        }
        this.send(profile, sid, 'session.info', {
          running: true,
          pending: known ? [...this.queueReceipts.values()].filter(q => q.ref.session_id === sid)
            .concat({ ...updated, text: p.text, controls: ['replace', 'steer'] }) : [{ ...updated, text: p.text, controls: ['replace', 'steer'] }],
        })
        if (known) this.queueReceipts.set(admission_id, { ...updated, text: p.text, controls: ['replace', 'steer'] })
        return updated
      }
      case 'prompt.cancel': {
        const q=this.queueReceipts.get(p.admission_id)
        if(!q)return {ok:true}
        if(this.queueCancellation==='cancelled')this.queueReceipts.delete(p.admission_id)
        return {...q,outcome:this.queueCancellation,status:'terminal'}
      }
      case 'prompt.steer_queued':
        return { ok: true }
      case 'clarify.lock':
        return {status:'ok',remaining:p.question_id==='second'?['third']:[]}
      case 'clarify.respond':
        if (this.lateClarify) {
          this.lateClarify = false
          this.send(profile, sid, 'clarify.settled', { prompt_id: p.prompt_id })
          throw new Error('This question is no longer open.')
        }
      // falls through
      case 'approval.respond':
        this.complete(profile, 'Decision received.', sid)
        return { status: 'resolved', prompt_id: p.prompt_id }
      case 'groups.capabilities':
        return {
          driver: true,
          methods: [
            'groups.context','groups.continue','groups.approve','groups.retry','groups.discard','groups.disband',
            'groups.create',
            'groups.members.update',
            'groups.rename',
            'groups.attachment.upload',
            'groups.attachment.download',
          ],
          seatable_profiles: this.profiles.map((b) => b.name),
        }
      case 'groups.list':
        return { rooms: this.rooms }
      case 'groups.create': {
        const room = { ...p, latest_seq: 0, revision: 1 }
        this.rooms.push(room)
        this.roomLogs.set(p.room_id, [])
        return { room }
      }
      case 'groups.rename':
      case 'groups.members.update': {
        const room = this.rooms.find((x) => x.room_id === p.room_id)!
        if (p.members && p.expected_revision !== room.revision) throw Error('Stale group')
        if (p.members) room.members = p.members
        if (p.name) room.name = p.name
        room.revision++
        return { room }
      }
      case 'config.get':
        if(p.key==='approvals.mode')return {value:this.groupModes.get(profile)??'manual'}
        return {}
      case 'config.set':
        if(p.key==='approvals.mode')this.groupModes.set(profile,p.value)
        return {key:p.key,value:p.value}
      case 'groups.state':
        return {room:this.rooms.find(x=>x.room_id===p.room_id),context:this.roomContexts.get(p.room_id),driver_status:this.roomDrivers.get(p.room_id)}
      case 'groups.context':{
        const context={purpose:p.purpose,notes:p.notes,routing:p.routing,lead_member_id:p.lead_member_id}
        this.roomContexts.set(p.room_id,context)
        return {context}
      }
      case 'groups.approve':
      case 'groups.retry':
      case 'groups.discard':{
        const driver=this.roomDrivers.get(p.room_id)!
        driver.pending_actions=driver.pending_actions.filter((r:Data)=>r.task_id!==p.task_id)
        return {approved:true,retried:true,discarded:true,result:{}}
      }
      case 'groups.stop':{
        const driver=this.roomDrivers.get(p.room_id)!
        driver.working=false
        return {cancelled:1}
      }
      case 'groups.continue':{
        const room=this.rooms.find(x=>x.room_id===p.room_id)!
        const event={kind:'discussion.continued',event_id:'next',actor:{id:'server',kind:'gateway'},payload:{},seq:++room.latest_seq,created_at:stamp+2}
        this.roomLogs.get(p.room_id)!.push(event)
        return {continued:true,event}
      }
      case 'groups.disband':
        this.rooms=this.rooms.filter(r=>r.room_id!==p.room_id)
        return {tombstone:{room_id:p.room_id,disbanded_at:stamp+3,idempotent:false}}
      case 'groups.log':
        return {
          events: this.roomLogs
            .get(p.room_id)!
            .filter((e) => e.seq > p.since_seq)
            .slice(0, p.limit),
        }
      case 'groups.attachment.upload': {
        const bytes = Buffer.from(p.data_base64, 'base64')
        const attachment_id = 'att_' + p.upload_id.replaceAll('-', '').slice(0, 32)
        const receipt = {
          attachment_id,
          name: p.name,
          mime: p.mime,
          kind: p.kind,
          size: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        }
        this.roomFiles.set(attachment_id, { ...receipt, data_base64: p.data_base64 })
        return receipt
      }
      case 'groups.attachment.download': {
        if (
          !this.roomLogs
            .get(p.room_id)
            ?.some(
              (e) =>
                e.event_id === p.event_id &&
                e.payload.attachments?.some((f: Data) => f.attachment_id === p.attachment_id),
            )
        )
          throw new Error('Unknown group file')
        return this.roomFiles.get(p.attachment_id)
      }
      case 'groups.send': {
        const room = this.rooms.find((x) => x.room_id === p.room_id)!
        const log = this.roomLogs.get(p.room_id)!
        log.push({
          kind: 'message.user',
          event_id: p.event_id,
          actor: { id: 'user', kind: 'user' },
          created_at: stamp,
          seq: log.length + 1,
          payload: p.payload,
        })
        log.push({
          kind: 'message.member',
          event_id: 'echo-' + p.event_id,
          actor: { id: 'jasper', kind: 'member' },
          created_at: stamp + 1,
          seq: log.length + 1,
          payload: { content: 'I have the group notes.', thread_id: p.payload.thread_id },
        })
        room.latest_seq = log.length
        return { accepted: true, driver_started: true }
      }
      case 'cron.manage': {
        const owner = typeof p.profile === 'string' ? p.profile : profile
        const jobs = this.jobs.get(owner) || []
        this.jobs.set(owner, jobs)
        if (p.action === 'list') return { success: true, jobs, gateway_running: true, ...(p.profile ? { scoped: owner } : {}) }
        if (p.action === 'add')
          jobs.push({
            ...p,
            job_id: crypto.randomUUID(),
            prompt_preview: p.prompt,
            enabled: true,
            state: 'scheduled',
          })
        else {
          const index = jobs.findIndex((job) => job.job_id === p.name)
          if (index < 0) return { success: false, error: 'Unknown job' }
          if (p.action === 'remove') jobs.splice(index, 1)
          else
            Object.assign(jobs[index], {
              enabled: p.action === 'resume',
              state: p.action === 'pause' ? 'paused' : 'scheduled',
            })
        }
        return { success: true }
      }
      case 'session.stats':
        return { input_tokens: 120, output_tokens: 20, total_tokens: 140, api_calls: 1, model: 'studio' }
      case 'session.context_breakdown':
        return {
          context_used: 2741,
          context_max: 128000,
          categories: [{ id: 'tools', label: 'Tool definitions', tokens: 624 }],
          context_files: [{ path: '~/Studio/NOTES.md', loaded: true, est_tokens: 83, label: 'NOTES.md' }],
        }
      case 'session.control.read':
        return {
          control: {
            revision: String(this.goalRevision),
            goal: !this.goal ? null : {
              title: 'Review the collection',
              status: this.goalState,
              turns_used: 2,
              max_turns: 5,
              subgoals: this.subgoals,
              contract: { verification: 'Check the schedule' },
            },
          },
        }
      case 'session.control': {
        if (p.action === 'goal.pause') this.goalState = 'paused'
        if (p.action === 'goal.resume') this.goalState = 'running'
        if (p.action === 'subgoal.add') this.subgoals.push(p.args.text)
        if (p.action === 'subgoal.remove') this.subgoals.splice(p.args.index - 1, 1)
        this.goalRevision++
        return { control: { revision: String(this.goalRevision) }, dispatch: { output: 'Action confirmed.' } }
      }
      case 'bot_delivery.list':
        return {sender:profile,deliveries:[]}
      case 'subagent.list':
        return {
          subagents: this.child
            ? [
                {
                  subagent_id: 'helper-1',
                  status: 'running',
                  goal: 'Check the files',
                  accepting_steer: true,
                  tool_count: 1,
                },
              ]
            : [],
          delegations: [],
        }
      case 'subagent.tail':
        return { text: 'Reviewing the Friday drawings.' }
      case 'subagent.steer':
        return { status: 'queued' }
      case 'subagent.interrupt':
        this.child = false
        return { found: true }
      case 'process.list':
        return {
          processes: this.worker
            ? [{ session_id: 'proc-42', status: 'running', command: 'Render sample', cwd: '/Studio' }]
            : [],
        }
      case 'process.kill':
        this.worker = false
        return { status: 'killed' }
      case 'rollback.list':
        return {
          enabled: true,
          checkpoints: [{ hash: 'f90aa12', message: 'Before export', timestamp: 'Today' }],
        }
      case 'rollback.diff':
        return { diff: 'Added one drawing to the export.' }
      case 'commands.catalog':
        return {
          pairs: [
            ['/context', 'Show context usage'],
            ['/model', 'Choose the current model'],
            ['/notes', 'Use the notes skill'],
            ['/plan', 'Draft a plan'],
          ],
          categories: [{ name: 'Reports', pairs: [['/context', 'Show context usage']] }],
          skills: { '/notes': { origin: 'local' } },
        }
      case 'slash.exec':
        return { type: 'exec', output: '**Context window**\n\n2,741 tokens in use.' }
      case 'command.dispatch':
        return {
          type: p.name === 'notes' ? 'skill' : 'send',
          message: 'Fixture expanded skill instructions. ' + p.arg,
        }
      case 'inbox.list':
        return {
          unread_count: Number(this.unread),
          items: [
            {
              session_id: sid,
              job_name: 'Daily brief',
              preview: 'Two events today.',
              unread: this.unread,
              delivered_at: stamp,
            },
          ],
        }
      case 'inbox.read':
        this.unread = !p.read
        return { session_id:p.session_id, unread:this.unread }
      case 'mcp.servers.status':
        return {
          servers: this.servers.map((name) => ({
            name,
            tools: 3,
            status: 'connected',
            transport: 'stdio',
            source: 'config',
          })),
        }
      case 'mcp.catalog':
        return {
          servers: [
            {
              name: 'local-preset',
              description: 'Studio notes',
              transport: 'stdio',
              requires: [],
              installed: this.servers.includes('local-preset'),
            },
          ],
        }
      case 'mcp.servers.test':
        return { ok: true, tools: [{ name: 'verify_notes', description: 'Read sample text.' }] }
      case 'mcp.servers.add':
        this.servers.push(p.name)
        return { name: p.name, ok: true }
      case 'mcp.servers.remove':
        this.servers = this.servers.filter((name) => name !== p.name)
        return { ok: true, removed: true }
      case 'mcp.servers.set_api_key':
        return { ok: true }
      case 'plugins.manage': {
        if (p.action === 'toggle') this.pluginEnabled = p.enable
        if (p.action === 'settings') this.pluginLimit = p.values.limit
        const plugin = {
          name: 'Studio Export',
          key: 'studio/export',
          status: this.pluginEnabled ? 'enabled' : 'not enabled',
          version: '1.2.0',
          source: 'fixture',
          tools: ['export_drawing'],
          description: 'Create a drawing.',
          settings_schema: [
            { key: 'limit', label: 'Drawing limit', type: 'number', required: true, value: this.pluginLimit },
            {
              key: 'drawing_key',
              label: 'API key',
              env: 'STUDIO_TOKEN',
              type: 'secret',
              value: 'DO_NOT_PROJECT_THIS_FIELD',
              has_value: true,
            },
          ],
        }
        return { ok: true, plugin, plugins: [plugin] }
      }
      case 'plugins.list':
        return {
          plugins: [
            {
              name: 'Studio Export',
              key: 'studio/export',
              version: '1.2.0',
              enabled: this.pluginEnabled,
              tools: 4,
            },
          ],
        }
      case 'model.save_key':
        return { provider: { slug: p.slug, authenticated: true } }
      case 'model.disconnect':
        return { slug: p.slug, disconnected: true }
      case 'setup.runtime_check':
        if (this.modelReady === 'legacy') throw Error('Unknown method')
        return { ok: this.modelReady, provider: 'fixture' }
      case 'setup.status':
        return { ready: true, provider_configured: true }
      case 'insights.get':
        return { days: p.days, messages: 43, sessions: 7 }
      case 'projects.list':
        return { projects:this.projectLists.get(profile)??[] }
      case 'projects.project_sessions':
        // Hermes leaves archived chats out of a project's list.
        return {project:{id:p.project_id,label:'Folder',shelfSessions:(this.projectRows.get(profile+'/'+p.project_id)??[]).filter(row=>!this.archivedSessions.has(String(row.id)))}}
      case 'learning.frames':
        return { count: 0, buckets: [] }
      case 'usage.bars':
        return { available: true, plan_name: 'Studio local' }
      case 'vault.list':
        return { items: [{ id: 'a', label: 'Notes account', kind: 'password', backend: 'Local' }] }
      case 'vault.sources':
        return { sources: [{ name: 'keys', display_name: 'Keychain', installed: true, enabled: true }] }
      case 'model.options':
        return {
          provider: 'fixture',
          model: 'studio',
          providers: [
            {
              name: 'Local',
              slug: 'fixture',
              models: ['studio', 'draft', 'review'],
              auth_type: 'api_key',
              authenticated: true,
              key_env: 'FIXTURE_KEY',
            },
          ],
        }
      case 'connectors.catalog':
        return { connectors: catalog }
      case 'connectors.list':
        return {
          available: true,
          connectors: catalog.map((item, i) => ({
            connector: item.slug,
            enabled: true,
            connected: i === 0,
            connection_status: i === 0 ? 'active' : null,
          })),
        }
      case 'connectors.tools':
        return { tools: [{ name: 'Find notes', slug: 'notes', description: 'Search your notes.' }] }
      case 'file.attach': {
        const prefix = 'data:audio/wav;base64,'
        if (this.uploadRoot && p.name === 'voice-memo.wav' && p.data_url?.startsWith(prefix)) {
          const path = join(mkdtempSync(join(this.uploadRoot, 'stored-')), 'voice-memo.wav')
          writeFileSync(path, Buffer.from(p.data_url.slice(prefix.length), 'base64'), { flag: 'wx', mode: 0o600 })
          return { attached: true, path, ref_text: '@file:' + path }
        }
        return { attached: true, path: p.path, ref_text: '@file:' + p.path }
      }
      case 'image.attach_bytes':
        return { attached: true, path: '/tmp/example.png', mime: 'image/png' }
      case 'message.react':{
        const list=this.threads.get(sid)!
        const target=p.row_id?list.find(r=>r.row_id===p.row_id):list.findLast(r=>r.role===p.newest_role)
        if(!target)throw Error('Unknown message')
        const others=(target.reactions??[]).filter((r:Data)=>r.author!=='user')
        target.reactions=p.emoji?[...others,{author:'user',emoji:p.emoji}]:others
        return {row_id:target.row_id,reactions:target.reactions}
      }
      default:
        throw new Error('Unknown fixture method ' + method)
    }
  }
}
const catalog = [
  ['gmail', 'Gmail', 'Read, draft and organize your email.', 'Communication'],
  ['slack', 'Slack', 'Find messages, threads and channels.', 'Communication'],
  ['discordbot', 'Discord', 'Stay in touch with your communities.', 'Communication'],
  ['googlecalendar', 'Google Calendar', 'Check availability and manage events.', 'Communication'],
  ['github', 'GitHub', 'Work with repositories, issues and pull requests.', 'Developer'],
  ['linear', 'Linear', 'Track issues and plan projects.', 'Developer'],
  ['vercel', 'Vercel', 'Manage deployments and projects.', 'Developer'],
  ['supabase', 'Supabase', 'Work with your database and storage.', 'Developer'],
  ['googledrive', 'Google Drive', 'Find files in your Drive.', 'Files and docs'],
  ['notion', 'Notion', 'Search and update pages.', 'Files and docs'],
  ['googledocs', 'Google Docs', 'Read, write and edit documents.', 'Files and docs'],
  ['box', 'Box', 'Organize shared files and folders.', 'Files and docs'],
].map(([slug, name, description, category]) => ({ slug, name, description, category }))

// Simulate the device's file permission only for the synced tiles named by this test.
export async function allowSyncedTiles(app: ElectronApplication, paths: string[]) {
  await app.evaluate(({ dialog }, files) => {
    dialog.showMessageBox = (async (_win: unknown, options: Electron.MessageBoxOptions) => {
      if (options?.buttons?.[1] !== 'Allow tile' || !files.includes(options.detail?.split('\n')[0] ?? ''))
        throw Error('Unexpected file permission request')
      return { response: 1, checkboxChecked: false }
    }) as typeof dialog.showMessageBox
  }, paths)
}

export type Session = {
  app: ElectronApplication
  page: Page
  server: Fixture
  dir: string
  resize: (w: number, h: number) => Promise<void>
  relaunch: () => Promise<Session>
}
export const test = base.extend<{
  hq: Session
  withMacServices: boolean
  withAgent: boolean | 'sample-usage'
  withTasks: boolean | 'cards' | 'documents' | 'sample'
  largeTaskList: boolean
  gatewayOffline: boolean
  gatewayLaunch: string
  projectChatSupport:boolean
  folderChatSupport:boolean
  clarifyBatch: boolean
  withWorkspace: boolean
  visualReferences: boolean
  /** False is a released app that keeps “Run Bots on this Mac” hidden. */
  ownBots: boolean
}>({
  withMacServices: [false, { option: true }],
  withAgent: [false, { option: true }],
  withTasks: [false, { option: true }],
  largeTaskList: [false, { option: true }],
  gatewayOffline: [false, { option: true }],
  gatewayLaunch: ['', { option: true }],
  folderChatSupport:[true,{option:true}],
  projectChatSupport:[true,{option:true}],
  clarifyBatch: [false, {option:true}],
  withWorkspace: [false, { option: true }],
  visualReferences: [false, { option: true }],
  ownBots: [true, { option: true }],
  // Launch and cleanup have their own budget, independent of the interaction under test.
  hq: [async ({ withMacServices, withAgent, withTasks, largeTaskList, gatewayOffline, gatewayLaunch, visualReferences, withWorkspace, projectChatSupport, folderChatSupport, clarifyBatch, ownBots }, use) => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'hq-ui-test-')))
    const server = new Fixture()
    server.uploadRoot = dir
    server.offline = gatewayOffline
    server.projectChatSupport=projectChatSupport
    server.folderChatSupport=folderChatSupport
    server.clarifyBatch = clarifyBatch
    await once(server.gateway, 'listening')
    const address = server.gateway.address()
    if (typeof address === 'string' || !address) throw Error('Missing local test socket')
    const home = join(dir, '.hermes')
    if (withTasks && withTasks !== 'sample') await prepareTasks(home,withTasks===true?false:withTasks)
    if (withAgent) {
      for (const profile of server.profiles) {
        const path = profile.name === 'default' ? home : join(home, 'profiles', profile.name)
        profile.path = path
        await mkdir(path, { recursive: true })
        await writeFile(
          join(path, 'config.yaml'),
          'agent:\n  max_turns: ' +
            (profile.name === 'jasper' ? 12 : 17) +
            '\nmodel:\n  default: studio\n  provider: fixture\n  api_key: TEST-HIDDEN-KEY-11807\n',
        )
        await writeFile(
          join(path, 'gateway_state.json'),
          JSON.stringify({
            gateway_state: 'running',
            code_version: 'test',
            platforms: { telegram: { state: 'connected' } },
          }),
        )
      }
    }
    const bin = join(dir, hermesFile)
    if (process.platform === 'win32') await windowsHermes(bin, address.port)
    else await writeFile(
      bin,
      `#!/bin/sh
if [ "$3" = "gateway" ] && [ "$4" = "tickets" ]; then
  printf '{"type":"hello","protocol":1,"endpoint":{"api_origin":"http://127.0.0.1:${address.port}","profile_id":"%s","instance_id":"test"}}\\n' "$2"
  read -r value
  printf '{"ok":true,"id":1,"ticket":"fixture-%s"}\\n' "$2"
  exit 0
fi
if [ "$3" = "setup" ]; then
  printf 'Interactive test on profile %s\\n' "$2"
  read -r value
  printf 'Accepted %s\\n' "$value"
  exit 0
fi
printf '{"url":"ws://127.0.0.1:${address.port}/%s","protocols":["hermes-gateway-v1"],"instance_id":"test","profile_id":"%s"}\\n' "$2" "$2"
`,
      { mode: 0o700 },
    )
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HQ_BOT_TEST_HOME: dir,
      HQ_OWN_BOTS: ownBots ? '1' : '0',
      ...(process.platform === 'linux' ? { HQ_BOT_TEST_KEYRING: process.env.HQ_BOT_TEST_KEYRING ?? 'gnome-libsecret' } : {}),
      HQ_FIXTURE_LARGE_LIST: largeTaskList ? '1' : '',
      HQ_BOT_WORKSPACE_FIXTURE: withWorkspace ? '1' : '',
      HQ_BOT_HERMES: bin,
      HQ_BOT_NAME: 'Alex Morgan',
      HERMES_HOME: home,
      HERMES_HQ_PUSH_DATA_DIR: join(home, 'plugin-data', 'hermes-hq-push'),
      HERMES_KANBAN_HOME: home,
      HERMES_KANBAN_BOARD: '',
      HERMES_KANBAN_DB: '',
      HERMES_KANBAN_ATTACHMENTS_ROOT: '',
    }
    delete env.ELECTRON_RUN_AS_NODE
    // Keep text and content widths independent of the display and macOS scrollbar preference.
    const displayArgs = visualReferences && process.platform !== 'linux'
      ? ['--disable-gpu', '--force-device-scale-factor=1', '--force-color-profile=srgb', '--hide-scrollbars']
      : []
    // Windows reports a window as hidden while another one covers it, and HQ then pauses its previews.
    if (process.platform === 'win32') displayArgs.push('--disable-features=CalculateNativeWinOcclusion')
    const sample = withAgent === 'sample-usage' ? 'usage' : withTasks === 'sample' ? 'tasks' : undefined
    const application = withMacServices || sample
      ? await (await import('./mac-fixture')).macFixture(dir, sample)
      : process.cwd()
    let running: ElectronApplication | undefined
    const launch = async (restoring = false): Promise<Session> => {
      const app = await electron.launch({
        args: ['--use-mock-keychain', ...displayArgs, ...(gatewayLaunch ? ['--hq-connect=' + gatewayLaunch, '--hq-name=Studio'] : []), application],
        env: env as Record<string, string>,
        timeout: 30000,
      })
      running = app
      // Never post fixture messages to the host's Notification Center.
      // Notification scenarios provide their own recording implementation.
      await app.evaluate(({ Notification }) => {
        Notification.prototype.show = () => {}
      })
      // Tests name the size of the page. On Windows a window's own size also counts its invisible resize borders.
      if (process.platform === 'win32')
        await app.evaluate(({ BrowserWindow }) => {
          BrowserWindow.prototype.setSize = function (width, height) {
            this.setContentSize(width, height)
          }
        })
      const page = await app.firstWindow()
      page.on('pageerror', (e) => server.errors.push(e.message))
      page.on('console', (e) => {
        if (e.type() === 'error') server.errors.push(e.text().slice(0, 250))
      })
      const resize = async (w: number, h: number) => {
        // Window order changes when a second gateway takes focus.
        const owner=await app.browserWindow(page)
        const size = () => owner.evaluate((win,[width,height])=>win.setSize(width,height),[w,h])
        try {
          await size()
          await expect.poll(async () => {
            const now = await page.evaluate(() => [innerWidth, innerHeight])
            // Windows can drop a new size while it is still opening the window.
            if (process.platform === 'win32' && (now[0] !== w || now[1] !== h)) await size()
            return now
          }).toEqual([w, h])
        }
        finally{await owner.dispose()}
      }
      // Start with the full layout even when restoreWindow fitted the window to a small Mac runner.
      if (process.platform !== 'linux') await resize(1440, 910)
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
      // GitHub's Macs run with Reduce Transparency on, which deepens the dim behind a dialog.
      // The pictures show the normal look, so they ask for it on every Mac.
      if (visualReferences && process.platform === 'darwin') {
        const media = await page.context().newCDPSession(page)
        await media.send('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-reduced-transparency', value: 'no-preference' }],
        })
      }
      // After a restart HQ's own Bots are back in their chat, with no gateway needed.
      if (gatewayOffline) await page.locator('.welcome[data-state="offline"]' + (restoring ? ',#composer' : '')).first().waitFor({ timeout: 16000 })
      else {
        // Restoring Sessions can replace the Bot list with the directory
        // alongside chat, or with a full work page at compact widths.
        const ready = restoring
          ? '.bot-entry:visible,button[aria-label="Expand sidebar"]:visible,#session-list:visible,.work-page:is(main,[role="main"]):visible'
          : '.bot-entry'
        await page.locator(ready).first().waitFor({ timeout: 30000 })
        // An existing profile can show the latest draft or activity instead of
        // the initial empty status. The relaunch test waits for the restored UI.
        if (!restoring) await page.waitForFunction(() =>
          document.querySelector('.bot-text small')?.textContent?.includes('All set'),
        )
      }
      // The voice introduction and tips have their own tests.
      await page.evaluate(() => {
        localStorage.setItem('hq.voiceLessons', JSON.stringify(['intro', 'talk', 'nowHold', 'holdToRecord']))
        window.dispatchEvent(new StorageEvent('storage', { key: 'hq.voiceLessons' }))
      })
      const relaunch = async () => {
        if (running !== app) throw Error('Use the latest fixture session.')
        await app.close()
        running = undefined
        return launch(true)
      }
      return { app, page, dir, server, resize, relaunch }
    }
    try {
      await use(await launch())
      expect(server.errors).toEqual([])
    } finally {
      // A test can end during live activity. Quitting then asks first, and nobody is there to answer.
      if (process.platform === 'win32')
        await running?.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 }).catch(() => {})
      await running?.close()
      for (const ws of server.gateway.clients) ws.terminate()
      server.gateway.close()
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 240 })
    }
  }, { timeout: 60000 }],
})
export { expect }

export const hermesFile = process.platform === 'win32' ? 'hermes.exe' : 'hermes'
// Windows can't run the shell script, so compile the same answers once and copy them for each test.
async function windowsHermes(bin: string, port: number) {
  const built = join(tmpdir(), 'hq-fixture-hermes-' + process.pid + '.exe')
  if (!existsSync(built))
    execFileSync(join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'),
      ['/nologo', '/out:' + built, join(process.cwd(), 'tests\\support\\hermes-fixture.cs')], { windowsHide: true })
  await copyFile(built, bin)
  await writeFile(bin.replace(/exe$/, 'port'), String(port))
}

// A local Hermes command can run for up to 42s. Allow the UI to receive its
// result before reporting a missing element. Keep ordinary UI assertions fast.
export const hermesResponse = { timeout: 45_000 }

export async function isolateTestPointer(app: ElectronApplication, page: Page) {
  // Playwright drives Chromium directly. Keep the Mac's desktop cursor from
  // replacing the test pointer when another window gains or loses focus.
  const win = await app.browserWindow(page)
  try {
    await win.evaluate((window) => window.setIgnoreMouseEvents(true))
  } finally {
    await win.dispose()
  }
  // macOS still reports where its own cursor is when another app's window comes or goes. No button is down in that
  // report, so it never belongs to a press the test is holding.
  const guard = () => {
    const root = globalThis as { pointerGuard?: boolean }
    if (root.pointerGuard) return
    root.pointerGuard = true
    let held = false
    window.addEventListener('pointerdown', () => (held = true), true)
    for (const name of ['pointerup', 'pointercancel']) window.addEventListener(name, () => (held = false), true)
    for (const name of ['pointermove', 'mousemove'])
      window.addEventListener(
        name,
        (event) => {
          if (held && !(event as MouseEvent).buttons) event.stopImmediatePropagation()
        },
        true,
      )
  }
  await page.addInitScript(guard)
  await page.evaluate(guard)
}

export async function jasper(page: Page) {
  // Restoring the previous chat can also show a tab titled Jasper.
  await page.locator('.bot-button[data-profile="jasper"]').click()
  await expect(page.locator('.chat-title')).toContainText('Jasper')
  await expect(page.locator('.message')).toHaveCount(script.length)
}

export function otherChats(page: Page) {
  return page.getByRole('tabpanel', { name: 'Sessions', exact: true })
}

export async function accountAction(page: Page, name: string) {
  await page.getByRole('button', { name: /Account menu/ }).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
}
