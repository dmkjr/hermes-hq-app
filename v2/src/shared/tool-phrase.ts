import { record, string } from './identity'
import type { Message } from './types'

// The typing row follows HQ's ToolNow wording. Tool inputs stay in the step details.
const phrases: Record<string, string> = {
  terminal: 'running a command',
  execute_code: 'running code',
  process_manage: 'checking a background task',
  read_terminal: 'reading the terminal',
  close_terminal: 'closing the terminal',
  search_files: 'searching files',
  web_search: 'searching the web',
  web_extract: 'reading a page',
  browser_navigate: 'opening a page',
  browser_snapshot: 'looking at the page',
  browser_vision: 'looking at the page',
  browser_click: 'clicking in the browser',
  browser_scroll: 'scrolling the page',
  browser_type: 'typing in the browser',
  browser_press: 'pressing a key',
  browser_back: 'going back a page',
  image_generate: 'making an image',
  video_generate: 'making a video',
  text_to_speech: 'recording audio',
  vision_analyze: 'looking at an image',
  video_analyze: 'watching a video',
  delegate_task: 'handing off a task',
  message_agent: 'messaging another bot',
  cronjob_manage: 'updating a scheduled job',
  memory: 'updating memory',
  todo: 'updating tasks',
  todo_list: 'updating tasks',
  session_search: 'searching past chats',
  skill_view: 'reading a skill',
  skills_list: 'looking through skills',
  skill_manage: 'updating a skill',
  tool_describe: 'checking tool instructions',
  hermes_tool_search: 'finding the right tool',
  clarify: 'asking you something',
  // OpenClaw's own tools.
  exec: 'running a command',
  process: 'checking a background task',
  apply_patch: 'editing files',
  web_fetch: 'reading a page',
  browser: 'using the browser',
  canvas: 'updating the canvas',
  nodes: 'using a connected device',
  message: 'sending a message',
  cron: 'updating scheduled jobs',
  gateway: 'checking the gateway',
  image: 'looking at an image',
  pdf: 'reading a PDF',
  tts: 'recording audio',
  music_generate: 'making music',
  memory_search: 'searching memory',
  memory_get: 'reading memory',
  agents_list: 'looking through agents',
  sessions_list: 'looking through chats',
  sessions_history: 'reading a past chat',
  sessions_send: 'messaging another chat',
  sessions_spawn: 'starting a helper',
  sessions_yield: 'waiting for a helper',
  session_status: 'checking this chat',
  subagents: 'checking on helpers',
  update_plan: 'updating the plan',
  run_command: 'running a command',
  list_files: 'looking through files',
  fetch_page: 'reading a page',
  ask_person: 'asking you something',
  askuserquestion: 'asking you something',
  remember: 'saving a note',
  forget: 'removing a note',
  use_skill: 'using a skill',
  read_skill_file: 'reading a file of a skill',
  save_skill: 'saving a skill',
  search_chats: 'searching its chats',
  read_chat: 'reading an earlier chat',
  schedule_list: 'checking its schedules',
  schedule_add: 'adding a schedule',
  schedule_remove: 'deleting a schedule',
}

// Hermes names first, then OpenClaw's.
const fileVerbs: Record<string, string> = {
  read_file: 'reading',
  write_file: 'writing',
  patch: 'editing',
  read: 'reading',
  write: 'writing',
  edit: 'editing',
  edit_file: 'editing',
}

function argumentsOf(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string') return record(raw)
  if (!raw || raw.length > 64_000) return {}
  try {
    return record(JSON.parse(raw))
  } catch {
    // A gateway preview may be free text or incomplete JSON.
    return {}
  }
}

const sensitive =
  /(?:^|[._-])sk-|gh[pousr]_|github_pat_|AIza|bearer|password|secret|token|api[_-]?key|[a-z0-9]{24,}/i

function fileSubject(args: Record<string, unknown>) {
  const path = string(args.path ?? args.file ?? args.file_path).replace(/^[a-z]:[\\/]/i, '')
  const file = path.split(/[\\/]/).at(-1)?.trim() ?? ''
  if (
    /^\/\/|[:?#=\p{C}]/u.test(path) ||
    !/^[\p{L}\p{N}_. ()-]{1,36}$/u.test(file) ||
    !/[\p{L}\p{N}]/u.test(file) ||
    sensitive.test(file)
  )
    return 'a file'
  return file
}

export function toolPhrase(call: Pick<Message, 'name' | 'args'>): string {
  let tool = (call.name ?? '').replace(/^functions\./, '').toLowerCase()
  let args: unknown = call.args
  if (tool === 'tool_call') {
    const { calls } = argumentsOf(args)
    if (!Array.isArray(calls) || !calls.length) return 'using a tool'
    if (calls.length > 1) return 'running ' + calls.length + ' tools'
    const inner = record(calls[0])
    tool = string(inner.name)
      .replace(/^functions\./, '')
      .toLowerCase()
    args = inner.arguments
  }
  if (Object.hasOwn(phrases, tool)) return phrases[tool]
  const verb = Object.hasOwn(fileVerbs, tool) ? fileVerbs[tool] : undefined
  if (verb) {
    return verb + ' ' + fileSubject(argumentsOf(args))
  }
  if (/^mcp_[a-z0-9_-]+$/.test(tool) && !sensitive.test(tool)) {
    const [server, ...words] = tool.slice(4).split(/[_-]+/).filter(Boolean)
    if (words[0] === server) words.shift()
    const name = [server, ...words].join(' ')
    if (name && name.length <= 36) return 'using ' + name
  }
  return 'using a tool'
}
