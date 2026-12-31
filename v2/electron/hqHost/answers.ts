import type { ApprovalAnswer } from './types'

/** Only these two let an action go ahead. Every other answer blocks it. */
export const allowed = (answer: ApprovalAnswer): answer is 'once' | 'session' => answer === 'once' || answer === 'session'

/** What a model hears when a request ran out. Silence is not a no, and saying so would mislead the person later. */
export const nobodyAnswered =
  'Nobody answered this request within 30 minutes, so it was not done. The person did not say no, and did not say yes. ' +
  'Do not try to reach the same result another way. Finish what you can without it, then say what is left to do.'
export const nobodyReplied =
  'Nobody answered this within 30 minutes. Do not ask again now, and do not decide it for the person. ' +
  'Finish what you can without the answer, then say what is left and what you need to know.'
/** What a model hears when the person wrote instead. Their words are never a yes, so an action needs a new request. */
export const wroteInstead =
  'The person wrote a message instead of answering this request, so it was not done. ' +
  'Their message is in this chat already or comes next. Whatever it says, it does not allow this request. Read it first, and ask again if this is still needed. ' +
  'If you cannot see their message yet, end your reply now, and you will get it.'
export const wroteReply =
  'The person wrote a message instead of answering here. It is in this chat already or comes next: take it as their answer. ' +
  'If you cannot see it yet, end your reply now, and you will get it.'
const stoppedFirst = 'This was stopped before anyone answered, so it was not done. Do not try it again.'

/** Why an action was blocked, for the model. `no` is what it hears when the person really refused. */
export const blocked = (answer: ApprovalAnswer, no: string) =>
  answer === 'expired' ? nobodyAnswered : answer === 'wrote' ? wroteInstead : answer === 'stopped' ? stoppedFirst : no
