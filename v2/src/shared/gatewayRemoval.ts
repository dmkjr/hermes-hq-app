import type { GatewayPending } from './memoTakes'
import { uiText } from './localization'

const fill = (key: string, ...values: (string | number)[]) => {
  let n = 0
  return uiText(key).replace(/%@/g, () => String(values[n++]))
}

/** "its drafts", or "its drafts, 2 unsent messages and 1 voice recording", as the iPhone says it. */
export function lostWords({ unsent, recordings }: GatewayPending) {
  const parts = [uiText('its drafts')]
  if (unsent > 0) parts.push(unsent === 1 ? uiText('1 unsent message') : fill('%@ unsent messages', unsent))
  if (recordings > 0)
    parts.push(recordings === 1 ? uiText('1 voice recording') : fill('%@ voice recordings', recordings))
  return parts.length === 1 ? parts[0] : fill(parts.length === 2 ? '%@ and %@' : '%@, %@ and %@', ...parts)
}

/** What removing a gateway deletes here. Without a count, nothing is promised to be safe. */
export function removalWords(pending: GatewayPending | undefined) {
  const lost = pending ? lostWords(pending) : uiText('its drafts, unsent messages and voice recordings')
  const text = fill('%@ here are deleted, with its phone key and call history. You can add it again.', lost)
  return text[0].toUpperCase() + text.slice(1)
}
/** The same count when signing out of the gateway in use, as the iPhone says it. */
export function signOutWords(pending: GatewayPending | undefined, mac: boolean) {
  const lost = pending ? lostWords(pending) : uiText('its drafts, unsent messages and voice recordings')
  const text = fill(mac ? '%@ on this Mac are deleted.' : '%@ on this computer are deleted.', lost)
  return text[0].toUpperCase() + text.slice(1)
}
export const keepWords = (name: string, mac: boolean) =>
  fill(
    mac
      ? 'Remove the saved sign-in for %@ from this Mac? The gateway and its chats stay.'
      : 'Remove the saved sign-in for %@ from this computer? The gateway and its chats stay.',
    name,
  )
/** HQ's own Bots stay where they are: only the window leaves the list. */
export const hqKeepWords =
  'Remove these Bots from your gateways? The Bots, their chats and their files stay on this Mac. Replies under way and schedules stop until you run Bots here again. Choose Run Bots on this Mac to open them again.'
