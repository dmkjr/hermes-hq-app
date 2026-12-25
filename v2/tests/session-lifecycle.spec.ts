import type { Page } from '@playwright/test'
import { expect, test, jasper, otherChats, type Fixture } from './support/fixture'
import { makeVoiceRecord } from '../src/shared/voiceRecord'

const side = 'jasper-notes'
const main = 'jasper-main'
const seed = (server: Fixture) => {
  server.threads.set(side, [{ row_id: 201, role: 'assistant', text: 'Notes for the weekend' }])
  server.titles.set(side, 'Weekend notes')
}
const panel = (page: Page) => page.getByRole('tabpanel')
const mutations = (server: Fixture) => server.calls.filter((c) => c.method === 'session.mutate')
async function action(page: Page, label: string, scope = panel(page)) {
  await scope.getByRole('button', { name: 'Session actions' }).press('Enter')
  await page.getByRole('menuitem', { name: label, exact: true }).press('Enter')
}
async function turn(page: Page, row: number, label: string) {
  await page.locator('[data-mid="row:' + row + '"] .bubble').press('Shift+F10')
  await page.getByRole('menuitem', { name: label, exact: true }).press('Enter')
  return page.getByRole('dialog')
}

test('session triage, archive and restore stay with the same Bot across a reload', async ({
  hq: { page, server, resize },
}) => {
  seed(server)
  await resize(1440, 900)
  await jasper(page)
  await page.getByRole('tab', { name: 'Sessions' }).click()
  const row = panel(page).locator('.session-pair')
  await action(page, 'Pin chat')
  await expect(row).toContainText('Pinned')
  await action(page, 'Mark as unread')
  await expect(row).toContainText('Unread')
  await panel(page).getByLabel('Filter sessions').selectOption('unread')
  await expect(row).toContainText('Weekend notes')
  await action(page, 'Archive chat')
  await expect(row).toHaveCount(0)
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(row).toContainText('Weekend notes')
  await action(page, 'Archive chat')
  await expect(row).toHaveCount(0)
  expect(server.archivedSessions.has(side)).toBe(true)
  await page.reload()
  await jasper(page)
  await page.getByRole('tab', { name: 'Sessions' }).click()
  await panel(page).getByLabel('Filter sessions').selectOption('archived')
  await expect(row).toContainText('Weekend notes')
  await row.getByRole('button', { name: 'Restore chat' }).click()
  await expect(row).toHaveCount(0)
  await panel(page).getByLabel('Filter sessions').selectOption('all')
  await row.getByRole('button', { name: /Weekend notes/ }).click()
  // The chat before it can stay a moment on a slow PC, and several bubbles would end the next check at once.
  await expect(page.locator('.chat .bubble')).toHaveCount(1)
  await expect(page.locator('.chat .bubble')).toHaveText('Notes for the weekend')
  expect(server.unreadSessions.has(side)).toBe(false)
  expect(server.archivedSessions.has(side)).toBe(false)
  expect(mutations(server).every((c) => c.params.session_id === side && c.profile === 'jasper')).toBe(true)
})

test('the narrow sessions list protects a draft, offers Undo and cancels stale deletions', async ({
  hq: { page, server, resize },
}) => {
  seed(server)
  await jasper(page)
  await resize(520, 500)
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  const open = page.getByRole('button', { name: 'Other chats with Jasper' })
  const drawer = otherChats(page)
  const undo = page.getByRole('button', { name: 'Undo', exact: true })
  await open.click()
  await drawer.getByRole('button', { name: /Weekend notes/ }).click()
  await page.locator('#composer').fill('Remember this draft')
  await open.click()
  await drawer.getByRole('button', { name: /Main chat/ }).click()
  await open.click()
  await action(page, 'Delete chat', drawer)
  await expect(drawer.locator('.row')).toHaveCount(0)
  await undo.click()
  await drawer.getByRole('button', { name: /Weekend notes/ }).click()
  await expect(page.locator('#composer')).toHaveValue('Remember this draft')
  await page.locator('#composer').clear()
  await open.click()
  await drawer.getByRole('button', { name: /Main chat/ }).click()
  await open.click()
  await action(page, 'Delete chat', drawer)
  await expect(drawer.locator('.row')).toHaveCount(0)
  await undo.click()
  await expect(drawer.locator('.row')).toContainText('Weekend notes')
  expect(mutations(server)).toHaveLength(0)
  await action(page, 'Delete chat', drawer)
  await expect(undo).toBeVisible()
  server.sessionRevisions.set(side, 5)
  await expect(drawer.locator('.row')).toContainText('Weekend notes', { timeout: 12000 })
  expect(mutations(server)).toHaveLength(0)
  expect(server.threads.has(side)).toBe(true)
})

test('confirmed deletion waits through the Undo window and rechecks identity and revision', async ({
  hq: { page, server },
}) => {
  seed(server)
  await jasper(page)
  await page.getByRole('tab', { name: 'Sessions' }).click()
  await action(page, 'Delete chat')
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
  expect(server.threads.has(side)).toBe(true)
  await expect.poll(() => server.threads.has(side), { timeout: 12000 }).toBe(false)
  expect(mutations(server)).toMatchObject([
    {
      profile: 'jasper',
      params: { operation: 'delete', session_id: side, expected_revision: 1, expected_generation: 1 },
    },
  ])
  expect(server.threads.has(main)).toBe(true)
})

test('editing a saved request protects drafts and replaces the reviewed suffix only', async ({
  hq: { page, server, resize },
}) => {
  await jasper(page)
  await resize(520, 500)
  const composer = page.locator('#composer')
  await composer.fill('Leave this alone')
  const blocked = await turn(page, 10, 'Edit and resend')
  await expect(blocked.getByRole('alert')).toContainText('clear the draft')
  await expect(blocked.getByRole('button', { name: 'Edit and resend' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(composer).toHaveValue('Leave this alone')
  await composer.clear()
  const dialog = await turn(page, 10, 'Edit and resend')
  await expect(dialog.getByRole('textbox')).toBeFocused()
  await expect(dialog).toContainText('4 messages')
  await dialog.getByRole('textbox').fill('Please bring the samples')
  await dialog.getByRole('button', { name: 'Edit and resend' }).click()
  await expect(page.locator('.message .bubble').last()).toHaveText('Received Please bring the samples')
  expect(mutations(server)).toMatchObject([
    {
      profile: 'jasper',
      params: {
        operation: 'rewind',
        session_id: main,
        expected_revision: 1,
        payload: { target_message_id: 10 },
      },
    },
  ])
  expect(server.threads.get(main)).toHaveLength(11)
  expect(server.threads.get(main)?.[9].text).toBe('Please bring the samples')
})

test('regeneration resends the original prompt and rewind waits for confirmation', async ({
  hq: { page, server },
}) => {
  await jasper(page)
  const regenerate = await turn(page, 13, 'Regenerate reply')
  await regenerate.getByRole('button', { name: 'Regenerate reply' }).click()
  await expect(page.locator('.message .bubble').last()).toHaveText('Received Great. Let’s go with that.')
  expect(server.calls.filter((c) => c.method === 'prompt.submit')).toHaveLength(1)
  expect(mutations(server)[0].params.payload).toEqual({ target_message_id: 12 })
  const rewind = await turn(page, 10, 'Rewind to here')
  await rewind.getByRole('button', { name: 'Cancel' }).click()
  expect(mutations(server)).toHaveLength(1)
  const confirmed = await turn(page, 10, 'Rewind to here')
  await confirmed.getByRole('button', { name: 'Rewind chat' }).click()
  await expect(page.locator('.message')).toHaveCount(9)
  expect(server.threads.get(main)).toHaveLength(9)
  expect(server.calls.filter((c) => c.method === 'prompt.submit')).toHaveLength(1)
})

test('chat branches open immediately without sending and leave the parent draft intact', async ({
  hq: { page, server },
}) => {
  await jasper(page)
  await page.locator('#composer').fill('A draft for the original')
  await page.getByRole('button', { name: 'Chat actions' }).click()
  await page.getByRole('menuitem', { name: 'Branch chat' }).click()
  await expect(page.locator('.chat-name')).toContainText('Branch · Jasper')
  await expect(page.locator('.chat .message')).toHaveCount(13)
  await expect(page.locator('#composer')).toHaveValue('')
  await page.getByRole('button', { name: 'Back to Jasper' }).click()
  await expect(page.locator('#composer')).toHaveValue('A draft for the original')
  await turn(page, 9, 'Branch from here')
  await expect(page.locator('.chat .message')).toHaveCount(9)
  expect(mutations(server).map((c) => c.params.payload.through_message_id)).toEqual([undefined, 9])
  expect(server.calls.some((c) => c.method === 'prompt.submit')).toBe(false)
  expect(server.threads.get(main)).toHaveLength(13)
})

test('a quoted selection sends only the chosen excerpt and the follow-up', async ({
  hq: { page, server },
}) => {
  await jasper(page)
  const bubble = page.locator('[data-mid="row:11"] .bubble')
  await bubble.focus()
  await bubble.locator('p').evaluate((el) => {
    const selected = document.createRange()
    const node = el.firstChild!
    const at = node.textContent!.indexOf('printed set')
    selected.setStart(node, at)
    selected.setEnd(node, at + 'printed set'.length)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(selected)
  })
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Reply to selection' }).click()
  await expect(page.locator('.quote-preview')).toHaveText('printed set')
  await page.locator('#composer').fill('How many copies?')
  await page.locator('#composer').press('Enter')
  await expect(page.locator('.message .bubble').last()).toContainText('How many copies?')
  await expect
    .poll(() => server.calls.find((c) => c.method === 'prompt.submit')?.params)
    // Hermes 1.1 takes the excerpt beside the message, so the saved text stays what the person typed.
    .toMatchObject({
      text: 'How many copies?',
      reply_to: { author: 'assistant', excerpt: 'printed set', row_id: 11 },
    })
})

test('batch Undo retains both chats and marking all read preserves pins', async ({
  hq: { page, server },
}) => {
  seed(server)
  server.threads.set('jasper-design', [])
  server.titles.set('jasper-design', 'Design notes')
  await jasper(page)
  await page.getByRole('tab', { name: 'Sessions' }).click()
  const first = panel(page).locator('.session-pair').filter({ hasText: 'Weekend notes' })
  const second = panel(page).locator('.session-pair').filter({ hasText: 'Design notes' })
  await action(page, 'Pin chat', first)
  await expect(first).toContainText('Pinned')
  await action(page, 'Mark as unread', first)
  await expect(first).toContainText('Unread')
  await action(page, 'Mark as unread', second)
  await expect(second).toContainText('Unread')
  const filter = panel(page).getByLabel('Filter sessions')
  await filter.selectOption('unread')
  await panel(page).getByRole('button', { name: 'Mark all read' }).click()
  await expect(panel(page)).toContainText('No chats in this view')
  expect(server.unreadSessions.size).toBe(0)
  expect(server.pinnedSessions.has(side)).toBe(true)
  await filter.selectOption('all')
  await action(page, 'Delete chat', first)
  await expect(first).toHaveCount(0)
  await action(page, 'Delete chat', second)
  await expect(page.locator('.session-undo')).toContainText('2 chats deleted')
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(panel(page).locator('.session-pair')).toHaveCount(2)
  expect(mutations(server).some((c) => c.params.operation === 'delete')).toBe(false)
})

test('Find highlights every rendered occurrence and fetches earlier matches on demand', async ({
  hq: { page, server, resize },
}) => {
  const older = Array.from({ length: 100 }, (_, i) => ({
    row_id: 300 + i,
    role: 'assistant',
    text: i === 1 ? 'Earlier copper.' : 'Note ' + i,
  }))
  server.threads.set(main, [
    ...older,
    { row_id: 401, role: 'assistant', text: 'Use copper or **copper** again.' },
  ])
  await page.getByTitle('Jasper', { exact: true }).click()
  await resize(520, 500)
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  const bubble = page.locator('[data-mid="row:401"] .bubble')
  await bubble.focus()
  await bubble.locator('strong').evaluate((el) => {
    const selection = window.getSelection()!
    const range = new Range()
    range.selectNodeContents(el)
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Find in chat' }).click()
  const find = page.getByRole('search', { name: 'Find in chat' })
  const field = find.getByRole('textbox')
  await expect(field).toHaveValue('copper')
  await expect(find.getByRole('status')).toHaveText('2 / 2')
  const active = () =>
    page.evaluate(() =>
      [...CSS.highlights.get('hq-current')!].map((r) => [
        r.startContainer.parentElement?.tagName,
        r.toString(),
      ]),
    )
  expect(await active()).toEqual([['STRONG', 'copper']])
  await field.press('Enter')
  await expect(find.getByRole('status')).toHaveText('1 / 2')
  expect(await active()).toEqual([['P', 'copper']])
  await find.getByRole('button', { name: 'Earlier' }).click()
  await expect(find.getByRole('status')).toHaveText('1 / 3')
  await expect(page.locator('[data-mid="row:301"]')).toBeInViewport()
  await field.fill('or copper')
  await expect(find.getByRole('status')).toHaveText('1 / 1')
  expect(await active()).toEqual([['P', 'or copper']])
  await field.press('Escape')
  await expect(find).toHaveCount(0)
  expect(await page.evaluate(() => CSS.highlights.has('hq-results'))).toBe(false)
})

test('a stale history review is refused and resend failure can retry without rewinding twice', async ({
  hq: { page, server },
}) => {
  await jasper(page)
  const dialog = await turn(page, 10, 'Edit and resend')
  await dialog.getByRole('textbox').fill('Keep my revision')
  server.sessionRevisions.set(main, 4)
  await dialog.getByRole('button', { name: 'Edit and resend' }).click()
  await expect(dialog.getByRole('alert')).toContainText('conversation changed')
  await expect(dialog.getByRole('textbox')).toHaveValue('Keep my revision')
  expect(mutations(server)).toHaveLength(0)
  expect(server.threads.get(main)).toHaveLength(13)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await page.reload()
  await jasper(page)
  server.failNext = true
  const retry = await turn(page, 13, 'Regenerate reply')
  await retry.getByRole('button', { name: 'Regenerate reply' }).click()
  await page.locator('.delivery').getByRole('button', { name: 'Retry' }).click()
  await expect(page.locator('.message .bubble').last()).toHaveText('Received Great. Let’s go with that.')
  expect(mutations(server)).toHaveLength(1)
  expect(server.threads.get(main)).toHaveLength(13)
})

test('session filters find a draft and a waiting approval while another chat is open', async ({
  hq: { page, server },
}) => {
  seed(server)
  await jasper(page)
  const body = panel(page)
  const filter = body.getByLabel('Filter sessions')
  await page.getByRole('tab', { name: 'Sessions' }).click()
  await body.getByRole('button', { name: /Weekend notes/ }).click()
  const composer = page.locator('#composer')
  await composer.fill('Draft to keep')
  await page.getByRole('button', { name: 'Back to Jasper' }).click()
  await filter.selectOption('drafts')
  await expect(body.locator('.session-pair')).toContainText('Weekend notes')
  await body.getByRole('button', { name: /Weekend notes/ }).click()
  await expect(composer).toHaveValue('Draft to keep')
  await composer.fill('approval demo')
  await composer.press('Enter')
  await expect(page.getByRole('button', { name: 'Allow once' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to Jasper' }).click()
  await filter.selectOption('attention')
  await expect(body.locator('.session-pair')).toContainText('Weekend notes')
  await expect(body.getByRole('button', { name: 'Session actions' })).toBeDisabled()
  await body.getByRole('button', { name: /Weekend notes/ }).click()
  await expect(page.getByRole('button', { name: 'Allow once' })).toBeVisible()
})

test('Find includes the visible memo transcript, caption and model switch note', async ({
  hq: { page, server, resize },
}) => {
  server.threads.set(main, [
    { row_id: 401, role: 'user', text: 'MEDIA:"/tmp/voice-memo.wav"\n\nVoice memo transcript: Spoken amber.\nTyped amber.' },
    { row_id: 402, role: 'assistant', display_kind: 'model_switch', display_metadata: { model: 'amber' }, text: 'Changed' },
    { row_id: 403, role: 'assistant', text: 'Visible **amber**.' },
  ])
  await page.getByTitle('Jasper', { exact: true }).click()
  await resize(520, 500)
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  const chat = page.locator('.chat .transcript')
  await expect(chat.locator('.message-note')).toContainText('amber')
  const memo = chat.locator('[data-mid="row:401"] .bubble')
  await expect(memo).toHaveText('Spoken amber. Typed amber.')
  await expect(memo.locator('audio,details,.memo-playback')).toHaveCount(0)
  await page.getByRole('button', { name: 'Chat actions' }).press('Enter')
  await page.getByRole('menuitem', { name: 'Find in chat' }).press('Enter')
  const field = page.getByRole('textbox', { name: 'Find in chat' })
  await field.fill('amber')
  await expect(page.locator('.find-bar [role="status"]')).toHaveText('4 / 4')
  await field.press('Enter')
  await expect(page.locator('.find-bar [role="status"]')).toHaveText('3 / 4')
  await expect.poll(() => page.evaluate(() => [...(CSS.highlights.get('hq-current') ?? [])]
    .some(r => r.startContainer.parentElement?.closest('.message-note') && r.toString() === 'amber'))).toBe(true)
  await field.fill('Spoken amber')
  await expect(page.locator('.find-bar [role="status"]')).toHaveText('1 / 1')
  await field.fill('Voice memo')
  await expect(page.locator('.find-bar [role="status"]')).toHaveText('0')
  await field.fill('voice-memo.wav')
  await expect(page.locator('.find-bar [role="status"]')).toHaveText('0')
  await field.press('Escape')
})

test('Find keeps the selected accented words across incoming messages, hides private text and reveals a folded voice transcript only on selection', async ({
  hq:{page,server,resize}
})=>{
  server.threads.set(main,[
    {row_id:501,role:'user',text:makeVoiceRecord([{role:'user',text:'Disclosed café.'}],42)!.text},
    {row_id:502,role:'assistant',text:'<think>A private café</think>\n\nVisit **Café** [Jardin](https://fixture.invalid/hidden-garden).'},
    {row_id:503,role:'assistant',text:'\u0060\u0060\u0060js\nconst tiny = "cafe\u0301";\n\u0060\u0060\u0060'},
  ])
  await page.getByTitle('Jasper',{exact:true}).click()
  await resize(520,500)
  await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'})
  const transcript=page.locator('.chat .transcript .voice-record')
  await expect(transcript.locator('div')).toHaveText('You: Disclosed café.')
  await page.getByRole('button',{name:'Chat actions'}).press('Enter')
  await page.getByRole('menuitem',{name:'Find in chat'}).press('Enter')
  const field=page.getByRole('textbox',{name:'Find in chat'})
  const count=page.locator('.find-bar [role="status"]')
  const active=()=>page.evaluate(()=>[...CSS.highlights.get('hq-current')!].map(r=>[r.startContainer.parentElement?.closest('[data-mid]')?.getAttribute('data-mid'),r.toString()]))
  for(const term of ['private','hidden-garden']){
    await field.fill(term)
    await expect(count).toHaveText('0')
    await expect(transcript).not.toHaveAttribute('open')
  }
  await field.fill('cafe jardin')
  await expect(count).toHaveText('1 / 1')
  expect(await active()).toEqual([['row:502','Café Jardin']])
  await field.fill('cafe')
  await expect(count).toHaveText('3 / 3')
  await expect(transcript).not.toHaveAttribute('open')
  expect(await active()).toEqual([['row:503','cafe\u0301']])
  await field.press('Enter')
  await expect(count).toHaveText('2 / 3')
  expect(await active()).toEqual([['row:502','Café']])
  server.send('jasper',main,'message.start',{},'other-turn')
  server.send('jasper',main,'message.complete',{text:'And another café.',status:'completed'},'other-turn')
  await expect(count).toHaveText('2 / 4')
  expect(await active()).toEqual([['row:502','Café']])
  await expect(transcript).not.toHaveAttribute('open')
  await field.fill('Disclosed cafe')
  await expect(count).toHaveText('1 / 1')
  await expect(transcript).toHaveAttribute('open')
  expect(await active()).toEqual([['row:501','Disclosed café']])
  await transcript.locator('summary').press('Enter')
  await expect(transcript).not.toHaveAttribute('open')
  await expect(count).toHaveText('1 / 1')
  await field.press('Escape')
  expect(await page.evaluate(()=>CSS.highlights.has('hq-current'))).toBe(false)
})

test('a read on another device clears the persisted side badge without a write', async ({hq:{page,server}}) => {
  seed(server)
  const answer = server.answer.bind(server)
  let readAt = 0
  server.answer = (profile, method, params) => {
    const result = answer(profile, method, params)
    if (method === 'session.list' && readAt) {
      for (const row of (result as {sessions:{id:string}[]}).sessions)
        if (row.id === side) Object.assign(row, {unread:false, last_read_at:readAt})
    }
    return result
  }
  await jasper(page)
  await page.locator('.chat-tabs-all').click()
  const drawer = otherChats(page)
  const row = drawer.locator('.session-pair').filter({hasText:'Weekend notes'})
  await action(page, 'Mark as unread', row)
  await expect(row).toContainText('Unread')
  const before = mutations(server).length
  server.unreadSessions.delete(side)
  readAt = Date.now() / 1000
  await drawer.getByRole('button', {name:'Refresh sessions'}).click()
  await expect(row).not.toContainText('Unread')
  await expect(row).toBeVisible()
  await page.reload()
  await jasper(page)
  await page.locator('.chat-tabs-all').click()
  await expect(row).toBeVisible()
  await expect(row).not.toContainText('Unread')
  expect(mutations(server)).toHaveLength(before)
})
