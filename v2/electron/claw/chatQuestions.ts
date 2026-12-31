import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { record, string } from '../../src/shared/identity'
import { bareChoice, promptReview } from '../../src/shared/questions'
import type { Ops, Question } from '../../src/shared/types'
import { validKey, type Data } from './fields'

type Chat = { sid: string; profile: string; sessionId?: string; generation: number; readonly?: string }
type Entry = { question: Question; source: Data; sending?: boolean }
type Answer = Ops['answer'][0]
const changed = 'This question changed. Refresh the chat and review it again.'
const unwrap = (row: Data) => (typeof row.question === 'object' ? record(row.question) : row)
const fullForm = (item: Data) =>
  item.isSecret ||
  item.secretStore ||
  item.secretStoreExisting ||
  item.resource ||
  string(item.presentation).toLowerCase() === 'form'

// Only the public labels enter chat, never option values, defaults or private inputs.
// Forms and resource pickers stay in the existing Questions screen.
function display(source: Data, chat: Chat): Question | undefined {
  const { id, sessionKey, sessionId, agentId, questions, expiresAtMs } = source
  if (
    !validKey(string(id)) ||
    sessionKey !== chat.sid ||
    (agentId && agentId !== chat.profile) ||
    (sessionId && sessionId !== chat.sessionId) ||
    (source.status && source.status !== 'pending') ||
    (expiresAtMs != null &&
      (typeof expiresAtMs !== 'number' || !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now())) ||
    fullForm(source) ||
    !Array.isArray(questions) ||
    !questions.length
  )
    return
  const items: NonNullable<Question['questions']> = []
  const ids = new Set<string>()
  for (const raw of questions) {
    const item = record(raw)
    const qid = string(item.questionId)
    if (
      !validKey(qid) ||
      qid in Object.prototype ||
      ids.has(qid) ||
      !string(item.question).trim() ||
      fullForm(item) ||
      item.answerFormat === 'lines' ||
      (item.options != null && !Array.isArray(item.options))
    )
      return
    ids.add(qid)
    const choices = (Array.isArray(item.options) ? item.options : []).map((o) =>
      string(record(o).label).trim(),
    )
    const labels = choices.map(bareChoice)
    if (labels.includes('') || new Set(labels).size !== choices.length) return
    items.push({
      qid,
      question: [string(item.header), string(item.question)].filter(Boolean).join('\n\n'),
      choices,
      multi_select: item.multiSelect === true && !!choices.length,
      closed: !!choices.length && item.isOther !== true,
      optional: item.allowEmpty === true,
    })
  }
  return {
    id: 'ocq:' + id,
    type: 'clarify',
    title: items[0].question,
    questions: items,
    rpc: true,
    generation: chat.generation,
    expiresAt: typeof expiresAtMs === 'number' ? expiresAtMs : undefined,
    frame: randomUUID(),
  }
}

function answerPayload(entry: Entry, input: Answer) {
  const { source, question } = entry
  if (input.dismiss) return { id: source.id, cancel: true }
  const answers = question.questions!.map((item, index) => {
    const raw = record((source.questions as unknown[])[index])
    const value = input.answers?.[item.qid]
    let selected: unknown = value ? [value] : []
    if (item.multi_select && value) {
      try {
        selected = JSON.parse(value)
      } catch {
        throw Error(changed)
      }
    }
    if (!Array.isArray(selected) || (!item.optional && !selected.length))
      throw Error('Complete each required answer.')
    const values = selected.map((answer: unknown) => {
      if (typeof answer !== 'string' || !answer.trim()) throw Error('Complete each required answer.')
      const i = item.choices?.findIndex((label) => bareChoice(label) === answer) ?? -1
      if (i < 0) {
        if (item.closed) throw Error('Choose one of the listed answers.')
        return answer.trim()
      }
      const option = record((raw.options as unknown[])[i])
      return string(option.value) || string(option.label)
    })
    return [item.qid, values]
  })
  return { id: source.id, answers: { answers: Object.fromEntries(answers) } }
}

export class ChatQuestions {
  private entries = new Map<string, Entry>()
  private restoring?: Set<string>

  constructor(
    private chat: Chat,
    private request: (method: string, params: Data) => Promise<Data>,
    private can: (method: string) => boolean,
    private show: (question: Question) => void,
    /** `replied` when the person wrote a message instead of using the card. */
    private remove: (id: string, replied: boolean) => void,
    private listCached?: () => Promise<Data>,
    private onResolved?: () => void,
  ) {}

  clear() {
    this.restoring = undefined
    this.entries.clear()
  }

  prompts() {
    return [...this.entries.values()]
      .map((e) => e.question)
      .filter((q) => !q.expiresAt || q.expiresAt > Date.now())
  }

  private drop(id: string, replied = false) {
    if (this.entries.delete(id)) this.remove('ocq:' + id, replied)
  }

  event(name: string, payload: Data) {
    const row = unwrap(payload)
    const id = string(row.id || payload.id)
    if (
      !id ||
      [row, payload].some(
        (d) =>
          (d.sessionKey && d.sessionKey !== this.chat.sid) ||
          (d.sessionId && d.sessionId !== this.chat.sessionId) ||
          (d.agentId && d.agentId !== this.chat.profile),
      )
    )
      return
    const source = { ...row, sessionKey: row.sessionKey || payload.sessionKey }
    if (name === 'question.requested' && source.sessionKey !== this.chat.sid) return
    // A resolution can have only an ID. It still supersedes an in-flight list.
    this.restoring?.add(id)
    if (name !== 'question.requested' || !this.can('question.resolve')) return this.drop(id, payload.replied === true)
    const question = display(source, this.chat)
    if (!question) return this.drop(id)
    const old = this.entries.get(id)
    if (old && isDeepStrictEqual(old.source, source)) return
    this.entries.set(id, { source, question })
    this.show(question)
  }

  private async list(fresh = false) {
    const result = !fresh && this.listCached ? await this.listCached() : await this.request('question.list', {})
    const rows = result.questions ?? result.items
    if (!Array.isArray(rows)) throw Error(changed)
    return rows.map((row) => unwrap(record(row)))
  }

  async restore() {
    if (!this.can('question.list') || !this.can('question.resolve')) return
    const touched = (this.restoring = new Set<string>())
    let rows: Data[]
    try {
      rows = await this.list()
      if (touched !== this.restoring || !this.can('question.resolve')) return
    } finally {
      if (this.restoring === touched) this.restoring = undefined
    }
    const active = new Set(touched)
    for (const row of rows) {
      if (row.sessionKey !== this.chat.sid || touched.has(string(row.id))) continue
      active.add(string(row.id))
      this.event('question.requested', row)
    }
    for (const id of this.entries.keys()) if (!active.has(id)) this.drop(id)
  }

  async answer(input: Answer) {
    const id = input.id.slice(4)
    const entry = this.entries.get(id)
    if (
      !entry ||
      entry.sending ||
      input.lock ||
      !input.rpc ||
      input.type !== 'clarify' ||
      input.id !== entry.question.id ||
      input.frame !== entry.question.frame ||
      input.review !== promptReview(entry.question) ||
      input.generation !== entry.question.generation ||
      input.profile !== this.chat.profile ||
      input.sid !== this.chat.sid ||
      !this.can('question.resolve')
    )
      throw Error(changed)
    const params = answerPayload(entry, input)
    entry.sending = true
    try {
      const latest = this.can('question.get')
        ? unwrap(await this.request('question.get', { id }))
        : this.can('question.list')
          ? (await this.list(true)).find((row) => row.id === id)
          : entry.source
      if (
        this.entries.get(id) !== entry ||
        !latest ||
        !this.can('question.resolve') ||
        !display(latest, this.chat) ||
        !isDeepStrictEqual(latest.questions, entry.source.questions) ||
        latest.id !== id ||
        latest.presentation !== entry.source.presentation ||
        latest.agentId !== entry.source.agentId ||
        latest.sessionId !== entry.source.sessionId ||
        latest.sessionKey !== entry.source.sessionKey ||
        (entry.question.expiresAt && entry.question.expiresAt <= Date.now())
      )
        throw Error(changed)
      const result = await this.request('question.resolve', params)
      if (result.ok === false || result.applied === false || result.error || (result.id && result.id !== id))
        throw Error(changed)
      if (this.entries.get(id) === entry) this.entries.delete(id)
      this.restoring?.add(id)
      this.onResolved?.()
      return { question: entry.question }
    } finally {
      entry.sending = false
    }
  }
}
