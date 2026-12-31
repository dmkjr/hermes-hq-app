import type { Message, Question } from './types'
import { redactPrivate } from './notificationPreview'
import { millis } from './identity'
import { cardsFor, clarifyQuestions, jsonRecord, questionId, words } from './chatCards'
import { approvalCard, cardChoices, scheduleTitle } from './approvalCard'

// Hermes carries the explanation in the question itself. Keep the original
// untouched for matching, replay, receipts and the answer channel.
export function questionParts(text: string) {
  const parts = text.split(/\r?\n\r?\n/).map(part => part.trim()).filter(Boolean)
  if (parts.length < 2 || parts[0] === parts.at(-1)) return { title: text }
  return { context: parts.slice(0, -1).join('\n\n'), title: parts.at(-1)! }
}

export function hasQuestionContext(q: Question) {
  return !!(q.detail || q.toolExplanation) || promptQuestions(q).every(text => !!questionParts(text).context)
}

export function presentQuestion(q: Question, payload: Record<string, unknown>): Question {
  if (q.type === 'approval') {
    const p = payload
    const approvalId = q.rpc ? (typeof p.request_id === 'string' ? p.request_id : '') : q.id
    const offered = p.choices === undefined ? ['once', 'deny'] : p.choices
    const card = approvalCard(p)
    const heading = scheduleTitle(card)
    return {
      ...q, approvalId: approvalId || undefined, approval: card,
      // A schedule card's command is only a placeholder. Its description is the job.
      ...(heading ? { title: heading, detail: typeof p.description === 'string' ? p.description.trim() || undefined : undefined } : {}),
      choices: approvalId.trim() && Array.isArray(offered) ? cardChoices(card, offered) : [],
      context: JSON.stringify([p.request_id, p.kind, p.path, p.access, p.host, p.risk, p.tool_name,
        p.pattern, p.pattern_key, p.pattern_keys, p.label, p.command, p.edit, p.description, p.reason, p.smart_denied,
        p.approval_kind, p.jobs, p.effect, p.why, p.runs_on, p.boundary, p.rule_proposal]),
    }
  }
  if (q.type !== 'clarify') return q
  const questions = promptQuestions(q)
  // Limit the request itself to public explanation fields. The separate tool must match below.
  const detail = [payload.reason, payload.description, payload.explanation]
    .map(value => typeof value === 'string' ? redactPrivate(value).trim() : '')
    .find(text => text && !questions.includes(text))
  const request = { ...q, detail }
  return hasQuestionContext(request) ? request : { ...request, minimized: true }
}

// The request and tool have different IDs. Accept only the public context
// on a single matching, still-running clarify call from this turn.
export function withToolExplanation(q: Question, rows: Message[], run?: string): Question {
  if (q.type !== 'clarify' || hasQuestionContext(q)) return q
  const questions = promptQuestions(q)
  const matches = []
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]
    if (row.role === 'user' && !row.delivery) break
    if (row.role !== 'tool' || !row.pending || row.name !== 'clarify' || (run && row.run !== run)) continue
    const args = jsonRecord(row.args)
    const items = clarifyQuestions(args)
    if ((questions.length === 1 && items.includes(questions[0])) ||
        (items.length === questions.length && items.every((text, i) => text === questions[i]))) {
      matches.push(typeof args.context === 'string' ? args.context.trim() : '')
    }
  }
  const [context] = matches
  if (matches.length !== 1 || !context || questions.includes(context)) return q
  return { ...q, toolExplanation: redactPrivate(context), minimized: false }
}

// Only the request is compared. A user's draft is never part of a review,
// a gateway parameter, an on-disk preference or an error message.
export function promptReview(q: Question) {
  return JSON.stringify([
    q.id,
    q.type,
    q.generation,
    !!q.rpc,
    q.title,
    q.detail || '',
    q.choices ?? [],
    !!q.multi,
    q.questions,
    q.targets,
    !!q.reasonAllowed,
    q.context,
    q.protectedKind,q.site,q.recommended,
    ...(q.vaultOrigin || q.onePasswordUnlock ? [q.vaultOrigin,q.onePasswordUnlock] : []),
    ...(q.notes ? [q.notes] : []),
  ])
}

export function restoreQuestion(prior: Question | undefined, next: Question): Question {
  // An update to the same connection card keeps the size the person chose.
  if (prior?.operation && next.operation && prior.id === next.id) return { ...next, minimized: prior.minimized }
  if (!prior || prior.toolExplanation !== next.toolExplanation || promptReview(prior) !== promptReview(next)) return next
  return {
    ...next,
    expiresAt: prior.expiresAt ? Math.min(prior.expiresAt, next.expiresAt ?? Infinity) : next.expiresAt,
    minimized: prior.frame === next.frame || next.type === 'clarify' ? prior.minimized : false,
    locked: next.locked??prior.locked,
    draft: next.type === 'clarify' || next.reasonAllowed ? prior.draft : undefined,
  }
}
export function promptDeadline(p: Record<string, unknown>, now = Date.now()) {
  const absolute = millis(p.deadline_at ?? p.expires_at)
  if (absolute > 0) return absolute
  if (typeof p.remaining_s === 'number' && Number.isFinite(p.remaining_s))
    return now + Math.max(0, p.remaining_s) * 1000
  const seconds = p.timeout_s
  if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0)
    return (millis(p.created_at) || now) + seconds * 1000
}

export function promptReceiptId(q:Question) {
  return 'request:'+JSON.stringify([q.id,q.generation,q.type])
}
export function readableChoice(value?:string|null){
  if(value===null)return 'Skipped'
  if(!value)return ''
  try{
    const selected=JSON.parse(value)
    if(Array.isArray(selected)&&selected.every(v=>typeof v==='string'))return selected.join(', ')
  }catch{/* a typed answer */}
  return value
}
function promptQuestions(q: Question) {
  return q.questions?.length ? q.questions.map(item => item.question.trim()) : [q.title.trim()]
}

// The request ID belongs to the viewer. Only a matching pending tool can
// identify the same question when its result arrives in the transcript.
export function pendingClarifyCall(rows: Message[], q: Question) {
  const questions = promptQuestions(q)
  const matching = rows.filter(row => {
    if (!row.pending || row.name !== 'clarify' || !row.callId) return false
    const items = clarifyQuestions(jsonRecord(row.args))
    return !items.length || (!q.rpc && items.includes(questions[0])) ||
      (items.length === questions.length && items.every((s, i) => s === questions[i]))
  })
  return matching.length === 1 ? matching[0].callId : undefined
}
export function outcome(q:Question,answer:import('./types').Ops['answer'][0], time=Date.now()):import('./types').Message|undefined{
  // Never include credentials, connection targets, denial reasons or commands
  // in the transcript, export, preview or encrypted receipt.
  if(q.type!=='approval' && q.type!=='clarify')return
  const id=promptReceiptId(q)
  if(q.type==='approval'){
    const labels:Record<string,string>={once:'Approved once',session:'Approved for this session',always:'Always allowed',deny:'Denied'}
    return {id,time,role:'note',text:q.rpc&&!q.settled?'Response sent · Awaiting confirmation':(labels[answer.value]??'Decision sent'),protectedTurn:true}
  }
  if (answer.dismiss) {
    const questions = promptQuestions(q)
    const result = questions.map((question, i) => {
      const qid = q.questions?.[i]?.qid
      const saved = qid && Object.hasOwn(q.locked ?? {}, qid) ? readableChoice(q.locked![qid]) : ''
      return saved ? question + '\n' + saved + ' · Saved' : question
    }).join('\n\n')
    const call = answer.dismissedCall
    const callId = typeof call === 'string' && call.length <= 512 ? call : undefined
    return { id, time, role: 'note', text: 'Dismissed', result, protectedTurn: true,
      questionDismissed: true, dismissedCall: { id: callId, question: questionId(questions) } }
  }
  const value=(qid:string)=>Object.hasOwn(q.locked??{},qid)?q.locked![qid]:answer.answers?.[qid]
  const lines=q.questions?.length?q.questions.map(item=>[item.question,readableChoice(value(item.qid))]).filter(([,a])=>!!a):[[q.title,readableChoice(answer.value)]]
  return {id,time,role:'note',text:q.rpc && !answer.lock?'Answers sent':'Answered',
    result:lines.map(([question,reply])=>question+'\n'+reply).join('\n\n'),protectedTurn:true}
}
export function insertReceipt(rows:import('./types').Message[],message:import('./types').Message,anchor?:string){
  const at=rows.findIndex(r=>r.id===message.id)
  if(at>=0)return rows.with(at,message)
  const origin=anchor?rows.findIndex(r=>r.id===anchor):-1
  const later=rows.findIndex((r,i)=>i>origin && r.time>message.time)
  let pos=origin>=0?origin+1:later<0?rows.length:later
  while(rows[pos]?.id.startsWith('request:') && rows[pos].time<=message.time)pos++
  return [...rows.slice(0,pos),message,...rows.slice(pos)]
}

export const bareChoice=(label:string)=>label.replace(/\s*\(Recommended\)$/,'').trim()
export function clarifyLocks(input:unknown):Record<string,string|null>{
  if(!input || typeof input!=='object' || Array.isArray(input))return {}
  return Object.fromEntries(Object.entries(input).map(([key,a])=>[key,a===null||typeof a==='string'?a:JSON.stringify(a)]))
}
export function dismissedTools(rows: Message[]) {
  const dismissed = new Set<Message>()
  const remaining = new Map<Message, string[]>()
  for (const [i, receipt] of rows.entries()) {
    const call = receipt.dismissedCall
    if (!call) continue
    // The request can sit among parallel tool calls. Without a call ID
    // (e.g. after reconnecting), only consider the adjacent result.
    for (const step of [1, -1]) {
      let j = i + step
      while (rows[j]?.id.startsWith('request:') ||
        (call.id && rows[j]?.role === 'tool' && rows[j].callId !== call.id)) j += step
      const tool = rows[j]
      if (tool?.role !== 'tool' || tool.name !== 'clarify' || tool.toolFailed || dismissed.has(tool)) continue
      if (call.id && tool.callId !== call.id) continue
      if (!call.id) {
        const result = jsonRecord(tool.result)
        if (result.timed_out || /^(?:expired|timeout|timed_out)$/.test(String(result.outcome ?? result.status))) continue
      }
      const [card] = cardsFor(tool)
      if (tool.pending && call.id) {
        dismissed.add(tool)
        break
      }
      if (!card || card.readOnly) continue
      if (card.fixedId === call.question) {
        dismissed.add(tool)
        break
      }
      // A gateway may ask one question at a time, then return one tool
      // result for all of them. Account for each unanswered part just once.
      const open = remaining.get(tool) ?? words(card.data.questions).map(q => questionId([q]))
      const at = open.indexOf(call.question)
      if (at < 0) continue
      open.splice(at, 1)
      if (!open.length) dismissed.add(tool)
      else remaining.set(tool, open)
      break
    }
  }
  return dismissed
}
export function visibleQuestions(rows:Message[],prompts:Question[]){
  const q=prompts[0]
  const asking = q?.type === 'clarify' && (!q.minimized || !hasQuestionContext(q))
  const dismissed = dismissedTools(rows)
  if (!asking && !dismissed.size) return rows
  return rows.filter(m => {
    if (m.role !== 'tool') return true
    if (asking && m.pending && /^(?:clarify|ask_user|ask_user_question)$/.test(m.name || '')) return false
    return !dismissed.has(m)
  })
}

export const explainFirst = 'Please explain the context and options in chat first before asking me to choose.'

/** Whether dismissing a set of questions drops something the person already chose or typed. One question never asks. */
export function losesAnswers(q: Pick<Question, 'questions' | 'locked'>, draft: Pick<NonNullable<Question['draft']>, 'answers' | 'picks'>) {
  return (q.questions?.length ?? 0) > 1 && q.questions!.some(({ qid }) =>
    Object.hasOwn(q.locked ?? {}, qid) || !!draft.answers[qid]?.trim() || !!draft.picks[qid]?.length)
}
