import { keysHere } from '../src/shared/computer'
import { test, expect, accountAction, jasper } from './support/fixture'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { AxeBuilder } from '@axe-core/playwright'
import type { Page } from '@playwright/test'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
test('create, rename, section, pin and hide a Bot', async ({ hq: { page, server } }) => {
  await button(page, 'New Bot').click()
  await expect(button(page, 'Create')).toBeDisabled()
  await page.getByLabel('Bot name').fill('Garden notes')
  await button(page, 'Basic').click()
  await button(page, 'clover shape').click()
  await button(page, 'Green').click()
  await button(page, 'Create').click()
  await expect(page.locator('.chat-title .chat-name')).toHaveText('Garden notes')
  await expect(page.locator('.intro')).toContainText('Garden notes')
  expect(server.calls.filter((c) => c.method === 'profiles.create')[0]?.params).toMatchObject({
    name: 'garden-notes',
    clone_channels: false,
    share_auth: true,
  })
  expect(server.calls.some((c) => c.method === 'session.create')).toBe(false)
  await page.getByRole('button', { name: /Rename Bot/ }).click()
  await page.getByRole('textbox', { name: 'Rename Bot' }).fill('Garden')
  await page.getByRole('textbox', { name: 'Rename Bot' }).press('Enter')
  await expect(page.locator('.chat-title .chat-name')).toHaveText('Garden')
  const actions = async () => {
    await page.getByTitle('Garden', { exact: true }).click({ button: 'right' })
  }
  await actions()
  await page.getByRole('menuitem', { name: 'Move to section' }).click()
  await page.getByRole('menuitem', { name: 'New section' }).click()
  await page.getByLabel('Section name').fill('Backyard')
  await button(page, 'Create').click()
  await expect(page.locator('.bot-group').filter({ hasText: 'Backyard' })).toContainText('Garden')
  await actions()
  await page.getByRole('menuitem', { name: 'Pin Bot', exact: true }).click()
  await expect(page.locator('.pin-grid')).toContainText('Garden')
  await actions()
  await page.getByRole('menuitem', { name: 'Hide from Bots', exact: true }).click()
  await expect(page.locator('.pin-grid')).not.toContainText('Garden')
  await page
    .getByRole('button', { name: /Hidden Bots 1/ })
    .first()
    .click()
  await actions()
  await page.getByRole('menuitem', { name: 'Unhide' }).click()
  // It comes back with its pin and, unpinned, to its section.
  await expect(page.locator('.pin-grid')).toContainText('Garden')
  await actions()
  await page.getByRole('menuitem', { name: 'Unpin Bot', exact: true }).click()
  await expect(page.locator('.bot-group').filter({ hasText: 'Backyard' })).toContainText('Garden')

  // A rename keeps the section's id. Filing a pinned Bot keeps its pin.
  const saved = () => server.profiles.find((x) => x.name === 'garden-notes')!.ui_meta!['hermes-bots'] as Record<string, unknown>
  const id = saved().sectionId
  expect(id).toBeTruthy()
  const rename = async (from: string, to: string) => {
    await page.getByTitle(from, { exact: true }).or(page.locator('.group-title').filter({ hasText: from })).first().click({ button: 'right' })
    await page.getByRole('menuitem', { name: /Rename/ }).click()
    await page.getByLabel('Section name').fill(to)
    await button(page, 'Save').click()
  }
  await rename('Backyard', 'Pinned')
  await expect(page.getByRole('alert')).toContainText('already a heading in the Bots list')
  await page.getByLabel('Section name').fill('Orchard')
  await button(page, 'Save').click()
  await expect(page.locator('.bot-group').filter({ hasText: 'Orchard' })).toContainText('Garden')
  expect(saved()).toMatchObject({ sectionId: id, sectionName: 'Orchard' })
  await actions()
  await page.getByRole('menuitem', { name: 'Pin Bot', exact: true }).click()
  await expect(page.locator('.pin-grid')).toContainText('Garden')
  await actions()
  await page.getByRole('menuitem', { name: 'Move to section' }).click()
  await page.getByRole('menuitemradio', { name: 'Unassigned' }).click()
  await expect.poll(() => saved().sectionId).toBe(null)
  expect(saved().pinned).toBe(true)
  await expect(page.locator('.pin-grid')).toContainText('Garden')
})
test('search, keyboard movement, mouse menus, and settings tabs', async ({ hq: { page } }) => {
  await button(page, 'Search').click()
  const input = page.getByRole('combobox')
  await expect(input).toBeFocused()
  await input.fill('jasper')
  await input.press('Enter')
  await expect(page.locator('.chat-title .chat-name')).toHaveText('Jasper')
  await button(page, 'Search').click()
  await input.fill('settings')
  await input.press('ArrowDown')
  await input.press('Enter')
  const dialog = page.locator('.settings-dialog')
  await expect(dialog.locator('.agent-top h2')).toHaveText('Appearance')
  for (const tab of [
    'Tools & permissions',
    'Notifications',
    'Voice & microphone',
    'Vault & keys',
    'Usage',
    'About HQ Bot',
    'General',
    'Appearance',
  ]) {
    await dialog.getByRole('navigation').getByRole('button', { name: tab, exact: true }).click()
    await expect(dialog.locator('.agent-top h2')).toHaveText(tab)
    if (tab === 'Tools & permissions')
      await expect(dialog.getByRole('switch', { name: 'Use files' })).toBeChecked()
    if (tab === 'Vault & keys') await expect(dialog).toContainText('Notes account')
    if (tab === 'Usage') await expect(dialog).toContainText('Studio local')
  }
  await dialog.getByLabel('Theme', { exact: true }).selectOption('light')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await dialog.getByRole('button', { name: 'Typing & shortcuts' }).click()
  await dialog.getByRole('switch', { name: keysHere('Send with ⌘ Return', process.platform) }).click()
  await page.keyboard.press('Escape')
  await page.locator('#composer').fill('two')
  await page.locator('#composer').press('Enter')
  await expect(page.locator('#composer')).toHaveValue('two\n')
  await page.locator('#composer').press('Meta+Enter')
  await expect(page.locator('.assistant .bubble').last()).toHaveText('Received two')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(page.locator('.chat-title .chat-name')).toHaveText('Jasper')
  await page.getByRole('button', { name: /Account menu/ }).click()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.locator('.profile-editor')).toBeVisible()
})
test('connected apps, tool access, and skill switches reach the selected Bot', async ({
  hq: { page, server },
}) => {
  await jasper(page)
  await accountAction(page, 'Connect apps')
  const connected = page.locator('.app-list [data-apps="mine"] .app-cell').filter({ hasText: 'Manage' }).filter({ hasText: 'Via Nous' })
  await expect(connected.locator('.app-name')).toHaveCount(1)
  await connected.locator('.app-name').click()
  await expect(page.locator('.app-detail')).toContainText('What they can do')
  await button(page, 'Back to apps').click()
  await page.keyboard.press('Escape')
  await page.locator('.place-bar').getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('group', { name: 'More destinations' }).getByRole('button', { name: 'Skills', exact: true }).click()
  await page.getByRole('switch', { name: 'Enable calendar' }).click()
  await expect
    .poll(() => server.calls.filter((x) => x.method === 'profiles.configure').map((c) => c.params))
    .toEqual([{ name: 'jasper', disabled_skills: [] }])
  await page.keyboard.press('Escape')
  await button(page, 'Manage Bot').click()
  await page.getByRole('tab', { name: 'Instructions' }).click()
  await expect(page.locator('.soul')).toHaveValue('You are a helpful studio assistant.')
  await page.locator('.soul').fill('Help me review our designs.')
  await button(page, 'Review instructions').click()
  await expect(page.getByText('Replace the instructions for @jasper?')).toBeVisible()
  expect(server.calls.filter((c) => c.method === 'profiles.configure')).toHaveLength(1)
  await button(page, 'Save instructions').click()
  await expect
    .poll(() => server.calls.filter((x) => x.method === 'profiles.configure').at(-1)?.params.soul)
    .toBe('Help me review our designs.')
})
test('sharing produces only the chosen local file', async ({ hq: { page, app, dir } }) => {
  await jasper(page)
  const path = join(dir, 'export.md')
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ filePath: file, canceled: false })
  }, path)
  await button(page, 'Chat actions').click()
  await page.getByRole('menuitem', { name: 'Share', exact: true }).click()
  await page.getByRole('button', { name: /Export conversation/ }).click()
  await expect(page.getByRole('status')).toHaveText('Conversation exported')
  const text = await readFile(path, 'utf8')
  expect(text).toContain('# Jasper')
  expect(text).toContain('design review')
  expect(text).toContain('All set for Friday.')
  await page.getByRole('button', { name: /Export Bot card/ }).click()
  await expect(page.getByRole('status')).toHaveText('Bot card exported')
  const contents = JSON.parse(await readFile(path, 'utf8'))
  expect(Object.keys(contents).sort()).toEqual(['color', 'description', 'format', 'name', 'shape', 'version'])
})
test('group creation uses local identities and permits no duplicate members', async ({
  hq: { page, server },
}) => {
  await page.getByRole('tab', { name: 'Sessions' }).click()
  await page.getByRole('button', { name: 'Create chat or group' }).click()
  await page.getByRole('menuitem', { name: 'New group chat' }).click()
  await page.getByLabel('Group name').fill('Studio')
  await expect(button(page, 'Create group')).toBeDisabled()
  await page.locator('.group-editor').getByRole('button', { name: 'Jasper', exact: true }).click()
  await button(page, 'Create group').click()
  await expect(page.locator('.chat-title .chat-name')).toHaveText('Studio')
  await expect(page.locator('.chat-title .chat-subtitle')).toHaveCount(0)
  await expect(page.locator('.inspector').getByRole('tab')).toHaveText(['Activity', 'Library'])
  await expect(page.getByRole('tabpanel')).toContainText('Group members')
  expect(server.calls.some((c) => c.profile.startsWith('room:') && c.method === 'session.list')).toBe(false)
  const created = server.calls.find((c) => c.method === 'groups.create')!.params
  expect(created.members.map((m: { profile: string }) => m.profile)).toEqual(['default', 'jasper'])
  expect(created.members[1].target).toEqual({ kind: 'local', profile: 'jasper' })
})
test('no serious accessibility issues on the main window and dialogs', async ({ hq: { page, server } }) => {
  test.slow() // Run a full accessibility scan on each surface in both themes.
  await jasper(page)
  server.threads.set('jasper-accessibility', [{ row_id: 51, role: 'assistant', text: 'The proof is ready.' }])
  server.titles.set('jasper-accessibility', 'Label review')
  const violations: string[] = []
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    const scan = async (item: string) => {
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .setLegacyMode()
        .analyze()
      for (const v of results.violations.filter((x) => x.impact === 'critical' || x.impact === 'serious')) {
        violations.push(
          [
            colorScheme,
            item,
            v.id,
            ...v.nodes.slice(0, 5).map((x) => x.target.join(' ')),
            v.nodes[0]?.failureSummary?.slice(0, 200),
          ].join(' · '),
        )
      }
    }
    await scan('Chat')
    for (const item of ['New Bot', 'Search', 'Settings', 'Connect apps']) {
      if (item === 'Connect apps') await accountAction(page, item)
      else await button(page, item).click()
      // Wait for lazy dialogs before scanning or Escape can reach the underlying chat.
      const dialog = page.getByRole('dialog', { name: item === 'New Bot' ? 'Create new Bot' : item === 'Connect apps' ? 'Connect Apps' : item, exact: true })
      await expect(dialog).toBeVisible()
      if (item === 'Connect apps') await dialog.locator('.app-name').first().waitFor()
      await scan(item)
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
    }
    await button(page, 'More').click()
    await page.getByRole('group', { name: 'More destinations' }).getByRole('button', { name: 'Sessions', exact: true }).click()
    const sessions = page.getByRole('complementary', { name: 'Sessions', exact: true })
    const jasperChat = sessions.getByRole('button', { name: /^Label review.*Jasper/ })
    await expect(jasperChat).toBeVisible()
    await scan('Sessions')
    await jasperChat.click()
    await expect(page.locator('#session-list .session-conversation[aria-current]')).toContainText('Jasper')
    await scan('Sessions beside chat')
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Chat', exact: true }).click()
    await expect(page.locator('#bot-list')).toBeVisible()
  }
  expect(violations).toEqual([])
})

test('groups retain named replies, room membership and the selected chat after restart', async ({
  hq: { page, server },
}) => {
  await page.getByRole('button', { name: 'Create chat or group' }).click()
  await page.getByRole('menuitem', { name: 'New group chat' }).click()
  await page.getByLabel('Group name').fill('Studio')
  const group = page.locator('.group-editor')
  await group.getByRole('button', { name: 'Jasper', exact: true }).click()
  await button(page, 'Create group').click()
  await expect(page.locator('.chat-title .chat-name')).toHaveText('Studio')
  await page.locator('#composer').fill('Who has the notes?')
  await page.locator('#composer').press('Enter')
  await expect(page.locator('.assistant .bubble')).toHaveText('I have the group notes.')
  await expect(page.locator('.author')).toHaveText('Jasper')
  await page.getByRole('button', { name: /Studio, Rename group/ }).click()
  const edit = page.getByRole('textbox', { name: 'Rename group' })
  await edit.fill('Review team')
  await edit.press('Enter')
  await expect(page.locator('.chat-title .chat-name')).toHaveText('Review team')
  await page.locator('.inspector').getByRole('button', { name: 'Edit', exact: true }).click()
  await group.getByRole('button', { name: 'Atlas', exact: true }).click()
  await button(page, 'Save members').click()
  await expect(group).toHaveCount(0)
  expect(server.calls.find((c) => c.method === 'groups.members.update')?.params.expected_revision).toBe(2)
  await expect(page.locator('.inspector')).toContainText('Atlas')
  await page.reload()
  await expect(page.locator('.chat-title .chat-name')).toHaveText('Review team')
  await expect(page.locator('.assistant .bubble')).toHaveText('I have the group notes.')
  expect(server.calls.filter((c) => c.method === 'groups.send')).toHaveLength(1)
})
test('group files upload on send and open from history and Library without local paths', async ({
  hq: { page, server },
}) => {
  await page.getByRole('button', { name: 'Create chat or group' }).click()
  await page.getByRole('menuitem', { name: 'New group chat' }).click()
  await page.getByLabel('Group name').fill('Photo team')
  await page.locator('.group-editor').getByRole('button', { name: 'Jasper', exact: true }).click()
  await button(page, 'Create group').click()
  await expect(page.locator('.chat-title .chat-name')).toHaveText('Photo team')
  const input = page.locator('#composer')
  await input.evaluate((box) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['Warm lighting'], 'Studio note.txt', { type: 'text/plain' }))
    box.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }),
    )
  })
  await expect(page.locator('.attachment-tray')).toContainText('Studio note.txt')
  expect(server.roomFiles.size).toBe(0)
  await input.press('Enter')
  await expect(page.locator('.message .file-chip')).toContainText('Studio note.txt')
  await expect(page.locator('.message.assistant .bubble')).toContainText('I have the group notes.')
  const request = server.calls.find((c) => c.method === 'groups.send')!.params
  expect(request.payload.attachments).toEqual([
    {
      attachment_id: expect.any(String),
      kind: 'file',
      mime: 'text/plain',
      size: 13,
      name: 'Studio note.txt',
    },
  ])
  expect(server.roomFiles.size).toBe(1)
  await page.reload()
  await page.locator('.message .file-chip button').click()
  await expect(page.locator('.file-dialog pre')).toHaveText('Warm lighting')
  await page.keyboard.press('Escape')
  await page.getByRole('tab', { name: 'Library' }).click()
  await page.locator('.library .row').filter({ hasText: 'Studio note.txt' }).click()
  await expect(page.locator('.file-dialog pre')).toHaveText('Warm lighting')
  expect(server.calls.filter((c) => c.method === 'groups.attachment.download')).toHaveLength(1)
})

test('a profile photo survives a reload and rename, and changes only after saving', async ({
  hq: { page, server },
}) => {
  await jasper(page)
  const edit = button(page, 'Edit Bot')
  await edit.click()
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 20
    canvas.height = 30
    canvas.getContext('2d')!.fillRect(0, 0, 20, 30)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await page
    .locator('.bot-editor input[type=file]')
    .setInputFiles({ name: 'Portrait.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') })
  await expect(page.locator('.face-preview img')).toHaveAttribute('src', /^data:image\/webp;base64,/)
  expect(server.avatars.size).toBe(0)
  await button(page, 'Save').click()
  await expect(edit.locator('img')).toBeVisible()
  expect(server.avatars.has('jasper')).toBe(true)
  const meta = server.calls.filter((c) => c.method === 'profiles.configure').at(-1)!.params.ui_meta
  expect(meta['hermes-bots'].imageKind).toBe('photo')
  expect(JSON.stringify(meta)).not.toContain('base64,')
  await page.reload()
  await expect(edit.locator('img')).toBeVisible()
  await edit.click()
  await page.getByLabel('Bot name').fill('Jasper studio')
  await button(page, 'Save').click()
  await expect(page.locator('.chat-title .chat-name')).toHaveText('Jasper studio')
  await edit.click()
  await button(page, 'heart shape').click()
  await expect(page.locator('.bot-editor')).toContainText('remove the current Bot photo')
  await button(page, 'Cancel').click()
  await expect(edit.locator('img')).toBeVisible()
  expect(server.calls.filter((c) => c.method === 'profiles.set_asset')).toHaveLength(1)
  await edit.click()
  await button(page, 'heart shape').click()
  await button(page, 'Save').click()
  await expect(edit.locator('img')).toHaveCount(0)
  expect(server.avatars.size).toBe(0)
  expect(server.calls.filter((c) => c.method === 'profiles.set_asset')).toHaveLength(2)
})
test('another HQ client can change a group without taking over the active draft', async ({
  hq: { page, server },
}) => {
  await jasper(page)
  const input = page.locator('#composer')
  await input.fill('Unsent design notes')
  const room_id = 'room-on-another-client'
  const room = {
    room_id,
    name: 'Studio group',
    revision: 1,
    latest_seq: 0,
    updated_at: Date.now() / 1000 - 100,
    members: [
      { profile: 'default', member_id: 'hq-1', handle: 'hermes' },
      { profile: 'jasper', member_id: 'hq-2', handle: 'jasper' },
    ],
  }
  server.rooms.push(room)
  server.roomLogs.set(room_id, [])
  const announce = () => server.send('default', '', 'groups.changed', { room_ids: [room_id] })
  announce()
  await expect(page.getByTitle('Studio group', { exact: true })).toBeVisible()
  room.latest_seq = room.revision = 2
  room.name = 'Materials'
  room.updated_at = Date.now() / 1000
  server.roomLogs.get(room_id)!.push({
    kind: 'message.member',
    seq: 2,
    event_id: 'fresh',
    actor: { id: 'hq-2', kind: 'member', profile: 'jasper' },
    created_at: room.updated_at,
    payload: { text: 'New samples are ready.' },
  })
  announce()
  const row = page.getByTitle('Materials', { exact: true })
  await expect(row).toContainText('New samples are ready.')
  await expect(row).toContainText('Unread activity')
  await expect(input).toHaveValue('Unsent design notes')
  await expect(page.locator('.chat-title')).toContainText('Jasper')
  await row.click()
  await expect(page.locator('.assistant .bubble')).toHaveText('New samples are ready.')
  await page.locator('.inspector').getByRole('button', { name: 'Edit', exact: true }).click()
  await page.locator('.group-editor').getByRole('button', { name: 'Atlas', exact: true }).click()
  await button(page, 'Save members').click()
  await expect(page.locator('.group-editor')).toHaveCount(0)
  const update = server.calls.find((c) => c.method === 'groups.members.update')!.params
  expect(update.members.find((m: { profile: string }) => m.profile === 'jasper').member_id).toBe('hq-2')
  await page.getByTitle('Jasper', { exact: true }).click()
  await expect(input).toHaveValue('Unsent design notes')
})
