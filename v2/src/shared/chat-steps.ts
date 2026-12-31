import {combineEdits,editTools as edits} from './changedFiles'
import type { Message } from './types'
import { cardsFor, cardTool, jsonRecord, type Card } from './chatCards'
import { toolPhrase } from './tool-phrase'
import { withoutImageEcho } from './generatedImage'
import { savedJob, type SavedJob } from './jobExtras'
import { videoTools } from './generatedVideo'
import { uiText } from './localization'

export type Chunk = {
  activity?: Chunk[]
  title?:string
  id: string
  /** What the drawn row is known by, when that outlives the message's ID. */
  shown?: string
  cards?: Card[]
  source?: Message
  tools?: Message[]
  notes?: Message[]
  message?: Message
  /** Jobs this reply saved without asking. They stay visible when its steps are folded or hidden. */
  saved?: SavedJob[]
  join: boolean
}

const quietTools = new Set(['todo', 'todo_list', 'react_to_message'])
const boundaries = new Set(['tasks_complete', 'send_message', 'send_bot_message'])
// Only omit a whole stock line when the corresponding result actually draws.
// Limits and phrases match DraftCards, AskCards and MessageAlertCards on iOS.
const draftLead =
  /^(?:(?:your|the|a) )?(?:draft|message)(?: is|'s)? ready(?: (?:to|for(?: your)?) review)?[.!]?$/
const draftReady =
  /^(?:your|the) (?:(?:revised|updated|new|corrected) )?(?:[a-z0-9][a-z0-9&/-]{0,18}(?: [a-z0-9&/-]{1,12})? )?(?:draft|text|message|email|reply|note)(?: (?:for|to) [^.!?]{1,60})? is ready(?: (?:to|for) (?:review|send|sending|your (?:review|approval)))?[.!]?$/
const unsent = /(?:^| )nothing(?:'s| has) been sent(?: yet)?[.!]?$/
const askReady =
  /^(?:(?:the|your) (?:approval|decision|ask|action|confirmation) card is ready(?: (?:above|below|for review|to review))?|waiting (?:on you|for your (?:approval|answer|reply|call|confirmation))|let me know (?:how you(?:'d| would) like to proceed|what you(?:'d| would) like (?:me )?to do))[.!]?$/
const alertReady =
  /^(?:(?:here(?:'s| is)|i(?:'ve| have)? (?:shown|posted|shared|surfaced)) (?:the|a|your) (?:new )?(?:(?:slack|discord|gmail|email|calendar|github|linear|sentry|message|channel|dm) )?(?:notification|alert|message|update)(?: (?:above|below))?|new (?:(?:slack|email|gmail|calendar|github|discord|linear|sentry) )?(?:notification|alert|message))[.!]?$/

function repeatsCard(m: Message, group: Chunk | undefined, options: Options) {
  const tool = group?.source
  if (!tool || tool.role !== 'tool' || !group.cards || (tool.run && m.run && tool.run !== m.run)) return false
  if (options.day && m.time && tool.time && options.day(m.time) !== options.day(tool.time)) return false
  const raw = m.text.trim()
  if (raw.length > 140 || /[\r\n`]|https?:\/\//i.test(raw)) return false
  const line = raw.toLowerCase().replace(/\s+/g, ' ').replaceAll('’', "'")
  return group.cards.some(({ kind }) => {
    if (kind === 'draft') {
      const lead = line.replace(unsent, '')
      return !lead || draftLead.test(lead) || draftReady.test(lead)
    }
    if (kind === 'ask') return raw.length <= 90 && askReady.test(line)
    return kind === 'alert' && raw.length <= 100 && alertReady.test(line)
  })
}

// show_first asks the model to explain before retrying. Keep the original
// failure in Tool Calls, but omit this internal retry from chat.
const contextHold = 'Context not shown yet. Always give brief context in chat before asking a question'
export function quietStep(m: Message) {
  if (m.name === 'clarify' && m.toolFailed && !m.pending && !m.stopped) {
    const error = jsonRecord(m.result).error ?? m.result
    return typeof error === 'string' && error.startsWith(contextHold)
  }
  return !m.toolFailed && !m.stopped && quietTools.has(m.name || '')
}
function eligible(m: Message) {
  return (
    m.role === 'assistant' &&
    !m.pending &&
    !m.author &&
    !m.files?.length &&
    !m.protectedTurn &&
    !m.reaction &&
    !m.reactions?.length &&
    !m.update &&
    !!m.text.trim() &&
    m.text.trim().length <= 600 &&
    !/(?:MEDIA:|!\[.*?\]\(|```|~~~)/.test(m.text)
  )
}
type Options = {
  layout?: 'line' | 'bottom' | 'header' | 'rows' | 'bubbles'
  reveal?: boolean
  showCards?: boolean
  changes?: 'folded' | 'expanded' | 'hidden'
  busy?: boolean
  day?: (time: number) => string
}

// Keep the original rows for the inspector, search and copy. Identify settled
// narration by a later answer AND a meaningful step in between, in the same turn.
function folded(rows: Message[], activeRun: string | undefined, options: Options) {
  const result = new Map<Message, Message[]>()
  if (options.reveal || !['line', 'bottom'].includes(options.layout || 'line')) return result
  let answer: Message | undefined, step: Message | undefined
  let active = options.busy
  for (let i = rows.length - 1; i >= 0; i--) {
    const m = rows[i]
    if (m.role === 'tool' && quietStep(m)) continue
    if (
      answer &&
      ((m.run && answer.run && m.run !== answer.run) ||
        (m.time && answer.time && options.day && options.day(m.time) !== options.day(answer.time)))
    ) {
      answer = step = undefined
    }
    if (
      m.role === 'user' ||
      m.role === 'note' ||
      m.role === 'error' ||
      m.author ||
      m.update ||
      (m.role==='assistant' && cardsFor(m).length>0) ||
      m.pending ||
      m.delivery ||
      m.stopped ||
      m.toolFailed ||
      (m.run && m.run === activeRun) ||
      (m.role === 'tool' && ((cardTool(m.name) && !edits.has(m.name || '')) || boundaries.has(m.name || '')))
    ) {
      if (m.role === 'user' && !m.delivery) active = false
      answer = step = undefined
      continue
    }
    if (active) continue
    if (m.role === 'tool') {
      if (answer) step = m
    } else if (step && answer && eligible(m) && (!m.run || !step.run || m.run === step.run)) {
      const notes = result.get(step) || []
      notes.unshift(m)
      result.set(step, notes)
    } else if (m.text.trim() || m.files?.length) {
      step = undefined
      answer = m
    }
  }
  return result
}

/**
 * A message to one of HQ's own Bots looks like any other while it is on its way, so nothing moves when it arrives. Only
 * those carry their own id as `run` that early.
 */
const settled = (m: Message) => !m.delivery || (m.delivery === 'sending' && m.run === m.id)

export function joinsPrevious(m: Message, last?: Message) {
  return (
    !!last &&
    m.role === last.role &&
    m.author === last.author &&
    m.authorID === last.authorID &&
    !m.sourceLine && !last.sourceLine && !m.replyContext && !last.replyContext &&
    !m.decision && !last.decision && settled(m) && settled(last) &&
    !last.reaction &&
    !last.reactions?.length &&
    !m.reaction &&
    !m.reactions?.length &&
    !last.update &&
    !m.update &&
    m.time >= last.time &&
    m.time - last.time < 5 * 60 * 1000
  )
}

/** Thinking of HQ's own Bots, which is always shown folded. */
const ownThought = (m: Message) => !!m.thought && /^(?:entry:claw:|reasoning\.delta-)/.test(m.id)
/** A step that ran tools without a word. What the Bot thought still has a line. */
export const onlyThought = (m: Message) => m.role === 'assistant' && ownThought(m) && !m.text.trim() && !m.files?.length

export function chunks(rows: Message[], showSteps: boolean, activeRun?: string, options: Options = {}) {
  const groups: Chunk[] = []
  const live: Message[] = []
  const turns = new Map<string, Chunk>()
  const notes = showSteps ? folded(rows, activeRun, options) : new Map<Message, Message[]>()
  const tucked = new Set([...notes.values()].flat())
  let stored: Chunk | undefined
  let last: Message | undefined
  const latestDeck = rows.findLast((m) => m.name === 'proactive_task_deck' && cardsFor(m).length)
  let changed:Chunk|undefined
  const finishFiles=()=>{
    if(!changed)return
    groups.push({...changed,cards:combineEdits(changed.cards!)})
    changed=undefined
  }
  let saved: SavedJob[] = []
  const finishJobs = () => {
    const at = groups.length - 1
    if (saved.length && at >= 0) groups[at].saved = [...(groups[at].saved ?? []), ...saved]
    saved = []
  }
  // One line for the thinking of all steps up to the next words, not a line for each.
  let thinking: Chunk | undefined
  const imageAliases = new Set<string>()
  // Revise the visible receipt within this reply. Leave the original
  // tool rows intact for the inspector, and keep closure decisions separate.
  const added = new Map<string, { cards: Card[]; index: number }>()
  let taskRun: string | undefined
  let imageRun: string | undefined
  // A reply of HQ's own Bots goes on below a message it took up, and so do its steps.
  const taken = rows.findLastIndex((row) => row.taken)
  for (const [at, row] of rows.entries()) {
    if (row.taken) turns.clear()
    if (row.role === 'user' || row.role === 'error' || row.update || row.author ||
        (taskRun && row.run && taskRun !== row.run)) {
      added.clear()
      taskRun = undefined
    }
    if (row.role === 'user') finishJobs()
    const job = savedJob(row)
    if (job && !saved.some((other) => other.id === job.id)) saved.push(job)
    if (row.role === 'user' || row.role === 'error' || row.author || row.update || row.decision ||
        (imageRun && row.run && row.run !== imageRun)) {
      imageAliases.clear()
      imageRun = undefined
    }
    const m = withoutImageEcho(row, imageAliases)
    if (!m) continue
    if(changed&&(m.role==='user'||m.update||m.decision||m.author||m.role==='error'||
       (m.run&&changed.source?.run&&m.run!==changed.source.run)))finishFiles()
    if (onlyThought(m) || (tucked.has(m) && ownThought(m))) {
      const open: Chunk | undefined = thinking?.message?.run === m.run ? thinking : undefined
      if (open) open.message = { ...m, text: '', thought: open.message!.thought + '\n\n' + m.thought }
      else groups.push((thinking = { id: m.id, message: { ...m, text: '' }, join: false }))
      last = m
      continue
    }
    if (tucked.has(m)) continue
    if (m.role !== 'tool') thinking = undefined
    if(m.role!=='tool' && options.showCards!==false && !options.reveal && !m.pending && !(activeRun && m.run===activeRun) && !m.commentary){
      const cards=cardsFor(m)
      if(cards.length) {
        const i=groups.length
        const prior=groups[i-1]
        const repeated=prior?.source?.update?.kind==='job' && cards.every(c=>prior.cards?.some(other=>other.body===c.body && other.title===c.title))
        if(repeated) groups[i-1]={id:prior.source!.id,message:{...prior.source!,update:{...prior.source!.update!,question:false}},join:false}
        groups.push({id:'alert:'+m.id,cards,source:m,join:false})
        last=m
        stored=undefined
        continue
      }
    }
    if (m.role === 'tool') {
      let cards =
        (edits.has(m.name || '') ? (m.run && m.run === activeRun) : options.showCards === false)
          ? []
          : cardsFor(m).filter((c) => {
              if (c.kind === 'proactive' || c.kind === 'suggestionPreview') return latestDeck === m
              if (c.kind === 'files') return options.changes !== 'hidden'
              return true
            })
      if (cards.length && !options.reveal && m.name === 'tasks_add') {
        taskRun = m.run ?? taskRun
        cards.forEach((card,index) => {
          if (card.key) added.set(card.key, {cards,index})
        })
      }
      if (cards.length && !options.reveal && m.name === 'tasks_update') {
        cards = cards.filter(card => {
          const slot = card.key && added.get(card.key)
          if (!slot || card.data.closure || card.data.undo) return true
          const prior = slot.cards[slot.index]
          if (typeof prior.data.rev === 'number' && typeof card.data.rev === 'number' &&
              prior.data.rev > card.data.rev) return false
          slot.cards[slot.index] = { ...card, overline: prior.overline }
          return false
        })
        if (!cards.length) continue
      }
      if (cards.length) {
        for (const card of cards) {
          const made = card.image ?? card.video
          if (made?.source) {
            imageRun = m.run ?? imageRun
            for (const alias of made.aliases) imageAliases.add(alias)
          }
        }
        if(cards.every(c=>c.kind==='files')&&!options.reveal){
          changed??={id:'changes:'+m.id,source:m,cards:[],join:false}
          changed.cards!.push(...cards)
        }else groups.push({ id: 'card:' + m.id, cards, source: m, join: false })
        last = m
        if (!cards.some((c) => c.kind === 'files')) {
          stored = undefined
          continue
        }
      }
      if (!showSteps || quietStep(m)) continue
      if (activeRun && m.run === activeRun && (at > taken || m.pending)) {
        live.push(m)
        continue
      }
      let group = m.run ? turns.get(m.run) : stored
      if (!group) {
        group = { id: m.id, tools: [], join: false }
        groups.push(group)
        if (m.run) turns.set(m.run, group)
        else stored = group
      }
      group.tools!.push(m)
      const comments = notes.get(m)
      if (comments) group.notes = [...(group.notes ?? []), ...comments]
    } else {
      if (m.role !== 'assistant' || m.author || m.update) stored = undefined
      groups.push({ id: m.id, message: m, join: joinsPrevious(m, last) })
    }
    last = m
  }
  if(!options.busy||activeRun&&changed?.source?.run&&activeRun!==changed.source.run)finishFiles()
  if (!options.busy || groups.at(-1)?.message?.role !== 'user') finishJobs()
  const visible = groups.filter(({ message: m, saved }, i) => {
    if (
      !m ||
      saved ||
      !eligible(m) ||
      m.stopped ||
      m.delivery ||
      m.replyContext ||
      m.sourceLine ||
      m.fallback ||
      (activeRun && activeRun === m.run)
    )
      return true
    return !repeatsCard(m, groups[i - 1], options) && !repeatsCard(m, groups[i + 1], options)
  })
  return { groups: options.reveal ? visible : quietHistory(visible, options, rows, activeRun), live }
}

function botDelivery(m?: Message) {
  return m?.role === 'assistant' && m.author && m.protectedTurn && !m.roomThread
}

function addressesBot(text: string, sender: Message) {
  const opening = text.slice(0, 200).toLowerCase().replace(/[*_`]/g, '').trim()
  if (
    /\b(?:no user[- ]facing|staying silent for (?:the )?(?:owner|user)|(?:not|won['’]?t) (?:writing|messaging|replying|responding|notifying|pinging) (?:to )?(?:the )?(?:owner|user))\b/.test(
      opening,
    )
  )
    return true
  const greeting = opening.replace(
    /^(?:hi|hey|hello|thanks|thank you|understood|got it|noted|ok|okay|confirmed|acknowledged|agreed|received|copy that|roger)[,\s]+/,
    '',
  )
  return [sender.author, sender.authorID, sender.update?.deliveryTarget].some((value) => {
    const name = value?.toLowerCase().replace(/^@/, '')
    if (!name || name.length < 2) return false
    const rest = greeting.replace(/^@/, '')
    return rest.startsWith(name) && /^(?:\s*[,:.!?—–]|\s*-\s|$)/.test(rest.slice(name.length))
  })
}

// A process completing can wake the bot repeatedly. Keep the first answer and
// the final word. Only fold intervening prose once another wake has an answer.
// Scan source rows so an invisible failed step or question still ends the run.
function backgroundReplies(rows: Message[], options: Options, activeRun?: string) {
  const fold = new Set<Message>()
  if (!rows.some((m) => m.update?.kind === 'process' || m.update?.kind === 'helper' || botDelivery(m))) return fold
  const asked = new Set<string>()
  let peer: Message | undefined
  let first = -1,
    latest = -1,
    // Rows of words since the latest wake. Tool work between a request and its
    // answer says nothing about who the answer is for, however long it runs.
    since = 0
  function reset() {
    first = latest = -1
    asked.clear()
    peer = undefined
  }
  for (let i = 0; i < rows.length; i++) {
    const m = rows[i]
    if (
      (first >= 0 || asked.size) &&
      options.day &&
      i &&
      m.time &&
      rows[i - 1].time &&
      options.day(m.time) !== options.day(rows[i - 1].time)
    )
      reset()
    if (
      m.stopped ||
      m.toolFailed ||
      m.pending ||
      m.delivery ||
      m.files?.length ||
      m.decision ||
      m.reaction ||
      m.reactions?.length ||
      m.update?.attention ||
      m.update?.question ||
      (activeRun && activeRun === m.run)
    ) {
      reset()
      continue
    }
    if (m.role === 'tool') {
      if (m.name === 'message_agent' || m.name === 'send_bot_message') {
        const target = jsonRecord(m.args).target
        if (typeof target === 'string') asked.add(target.toLowerCase().replace(/^@/, ''))
        peer = undefined
      } else if (cardTool(m.name) && !edits.has(m.name || '')) reset()
      continue
    }
    const finished =
      m.update?.kind === 'process' ||
      (m.update?.kind === 'helper' &&
        /^(?:\d+ )?helpers? (?:finished|failed|stopped early|cancelled|interrupted|timed out|stalled)\b/i.test(
          m.update.title,
        ))
    if (finished || botDelivery(m)) {
      if (first < 0) first = i
      latest = i
      since = 0
      peer = finished && m.update?.deliveryTarget === undefined ? undefined : m
      continue
    }
    if (
      m.role !== 'assistant' || m.author || m.update || m.protectedTurn || !m.text.trim() ||
      m.replyContext || m.sourceLine || m.fallback || m.roomThread || cardsFor(m).length
    ) {
      reset()
      continue
    }
    since++
    if (
      peer &&
      since <= 8 &&
      // A completed delivery can prompt a report for the person. Fold only
      // words addressed back to the teammate, even without the original tool call.
      (addressesBot(m.text, peer) || (peer.update?.deliveryTarget === undefined &&
        ![peer.author, peer.authorID].some((v) => v && asked.has(v.toLowerCase().replace(/^@/, '')))))
    ) {
      // The peer context already proves the audience. Unlike progress prose,
      // a reply to another bot does not become owner-facing at 600 characters.
      fold.add(m)
    } else if (!options.busy && !m.commentary && first >= 0 && latest > first) {
      if (i - first <= 160) {
        for (let j = first + 1; j < latest; j++) {
          if (eligible(rows[j])) fold.add(rows[j])
        }
      }
      first = latest
    }
    peer = undefined
  }
  return fold
}

// Keep contributors intact for disclosure and search. A later answer can
// quiet a recurring delivery, but never a draft, manual turn or interruption.
function quietHistory(groups: Chunk[], options:Options, rows:Message[], activeRun?:string):Chunk[] {
  const stamp=(g:Chunk)=>g.message?.time||g.tools?.[0]?.time||g.source?.time||0
  const day=(g:Chunk)=>stamp(g)&&options.day ? options.day(stamp(g)):''
  const title=(m:Message)=>m.update?.title.normalize('NFKC').trim().replace(/\s+/g,' ').toLocaleLowerCase()
  const barrier=(m?:Message)=>m && (m.role==='user'||m.role==='error'||m.decision||m.pending||m.delivery||m.stopped||m.update?.attention||m.files?.length)
  const quiet=new Set<number>()
  const human=(m?:Message)=>m?.role==='assistant'&&!m.author&&!m.update&&!m.commentary&&!!m.text.trim()
  for (let i=0;i<groups.length;i++){
    const first=groups[i], m=first.message
    if(m?.update?.kind!=='job'||barrier(m))continue
    let newer=false
    for(let j=i+1;j<Math.min(groups.length,i+161);j++){
      const g=groups[j], next=g.message
      if(barrier(next)||day(first)!==day(g)||g.tools?.some(t=>t.pending||t.stopped||t.toolFailed)||g.cards?.some(c=>c.kind!=='files'))break
      if(next?.update?.kind==='job') {
        if(title(next)!==title(m))break
        newer=true
      }
      if(human(next) && next) {
        const sameWords=next.text.trim().replace(/\s+/g,' ').includes(m.text.trim().replace(/\s+/g,' '))
        if(newer || (j-i<=8 && sameWords))quiet.add(i)
        if(!newer && !sameWords)continue
        break
      }
    }
  }
  const prepared=groups.map((g,i)=>{
    const m=g.message
    if (!m?.update || !quiet.has(i))return g
    return {...g,message:{...m,update:{...m.update,question:false}}}
  })
  // A busy chat does not make earlier, settled exchanges live again. The
  // active admission and pending/delivery barriers below protect ongoing work.
  const foldedReplies = backgroundReplies(rows, options, activeRun)
  const output:Chunk[]=[]
  let bundle:Chunk[]=[]
  const flush=()=>{
    const peers = new Map<string,string>()
    for (const g of bundle) {
      const m = g.message
      if (m && botDelivery(m) && m.author) {
        const key = (m.authorID || m.author).toLowerCase()
        if (!peers.has(key)) peers.set(key, m.author)
      }
    }
    if(bundle.length<2 && !peers.size && !bundle[0]?.message?.forBot) output.push(...bundle)
    else {
      const jobs=bundle.filter(g=>g.message?.update?.kind==='job').length
      const names=[...new Set(bundle.map(x=>x.message?.author).filter(Boolean))]
      const failed = bundle.filter(g => g.message?.update?.failed).length
      if (failed) names.push(failed + ' failed')
      const count=bundle.reduce((n,g)=>n+(g.tools?.length||g.cards?.length||1),0)
      output.push({id:'activity:'+bundle[0].id,activity:bundle,join:false,
        title:peers.size ? 'With '+(peers.size>2 ? peers.size+' bots' : [...peers.values()].join(' and '))+' · '+count+' '+(count===1?'message':'messages') :
          count+' '+(jobs===count?'scheduled updates':'updates')+(names.length?' · '+names.join(', '):'')})
    }
    bundle=[]
  }
  for (let i=0;i<prepared.length;i++){
    const g=prepared[i],m=g.message
    const update=m?.update
    const settledUpdate=update && !update.question && !update.attention && !['command','side','plugin'].includes(update.kind)
    const incoming = botDelivery(m) || (m && (m.forBot || foldedReplies.has(m)))
    const meaningfulStep=g.tools && g.tools.every(t=>!t.toolFailed&&!t.stopped&&!t.pending&&!['clarify','ask_to_act','draft_message','order_card','send_message'].includes(t.name||''))
    const fileOnly=g.cards?.every(c=>c.kind==='files') && options.changes!=='expanded' && !!prepared[i+1]?.message?.update&&!human(prepared[i+1]?.message)
    const batchable=!g.saved && !barrier(m) && !(activeRun && m?.run === activeRun) && !m?.update?.question &&
      !g.tools?.some(t => (activeRun && t.run === activeRun) || t.pending || t.delivery) &&
      !m?.reaction && !m?.reactions?.length && (!options.busy || incoming) &&
      (settledUpdate || incoming || meaningfulStep || fileOnly)
    if(bundle.length && (!batchable || day(bundle[0])!==day(g)))flush()
    if(batchable)bundle.push(g)
    else output.push(g)
  }
  flush()
  return output
}

export function waitingText(name: string, calls: Message[], seconds: number) {
  // A quick call may be over before the first paint. Keep its words while
  // Hermes prepares the reply, giving precedence to any still-running call.
  const active = calls.findLast((m) => m.pending)
  const latest = active ?? calls.at(-1)
  const phrase =
    !active && seconds >= 60
      ? latest
        ? 'still working'
        : 'still thinking'
      : latest && !latest.stopped && !latest.toolFailed
        ? toolPhrase(latest)
        : 'thinking'
  return name + ' is ' + phrase + '…'
}

export function waitClock(seconds: number) {
  if (seconds < 10) return ''
  const tail = String(seconds % 60).padStart(2, '0')
  if (seconds >= 3600) return Math.floor(seconds / 3600) + ':' + String(Math.floor(seconds / 60) % 60).padStart(2, '0') + ':' + tail
  return Math.floor(seconds / 60) + ':' + tail
}

export function workSummary(rows: Message[]) {
  const first = rows[0]
  if (rows.length === 1 && first.name === 'image_generate') {
    if (first.toolFailed) return 'Image generation failed'
    if (first.stopped) return 'Image generation stopped'
    if (first.outcomeUnavailable) return 'Image result unavailable'
  }
  if (rows.length === 1 && videoTools.has(first.name ?? '')) {
    if (first.toolFailed) return 'Video generation failed'
    if (first.stopped) return 'Video generation stopped'
    if (first.outcomeUnavailable) return 'Video result unavailable'
  }
  const seconds = first.workSeconds
  const count = rows.length === 1 ? uiText('1 step') : uiText('%@ steps').replace('%@', String(rows.length))
  if (!seconds) return rows.length === 1 ? first.text : count
  const duration = seconds < 60
    ? uiText('%@s').replace('%@', String(seconds))
    : uiText('%1$@m %2$@s').replace('%1$@', String(Math.floor(seconds / 60))).replace('%2$@', String(seconds % 60))
  return uiText('Worked for %@').replace('%@', duration) + ' · ' + count
}
