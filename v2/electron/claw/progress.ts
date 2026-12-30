import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { record, string } from '../../src/shared/identity'
import { chip, date, label, longField, parts, rows, safe, text, type Data } from './fields'
import { body, row, screen, type Page } from './page'
import { matches, type BoardRef } from './widget'
import { chats } from './sessions'

const method = 'progressCard.get'
export async function readProgressCard(p: Page, ref: BoardRef) {
  const data = await p.call(method, ref)
  const card = record(data.card)
  if ((data.card !== null && !Object.keys(card).length) || !matches(ref, card))
    throw Error('The gateway returned progress for a different session. Refresh this dashboard.')
  return card
}
// The same card on its own page, beside a dashboard and inside its widget.
export async function progressRows(
  p: Page,
  ref: BoardRef,
  linked = false,
  title = ref.sessionKey,
  loadCard?: (target: BoardRef) => Promise<Data>,
) {
  const card = await (loadCard ? loadCard(ref) : readProgressCard(p, ref))
  const steps = rows(card.steps)
  const revision = Number(card.revision)
  const markdown = string(card.markdown)
  const plan = steps.map((d) => ({ step: text(d.step), status: text(d.status) || 'pending' }))
  const complete = steps.filter((d) => d.status === 'completed').length
  const canEdit =
    !linked &&
    safe(markdown, 128000) === markdown &&
    (!Array.isArray(card.steps) || card.steps.length === plan.length) &&
    plan.every((d) => d.step)
  const main = [
    row(
      title,
      parts(
        date(card.updatedAt),
        steps.length ? complete + ' of ' + plan.length + ' complete' : '',
        linked ? 'Read-only linked session' : '',
      ),
      !linked &&
        p.edit(
          'Refresh progress',
          'progressCard.refresh',
          [],
          'Ask the gateway to refresh the progress card for ' + ref.sessionKey + '.',
          async () => {
            await p.call('progressCard.refresh', { ...ref, idempotencyKey: randomUUID() }, 'write')
            return 'Progress refresh requested.'
          },
          { grant: 'write' },
        ),
      canEdit &&
        p.edit(
          'Edit progress notes',
          'progressCard.put',
          [
            longField(
              'notes',
              'Markdown',
              markdown,
              true,
              'The existing checklist will be preserved.',
              128000,
            ),
          ],
          'Save the progress notes for ' + ref.sessionKey + '.',
          async (v) => {
            const latest = await readProgressCard(p, ref)
            if (!isDeepStrictEqual(card, latest))
              throw Error('The progress card changed. Refresh before saving.')
            const response = await p.call(
              'progressCard.put',
              {
                ...ref,
                markdown: v.notes,
                ...(plan.length ? { plan } : {}),
                ...(Number.isSafeInteger(revision) && revision > 0 ? { expectedRevision: revision } : {}),
              },
              'write',
            )
            if (response.card && !matches(ref, record(response.card)))
              throw Error('Refresh this session to verify its progress.')
            return 'Progress notes saved.'
          },
          { grant: 'write' },
        ),
    ),
    body('Notes', markdown || 'No notes yet.'),
  ]
  return {
    main,
    checklist: steps.map((d) => ({
      ...row(label(d, 'step', 'title')),
      status: chip(text(d.status) === 'pending' || !d.status ? 'not-started' : d.status),
    })),
  }
}
export function progress(ref: BoardRef, linked = false, title?: string) {
  return screen(linked ? 'Linked progress' : 'Task progress', async (p) => {
    const { main, checklist } = await progressRows(p, ref, linked, title)
    p.group(linked ? 'Linked task' : 'Task progress', main)
    p.group('Checklist', checklist)
    p.refreshAfter = 10000
  })
}
export async function taskProgress(p: Page) {
  if (!p.can(method)) return
  const list = await chats(p, 100)
  p.group(
    'Conversations',
    list.length
      ? list.map(([sessionKey, title]) =>
          row(title, '', p.link('View progress', progress({ sessionKey, agentId: p.profile }, false, title))),
        )
      : [row('No conversations available')],
  )
}
