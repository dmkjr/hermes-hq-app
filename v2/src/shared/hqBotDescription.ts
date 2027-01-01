import { uiText } from './localization'

/** Only the reviewed text crosses into the ordinary Bot form. The description stays on this device. */
export type BotOutline = { name: string; purpose: string; instructions: string }
export const descriptionLimit = 2_000
export const canDescribe = (text: string) => text.length <= descriptionLimit && /[\p{L}\p{N}]/u.test(text)

// Keep these text rules in step with HQMacBotOutline.swift. The first sentence supplies the
// task. Preserve the rest verbatim, including any constraints, examples or formatting.
const introduction = /^(?:please\s+)?(?:(?:i (?:want|need|would like)|i['’]d like|(?:make|create|build)(?: me)?)\s+)?(?:an?\s+)?(?:bot|assistant|helper|someone)\s+(?:(?:named|called)\s+[“"]?[\p{L}\p{N}_-]+[”"]?\s+)?(?:(?:that|which|who)\s+(?:(?:can|will|should)\s+)?|to\s+|for\s+)?/iu
const capitalize = (word: string) => word.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase())

function suggestedName(first: string, task: string) {
  const named = first.match(/(?:\b(?:(?:bot|assistant|helper) (?:named|called)|call it)\s+|名[为為]|叫)[“"]?([\p{L}\p{N}_-]{1,32})/iu)
  if (named) return named[1]
  const topic = task.replace(/^(?:please |helps? me (?:to |with )?|i (?:want|need) (?:to )?|请|請|帮我|幫我)+/i, '')
    .split(/[,，。:：!?！？]|\s+(?:and|into|for|with|from|that|who|using|based on)\s+/i)[0]
  if (/\p{Script=Han}/u.test(topic)) return Array.from(topic).slice(0, 12).join('')
  const words = topic.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’-]*/gu) ?? []
  const verb = words[0]?.toLowerCase()
  const role = verb === 'plan' ? '%@ Planner' : verb === 'track' ? '%@ Tracker'
    : verb === 'review' ? '%@ Reviewer' : verb === 'practice' || verb === 'learn' ? '%@ Coach' : undefined
  const subject = words.slice(role ? 1 : 0)
    .filter((word) => !/^(?:a|an|the|my|our|me|to|of|as|in|on|turn|make|create|build|summari[sz]e)$/i.test(word))
    .slice(0, 3).map(capitalize).join(' ')
  if (!role || !subject) return subject || words[0]
  const label = subject.replace(/\b(Expense|Meal|Dinner|Trip|Task|Request|Project|Workout|Goal|Event|Report|Habit)s$/, '$1')
  return uiText(role).replace('%@', () => label)
}

function advice(task: string) {
  if (/\b(?:meetings?|standups?)\b|会议|會議/i.test(task))
    return uiText('Separate decisions from open questions. For each action, include the owner and due date when known.')
  if (/\b(?:teach|tutor|learn|study|practi[cs]e|quiz|coach)\w*\b|学习|學習|练习|練習|教学|教學/i.test(task))
    return uiText('Explain one idea with an example. Give me a short exercise and wait for my answer before explaining the solution.')
  if (/\b(?:plans?|planner|planning|schedul\w*|itinerar\w*)\b|计划|計畫|規劃|规划|安排/i.test(task))
    return uiText('Check the time and resources available. Put the steps in order and flag anything that could change the plan.')
  if (/\b(?:summari[sz]|research|compar|brief)\w*\b|摘要|总结|總結|研究|比较|比較/i.test(task))
    return uiText('Lead with the main findings. Point to the sources you used and separate facts from estimates.')
  if (/\b(?:review|edit|proofread|debug)\w*\b|检查|檢查|审查|審查|校对|校對/i.test(task))
    return uiText('Start with the most important issue. Show where it occurs, why it matters and a concrete fix.')
  if (/\b(?:track\w*|logs?|logging|monitor\w*|organi[sz]\w*)\b|跟踪|追蹤|记录|記錄|整理/i.test(task))
    return uiText('Group related entries, highlight changes and flag missing details instead of guessing.')
  return uiText('Start with the result I asked for. If a missing detail would change the answer, ask one focused question.')
}

export function describeBot(description: string): BotOutline | undefined {
  if (!canDescribe(description)) return
  const text = description.trim()
  const end = text.search(/[\r\n]|(?<=[.!?])\s|(?<=[。！？])/u)
  const first = end < 0 ? text : text.slice(0, end)
  const rest = text.slice(first.length).trim()
  const task = first.replace(introduction, '')
    .replace(/^(help|plan|track|review|read|summari[sz]e|create|write|make|organi[sz]e|draft|turn|monitor|check)s\b/i, '$1')
  const purpose = capitalize(task) || first
  const name = suggestedName(first, purpose)
  return {
    name: name && name.length <= 80 ? name : uiText('My Bot'),
    purpose,
    instructions: [rest, advice(purpose), uiText('Ask me before taking any action outside this chat.')].filter(Boolean).join('\n'),
  }
}

/** Purpose is the first paragraph of the existing instructions on every version of HQ. */
export function botText(draft: BotOutline) {
  const name = draft.name.trim()
  const instructions = [draft.purpose.trim(), draft.instructions.trim()].filter(Boolean).join('\n\n')
  if (name && name.length <= 80 && instructions && instructions.length <= 20_000) return { name, instructions }
}
