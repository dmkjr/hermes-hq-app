import { errorWords } from './shared/errorWords'
import { errorText } from './shared/identity'
import { planTakenRequest, updateRequest } from './shared/goalChat'
import { researchPlanRequest } from './shared/autonomousWork'
import { planToTell } from './shared/goalCare'
import { uiText } from './shared/localization'
import type { ListedGoal, TaskList } from './shared/tasks'
import { plansTold, rememberTold } from './goalMemory'
import { get, toast } from './store'
import { sendGoalRequest, UnconfirmedSend } from './taskThread'

const profile = 'default'
const fresh = () => window.hq.call('tasks', { profile })

/** The goal's own chat with its lead, made when there is none yet. */
export async function goalChat(goal: ListedGoal, link: (goal: ListedGoal) => Promise<ListedGoal>) {
  if (goal.chat && goal.chat.profile === goal.lead) return goal.chat
  const linked = await link(goal).catch(async (error) => {
    // The lead may have written on the goal in between. Its chat is made for the goal as it is now.
    const now = (await fresh()).goals?.find((g) => g.id === goal.id)
    if (!now || now.rev === goal.rev || now.lead !== goal.lead) throw error
    return now.chat?.profile === goal.lead ? now : link(now)
  })
  if (linked.chat?.profile !== goal.lead) throw Error(uiText('Refresh Tasks and check the assigned Bot.'))
  window.dispatchEvent(new Event('hq.tasks.changed'))
  return linked.chat
}
const link = (goal: ListedGoal) =>
  window.hq.call('goalChat', { profile, id: goal.id, rev: goal.rev, bot: goal.lead || '' })
const leadOf = (goal: ListedGoal) => get().bots.find((bot) => bot.id === goal.lead && !bot.members)

/** You took a lead's plan: the lead hears it once, in the goal's own chat. `list` is the gateway's answer to your click. */
export async function tellPlanTaken(list: TaskList, id: string) {
  const news = planToTell(list, id, plansTold())
  if (!news) return
  // Only a full window holds chats. A detached Tasks window hands it over.
  if (window.hq.utility)
    return void (await window.hq
      .windowAction({ action: 'focusOwner', intent: { type: 'planTaken', offer: id } })
      .catch(toast))
  const { offer, goal } = news
  const lead = leadOf(goal)
  if (!lead) return
  // Noted first, so two quick reads never tell it twice.
  rememberTold(id)
  try {
    const chat = await goalChat(goal, link)
    await sendGoalRequest(chat, planTakenRequest(goal, offer.made ?? { tasks: 0, milestones: 0 }), true)
  } catch (error) {
    if (error instanceof UnconfirmedSend) return toast(error)
    toast(
      uiText('The plan is added, but %@ wasn’t told.').replace('%@', () => lead.name) +
        ' ' +
        errorWords(errorText(error)),
    )
  }
}

/** From a detached Tasks window. The plan is read again here. */
export const tellPlanFrom = async (id: string) => tellPlanTaken(await fresh(), id)

/** Ask for an Update from a detached Tasks window. */
export async function askUpdateFrom(id: string) {
  const goal = (await fresh()).goals?.find((g) => g.id === id)
  const lead = goal && leadOf(goal)
  if (!goal || !lead) return toast(uiText('Refresh Tasks and check the assigned Bot.'))
  await sendGoalRequest(await goalChat(goal, link), updateRequest(goal), true)
  toast(uiText('Asked %@ for an update.').replace('%@', () => lead.name))
}

/** Start deep research and autonomous planning for a goal from its lead Bot. */
export async function askResearchFrom(id: string, allowWebResearch = true) {
  const goal = (await fresh()).goals?.find((g) => g.id === id)
  const lead = goal && leadOf(goal)
  if (!goal || !lead) return toast(uiText('Refresh Tasks and check the assigned Bot.'))
  await sendGoalRequest(
    await goalChat(goal, link),
    researchPlanRequest(goal, { depth: 'deep', allowWebResearch }),
    false,
  )
  toast(uiText('Asked %@ to research and plan.').replace('%@', () => lead.name))
}
