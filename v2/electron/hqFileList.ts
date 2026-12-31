import type { HQFileList, HQListedFile, Ops } from '../src/shared/types'
import { record, string } from '../src/shared/identity'
import type { ClawWire } from './claw/page'

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const amount = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)

/** The files of one chat, or of all chats of one Bot. Each is opened by its id, never by a place on this Mac. */
export async function hqFileList(q: Ops['hqFiles'][0], wire: ClawWire): Promise<HQFileList> {
  if (!wire.supports('hq.files.list')) throw Error('This action isn’t available for these Bots.')
  const answer = record(
    await wire.request('hq.files.list', q.sid ? { sessionKey: q.sid } : { agentId: q.profile }, 30000),
  )
  return {
    more: answer.more === true,
    files: list(answer.files)
      .map(record)
      .flatMap((file): HQListedFile[] => {
        const id = string(file.id)
        const name = string(file.name)
        const sid = string(file.sessionKey) || q.sid || ''
        if (!/^f-[0-9a-f]+$/.test(id) || !name || !sid || (q.sid && sid !== q.sid)) return []
        return [
          {
            id,
            sid,
            name,
            mime: string(file.mime),
            size: amount(file.size),
            at: amount(file.at),
            kind: file.kind === 'made' || file.kind === 'sent' ? file.kind : 'named',
            state: file.state === 'missing' || file.state === 'tooLarge' ? file.state : 'ok',
            picture: file.picture === true,
          },
        ]
      }),
  }
}
