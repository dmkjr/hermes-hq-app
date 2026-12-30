import { isDeepStrictEqual } from 'node:util'
import { record, string } from '../../src/shared/identity'
import {
  at,
  chip,
  dated,
  label,
  longField,
  parts,
  pick,
  rows,
  safe,
  sentence,
  strings,
  text,
  textField,
  toggle,
  type Data,
} from './fields'
import { body, row, screen, type Page } from './page'
import { openLink } from './wizard'
import { agentFiles } from './agentFiles'

const name = (user: Data) => label(user, 'displayName', 'id')
const role = (user: Data) => label(user, 'effectiveRole', 'role')
const summary = (user: Data) =>
  parts(sentence(role(user)), strings(user.emails).join(', '), at(user, 'githubIdentity', 'login'))
const write = { grant: 'write' as const }
const author = 'git.coauthor.enabled'
async function identity(p: Page) {
  const me = await p.call('users.self')
  return record(me.profile ?? me)
}
async function assertUser(p: Page, id: string) {
  if (!id || text((await identity(p)).id) !== id)
    throw Error('Your profile changed. Refresh before continuing.')
}
type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown }
const settle = <T,>(fn: () => Promise<T>): Promise<Settled<T>> =>
  fn().then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
async function personal(p: Page, profileId: string, prefetched?: Settled<Data | undefined>) {
  const agentId = p.profile
  if (!p.can('users.personalFile.get')) return
  const check = (file: Data) => {
    if (
      (file.agentId !== undefined && file.agentId !== agentId) ||
      (file.profileId !== undefined && file.profileId !== profileId)
    )
      throw Error('Your profile or agent changed. Refresh before continuing.')
    return file
  }
  const load = async () => check(await p.call('users.personalFile.get', { agentId }))
  let file: Data
  try {
    if (prefetched) {
      if (!prefetched.ok) throw prefetched.error
      file = check(prefetched.value!)
    } else {
      file = await load()
    }
  } catch (e) {
    if (record(e).code !== 'FORBIDDEN') throw e
    p.group('Personal instructions', [
      row(
        'Personal instructions unavailable',
        'A multi-user gateway and an authorized profile are required. On a single-user gateway, edit USER.md in Agent files.',
        p.can('agents.files.list') && p.link('Agent files', screen('Agent files', agentFiles)),
      ),
    ])
    return
  }
  const content = string(file.content)
  const expectedHash = text(file.hash) || null
  const editable = content === safe(content, 4000)
  p.group('Personal instructions', [
    body(
      'What agents should know about you',
      content || 'Nothing written yet.',
      editable &&
        p.edit(
          'Edit instructions',
          'users.personalFile.set',
          [
            longField(
              'content',
              'Instructions',
              content,
              true,
              'Applies to you when using this agent. Up to 4,000 characters.',
              4000,
            ),
            toggle(
              'overwrite',
              'Replace intervening edits',
              false,
              'Use only to replace instructions changed on another device.',
            ),
          ],
          'Update your personal instructions for ' + agentId + '.',
          async (v) => {
            if (profileId) await assertUser(p, profileId)
            const latest = await load()
            const current = text(latest.hash) || null
            if (v.overwrite !== 'true' && (current !== expectedHash || string(latest.content) !== content))
              throw Error(
                'Your instructions changed. Copy this draft before reloading, or review the overwrite option.',
              )
            await p.call(
              'users.personalFile.set',
              { agentId, content: v.content, expectedHash: current },
              'write',
            )
            return 'Personal instructions saved.'
          },
          write,
        ),
    ),
    !editable &&
      row('Editing unavailable', 'These instructions contain protected text or exceed the gateway limit.'),
  ])
}
async function modelAccounts(p: Page, profileId: string, prefetched?: Settled<Data | undefined>) {
  const result = prefetched
    ? (() => {
        if (!prefetched.ok) throw prefetched.error
        return prefetched.value
      })()
    : await p.optional('users.listModelAccounts')
  if (!result) return
  p.group('Model accounts', [
    !!profileId &&
      row(
        'Attach a model account',
        'Use an authentication profile already saved on the gateway.',
        p.operation(
          'Link account',
          'users.linkAuthProfile',
          [textField('id', 'Authentication profile ID')],
          'Link an existing model account to this profile · ' + profileId,
          (v) => ({ profileId, authProfileId: v.id }),
          { ...write, sensitive: true },
        ),
      ),
    ...rows(result.accounts).map((account) => {
      const authProfileId = text(account.authProfileId),
        provider = text(account.provider)
      return (
        !!authProfileId && { ...row(
          text(account.label) || authProfileId,
          parts(provider, sentence(account.authType)),
          !account.selected &&
            p.operation(
              'Use account',
              'users.selectModelAccount',
              [],
              'Use ' + authProfileId + ' for ' + (provider || 'this model provider') + '.',
              { authProfileId, ...(profileId ? { profileId } : {}) },
              write,
            ),
          !!profileId &&
            !!provider &&
            p.operation(
              'Unlink provider',
              'users.unlinkAuthProfile',
              [],
              'Unlink ' + provider + ' from your profile. This affects the provider’s linked account.',
              { profileId, provider },
              { ...write, danger: true },
            ),
        ), status: account.selected ? { label: 'Selected', tone: 'good' as const } : undefined }
      )
    }),
  ])
}
type Scope = 'personal' | 'agent' | 'system'
const prefix = (scope: Scope) =>
  scope === 'personal' ? 'users.github.authorize.' : 'tools.github.authorize.'
const scopeName = (scope: Scope, p: Page) =>
  scope === 'personal'
    ? 'your personal account'
    : scope === 'system'
      ? 'gateway tools'
      : 'tools for ' + p.profile
const validUserCode = (flow: Data) =>
  !!text(flow.requestId) && /^[A-Z0-9-]{4,24}$/i.test(text(flow.userCode))
function authorize(flow: Data, scope: Scope) {
  const requestId = text(flow.requestId),
    code = text(flow.userCode)
  if (!validUserCode(flow))
    throw Error('OpenClaw did not return a valid GitHub device code.')
  const grant = scope === 'personal' ? 'write' : 'admin'
  const base = prefix(scope)
  let after = Date.now() + Math.min(60000, Math.max(2000, Number(flow.pollAfterMs) || 5000))
  return screen('Connect GitHub', (p) => {
    const method = base + 'poll'
    const url = text(flow.verificationUri) || 'https://github.com/login/device'
    const trusted = /^https:\/\/github\.com\/login\/device\/?$/i.test(url)
    p.group('GitHub device sign-in', [
      row(
        code,
        'Enter this code on GitHub to connect ' + scopeName(scope, p) + '.',
        trusted && openLink(p, url, method, grant, 'Open GitHub'),
        p.edit(
          'Check sign-in',
          method,
          [],
          'Verify the code and finish connecting ' + scopeName(scope, p) + '.',
          async () => {
            if (Date.now() < after)
              throw Error(
                'Wait ' + Math.ceil((after - Date.now()) / 1000) + ' seconds before checking again.',
              )
            const result = await p.call(method, { requestId }, grant)
            if (['pending', 'slow_down'].includes(text(result.status))) {
              after = Date.now() + Math.min(90000, Math.max(2000, Number(result.retryAfterMs) || 7000))
              return (
                'Still waiting for GitHub. Check again in ' +
                Math.ceil((after - Date.now()) / 1000) +
                ' seconds.'
              )
            }
            return {
              notice:
                result.status === 'success'
                  ? 'GitHub connected.'
                  : 'GitHub sign-in ended. Start again if needed.',
              next: 'back',
            }
          },
          { grant },
        ),
        p.operation(
          'Cancel sign-in',
          base + 'cancel',
          [],
          'End this GitHub device sign-in.',
          { requestId },
          { grant, done: () => ({ notice: 'Sign-in cancelled.', next: 'back' }) },
        ),
      ),
    ])
  })
}
const gitDetails = (account: Data) =>
  parts(
    at(account, 'account', 'login'),
    sentence(account.state),
    account.credentialState !== account.state && sentence(account.credentialState),
    sentence(account.source),
    dated('Expires', account.accessExpiresAtMs),
    at(account, 'gitAuthor', 'name'),
    at(account, 'gitAuthor', 'email'),
  )
async function github(p: Page, scope: Scope, prefetched?: Settled<Data | undefined>) {
  const personal = scope === 'personal'
  const agentId = p.profile
  const grant = personal ? 'write' : 'admin'
  const d = prefetched
    ? (() => {
        if (!prefetched.ok) throw prefetched.error
        return prefetched.value
      })()
    : personal
      ? await p.optional('users.github.status')
      : await p.optional('tools.github.status', { agentId, selectedScope: scope }, 'admin')
  if (!d) return
  const account = record(personal ? d.personal : d.effective)
  const pending = record(account.pending ?? d.pending)
  const resumable = validUserCode(pending)
  const stalePending = !!text(pending.requestId) && !resumable
  const title = personal ? 'Personal account' : scope === 'system' ? 'System tools' : 'Tools for ' + agentId
  p.group('GitHub · ' + title, [
    row(
      title,
      parts(gitDetails(account) || 'No account selected', stalePending ? 'Pending sign-in is incomplete' : ''),
      resumable
        ? p.link('Resume sign-in', authorize(pending, scope))
        : p.operation(
            'Connect GitHub',
            prefix(scope) + 'start',
            [],
            'Start GitHub sign-in for ' + scopeName(scope, p) + '.',
            personal ? {} : { scope, agentId },
            {
              grant,
              sensitive: true,
              done: (res) => ({ notice: 'Complete device sign-in.', next: authorize(res, scope) }),
            },
          ),
      stalePending &&
        p.operation(
          'Cancel sign-in',
          prefix(scope) + 'cancel',
          [],
          'End this incomplete GitHub device sign-in.',
          { requestId: text(pending.requestId) },
          { grant, done: () => ({ notice: 'Sign-in cancelled.' }) },
        ),
      personal &&
        p.operation(
          'Disconnect GitHub',
          'users.github.disconnect',
          [],
          'Remove your personal GitHub authorization from OpenClaw.',
          {},
          { ...write, danger: true },
        ),
      !personal &&
        p.operation(
          'Use stored token',
          'tools.github.configure',
          [
            textField('name', 'Stored secret name', '', false, 'Enter its name, never the token.'),
            textField('author', 'Git author name', '', true),
            textField('email', 'Git author email', '', true),
          ],
          'Use a managed credential for ' + scopeName(scope, p) + '.',
          (v) => {
            if (!/^[A-Z][A-Z0-9_]{0,127}$/.test(v.name)) throw Error('Use an existing secret name.')
            return {
              agentId,
              scope,
              mode: 'managed',
              secretName: v.name,
              ...(v.author || v.email
                ? {
                    gitAuthor: {
                      ...(v.author ? { name: v.author } : {}),
                      ...(v.email ? { email: v.email } : {}),
                    },
                  }
                : {}),
            }
          },
          { sensitive: true },
        ),
      !personal &&
        p.operation(
          'Inherit default',
          'tools.github.configure',
          [],
          'Restore inherited settings for ' + scopeName(scope, p) + '.',
          { scope, agentId, mode: 'inherit' },
          { danger: true },
        ),
    ),
    personal && !!d.system && row('Detected system account', gitDetails(record(d.system))),
  ])
}
export async function profile(p: Page) {
  const canSelf = p.can('users.self')
  const canPersonal = p.can('users.personalFile.get')
  const scopes = ['personal', 'agent', 'system'] as const
  const [selfRes, prefsRes, personalRes, modelsRes, ghPersonal, ghAgent, ghSystem] = await Promise.all([
    canSelf ? settle(() => identity(p)) : Promise.resolve<Settled<Data | undefined>>({ ok: true, value: undefined }),
    settle(() => p.optional('users.prefs.get', { keys: [author] })),
    canPersonal
      ? settle(() => p.call('users.personalFile.get', { agentId: p.profile }))
      : Promise.resolve<Settled<Data | undefined>>({ ok: true, value: undefined }),
    settle(() => p.optional('users.listModelAccounts')),
    settle(() => p.optional('users.github.status')),
    settle(() => p.optional('tools.github.status', { agentId: p.profile, selectedScope: 'agent' }, 'admin')),
    settle(() => p.optional('tools.github.status', { agentId: p.profile, selectedScope: 'system' }, 'admin')),
  ])
  const ghResults = { personal: ghPersonal, agent: ghAgent, system: ghSystem }
  let id = ''
  await p.part('Your profile', async () => {
    if (!canSelf) return
    if (!selfRes.ok) throw selfRes.error
    const me = selfRes.value!
    const profileId = (id = text(me.id))
    p.group('Your profile', [
      row(
        name(me) || 'Signed in',
        summary(me),
        !!profileId &&
          p.edit(
            'Edit display name',
            'users.setDisplayName',
            [
              textField(
                'name',
                'Display name',
                me.displayName,
                true,
                'Leave empty to clear your display name.',
              ),
            ],
            'Update your name on this gateway.',
            async (v) => {
              await assertUser(p, profileId)
              await p.call('users.setDisplayName', { profileId, displayName: v.name || null }, 'write')
              return 'Display name updated.'
            },
            write,
          ),
        !!profileId &&
          !!p.host.avatar &&
          p.edit(
            'Choose photo',
            'users.setAvatar',
            [],
            'Select and preview a photo for your profile on this gateway.',
            async () => {
              const avatarBase64 = await p.host.avatar!()
              if (!avatarBase64) return 'No photo selected.'
              await assertUser(p, profileId)
              await p.call('users.setAvatar', { profileId, mime: 'image/jpeg', avatarBase64 }, 'write')
              return 'Photo updated.'
            },
            write,
          ),
      ),
    ])
  })
  await p.part('Git preferences', async () => {
    if (!prefsRes.ok) throw prefsRes.error
    const prefs = prefsRes.value
    if (!prefs || prefs.status === 'no_durable_identity') return
    const choice = record(prefs.entries)[author]
    const enabled = choice === undefined || choice === true
    p.group('Git preferences', [
      { ...row(
        'Git co-author credit',
        'Adds you as a co-author to commits agents make for you.',
        p.operation(
          'Change credit',
          'users.prefs.set',
          [toggle('enabled', 'Include me as co-author', enabled)],
          'Update your Git co-author preference.',
          (v) => ({ entries: { [author]: v.enabled === 'true' } }),
          write,
        ),
      ), status: chip(enabled ? 'on' : 'off') },
    ])
  })
  await p.part('Personal instructions', () => personal(p, id, personalRes))
  await p.part('Model accounts', () => modelAccounts(p, id, modelsRes))
  for (const scope of scopes) await p.part('GitHub · ' + scope, () => github(p, scope, ghResults[scope]))
}

const list = async (p: Page) =>
  rows((await p.call('users.list', {}, 'admin')).profiles).filter((u) => text(u.id))
function member(profileId: string, title: string) {
  return screen(title, async (p) => {
    const users = await list(p)
    const member = users.find((u) => u.id === profileId)
    if (!member) throw Error('This profile is no longer available.')
    const display = parts(name(member), profileId)
    const others = users.filter((u) => u.id !== profileId)
    const ensure = async (id?: string) => {
      const latest = await list(p)
      for (const key of [profileId, id].filter(Boolean)) {
        if (
          !isDeepStrictEqual(
            users.find((u) => u.id === key),
            latest.find((u) => u.id === key),
          )
        )
          throw Error('The selected user changed. Refresh the profile.')
      }
    }
    p.group('Account', [
      row(
        display,
        summary(member),
        p.edit(
          'Change role',
          'users.setRole',
          [textField('role', 'Role', member.role, true, 'Leave empty to return to the default role.')],
          'Change gateway permissions for ' + display + '.',
          async (v) => {
            await ensure()
            await p.call('users.setRole', { profileId, role: v.role || null }, 'admin')
            return 'Role updated.'
          },
          { sensitive: true },
        ),
        p.operation(
          'Link email',
          'users.linkEmail',
          [textField('email', 'Email address')],
          'Link this address to ' + display + '.',
          (v) => {
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) throw Error('Enter an email address.')
            return { targetProfileId: profileId, email: v.email }
          },
          { sensitive: true },
        ),
        others.length > 0 &&
          p.edit(
            'Merge profile',
            'users.merge',
            [
              pick(
                'target',
                'Keep this account',
                others.map((u) => [text(u.id), parts(name(u), u.id)]),
              ),
            ],
            'Merge ' + display + ' into the selected account. The source profile will be removed.',
            async (v) => {
              await ensure(v.target)
              await p.call('users.merge', { sourceProfileId: profileId, targetProfileId: v.target }, 'admin')
              return { notice: 'Profiles merged.', next: 'back' }
            },
            { danger: true },
          ),
      ),
    ])
    await p.part('Channel identities', async () => {
      const links = await p.optional('users.listChannelIdentities', { profileId }, 'admin')
      if (!links) return
      p.group('Channel identities', [
        row(
          'Linked senders',
          'A linked sender can act as this user.',
          p.operation(
            'Link sender',
            'users.linkChannelIdentity',
            [
              textField('channelId', 'Channel ID'),
              textField('accountId', 'Account ID'),
              textField('senderId', 'Sender ID'),
            ],
            'Associate this sender with ' + display + '.',
            (v) => ({
              profileId,
              identity: { channelId: v.channelId, accountId: v.accountId, senderId: v.senderId },
            }),
            { sensitive: true },
          ),
        ),
        ...rows(links.links).map((link) => {
          const { channelId, accountId, senderId } = record(link.identity)
          const who = parts(channelId, accountId, senderId)
          return row(
            who,
            '',
            p.operation(
              'Unlink sender',
              'users.unlinkChannelIdentity',
              [],
              'Remove ' + who + ' from ' + display + '.',
              { profileId, identity: { channelId, accountId, senderId } },
              { danger: true },
            ),
          )
        }),
      ])
    })
  })
}
export async function members(p: Page) {
  const users = await list(p)
  p.group(
    'Gateway users',
    users.map((u) => row(name(u), summary(u), p.link('Manage ' + name(u), member(text(u.id), name(u))))),
  )
}
