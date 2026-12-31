import assert from 'node:assert/strict'
import { test } from 'node:test'
import catalog from '../src/shared/chinese.json'
import { onThisComputer } from '../src/shared/computer'
import { forThisComputer } from '../src/shared/localization'
import { dialogLanguage, say } from '../electron/dialogText'
import {
  chainedMessages,
  deviceMessages,
  errorWords,
  fieldMessages,
  valueMessages,
} from '../src/shared/errorWords'

test('a main process error reads in the language of the interface', () => {
  assert.equal(
    errorWords('Reconnect to this gateway before opening Tasks.', 'zh-Hans'),
    '打开“任务”前，请先重新连接此网关。',
  )
  assert.equal(
    errorWords('Reconnect to this gateway before opening Tasks.', 'zh-Hant'),
    '開啟「任務」前，請先重新連線此閘道。',
  )
  assert.equal(
    errorWords('Reconnect to this gateway before opening Tasks.', 'en'),
    'Reconnect to this gateway before opening Tasks.',
  )
  assert.equal(errorWords(undefined, 'zh-Hans'), '')
})

test('names and numbers inside an error stay as they came', () => {
  assert.equal(
    errorWords('Attach notes $& %@.txt again before sending.', 'zh-Hans'),
    '发送前请重新附加 notes $& %@.txt。',
  )
  assert.equal(errorWords('Enter a whole number from 1 to 40.', 'zh-Hant'), '請輸入 1 到 40 之間的整數。')
  // Whoever answers second hears where it was answered. A name that is not known has a sentence of its own.
  assert.equal(errorWords('Already declined on Otto’s iPhone.', 'zh-Hans'), '已在 Otto’s iPhone 上拒绝。')
  assert.equal(errorWords('Already allowed on your Mac.', 'zh-Hant'), '已在你的 Mac 上允許。')
  assert.equal(
    errorWords('plan.pdf changed or is missing. Choose it again.', 'zh-Hans'),
    'plan.pdf 已更改或缺失。请重新选择。',
  )
  assert.equal(errorWords('Saved for @otto', 'zh-Hant'), '已為 @otto 儲存')
  assert.equal(
    errorWords('Allow Contacts access in System Settings, then try again.', 'zh-Hans'),
    forThisComputer('请在“系统设置”中允许访问通讯录，然后重试。'),
  )
  // A server’s own words are not HQ’s to translate.
  assert.equal(errorWords('ENOENT: example', 'zh-Hans'), 'ENOENT: example')
  for (const key of [...valueMessages, ...chainedMessages, ...fieldMessages])
    assert.ok(Object.hasOwn(catalog, key), key)
})

test('a count, a form field and an error inside an error read in Chinese', () => {
  assert.equal(errorWords('Imported 4 settings.', 'zh-Hans'), '已导入 4 项设置。')
  assert.equal(errorWords('Reset 1 setting.', 'zh-Hant'), '已重設 1 項設定。')
  assert.equal(
    errorWords('3 of 5 confirmed · Check Notes, Plan', 'zh-Hans'),
    '已确认 3/5 项 · 请检查 Notes, Plan',
  )
  assert.equal(errorWords('Check Model.', 'zh-Hans'), '请检查“' + catalog.Model[0] + '”。')
  assert.equal(errorWords('Check Example field.', 'zh-Hant'), '請檢查「Example field」。')
  assert.equal(
    errorWords(
      'Imported 2 of 5. Review the rest and try again. Unlock secure storage on this Mac and try again.',
      'zh-Hans',
      'win32',
    ),
    '已导入 2/5 项。请查看其余项目并重试。请解锁这台电脑上的安全存储后重试。',
  )
  assert.equal(
    errorWords('Stopped at step 2 · quota exceeded', 'zh-Hans'),
    '已在第 2 步停止 · quota exceeded',
  )
  // A server’s sentence is not a form field.
  for (const text of ['Check your key.', 'Enter the code. Then retry.', 'Choose another model.'])
    assert.equal(errorWords(text, 'zh-Hans'), text)
})

test('Composio bulk and rate-limit reasons read in Chinese too', () => {
  assert.equal(
    errorWords(
      'Bot access failed or could not be confirmed. @ivy failed: This Bot already has a Composio key. Review it in Vault & keys before granting access.; @bot02 failed: This Bot has a different project key. Review it in Vault & keys. (+2 more). Try again.',
      'zh-Hans',
    ),
    'Bot 访问授权失败或无法确认。@ivy 失败: 此 Bot 已有 Composio 密钥。授予访问权限前，请在“保险库与密钥”中查看。 @bot02 失败: 此 Bot 使用另一个项目密钥。请在“保险库与密钥”中查看。 (+2 more)。请重试。',
  )
  assert.equal(
    errorWords(
      'The gateway failed. The gateway is limiting key checks. Try again in 30 seconds. The Composio key remains in Vault & keys.',
      'zh-Hans',
    ),
    'The gateway failed。网关限制密钥检查。请在 30 秒后重试。Composio 密钥仍保留在“保险库与密钥”中。',
  )
  assert.equal(
    errorWords(
      'Bot access failed or could not be confirmed. @ivy failed: This Bot already has a Composio key. Review it in Vault & keys before granting access. Try again.',
      'zh-Hans',
    ),
    'Bot 访问授权失败或无法确认。@ivy 失败: 此 Bot 已有 Composio 密钥。授予访问权限前，请在“保险库与密钥”中查看。请重试。',
  )
  assert.equal(
    errorWords(
      'Bot access failed or could not be confirmed. @plain could not be confirmed: raw failure; @other not attempted. Try again in 30 seconds to finish.',
      'zh-Hant',
    ),
    'Bot 存取授權失敗或無法確認。@plain 無法確認: raw failure; @other 未嘗試。請在 30 秒後重試以完成。',
  )
  assert.equal(
    errorWords(
      'Bot access failed or could not be confirmed. @a, @b not attempted. Try again.',
      'zh-Hans',
    ),
    'Bot 访问授权失败或无法确认。@a, @b 未尝试。请重试。',
  )
})

test('a main process message about this device says computer on Windows and Linux', () => {
  assert.equal(errorWords('This Mac is read-only.', 'en', 'darwin'), 'This Mac is read-only.')
  assert.equal(errorWords('This Mac is read-only.', 'en', 'win32'), 'This computer is read-only.')
  for (const text of deviceMessages) {
    const other = onThisComputer(text, 'linux')
    assert.doesNotMatch(other, /\bMac\b/, text)
    for (const key of [text, other]) assert.ok(Object.hasOwn(catalog, key), key)
  }
  // A gateway’s own Mac keeps its name.
  assert.equal(
    errorWords('Unlock the Mac and resume sharing in Hermes HQ Screen.', 'en', 'win32'),
    'Unlock the Mac and resume sharing in Hermes HQ Screen.',
  )
})

test('a native box takes its values in order and falls back to English', () => {
  const ask = () => say('Open this folder on %@ for @%@?', 'studio %@', 'otto')
  assert.equal(ask(), 'Open this folder on studio %@ for @otto?')
  dialogLanguage('zh-Hans')
  try {
    assert.equal(ask(), '要在 studio %@ 上为 @otto 打开此文件夹吗？')
  } finally {
    dialogLanguage('en')
  }
})

test('every translation keeps its values, and Traditional Chinese has no Simplified words for the same thing', () => {
  const marks = (text: string) => text.split('%@').length
  for (const [key, [hans, hant]] of Object.entries(catalog as Record<string, string[]>)) {
    if ([...valueMessages, ...chainedMessages, ...fieldMessages].includes(key))
      assert.deepEqual([marks(hans), marks(hant)], [marks(key), marks(key)], key)
    assert.doesNotMatch(hant, /托管|只讀(?!取)|遠程|捕獲|客戶端|重復|錄制|源碼/, key)
  }
})
