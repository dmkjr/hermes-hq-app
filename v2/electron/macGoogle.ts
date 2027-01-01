import { execFile } from 'node:child_process'
import { join } from 'node:path'
import type { BrowserWindow, Dialog } from 'electron'
import { say } from './dialogText'
import type { MacGoogle } from './hqHost/googleApps'
import { record, string } from '../src/shared/identity'

// A fixed read-only Mail script. No user input or message text becomes source. Search only
// the chosen account's Inbox, never Mail's combined inbox. No attachment or URL is opened.
export const gmailReader = String.raw`
function inboxFor(choice) {
  const accounts = Application('com.apple.mail').accounts()
  const options = []
  for (const account of accounts) {
    try {
      if (!account.enabled()) continue
      const server = String(account.serverName() || '').toLowerCase()
      if (!/^(?:imap|pop)\.(?:gmail|googlemail)\.com$/.test(server)) continue
      const email = account.emailAddresses()[0]
      const id = account.id()
      if (!id || !email || !/^[^@\s\x00-\x1f]+@[^@\s\x00-\x1f]+$/.test(email)) continue
      if (!choice) { options.push({ id: String(id), email }); continue }
      if (choice.id !== String(id) || choice.email !== email) continue
      const inbox = account.mailboxes().find(box => box.name().toLowerCase() === 'inbox')
      if (!inbox || String(inbox.account().id()) !== choice.id) return 'null'
      const messages = inbox.messages
      const rows = []
      const count = Math.min(messages.length, 50)
      for (let i = 0; i < count; i++) {
        const message = messages[i]
        const key = String(message.id())
        if (choice.message && choice.message !== key) continue
        if (String(message.mailbox().account().id()) !== choice.id) return 'null'
        const row = { id: key, subject: String(message.subject() || '').slice(0,500),
          from: String(message.sender() || '').slice(0,320), date: String(message.dateReceived()) }
        if (choice.message) {
          const text = String(message.content() || '')
          return JSON.stringify({ ...row, text: text.slice(0,40000), limited: text.length > 40000 })
        }
        rows.push(row)
      }
      return JSON.stringify(choice.message ? null : rows)
    } catch (_) {}
  }
  return JSON.stringify(choice ? null : options)
}
ObjC.import('Foundation')
const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
inboxFor(JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, 4))))
`
function readMail(input: object | null, signal?: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    // Keep account names, Mail IDs and selections out of the process list and out of errors.
    const child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', gmailReader], {
      encoding: 'utf8', timeout: input ? 25_000 : 65_000, maxBuffer: 1024 * 1024, signal,
    }, (error, stdout) => {
      if (error) return reject(Error())
      try { resolve(JSON.parse(stdout)) } catch { reject(Error()) }
    })
    child.stdin?.on('error', () => reject(Error()))
    child.stdin?.end(JSON.stringify(input))
  })
}

export function macGoogle(home: string, focused: () => BrowserWindow | null, dialog: Dialog): MacGoogle {
  const cloud = join(home, 'Library', 'CloudStorage')
  return {
    cloud,
    async accounts() {
      const value = await readMail(null)
      if (!Array.isArray(value)) return []
      const accounts = value.map(record).map((row) => ({ id: string(row.id), email: string(row.email) }))
      return accounts.filter((item) => !!item.id && item.email.length <= 254 &&
        !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(item.email) &&
        accounts.filter(({ email }) => item.email === email).length === 1)
    },
    inbox: (account, message, signal) => readMail({ ...account, message }, signal),
    async pick() {
      const owner = focused()
      if (!owner?.isVisible()) return
      const choice = await dialog.showOpenDialog(owner, {
        title: say('Choose a Google Drive folder'), defaultPath: cloud, properties: ['openDirectory', 'noResolveAliases', 'dontAddToRecent'],
        message: say('Choose a folder in Google Drive for desktop under Locations in Finder.'),
      })
      if (!choice.canceled) return choice.filePaths[0]
    },
    async confirm(bot, kind, choices) {
      const owner = focused()
      if (!owner?.isVisible()) return
      const gmail = kind === 'gmail'
      const options = gmail ? choices : [say('Allow reading')]
      for (let offset = 0; offset < options.length; offset += 6) {
        const next = options.slice(offset, offset + 6)
        const more = offset + next.length < options.length
        const { response } = await dialog.showMessageBox(owner, {
          type: 'question', defaultId: 0, cancelId: 0,
          message: say(gmail ? 'Let %@ read a Gmail inbox in Mail?' : 'Let %@ read this Google Drive folder?', bot),
          detail: gmail
            ? say('Choose one account to share up to 50 recent inbox messages, including their text, with the Bot’s model. It cannot send mail.')
            : choices[0] + '\n\n' + say('This shares folder names and text, Markdown, CSV and TSV files in this folder and its subfolders with the Bot’s model. Drive may download files.'),
          buttons: [say('Cancel'), ...next, ...(more ? [say('More accounts')] : [])],
        })
        if (!response) return
        if (response <= next.length) return offset + response - 1
      }
    },
  }
}
