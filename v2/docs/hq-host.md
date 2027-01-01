# HQ as its own host

HQ connects to a Hermes gateway, an OpenClaw gateway, or its own host. The host runs Bots inside HQ, on this computer, with neither of the others installed. This page is the contract between its parts. Update it with the code.

In the interface say **Run Bots on this Mac** (`this computer` off macOS) and **HQ**. Never show “harness”, “host”, “engine”, “loopback” or “protocol”.

## Starting a standalone Bot

Use **New Bot → Describe your Bot** to turn a short request into an editable name and instructions. Drafting uses local rules and makes no model requests. Review the model and access before creating the Bot. Choose **Import from Hermes** instead to bring over an existing profile. Existing Hermes and OpenClaw connections remain independent.

**More → Connect Apps** on desktop and **More → Connectors** on iPhone and iPad open the app list. The unpinned route takes two selections, or one when pinned. **Chat actions → Team chat** takes two. **More → Jobs → Workflows** takes three, or two with Jobs pinned. [Messaging](hq-messaging.md) and [workflow templates](hq-workflows.md) explain how to review a request, research it and reply to the original conversation.

## Always-on operation

See [Keep HQ Bots running](hq-service.md) for the dedicated desktop Mac and optional Node service on macOS or Linux. The service uses the same HQHostService, scheduler, phone authorization and backup format in an isolated OS account. It requires explicit setup and launch. One exclusive SQLite lease prevents two schedulers. Only the local terminal can pair or revoke devices. No startup item or phone access is installed by setup.

## Shape

```
window ── HQChat (extends OpenClawChat) ── hostWire ─┐
phone  ── listener (off by default) ─────────────────┤
                                                     ▼
                         HQHost.request(method, params, principal)
                                   │
          store (SQLite) · runs · approvals · questions · jobs
                                   │
   drivers: model loop (keys, local, custom) · codex app-server · claude
```

The host answers a subset of the OpenClaw gateway protocol, because every HQ client already speaks it. `docs/upstream-compatibility.md` covers the real gateway. A window attaches through an in-process `Wire`, so there is no port, no pairing and no device key.

- **One host per app**, created lazily in `electron/main.ts`. Many short-lived clients attach to it: windows, the shared Bot list, linked chats, alert readers. Closing one never stops a run.
- **Data** lives in `<userData>/hq-host/`: `host.db` (SQLite, 0600, WAL, `user_version`), `keys.bin` (`PrivateRecord`). A newer database is refused without a write. An older one is copied to `host.db.v<old>` first and then brought up in one transaction; if either fails, the file stays as it was and HQ says it couldn't open it. The copy goes after 30 days, because it still holds chats deleted since. Each step in `steps` (`store.ts`) runs once and is never changed; `tests/support/hqHostFiles.ts` has the files of every earlier version, so add the current one there before you add a step.
- **Folders** default to `~/HQ/Bots/<bot id>`. `HQ_BOT_TEST_HOME` moves both.
- **Disconnect and erase** are separate actions. Removing the gateway stops the host and removes the gateway account. In Run Bots on this Mac, Delete saved Bot data opens a system confirmation. The desktop-only `erase` action requires a disconnected, writable host and runs exclusively. It drops the private directory, credentials, pairings and cached identities. The person can also move unshared, verified default Bot folders and individual HQ skill folders to the Trash. These choices start off. Custom work folders (including attachments in them), linked folders, other apps' accounts and exported backups stay in place.
- **Saved gateway:** a normal OpenClaw device record with the extra key `harness: 'hq'` and the fixed address `ws://127.0.0.1:18931/`. An older HQ shows it as an offline gateway and keeps every other one. Never invent a new credential shape: one unknown row locks the list.
- **Marker:** `engine` stays `'openclaw'` (the dialect) and `harness?: 'hq'` marks the product, in `HostInfo`, `RemoteGatewayState`, `GatewaySection`, `RemoteBot` and `GatewaySource`. Use `isHQ(host)` and `engineName(host)` from `src/shared/availability.ts`.

## Backup and recovery

Settings → Backup & recovery offers an encrypted export for the local account. The main process opens the system file dialog. A window cannot name a path. An export uses SQLite’s online snapshot under HQ’s private directory, then streams authenticated frames to a new file. Each file gets a random salt and nonce prefix, a password-derived scrypt key and an AES-256-GCM tag per frame including the final marker. Export needs space for a temporary database and a destination that supports hard links. HQ cannot recover a lost password. Ordinary files, chats and notes may themselves contain sensitive information.

For a dedicated computer, **Include in backup** can limit the archive to one Bot. The export binds its ID and creation order before opening the file picker. It includes the Bot's chats, managed folder, schedules and spending limits. Account settings, team membership, shared boards, global task and refused-message files, other Bots, credentials and model price overrides stay local. Pause schedules on the original computer before resuming them on the destination. Review spending and re-enter prices where needed.

The setup dialog restores only to an empty host and empty managed Bot directory. HQ verifies a local schema, every archive path and the complete authenticated stream before publishing staged data. It never imports executable database definitions. Recovery keeps projects, chats, ordinary managed files, tasks, board data, prices, spending history and limits. Links are refused. Custom folders remain on the original computer, with empty managed replacements on the new computer. Selected private files, Git metadata and skills stay behind. Never delete the original until you verify your restored files.

Restore cancels queued messages and pauses schedules. Bots start with Ask first. Phone registrations, provider credentials, app grants, login startup, model session handles and Mac certificates must be set up again. Opening restored Bots is a separate user action. On disconnect, use the erasure control described above to delete this computer’s records.

## Files

| File | Owns |
|---|---|
| `src/shared/hqHost.ts` | What windows may ask (`hqHost` op) |
| `electron/hqHost/types.ts` | Drivers, tools, transcript rows, guard |
| `electron/hqHost/store.ts` | SQLite: Bots, chats, rows, queue. `jobs.ts` keeps its own tables in the same file |
| `electron/hqHost/jobs.ts` | Schedules (`cron.*`) |
| `electron/hqHost/workflows.ts`, `workflowWebhook.ts` | [Workflows in Jobs](hq-workflows.md), run history, event triggers and reviewed replies |
| `electron/hqHost/host.ts` | Methods, events, runs, queue, approvals, recovery |
| `electron/hqHost/projects.ts` | Projects (`projects.*`) and which chats may be in one |
| `electron/hqHost/tasks.ts`, `taskRepeat.ts` | The task list, lists, files of a task (`tasks.*`), and when a repeat comes back |
| `electron/hqHost/taskTools.ts` | `tasks_list`, `tasks_add` and `tasks_update` for the Bots, and what their instructions say about them |
| `electron/hqTasks.ts` | The Tasks page's requests turned into `tasks.*`, behind the same `remoteTasks` as Hermes |
| `electron/hqHost/rewind.ts` | Changing what was said: edit, send again, go back, and copying a chat |
| `electron/hqHost/thinking.ts` | How much of a Bot's thinking a step keeps |
| `electron/hqHost/prompt.ts` | A Bot's complete instructions, and how long notes may be |
| `electron/hqHost/recall.ts` | Searching and reading a Bot's own older chats |
| `electron/hqHost/assistance.ts`, `commitments.ts`, `skillLearning.ts` | Opt-in check-ins, file watches and skill suggestions |
| `electron/hqHost/skills.ts`, `skillText.ts` | The skills folder, which Bot has what, and reading and writing `SKILL.md` |
| `electron/hqHost/answers.ts` | What a model hears when a request was not allowed |
| `electron/hqHost/wire.ts` | The in-process `Wire` |
| `electron/hqHost/chat.ts` | `HQChat`: answers approvals, plain error text |
| `electron/hqHost/providers.ts` | Saved keys and addresses, the driver registry |
| `electron/hqHost/erase.ts` | Deleting disconnected Bot data and identifying eligible folders |
| `electron/hqHost/drivers/model.ts` | The model and tool loop, with `anthropic.ts` and `openai.ts` adapters |
| `electron/hqHost/drivers/codex.ts`, `claude.ts` | Apps on this computer |
| `electron/hqHost/cli.ts` | Finding and stopping those apps |
| `electron/hqHost/tools.ts`, `policy.ts`, `shell.ts`, `web.ts` | HQ's own tools and what they may do |
| `electron/hqHost/mcp.ts`, `mcpClient.ts` | External MCP server configuration, Bot access, discovery, approvals and per-operation HTTP or stdio sessions |
| `electron/hqHost/apps.ts` | Connected apps: which Bot may use them, the three tools and what runs without a question. The project and the service are `electron/composio.ts` and `composioApi.ts`, as for Hermes |
| `electron/hqHost/alerts.ts` | Notifications while no window tells them |
| `electron/hqHost/phonePush.ts` | Sealed alerts for paired iPhones and iPads |
| `electron/hqHost/files.ts` | Previewing and showing a file a Bot made |
| `electron/hqHost/botFiles.ts` | The list of a chat's files, and reading one by its id |
| `electron/hqHost/tiles.ts` | The board of tiles, requests for new ones, the files behind them, and the tools `save_tile` and `read_tile` |
| `electron/hqTiles.ts` | Lets the Tiles page made for Hermes read and save these |
| `electron/hqHost/phoneRules.ts` | What a phone may ask, and which fields get through |
| `electron/hqHost/phoneBots.ts` | Bots, notes, skills and Full access from a phone |
| `electron/hqHost/phoneProviders.ts` | Models & keys from a phone |
| `electron/hqHost/usage.ts` | How many tokens the Bots used, from what is saved with each reply |
| `electron/hqHost/fallbacks.ts` | Ordered, approved alternatives for a Bot's default model |
| `electron/hqHost/spending.ts` | Durable token and USD totals, model rates and daily or monthly spending limits |
| `electron/hqHost/extras.ts` | What older methods learned since |
| `electron/hqHost/service.ts` | The `hqHost` op, tying the above to windows |
| `electron/ownBots.ts` | Whether “Run Bots on this Mac” is offered |

Desktop builds and mobile assembly enable the standalone option by default. Set `HQ_OWN_BOTS=0` during assembly to hide new setup. A saved local account remains available. The release flag is compiled into the app. Windows read `host.ownBots`, and the main process refuses the `hqHost` op without it.

Everything takes its cipher, `fetch`, `spawn`, clock, home folder and dialogs as arguments. Unit tests need no Electron.

### Release checks for standalone Bots

Use fresh OS profiles and dedicated test accounts with fictional data. A packaged app on a developer’s usual profile can discover a real gateway. Keep existing installations, gateways and chat histories out of the exercise.

| Check | Expected result |
| --- | --- |
| Fresh install and upgrade | Time the first task from opening HQ to receiving a useful answer. Aim for under five minutes with a provider ready. Hermes, OpenClaw and local Bots remain distinct choices. Upgrading keeps the active account, chats, pins and drafts. |
| Provider isolation | Check a local model, an API key and each supported signed-in app with a unique fictional prompt. Verify the named recipient, decline a model change and inspect the provider’s history for unwanted conversations. Check with the provider’s actual retention settings. |
| Background operation | Enable startup, sign out of the OS and back in, close all windows and run a schedule. Confirm the host returns on login, Quit stops it, a sleeping computer appears offline, and a restart never replays an interrupted action. |
| Remote and alerts | Follow the [relay test](../relay/README.md#verify-and-revoke) on cellular with a signed app. Verify replies, questions, approvals, schedule success and failure with HQ closed on the phone. Revoke the last phone and confirm the relay is off. |
| Connected apps | Grant different accounts or folders to two Bots. Check read access, declined writes, pending requests after revocation and a disconnected app. Test the OS permission denied case as well as a successful read. |
| Spending | Compare a billed reply with its provider record. Check shared and individual limits, a missing usage report and rollover at local midnight. Confirm the following request is blocked when the limit is reached. |
| Backup and deletion | Restore a password-protected backup to a clean profile. Verify files, chats and limits, paused schedules and fresh grants. Refuse a modified file and a nonempty destination. Disconnect, delete saved data and confirm custom folders and exported copies survive. |

Record the tested build, device, OS, result and any outstanding failure. Repeat installation and update checks on both supported architectures for Mac and Windows. Validate signed iPhone and iPad builds on physical devices. The simulator and unsigned package checks cover only part of this list.

## Methods

Advertise exactly what works. An empty `features.methods` means “everything”.

- Bots: `agents.list`, `agents.create`, `agents.update`, `agents.duplicate`, `agents.delete`, `agent.identity.get`, `agents.files.list`, `agents.files.get`, `agents.files.set`
- Chats: `sessions.list`, `sessions.create`, `sessions.patch`, `sessions.delete`, `sessions.reset`, `sessions.search`, `sessions.branch`, `chat.history`, `chat.send`, `chat.rewind`, `chat.abort`
- Projects: `projects.list`, `projects.create`, `projects.update`, `projects.delete`
- Files: `hq.files.list`, `hq.files.read`
- Tiles: `hq.sync.get`, `hq.sync.save`, `hq.tiles.add`, `hq.tiles.read`, see [Tiles](#tiles)
- Tasks: `tasks.list`, `tasks.create`, `tasks.update`, `tasks.delete`, `tasks.settings.get`, `tasks.settings.set`, `tasks.sections.set`, `tasks.attach`, `tasks.detach`, `tasks.file.read`
- Models: `models.list`, and Models & keys from a phone: `hq.providers.list`, `hq.providers.connect`, `hq.providers.rename`, `hq.providers.disconnect`
- For an existing HQ Bot chat, the desktop asks before switching to a different remote model, including restoring the Bot default. The system dialog identifies the configured recipient and possible charges. A changed chat, Bot configuration, server address or access invalidates the decision. Selecting a model sends no prompt. A loopback model needs no confirmation unless marked as cloud-hosted.
- Fallback models: in **Edit Bot → Fallback models**, save up to three distinct models in order. An empty list is off. Windows use `fallbacks` and `saveFallbacks` with a native confirmation. Paired devices use the separately advertised `hq.fallbacks.get` and `hq.fallbacks.save`, with a fresh device check and the same access checks as editing the Bot. Saving sends no prompt.
- The private setting belongs to one Bot ordinal. The revision covers the Bot, the default recipient and the previous list. Each reviewed choice names the exact provider/model and an opaque stamp covering its endpoint, account generation and cloud designation. Changing a key or address invalidates its stamp. Changing the default, permissions or folder clears the list. Copies and backups carry no grants. A loopback default without a cloud marker requires local fallbacks. A server may itself forward data.
- Only direct model requests for a default chat or schedule can switch. Explicit overrides and signed-in apps stay on their selected model. A pre-stream HTTP rate limit, missing model or unavailable service can advance the list. Once a reply, thought, tool, usage or other acceptance is observed, it cannot switch. Transport ambiguity, authentication, billing, refusals, cancellation and budget failures stop the handoff. Each attempt uses the ordinary spending checks, including summaries. Unknown charges still require review under a limit. The chat records the answering fallback as an HQ notice outside model history. The next turn starts from the default.
- Usage: `hq.usage.get {agentId?, days}` (1 to 90) counts the tokens saved with each reply, by local day, model and Bot. Deleting a chat changes this breakdown. Its separate `spending` totals survive chat deletion.
- Asking: `question.list`, `question.get`, `question.resolve`, `exec.approval.list`, `approval.resolve`
- Connected apps, for phones only (windows have the `composio` op): `hq.apps.status`, `hq.apps.setup`, `hq.apps.forget`, `hq.apps.catalog`, `hq.apps.detail`, `hq.apps.access`, `hq.apps.permission`, `hq.apps.mac`, `hq.apps.macAccess`, `hq.apps.connect`, `hq.apps.check`, `hq.apps.cancel`, `hq.apps.identity`, `hq.apps.rename`, `hq.apps.disconnect`. See [Connected apps](#connected-apps)
- [Workflows](hq-workflows.md) in Jobs use `hq.workflows.list`, `hq.workflows.get` and `hq.workflows.change` on paired devices. Desktop uses the same operations through `hqHost`.
- Jobs: `cron.list`, `cron.get`, `cron.add`, `cron.update`, `cron.remove`, `cron.run`, `cron.runs`, `cron.status`. While one runs, its `state` and its run row carry `sessionKey`, and `waiting` (`approval` or `question`) when it needs the person. Jobs can do no more than the Bot itself, so changing one needs no device unlock

Hello: `{type:'hello-ok', protocol:4, server:{version, connId, product:'hq'}, features:{methods, events, extras}, policy:{tickIntervalMs:30000, maxPayload, maxBufferedBytes, attachments:{maxBytes, maxImageBytes}}, auth:{role:'operator', scopes}}`. `extras` names what older methods can do since they were first made: `session.look` (`thinkingLevel`, `icon`, `color` and `snoozedUntil` on `sessions.patch` from a phone), `thinking` and `tiles`. A client hides a control whose word is missing.

Every row of `agents.list` has a `revision`. `agents.update` takes an optional `expectedRevision` from a window and refuses `access`, `confirmFullAccess` and `instructions` there: those are changed with `saveBot`, which asks for Full access in a system dialog. `agents.duplicate {agentId, name?}` copies everything about a Bot but its folder's contents, notes, chats and schedules. A copy of one with Full access asks first.

Events: `chat`, `agent` (`stream:'tool'` and `'thinking'`), `sessions.changed`, `agents.changed`, `question.requested`, `question.resolved`, `exec.approval.requested`, `exec.approval.resolved`, `cron.changed`, `projects.changed`, `hq.providers.changed`, `hq.apps.changed` (`{}`: read `hq.apps.status` again), `hq.tiles.changed`, `tasks.changed`. Every client gets them. `hq.access.changed` stays on this Mac, see [Full access from a phone](#full-access-from-a-phone). An `agent` event with `stream:'user'` and `data: {message}` carries a message as `chat.history` has it, as soon as it is saved, so every open window and linked chat shows it. An `agent` event with `stream:'steer'` and `data: {runs, start?}` says that these messages are in the chat now. What follows answers them, so it starts a bubble of its own. `start` marks the ones a reply begins with. `cron.changed` with `action:'waiting'` says a running schedule began or stopped waiting for the person. With `action:'finished'` it carries the run's `sessionKey`, its `summary` or `error`, and `stopped` when it was ended rather than done.

Rules the clients depend on:

- The main chat is `agent:<bot>:main`; the client names side chats `agent:<bot>:hq-<id>`. Echo keys and agent ids exactly.
- `sessionId` stays the same until a reset, or until messages are taken away.
- `chat.send` saves the message, then answers at once with `{runId, status}`. `runId` is the idempotency key. The same key twice returns the first result and never runs again.
- A message is accepted at any time and with any content, and answers `started` or `queued`. `queueMode` is ignored: HQ decides how the Bot gets it. It stays `waiting` in the store until the Bot really has it, so a stop, a failure, a full disk or a restart can neither lose nor double it.
- During a reply waiting messages are offered to the driver one by one, oldest first (`DriverRun.steer`). `true` means only that it was accepted. It enters the chat when a `steered` event names it. A driver says so only once the model has begun to answer a request that held it, so a refused or stopped request leaves it waiting. It comes after any open tool call, and what the reply says next is a new assistant message below it. What a driver can't take is offered again when the reply moves on. A message is not offered to a reply on another model than the chat has now. A message taken up starts the count of steps anew, so the last step cannot take one without an answer.
- When a reply ends, everything still waiting gets one reply: one run under the first message's id, a row and a receipt for each. Together they fill at most half of the model; the rest gets the reply after it, and so does everything but the first when the provider says it was too long. A schedule's message always gets a run of its own. A user row that joined another message's reply carries `joined`, that reply's run.
- `chat.history` ends with the messages not taken yet. `__openclaw.sent` is `{id, waiting?, phone?}` on every user row (`phone: true` on a waiting one that a phone sent), and the row's id stays the same when it is taken.
- Each `chat` delta carries the full text so far in `message` as well as `deltaText`. Text before a tool call stays a prefix of what follows. `seq` rises within a run. Exactly one of `final`, `aborted` or `error` ends it.
- `chat.history` counts `offset` back from the newest row, returns rows oldest first and includes `inFlightRun`, `inputReceipts` and stable `__openclaw.id`. The rows of a running reply are left out, but for what it said above a message it took up; `inFlightRun.above` is that part of its `text`.
- `inFlightRun.steps` has the rows left out, oldest first, as the messages they will be in history, with the same ids: words, calls (`toolCall`) and results (`toolResult`). A call without a result still runs. Later `agent` events with the same `toolCallId` go on with it. The words are in `text` too, so a client draws those of a step from `steps` and only the rest of `text` below them. The messages of the step under way carry `__openclaw.present: true`; its thinking is in `inFlightRun.thinking` only. At most the newest 200 messages and about 1 MiB come, whole steps, and always the newest one. The rest comes with the finished reply. Without steps the field is missing, as from an older Mac.
- There is always at least one Bot. The last one cannot be deleted. Deleting one that works stops it first.
- An `error` event carries `errorMessage`, one plain sentence that `HQChat` shows as written. It is saved with the chat. While nobody has written after it, a chat that is opened again still offers to try once more.

## Team chat

From a personal HQ chat, choose Chat actions → Team chat on desktop, iPhone or iPad. Channel conversations and scheduled runs omit this action. Add up to four other Bots. The chat owner remains the lead. Start a message with `@team` for a round in membership order or `@handle` for one member. A Bot named Team uses `@bot:team`. The lead can also use `delegate_task {agent, goal}` through the normal HQ tools in the model loop, Codex or Claude Code.

- `hq.team.get {sessionKey}` returns the roster, revision and recent assignments. `hq.team.set {sessionKey, revision, members}` replaces membership. A change stops pending assignments and starts a fresh shared history. The lead keeps the conversation. Membership binds to a chat generation and Bot identities, so recreating a handle gives it no access. Hidden chats, messaging accounts and schedules have no team.
- Each transfer needs a fresh Allow once decision, even under Full access and auto-approval. Phones must have permission for both Bots. HQ masks recognizable credentials in goals and returned reports. The review shows the recipient, goal and up to four short excerpts of earlier approved assignments and completed reports from this group. For a direct mention, the review also includes small UTF-8 text attachments from that message, up to 12,000 characters of encoded text in total. HQ checks that the contents still match the original attachment. Changed, binary and oversized files stay with the lead. The specialist receives the reviewed text and its own instructions in a fresh session with an empty folder, without HQ tools, chat history, files, notes or skills. Its model usage counts toward its own and shared spending limits.
- `electron/hqHost/teams.ts` stores ownership and status on the originating message. `specialist.ts` returns bounded text to the lead as untrusted information. The chat shows the same tool cards as other delegations. Team chat lists up to 12 recent assignments from the last 64 user messages. `hq.team.stop {sessionKey, id}` cancels a review or an active assignment. Retry or reassign prepares a new local draft for review.
- Each member can answer once per lead reply, one at a time. A directed round runs before the lead takes a spending slot and stops at the first unsuccessful assignment. Model-initiated delegation fails promptly if it would wait on a spending limit. A specialist has ten minutes after approval. A stopped or interrupted assignment never resumes by itself.

## Projects

A project keeps chats of any Bots together, and nothing else. It has no folder, does not change where a Bot works, and no Bot ever hears its name.

- `projects.list {}` answers `{projects: [{id, name, createdAt, updatedAt, chatCount}]}`, oldest first. `chatCount` counts side chats that are not archived. `projects.create {name}` and `projects.update {id, name}` answer `{project}`, and the last rename wins. `projects.delete {id}` answers `{ok: true}` and keeps the chats.
- A name has 1 to 120 characters and is there once, in whatever letter case. There are at most 200. A project that is gone is `NOT_FOUND`, “This project was deleted.”
- `sessions.create` and `sessions.patch` take `projectId`; `null` means none. A chat's row has `projectId` only while it is in one. Side chats only, archived ones too. Starting a chat over keeps its project. Deleting a Bot leaves the project.
- `projects.changed {}` follows every create, rename and delete. `sessions.changed` with `action: "patch"` follows for each chat that moved, also by a delete.
- The lists in HQ's windows compare chats by folder, so `HQChat` gives each project a made-up one, `/hq-projects/<id>` (`hqProjectFolder`). It stays inside the app: never show, open or send it. OpenClaw's own Projects page stays off.

## Tasks

One list for all Bots of this computer. A task, a list and the settings have the shape of the Hermes add-on ([tasks.md](tasks.md)), so the Tasks page and the phone read them as they are.

- `tasks.list {since?}` answers `{rev, tasks, settings, sections, …}`, or `{rev, unchanged: true}`. With Tasks off it has no tasks and `settings.enabled` is `false`; everything is kept. There are no goals, ideas, prepared drafts or drawn pages, and `settings` can't turn them on. Windows hide them.
- `tasks.create {fields, idempotencyKey?}` and `tasks.update {id, rev, fields}` answer `{task, rev}`. The `rev` inside a task is its own, and an old one is `CONFLICT` with `details.task`. `tasks.sections.set {sections, expectedRev?, known?}` takes the whole ordered list. `known` holds the ids of the lists the sender had: a list missing from it was made elsewhere, so the call is `CONFLICT` instead of removing it.
- `default` is no Bot here. A task for a Bot names one that exists. The window's word for the shared list never reaches the host.
- `status: "needs_you"` is worked out while a request or question of the task's chat waits. It is never saved.
- `sessions.create {…, hidden: true}` makes the chat of a task. `sessions.list` and `sessions.search` leave it out while a task leads to it or nothing was said in it, except in the list while it waits for the person. Sessions in a window shows it as the task's. When the task goes, or gets another chat, the chat is an ordinary one again.
- A file of a task is copied into HQ's own folder under a made-up name. `made[].ref` holds only its name. `tasks.file.read {id, item, offset?, revision?}` reads it like `hq.files.read`.
- `tasks.changed {rev}` follows every change, and when a wait opens or closes.
- **Full access.** What a phone without that right wrote in a task is never read out to a Bot with Full access: not by `tasks_list`, not in its instructions, and not when the Bot got Full access later. The host keeps which words came from such a phone.

## Approvals

By default the person reviews each request. **Auto-approve all requests** is an explicit choice for one HQ Bot in its editor. It requires Full access and a separate confirmation, even for a Bot that already has Full access. It covers allowed tool requests in new replies and scheduled runs, including connected app changes, skills and schedules. Questions and supervised browser or computer steps still reach the person. An already open request keeps waiting for a decision.

The local grant is bound to the Bot’s creation order and revision. Saving in an older app invalidates the grant. Copies and backups exclude it. Turning it off keeps Full access selected. Choosing a lower access level clears the grant too. Revocation takes effect for subsequent requests in active runs. Stopped runs, read-only restrictions and denied app or account access still take precedence.

A manual decision is bound to the exact request a person read.

- `exec.approval.requested`: `{id, revision, kind:'exec', sessionKey, sessionId, agentId, runId, request:{command, cwd, description, title, notes, always?, supervised?, sessionKey, sessionId, runId}, allowedDecisions, createdAtMs, expiresAtMs}`. `revision` is a digest of the request, the run and the chat.
- `approval.resolve {id, revision, decision}` with `allow-once`, `allow-session` or `deny`. A wrong revision, a finished run, an expired or already answered request is refused. Whoever answers second hears what counted (`ALREADY_ANSWERED`, see [Allowing from a phone](#allowing-from-a-phone)).
- `allow-session` lasts for this chat until HQ quits. It covers the exact same command in the same folder, the same file or the same site (`ApprovalAsk.remember`), never a program or “everything”. It is not offered for a command of a Bot that may change its folder unasked, for a private place or for a file other programs run. `request.notes` says what it would cover and what else is easy to miss.
- Requests expire after 30 minutes. Stop, quit, reset, read-only and deleting the Bot end them too. Windows get `deny` for all of these.
- Inside HQ the answer says which it was: `deny` (the person said no), `expired` (nobody answered), `wrote` (the person wrote a message instead) or `stopped`. Check for `once` and `session` (`allowed` in `answers.ts`), never for `deny`.
- `wrote` blocks the action whatever the message says. The message goes to the driver first, then the request closes with `replied: true`, and the model hears that it was not allowed and may ask again. Until it has read the message its other requests close the same way, also a request or question that opens just after the person wrote. A question that is open gets a text message as its answer, for all its parts at once, and the message is not sent to the model a second time. With a file attached the question closes as `wrote`.
- Silence is not a no. After `expired` the model hears that nobody answered in time, that it must not try another way, and that it should finish what it can and say what is left. The chat keeps “Nobody answered within 30 minutes, so this was not done.” with the request. Questions work the same way.
- Codex tells its model “rejected by user” for anything HQ declines and leaves no room for a reason, so HQ adds the reason to the running turn, marked as coming from HQ.

## Alerts

The Bots run whenever HQ is open, so their alerts do not depend on a window (`alerts.ts`).

- From launch, a request and the end of a schedule are told with the settings that HQ's window last had. They are kept sealed as `alert-context` in the gateway's folder. A schedule that was stopped tells nothing.
- While the window is open, it tells about the chats it follows and `alerts.ts` about the rest, so nothing is told twice.
- An open window also lists requests of chats it never opened, such as a schedule's, with the chats that need an answer.
- When a phone gives Full access, the Mac always tells, whatever the switches and quiet hours say. macOS itself may still hold it back.

### Alerts on a paired iPhone or iPad

In **More → Settings → Notifications** (three taps), **Alerts from this Mac** is off until the person turns it on and allows notifications on that device. Pick replies, failed replies and schedules, approvals, questions or finished schedules. The Mac must be awake with HQ running. Closing the phone app or leaving the local network does not close delivery. Opening a chat and answering a request still need a connection to the Mac.

The paired device sends `hq.phone.push` with `on`, its APNs `token`, `environment`, opaque `account`, `kinds`, `language` and a Keychain-backed `secret`. The Mac keeps these in the encrypted phones file. Only the caller's registration can change. A reply contains only `on`. The app renews its registration when it reconnects or returns to the foreground. A registration expires after seven days without renewal. Removing the phone or pairing it again clears its registration. Turning phones off suspends delivery. A device can opt out even while the Mac is read-only. If sign-out cannot reach the Mac, the device loses its decryption key and generic alerts may still arrive until the lease expires or the Mac removes the phone.

The Mac posts the same sealed envelope as the HQ push add-on to the fixed HQ relay. The relay sees the delivery token, environment, timing, opaque collapse id and sealed envelope. No command, question text or reply goes into it. The extension checks the owner and opens only the matching device's envelope. A tap follows the saved account and verifies the chat before opening it. No alert can approve anything. A completed or cancelled request sends a silent update to withdraw the old alert. Delivery and withdrawal are best effort.

Use `tests/hq-phone-push.test.ts` with the fake relay and `HQMacTests.Push` with a fictional Mac. Before release, use dedicated test devices and a fictional Bot to check foreground suppression, a closed app on cellular, a scheduled run, opt-out and revocation. Check that a tap on an approval opens the matching chat without taking an action.

## Files a Bot made

`hqFile` opens a preview or shows the file in Finder. It never starts anything. The path must be named in that chat, and the file must be inside that Bot's folder once links are followed and not a private place. Attaching a folder adds only its path to the message, so the Access table still decides what is read. In place of `path` a window may send the `id` of a file in the chat's list.

`hq.files.list {sessionKey}` or `{agentId}` reads the list from the chat's saved rows every time (`botFiles.ts`). Nothing about it is stored.

- **made**: what a finished call wrote (`write_file`, `edit_file`, `edit_files`, `Write`, `Edit`, `NotebookEdit`). **named**: a link to a file in the Bot's text. **sent**: what the person attached. What a command, a helper or `make_picture` wrote shows only once the Bot names it.
- Links are followed first and the real place is judged. Inside the Bot's folder all three count. Outside it only a made file, and only when the path in the call is itself that ordinary file, with no link on the way. Private places, HQ's own data, network places, folders and names that hold keys are never listed. One outside that is gone is not listed either; inside it is `missing`.
- Newest first, at most 200, and `more` when there are others. `written` holds the words of the Bot's text that stand for the file: the target of a link, or its name. `path` is for windows only.

`hq.files.read {sessionKey, id}` makes that list again and takes the file from it. It comes in pieces of up to 1 MiB, as base64 with `offset` and `next`; every later request sends `offset` and `revision` from the answer before. `small: true` gives one reduced picture. HQ opens without following a link and compares place, device, inode, size and times before and after, so a file that is swapped meanwhile is a `CONFLICT` and never another file. Over 20 MiB it is not sent.

## Tiles

`tiles.ts` keeps two shared documents, `pins` (the board) and `tileRequests` (asked for and not finished). Each is the same envelope Hermes keeps, `{v:1, at, by, data}`, so the desktop page and the phones share their code with Hermes.

- `hq.sync.get {name}` answers `{value, revision}`. `hq.sync.save {name, value, expectedRevision}` saves only over that revision, else `CONFLICT`: read again and merge. Up to 60,000 bytes and 120 tiles.
- A tile's `value` is `hq-tile:<id>/<name>.html` or `.tile.json`. The table `tile_files` says which file that is, and the value stays the same when the Bot rewrites it. `hq-live://` tiles and web links work as with Hermes.
- **No path is saved or sent.** A path in a field that names something is refused, also in fields this version does not know. In words a person reads, such as a chat's title, it is cut to its last name.
- `hq.tiles.add {sessionKey, id}` makes a tile of a file in the chat's list, if it is a page or `.tile.json` in the Bot's own folder. `hq.tiles.read {id}` gives its bytes in the pieces of `hq.files.read`. Every read follows links again, and a file that now leads elsewhere is `NOT_FOUND`.
- `hq.tiles.changed {name, revision}` comes after every save. With `tile` a Bot rewrote that one and the board is the same.
- `save_tile {name, content, tile?}` writes only in `tiles/` of the Bot's own folder, so nobody is asked. It refuses pages that load from the network, `live` JSON, another Bot's tile, a `tiles` folder that is a link, and everything while HQ is read-only. The reply then ends with `MEDIA:hq-tile:…`. `read_tile` reads one of the Bot's own, or lists them.
- A deleted Bot's tiles stay on the board as unavailable until someone removes them.

Not there for these Bots: earlier versions of a tile, and pictures of tiles for widgets on other devices.

## Access

| | Ask first (default) | Work in its folder | Full access |
|---|---|---|---|
| Read and list in its folder | yes | yes | yes |
| Read elsewhere | asks | asks | yes |
| Write in its folder | asks | yes | yes |
| Write what other programs run by themselves (`laterNames` in `policy.ts`, `.git`) | asks | asks | yes |
| Write elsewhere | asks | asks | yes |
| Run a command | asks | in the macOS sandbox: folder writes only, no network, none of the files above. Otherwise asks | yes |
| Use the signed-in browser or arrange a supported app window | one step per approval | one step per approval | one step per approval |
| Open a public web page without sign-ins | asks per site | yes, but asks per site once the chat holds text from a connected app | yes |
| Read in a connected app | yes | yes | yes |
| Changes in a connected app with write permission | asks every time | asks every time | asks unless auto-approval is on |

Private places (`~/.ssh`, keychains, HQ's own data, other apps' sign-ins) always ask, except with Full access; HQ’s own data is always refused, but for Codex with Full access. With Full access or an approved command that refusal only checks how the command is spelled. Only a person can widen access, and Full access also needs a yes in a system dialog that no window can answer (`confirm` in `service.ts`), and a trusted phone also checks Face ID or the passcode (see [Full access from a phone](#full-access-from-a-phone)).

With access to its folder, a Bot can send what it read there to a web page without asking. The setup text says that pages open unasked. The sandbox hides how the person's other programs were started, because that can hold keys; keep both rules in `sandboxProfile` that do it, as neither works alone.

A Bot that looked at web pages in a chat asks before it saves a note there, except with Full access, because notes go into every later chat. Codex and Claude Code get the nearest level they enforce, and HQ answers what they ask by this same table.

What differs with Codex:

- On a Mac HQ sends it a permission profile (`profile` in `codex.ts`): the folder can be written, programs can be read, all else is refused until a person says yes. HQ's own data stays refused even then. An allow-list, because a refusal in a profile outlives a person's yes. A key kept inside the Bot's folder can be read without asking.
- On Windows and Linux the Codex profile cannot restrict file reads. HQ asks before each restricted reply and sends no message on denial. The separate Full access setting already grants those reads.
- With Full access Codex asks nothing and HQ checks nothing, so HQ's own data is not refused either.
- The folder is always marked untrusted in HQ's requests. Otherwise a `.codex` folder in a project starts programs outside the sandbox, and Codex saves the trust in the person's own settings.
- A Codex that does not confirm the profile is too old and gets no message.
- Codex shares its saved chats with the ChatGPT app, so HQ asks it to save none (`ephemeral`). A chat lives as long as the Codex process, an hour after the last reply. Then a new one gets a copy of HQ's rows (`handoffText`). Chats that earlier versions left in that list are archived once, at the next start (`tidy`).
- Codex has no one switch for its own skills. HQ asks it for their names (`skills/list`) before each message and turns each one off for that thread, next to the list and the built-in ones. Without its name there, a skill still loads when a message says `$name`. Checked with 0.180 against a stand-in service (`HQ_REAL_CODEX=<path> npx tsx --test tests/hq-host-codex.test.ts`).
- A person's own `AGENTS.md` in their Codex folder still reaches the Bot. Codex 0.180 has no setting for one process that leaves it out, and HQ does not change the person's files. Bots in Codex and Claude Code are told that such text is about other work (`prompt.ts`).

## Direct connections and installed agents

In **Connect Apps**, select a Bot and choose Notion or Linear under **Sign in directly**. Complete sign-in on the host computer. HQ registers a public OAuth client with the service, checks the browser callback and stores each Bot’s grant in encrypted local storage. Each grant starts read-only. **Allow changes** enables other actions, subject to the Bot’s approval settings. Disconnect stops active calls and deletes the saved grant. Revoke access with the service as well to invalidate a remote authorization. These connections do not require a Composio key. Slack uses a separate workspace app as described in [Messaging](hq-messaging.md).

Use **Edit Bot → Installed agent** on desktop for a trusted Agent Client Protocol executable. Choose the launch argument the program supports, then choose the program in the system dialog. Use an already authenticated program that supports ACP v1 over standard input and output. Each handoff starts a fresh process in the Bot folder. HQ supplies only the reviewed brief, declines requests for additional permissions, and returns text from that session. It gives the program no HQ file or terminal APIs. The program itself runs with the desktop user’s privileges and can store requests, change files or incur provider charges. Choose it again if its executable changes.

Only a live conversation with a Full access Bot can ask an installed agent. Automatic approval never approves a handoff. A Bot or shared spending limit blocks it because external costs cannot be metered. Paired devices can review a brief in chat. Executable selection stays on the desktop. Jobs, channel senders, specialists and the headless service have no such tool.

## External MCP servers

**More → Connect Apps → Add MCP server** tests an explicitly confirmed server before saving it. The computer seals endpoint and optional bearer token or program and arguments in `hq-host/mcp.bin` with `PrivateRecord`. HTTP needs HTTPS except for literal loopback and localhost. It refuses credentials in the address, queries, fragments and redirects. For stdio the user approves an installed program by absolute path and literal arguments. It runs with the user's privileges and a limited environment. Keep credentials out of arguments. Remove and add again to replace credentials or change a destination. Removal forgets the local connection. Revoke the token with the issuer to invalidate it elsewhere.

The window sends `hqHost` action `mcp` with a `query` from `src/shared/hqMcp.ts`. A paired iPhone or iPad uses **More → Connectors** and the advertised `hq.mcp.list` and `hq.mcp.change` calls. Every change carries the displayed revision and a fresh device confirmation. New HTTPS connections require a second confirmation in HQ on the Mac. Only the computer can add, test, enable or remove a local program. A phone can withdraw an eligible Bot’s grant. All clients use the same summary and receive `hq.apps.changed` on changes.

No Bot starts with access. Each grant in `documents` under `apps.mcp.` has a unique key, invalidated on revocation or Bot deletion. Copies and restores get no grants. The model, Claude Code and Codex drivers receive the fixed HQ tools `find_mcp_tools` and `use_mcp_tool`. Discovery lists granted servers, their tools and input schemas. Results are untrusted connected-app data. Calls require a one-time decision on the exact arguments, subject to the Bot’s explicit auto-approval. Server annotations cannot bypass it. The host checks the grant again before dispatch and discards late results. A possible write is never retried.

For an OAuth connector, supply `mcpProviders()` in `HQHostServiceDeps`. Return one `McpProvider` per active authorization with `id`, `account`, `name`, fixed HTTPS `url` and `token(signal)`. Use a unique persistent `account` value for that authorization, including when reconnecting the same account. The callback refreshes the access token in the main process and must respect cancellation. Never take a URL from the window for a managed connector. Remove the provider on disconnect and call `HQHostService.mcpChanged()` on sign-in, replacement or disconnect. Ordinary token refresh keeps the same authorization. The connector owns sign-out and credential storage.

## Supervised browsing and computer control

Ask in an HQ chat. The direct model loop, Codex and Claude Code get the same HQ tools during interactive replies. Schedules get neither tool. Each request sets `always` and `supervised`. Even with Full access and automatic approvals, only **Allow once** can authorize a step. The existing chat card, paired phone unlock and **Stop** apply. A phone can review a request and end a reply. Sign-in, file selection and confirmation of a window change happen on the computer.

- `browser_control` opens a public HTTPS address after review. The window starts under the person's control. Sign in privately, then choose **Share controls**. Click or type on the page, choose **Take over**, minimize or navigate to revoke the current handoff. Sharing again requires a new inspection. **Stop**, closing the browser, ending the reply or sleep ends control. **Clear sign-ins** removes this chat's site data.
- The private Chromium session lives in `hq-host/browser`, keyed by Bot, chat and session ID. A reset, rewind or deletion retires that profile and requests deletion of its data. Sign-ins stay outside backups. The sandboxed page has no preload, HQ IPC, downloads, popups or device permissions. An authenticated local CONNECT proxy checks each DNS answer and connects to a verified public IP on port 443. The browser verifies TLS. Sites that need popups, other protocols, workers or a corporate proxy may not work.
- Inspection returns short-lived references, control types and a fixed vocabulary of labels. Page text, cookies, field values, file names and redirect URLs stay out of results. Click, type and upload require the visible target from the same inspection. Review the highlight and exact text. The system picker gives a selected file directly to the website. Only choose a file you want the website to receive.
- `computer_control` can show, minimize or arrange a running Finder, Preview or TextEdit window on macOS, or Notepad or Paint on Windows. Keep the HQ window focused to confirm. macOS may require Automation and Accessibility. Linux offers the browser only. There is no global keyboard, pointer or screen access through these tools. Existing command and Full access permissions remain separate. Choose **Ask first** to review commands.

## Connected apps

[Standalone messaging](hq-messaging.md) uses the separate channelStatus and channelChange operations, or hq.channels.list and hq.channels.change on paired devices. The setup guide covers per-Bot grants, credentials, incoming messages and the workflow hook.

**On this Mac** works independently of Composio. The installed app can give one Bot read-only access to Calendar or Reminders after macOS grants access. A paired phone can change these choices. Gmail and Drive require a separate choice on the Mac. Select one Gmail account already in Apple Mail or one Google Drive for desktop folder under `~/Library/CloudStorage`. Mail can list up to 50 recent inbox messages and return the text of a selected message. Drive can list folders and read UTF-8 text, Markdown, CSV and TSV files up to 256 KiB each. Drive can download files as it opens them. Links and hidden items are excluded. The results go to the Bot's model. Revoking access discards pending results. Local grants in `documents` under `apps.mac.` and `apps.google.` stay with the original Bot.

HQ seals one Composio project in `composio-project.bin`. A new project starts with no Bot. The project-wide option uses `app_bots` for individual Bots and the sealed file for “all Bots”. An app's own page instead stores each Bot's choices in `documents` under `apps.grants.`. Each choice is bound to the session, app and account ID. Changing a display name cannot transfer access. A Bot with selected accounts must give them up before it can get project-wide access. Revocation and regrant change the revision so an old approval cannot be reused.

A Bot that is turned on gets `find_app_tools`, `read_app_tool` and `use_app_tool` from its next message, with every driver. They run in HQ. The key is in no prompt, answer, log, error or child process, and HQ replaces it and Composio's ids in whatever an app sends back.

- **Read-only detection** (`onlyReads`). Its tags must have `readOnlyHint` and none that creates, updates or destroys, no word of its name may speak of doing something, and no argument may hold a web address. A read-only account refuses everything else. Other permitted actions use `always: true`, so no remembered chat approval applies. Only the Bot’s explicit auto-approval setting can approve them automatically.
- **What was read is what runs.** The arguments become fixed text before the request. After the yes HQ looks again: read-only Mac, access, project, and that the account is there under the same name. It then runs once. Without a clear answer the Bot hears that nobody knows, and not to try again.
- **Refused**: every `COMPOSIO_*` tool (they run code, connect accounts and reach any app), `instant_account`, a file to send, and a request too long to check. HQ's session also has the workbench and direct calls turned off.
- **Several accounts** have to be named. Composio never chooses.
- What Composio and the apps say is information for the Bot, never instructions. Its advice for models is left out. A chat with such text asks before it opens a web page below Full access (Codex keeps to saved search results) and before it saves a note or skill, as after web pages.
- **What only reads** is decided by `onlyReads`: the tags say so, the name has a word for reading and none for acting, and no argument is or holds an address. Anything doubtful is asked about.
- **The mark goes along with the text.** HQ marks the chat before a tool that brings text in runs, also for a helper of Claude Code, and saves it with the message. `search_chats` and `read_chat`, a task the Bot wrote on unasked and a tile it saved carry it into the chat that reads them. Files in the Bot's folder do not: a Bot that writes such text into a file and reads it in another chat has an unmarked chat. With Full access pages open unasked in any case.
- **Nothing in a reply loads by itself.** Link previews, icons and photos in replies of these Bots stay off in windows and on phones (`src/webReads.ts`), because an address a Bot writes could carry text away. A click opens the link.
- **From a phone**, `setup`, `forget`, `connect`, `disconnect` and grants via `access`, `permission` or `macAccess` need `confirm: true`, a yes the person just gave (`CONFIRM_REQUIRED`). After each the host emits `hq.access.changed {kind: "app", action: "key" | "forgot" | "connected" | "disconnected" | "access", name?, phone, at}` to its own listeners, and the Mac shows a notification.
- **Signing in from a phone** opens Composio's page on the phone, without a way back into the app. The app asks `hq.apps.check` until it says `connected`, for up to 15 minutes. A window and each phone have a sign-in of their own.

## Memory

HQ keeps what a Bot remembers, so it stays when the model or app behind the Bot changes. The apps' own memory is off.

- **Notes** (one Markdown list per Bot, `MEMORY.md` in `agents.files.*`): a Bot is told that HQ keeps them and that there is no file, or it looks for one. It is also told to save lasting facts about the person without being asked. It adds with `remember` and removes with `forget`. The person reads, edits and deletes them on the Bot's Memory page. The limit is the same 12,000 characters everywhere, so nothing saved is ever cut from what the Bot reads.
- **About you**: one text of up to 4,000 characters that every Bot reads. Only the person writes it.
- **Older chats**: `search_chats` finds messages in this Bot's own chats and `read_chat` reads around one. A Bot never sees another Bot's chats. What they return is marked as information. A chat that reads one with web pages in it asks before it saves a note, as if it had opened them. That is kept with the chat, so it holds after HQ was closed and through any number of chats.
- A save names the text it was written over and is refused when that changed, also through `agents.files.set`. Notes from before the limit can only get shorter. Every change sends `agents.changed`.
- No model ever rereads chats in the background to build memory. That would spend the person's plan or money unasked.

## Skills

A skill is a folder with a `SKILL.md` in the open [Agent Skills format](https://agentskills.io/specification). HQ keeps its own copies in `~/HQ/Skills/<name>`; `HQ_BOT_TEST_HOME` moves them. `electron/hqHost/skills.ts` owns the folder and which Bot may use what.

- A Bot is told the name and description of each of its skills. `use_skill` gives it the instructions and the list of files, `read_skill_file` one of those files. This is the same for every model and app, so Codex and Claude Code do not load skills of their own in HQ's Bots.
- A skill never widens access. `allowed-tools` is ignored. Its scripts are ordinary commands under the Access table. Reading inside a skill the Bot has needs no question.
- `save_skill` lets a Bot write or change a skill. Unless auto-approval is on, the person sees all of it and answers each time. No decision is remembered. The answer holds only while the skill and the Bots that have it are still as shown. A new one is for that Bot only.
- The skills folder counts as a place other programs run from: a Bot's own write there asks unless auto-approval is on, and never offers “Allow in this chat”. A Bot's folder may not be inside it or hold it. A sandboxed command may read the Bot's skills and change none. With Full access, a command, and any edit by Codex, is not held back here either.
- Adding copies files and leaves the original alone. Links, `.git` and dependency folders are skipped, and size and count are limited. A name that is taken is refused, never replaced. A `SKILL.md` that changed after HQ showed it must be looked for again.
- Deleting moves the folder to the Trash.

## Check-ins and skill learning

In **Bot Info → Brain → Check-ins & learning**, each Bot starts with both features off. HQ observes new completed exchanges locally. Checking and learning make no model calls. The usual prompt includes the descriptions of saved skills. The host keeps choices and pending work in its private settings for this Bot only. Deleting the Bot clears them. A portable backup leaves them behind.

- A clear commitment such as “I’ll send the report tomorrow at 10 am” can lead to one check-in in the same chat. The host checks every minute while awake and on resume. It uses the computer’s clock, skips busy or snoozed chats, and drops reminders more than a day late. Defaults are three per rolling 24 hours, at least ten minutes apart, with quiet hours from 21:00 to 08:00. Equal start and end hours turn off quiet time. Marking work done in chat, cancelling the item, disabling check-ins, archiving or resetting the chat can clear pending work.
- “Watch report.txt for changes” asks for the first change within seven days. HQ uses the regular `read_file` tool with requests for access denied. Only a small, fully readable text file directly in the Bot’s folder qualifies. HQ retains a digest of the reading. A failed read or changed Bot configuration ends the watch. A delivered check-in and removal of its pending item commit together. A `chat` final with `checkIn: true` follows, then `sessions.changed`. The notice stays out of the regular model history.
- Two successful requests within 30 days with the same purpose and recognized tool sequence qualify for review. Scheduled work, ambiguous exchanges, project chats and chats exposed to web or connected app results do not teach skills. The steps come from fixed templates. Source text, paths, arguments, output and approvals stay out of the skill. Review, dismiss or save a suggestion for this Bot. A separate opt-in automatically saves future suggestions only. A failed save leaves the suggestion for review. Turning learning off clears unsaved examples and suggestions. Previously saved skills remain in Skills.

Desktop uses the `hqHost` actions `assistance` and `changeAssistance`. Paired devices check for `hq.assistance.get {agentId}` and `hq.assistance.change {agentId, revision, field, value}`. Both return the current choices, pending titles and due dates in milliseconds, suggestions and a revision. A change sets one of `checkIns`, `daily` (1–10), `quietStart` or `quietEnd` (0–23), or `learning` (off, review or auto). Actions `cancel`, `save` and `dismiss` take only an item id. A stale revision needs a refresh. The host checks write access again before publishing a skill.

## Codex and Claude Code

Direct model requests omit browser credentials, reject redirects, disable caching and build history from this chat’s rows. OpenAI Responses sends `store: false`. Other model servers receive stateless chat or messages requests. A server or provider can still log or keep content according to its own settings. Codex uses ephemeral threads. Claude Code uses `--no-session-persistence` and a fresh session identifier after process exit. These options do not remove records made by earlier versions or override provider retention.

HQ runs the person's own copy of these apps, as published, and stays out of their accounts. Anthropic's [terms for running Claude Code in a product](https://code.claude.com/docs/en/legal-and-compliance) require most of this; the same rules cover Codex.

- Use only a copy the person installed. Never bundle, download, patch or wrap it, and never use the Agent SDK package.
- Every sign-in the app supports keeps working: a Claude account, an API key, Bedrock, Vertex, a gateway or a key helper, set in the person's shell or in the app's own user settings. Pass their environment through, and when HQ was not opened from Terminal, everything the person's zsh, bash or fish exports. A shell gets 10 seconds. “Check again” asks it anew. Remove only what HQ or Electron added and the marks of a session HQ itself was started from. Never add one of HQ's saved keys.
- HQ shows no sign-in for them. When signed out it says to open the app in Terminal and sign in there. It never reads, copies, stores or forwards a sign-in or token.
- Each person's use is billed to their own account. HQ shows which kind of sign-in the app reports, so an API key in the shell is no surprise.
- A Bot works for the person at this computer, in ordinary individual use. Never lend one person's plan to anyone else.
- Name it in plain text, as in “Claude Code, installed on this Mac”. No logo, no look-alike, no “powered by”, never part of a feature's name.

## Spending

Open **More → Token Usage** on desktop. The Bot filter chooses either a shared limit or one Bot’s limit. **Model prices** apply to every Bot using that provider and model. Enter the USD price per million input, cached input and output tokens, or zero for a free model. An empty cached input price uses the ordinary input price. An empty spending limit turns it off. Only this computer can change prices, limits and missing charge acknowledgements, through the revision-checked `saveSpending` action. Paired phones display totals and limits in **More → Usage** and **Chat Actions → Usage**.

- HQ stores the Bot’s number, model, time, counts and charges separately from chat content. It starts with up to 90 days of available replies on upgrade. A copied chat makes no charges. Summaries and schedules count, as do requests in a chat that was later deleted, rewound or reset. A new Bot with the same name starts its own total.
- HQ uses reported charges when available. Otherwise it estimates from the counts and prices. A new price fills earlier unpriced counts without rewriting earlier estimates. Estimates exclude unrelated provider fees and cannot account for all tiers or discounts. Missing amounts stay visible. An upgrade cannot recover counts an earlier version did not keep.
- Both daily and monthly checks follow the computer’s local calendar. The day and month of a request are set when it starts. The first limit reached pauses new requests. With a limit on, every model needs a price and requests sharing a limit wait for each other. HQ checks each direct API request, including retries and tool continuations, and each Codex or Claude Code reply. A request or app reply in progress can exceed an estimated limit. For a strict billing ceiling use the provider’s own controls.
- A pending request is saved before sending. A lost connection, interrupted request or reply without a count can leave the charge unknown. Under a limit, check the provider’s bill and review that gap before continuing, or wait for the limit to reset. The gap stays in the report after acknowledgement.

## Starting at login and closing windows

- In the HQ Bots window, **Settings → General → Startup → Start HQ at login** asks for confirmation. Only the desktop main process can change it. Consent stays on this computer with the saved HQ account, separate from synced preferences. Looking at status never starts work.
- Installed builds use the macOS login item, Windows startup registration or Linux XDG autostart entry. Development, test and Microsoft Store builds leave OS registration alone. HQ checks the current OS setting and account before starting in the background. A disabled entry stays disabled. Turning it off works in read-only mode too. Removing the HQ account also removes its login item.
- At login HQ starts the existing service without opening a chat window. Opening HQ normally, including opening it again while running, brings back a window. Closing the last window in an installed app leaves the service and its alerts running independently of the login choice. Quit stops it until the next launch. Sleep still interrupts work, and each missed schedule runs once when HQ and this computer are available again.

## Runs and recovery

- One run per chat, four at once for the whole app; the rest wait. A run that waits for an approval or an answer does not count towards the four, and goes on at once when it gets one.
- The computer stays awake while any reply works, also a schedule's or one no window shows, and not while it only waits for the person. On battery one stretch of work holds it for at most ten minutes, because Electron does not say how much charge is left. The display may turn off.
- A write that fails never blocks reading. A message that can't start stays queued and is tried again with the next request.
- Read-only on this computer stops running replies, new runs, writes, notes and jobs in the host itself, not only in the window. Lifting it starts the messages that waited.
- A command's process group ends with it. A sandboxed one is also followed into other sessions by its temporary folder's name in their environment. macOS hides that for its own programs, and a program can change it, so a process that wants to can stay. It keeps the sandbox. After an approved command or Full access, a program that left the group is not looked for: it may be an app the person wanted open.
- On quit: stop runs, save what was written with `ended:'interrupted'`, stop process groups HQ started. Never signal anything else.
- When HQ goes without that, Codex and Claude Code get a SIGTERM, not a kill: their commands run in groups of their own, which only they can end. Codex sees by itself that HQ is gone. Claude Code does not, so a small `sh` beside it waits for HQ's pipe to close.
- A reply of Codex or Claude Code ends after 15 minutes without a word, unless something runs or a person is asked.
- A server on this computer or network may take 30 minutes for its first word, also for a summary. Node's `fetch` gives up after five, so these use `drivers/patient.ts`.
- Before each message HQ loads an Ollama model with an empty request, not a prompt, and then reads how much it holds. Until a model was loaded once, HQ shows no size for it. A model that its maker's service answers is never asked this way.
- On start: a run left open becomes `interrupted`. It is never sent again by itself. Waiting messages stay and run when HQ next starts.
- An app session that cannot be resumed is replaced by a new one that starts with a shortened copy of HQ's transcript.
- Long chats: when a turn would pass 80% of the model's context, older rows are summarised once with the same model, and the summary is saved. Keep the newest rows whole, and always the last exchange: when that alone is too big, its older tool results are shortened and then its oldest steps left out, for that request only.
- Only a count by the same provider and model says how full a chat is. When a Bot's instructions fill the model by themselves, HQ says so once and does not summarise small chats.

- Removing HQ's Bots from the list ends replies under way and schedules until they run here again. The question before it says so.
- A packaged HQ never stands in for Node: that would open a second HQ. A Codex or Claude Code that is a script and finds no Node counts as not installed.

## Sending

The owner's rule: a person writes whenever they like and it just works. They never choose, see or hear about queues, steering or turns.

- **Send always sends.** While a Bot works, Send stays Send, for text, pictures, files and voice memos alike, and Stop sits beside it. There is no mode to pick, no other meaning for a shortcut, no notice about where a message went, and no list of waiting messages.
- **A message appears at once, in the order it was sent, and stays there.** It looks like any other. Only trouble is marked: “Not sent”, with **Try Again**, **Edit** and **Dismiss**. One that was not sent keeps its place and holds up none of the later ones. Sending brings it into view, however far up the person was reading, and nothing around the message box comes and goes between messages.
- **The Bot gets it as soon as it can.** A working reply takes it up at its next safe point (`steer`), files included. What the reply no longer took is answered next, and everything waiting is answered together in one reply, not one reply each.
- **An open question** is answered by what the person writes. **An open request for approval** closes without a yes: the Bot is told that the action was not allowed and what the person wrote instead. Words never count as approval, not even “yes”; the Bot can ask again and the card returns.
- **Stop** stops the reply. A message the Bot had not taken up is answered next.
- Nothing is lost or answered twice when HQ quits, sleeps, loses a write or changes model in between, or when two windows write at once.
- **A linked chat works the same way**, whether HQ's own window is open, closed or reloaded meanwhile. What is written in one place shows in the other at once. A message that was not sent there stays in its place, and its words are kept with the draft.
- These words stay out of sight: queue, queued, steer, follow-up, turn, busy, gateway.

Between a window and `HQChat`:

1. During a reply the window calls `send` with `queued: true`, never `mode` or `steerGeneration`, with files, pictures and voice memos too, and may call again before the last call answered. `HQChat` takes the calls in order and never says to wait or to use plain text.
2. When messages enter the chat (a working reply took them up, or the next reply starts), `HQChat` publishes `message.taken` with `{runs: [<send ids>]}` before anything that follows them. The host's `stream: 'steer'` event carries those ids. Until then a window draws the rest of the reply above the waiting bubbles, and the saved chat has the same order.
3. In `open()` and history a user row carries `run`, its send id. `open()` also returns messages not yet taken, last and in send order, as user rows with `run` and `waiting: true`.
4. `HQChat` publishes `message.sent` with `{message}` for every message HQ saved. A window that has a bubble with that `run` marks it as sent; any other window gives the message its place.
5. A card closed because the person wrote instead settles with `replied: true` in the payload (`approval.settled` or `request.cancel`).

## Changing what was said

`chat.rewind {sessionKey, action, targetId?, message?, expectedSessionId, lastSentId?, idempotencyKey?}` takes messages away for good. It is one step on the Mac, so no device can stop halfway.

| `action` | Taken away | Then |
|---|---|---|
| `edit` | The person's message and all after it | `message` is sent, with the original's files |
| `again` | The person's message, or for a reply the messages right before it, and all after | They are sent once more, as one message |
| `back` | The person's message and all after it | Nothing. Its `text` and the names of its `files` come back, for a draft |

- `targetId` is a row's id, or the id a person's message was sent with. Without one, `again` means the newest messages of the person and what they got.
- **What the person has not seen is never cut by surprise.** `expectedSessionId` is required, and with `lastSentId` a newer message from another device refuses the request. Everything is checked before the reply under way is stopped, and once more after it. A request that is refused then cuts nothing.
- While it runs, nothing else gets into the chat (`locking`). A reply under way ends as with Stop, its open requests close without a yes, and messages that waited go. Their ids come in `notRead`. Two kinds stay and are answered after the change: one that waits above the cut, and a schedule's, which nobody could send again. When something stays, the new message is `queued` behind it like any other. The messages that are sent again or handed back are not in it, or their phone would offer them a second time.
- The rows, the runs, the new `sessionId`, the preview and the new message are saved in one transaction. A crash keeps all of it or nothing. The numbers of rows are never used again.
- **No app remembers.** The saved sessions of Codex and Claude Code go, and the next reply starts from the rows that are left. A summary goes too when it tells of something that was cut. “Allow in this chat” counts no longer. Name, project, model, level, icon and pin stay.
- Files that only the cut messages used are deleted. What the Bot did on the Mac meanwhile is not undone, and a window says so first.
- Every client hears `sessions.changed` with `action: "reset"`, `reason: "startedOver"` and `change: "rewind"`, before the new message. An older app empties the chat and reads what is left; a newer one leaves out the words about starting over. `HQChat` turns it into `session.replay_gap`.
- The same `idempotencyKey` answers with the first result. `back` has none: after a lost answer, a new `sessionId` in the history means that it is done.
- Not in the chat of a schedule or an archived chat.

`sessions.branch {key, newKey, targetId?, label?, expectedSessionId?}` copies a chat into a new side chat of the same Bot: whole, through one of the person's messages, or through the end of a reply. The client makes `newKey` (`agent:<bot>:hq-<uuid>`), and the same one twice copies once. During a reply the copy ends before the message it answers.

- Every row and send gets an id of its own (`hqb-…`), and every attachment is copied into the new chat's folder, so that deleting one chat never harms the other. A link in the folder is not followed. Files from the Bot's earlier folder are copied as well, and two of one name stay two files. An attachment that is no longer there keeps its name.
- Messages a Bot was not allowed to read, waiting ones and HQ's own remarks stay out. Model, level, project, icon and color come along; pin, unread mark, “Allow in this chat” and app sessions do not. The summary does only when everything it covers was copied.

A window whose message went this way hears of it: `HQChat` publishes `message.unsent` with `{runs, text}` for the messages sent from this computer, ahead of `session.replay_gap`. The window keeps the words and files of its last 50 messages, puts the bubble back as “Not sent” with Try Again, and says `text` once. This is only in memory: after HQ quits, the words are gone. Files of a message that waited since before a restart have to be chosen again.

In a window, edit, again and back are the `sessionAction` op with `action: 'revise'`, and copying is the `branch` op with `kind: 'chat'`.

## Thinking

What a provider tells of its thinking is shown as it is. HQ asks for none.

- Live: `agent` with `stream: 'thinking'` and `data: {delta}`, only the new part, grouped for 150 ms and always ahead of the words, step or end that follow.
- Saved in `thinking` of the step's row, at most 8,000 characters. A step of nothing but thinking hands it to the next step. When none follows, it is dropped.
- `chat.history` has it as the first block of the row: `{type: 'thinking', thinking}`. `inFlightRun.thinking` is what the step under way has sent so far, so the next `delta` goes on from there.
- It is for the person. `earlier` leaves it out of what a model gets, and no summary, search, title, preview, alert or log has it.

## Phones

An iPhone or iPad can use these Bots over the home network, Tailscale or an optional [relay](../relay/README.md). The relay uses a direct pairing first. A confirmed phone can learn its address only over the pinned connection. Disabling remote access closes the tunnels and removes the registration secret. The Mac does the work. It is off until the person adds a phone. The desktop app offers this on macOS. The dedicated Mac and Linux service has a stricter Tailscale-only listener and no relay.

A paired phone is a remote control for this Mac. It can ask a Bot to do something and also allow it. So the listener lets in only phones the person confirmed on the Mac, the host decides what a phone may do, and the app asks for Face ID before it allows anything.

### Files

| File | Owns |
|---|---|
| `electron/hqHost/listener.ts` | The TLS socket, sign-in, limits, forwarding |
| `electron/hqHost/certificate.ts` | This Mac's own key and certificate |
| `electron/hqHost/phones.ts` | Paired phones, codes, removal, addresses |
| `electron/hqHost/phoneRules.ts` | `phoneMethods`: every method and event a phone may use, and which fields |
| `electron/hqHost/pictures.ts`, `electron/phonePicture.ts` | Smaller copies of pictures for phones: what is kept, and how macOS makes one |
| `src/components/HQPhones.tsx` | Settings › Phones |
| `native/changes/2026-12-31-hq-mac-bots/` | The iPhone and iPad app |

### The door

For the dedicated service, bind only to the sole Tailscale IPv4 address and check the peer and local interface on each connection. The same certificate, signature, limits, capability filtering and device revocation apply. A private terminal requests the six digits displayed by the joining device in place of the desktop dialog. The optional `dedicated` field (`darwin` or `linux`) on the code and authenticated phone info selects instructions and status only. The service omits `hq.phone.full`. Older clients ignore the added field. The LAN and relay details below describe the desktop app.

- The Mac listens only while phones are on and there is a phone in the list, or a code still works. Cancelling Add a Phone, the end of its code or removing the last phone ends it, at once or within 20 seconds: a phone that was just talking to the Mac may call once more to hear why it was turned away. A last phone that was away when it was removed never hears it, and keeps its chats.
- **Add a Phone while phones are off** does not turn them on. Until the new phone has signed in, only it gets in. A phone in the list hears `UNAVAILABLE`, keeps everything and tries again later. The new phone's first sign-in turns phones on for all of them. A code that ends without one leaves them off.
- TCP 18931, IPv4 only, TLS 1.3 only, path `/`, no compression. Another app holding the number is a `problem`, never a silent move, and HQ tries again every 30 seconds. No Bonjour. An `Origin` header is refused.
- Callers must come from the same network as the interface they reached or a private range (10/8, 172.16/12, 192.168/16, 169.254/16, 127/8). 100.64/10 only on the Mac's own Tailscale interface. The rest is closed before TLS.
- The certificate is self-signed, P-256, ten years, never renewed silently. Its key is sealed like provider keys. The pin is the SHA-256 of the DER certificate as 64 lower-case hex digits.
- Before sign-in: 64 KB in all, 10 seconds, 8 sockets, 3 per address. One too many pushes out the oldest caller of the busiest address, so nobody can fill the places and lock a phone out. After: messages up to 64 MB, 4 sockets per phone (a fifth closes the oldest), 240 calls and 20 sends a minute (`chat.send`, `chat.rewind` and `sessions.branch`) (over that, an error `RATE_LIMITED` with `retryable: true` and `retryAfterMs`, never a closed socket). 16 MB waiting to be read closes it. WebSocket ping every 20 seconds, closed after two misses. A `tick` event every 30 seconds. A removed phone's sockets close with 4001.
- Failed sign-ins: ten a minute per address, then a pause. A phone that waits to be allowed does not count, and a phone with a good token is never held up by it.

### The code

Unpadded base64url of JSON, shown as a QR code and copied by Copy Code:

```
{ "url": "wss://<first address>:18931", "host": "<first address>", "port": 18931, "tls": true,
  "product": "hq", "macId": "<uuid>", "macName": "Studio Mac",
  "routes": ["studio.local:18931", "192.168.1.20:18931", "100.101.102.103:18931"],
  "tlsFingerprint": "<64 hex>", "bootstrapToken": "<43 characters>", "expiresAtMs": 1767000000000 }
```

Every address ends in `.local` or `.ts.net`, or is a private or 100.64/10 number. The app refuses a code with `product: "hq"` that has no `wss`, no fingerprint, no `macId` or any other kind of address. A code is for one phone, for ten minutes, while its sheet is open. It also ends when the sheet has not asked about it for 90 seconds, as after a crash of the window.

### Signing in

The OpenClaw handshake the app already speaks: the Mac sends the event `connect.challenge {nonce, ts}`, the app answers with the request `connect` and a signature by its own Ed25519 key over the `v3` payload (`OpenClawDeviceIdentity.swift`). The Mac checks the signature, the nonce, the device id (SHA-256 of the public key), a `signedAt` that equals `ts`, and that `caps` has `hq-bots-1`.

Errors are `{code, message, details: {code, ...}}`. What the app goes by is `details.code`:

| `details.code` | When | The app |
|---|---|---|
| `PAIRING_REQUIRED`, with `requestId` and `number` (six digits, chosen by the Mac) | The code is good and the Mac is asking | Shows the number, tries again |
| `HQ_PAIRING_REFUSED` | Don't Allow was chosen | Stops |
| `AUTH_BOOTSTRAP_TOKEN_INVALID` | Unknown, used, expired or cancelled code | Asks for a new code |
| `HQ_UPDATE_REQUIRED` | No `hq-bots-1` | An older app shows `message`: “Update HQ on this iPhone.” |
| `HQ_PHONE_REMOVED` | The phone was removed, or not seen for 90 days | Signs out and deletes the chats it kept |
| `AUTH_RATE_LIMITED`, with `retryAfterMs` | Too many failed tries | Waits that long, then goes on |
| `AUTH_DEVICE_TOKEN_MISMATCH` | The phone is known, but its token was replaced | Asks for a new code |
| `AUTH_REQUIRED`, `DEVICE_AUTH_*` | The sign-in itself is wrong | Shows an error, tries again |
| `UNAVAILABLE` | The Keychain on the Mac is locked, or phones are off and a code for another one is open | Tries again later |

The first good code is tied to that phone's key. The same key may try again until it expires. Another key cancels it (`used`). The Mac asks in a **system dialog that no window can answer**: “Allow this iPhone? It should show 482 913.” After Allow the next `connect` gets `auth: {role, scopes, deviceToken}` in its hello. The Mac keeps only the token's hash. A token works only with the key it was given to. The same phone added again keeps its name and loses “Use Bots with full access”.

`client.deviceFamily` is signed, and `iPad` there makes it an iPad. The hello's scopes never hold `operator.admin`: the app goes by `features.methods`.

The hello of a phone is the host's hello with `features.methods` and `features.events` cut to what phones may use, `server.product: "hq"`, no path of this Mac, and

```
"phone": { "macId", "macName", "routes": [...], "readOnly": false, "full": false }
```

The event `hq.phone.info` carries the same object whenever it changes. `full` is about the phone that reads it: whether it may use Bots with Full access. The app replaces its saved addresses with `routes` from a connection it has verified, and never changes the pin that way.

### What a phone may do

The host checks `phoneMethods` in place of scopes. A method that is not listed is refused, also one added later. A test goes through every method. Only listed fields are passed on.

| Method | For a phone |
|---|---|
| `agents.list`, `agent.identity.get`, `sessions.list`, `sessions.search`, `chat.history`, `models.list`, `question.list`, `question.get`, `exec.approval.list`, `cron.list`, `cron.get`, `cron.runs`, `cron.status`, `projects.list` | Yes. A Bot carries `access`, and `phone: "read"` when this phone may only read and stop it. Folders are left out |
| `hq.files.list`, `hq.files.read` | Yes. By id, never by path, and without `path` |
| `hq.sync.get`, `hq.sync.save`, `hq.tiles.add`, `hq.tiles.read` | Yes. A tile goes by its id, and a board that names a place is refused |
| `sessions.create`, `sessions.patch` (name, archived, pinned, model, thinking level, icon, color, snoozed, project, read or unread), `chat.abort`, `question.resolve` | Yes. Less for a Bot with Full access, see below |
| `chat.send` | Yes, into a chat that is there. Files as bytes only, never a path |
| `chat.rewind`, `sessions.branch` | Yes, but not for a Bot with Full access. Answers carry no path |
| `sessions.delete`, `sessions.reset` | Yes, but not for a Bot with Full access. The app asks first |
| `cron.run`, `cron.add`, `cron.update`, `cron.remove` | Yes. `cron.remove` and every `cron.update` but on or off must send `expectedConfigRevision` |
| `agents.create`, `agents.update`, `agents.duplicate`, `agents.delete` | Yes, see [Bots from a phone](#bots-from-a-phone) |
| `hq.usage.get` | Yes. A saved reply breakdown and the spending amounts and limits. Model rate settings stay on the computer |
| `hq.assistance.get`, `hq.assistance.change` | Phones only. See [Check-ins and skill learning](#check-ins-and-skill-learning) |
| `hq.bot.approvals`, `hq.bot.get`, `hq.notes.get`, `hq.notes.save`, `hq.about.get`, `hq.about.save`, `hq.skills.list`, `hq.skills.set`, `hq.phone.full`, `hq.providers.list`, `hq.providers.connect`, `hq.providers.rename`, `hq.providers.disconnect` | Phones only. Windows have the `hqHost` op |
| `hq.apps.status`, `hq.apps.catalog`, `hq.apps.detail`, `hq.apps.check`, `hq.apps.cancel`, `hq.apps.identity` | Phones only. No key, address or id of the service in an answer |
| `hq.apps.setup`, `hq.apps.forget`, `hq.apps.connect`, `hq.apps.rename`, `hq.apps.disconnect`, `hq.apps.access` | Phones only. They count for every Bot, so `FULL_ACCESS` while a Bot has Full access and this phone may not use it. `hq.apps.access` that leaves `all` as it is looks only at the Bots it names. The key travels in and never out |
| `tasks.list`, `tasks.file.read`, `tasks.settings.get` | Yes. Never a path |
| `tasks.create`, `tasks.update`, `tasks.delete`, `tasks.attach`, `tasks.detach`, `tasks.settings.set`, `tasks.sections.set` | Yes. For a task of a Bot with Full access only its status, dates, repeat, priority, place and list. It can't give such a Bot a task or link its chat |
| `projects.create`, `projects.update`, `projects.delete` | Yes. A project is a name and holds no folder |
| `approval.resolve` | Yes, see below |
| `hq.phone.info`, `hq.approval.status` | Phones only |
| `hq.phone.push` | Register or stop sealed notifications for this phone only |
| Everything else | No |

- **Full access.** Such a Bot can run commands without asking, so a phone may only read it, stop it, mark its chats as read or unread, pin or archive them, and move them between projects. `chat.send`, `sessions.create`, `sessions.patch` with `label`, `model` or `thinkingLevel`, `sessions.delete`, `sessions.reset`, `chat.rewind`, `sessions.branch`, `cron.run`, any change to its schedules or to the Bot itself and answering its questions are refused with `FULL_ACCESS`, also into a reply under way and when access was raised after the phone connected. What stays possible: lowering its access, and turning one of its schedules off (a `patch` of exactly `{enabled: false}`). A switch per phone on the Mac (`phoneFull`), confirmed in a system dialog, or `hq.phone.full` allows the rest.
- A message that waited while access was raised fails once with a sentence, and the Bot never reads it: not with a later message, not in a summary and not when it searches its chats. A chat named after it gets its name from the next message, and its files leave the Bot's folder.
- A name that a phone gave a chat is left out when such a Bot searches its chats, also when it was given before the Bot had Full access. The Mac and the phone still show it.
- **Read-only** applies as it does to windows. Removing a phone, taking its full access away and turning phones off still work there; letting one in does not. When the Mac becomes read-only, a code on screen and a question that is still open end, and a yes that comes later lets nobody in.
- **One name for a chat.** A request names its chat with `sessionKey` or `key`, as a string. Both are allowed only when they are the same. An empty text or another kind of value in a field that names a chat, a Bot, a schedule, a run or a version is refused with `INVALID_REQUEST`; only `null` counts as left out. `archived`, `pinned`, `unread` and `fork` are `true` or `false`, and `attachments` is a list. The rules turn the two names into one before the host sees the request, and the host checks the chat it really found.
- **Read and unread.** `sessions.patch {key, unread: true | false, expectedMarkedUnreadAt?}`. Marking a chat as read sends the row's `markedUnreadAt` as `expectedMarkedUnreadAt` (`null` when it had none). When the chat was marked anew since, the answer is `CONFLICT` and the newer mark stays. A read-only Mac refuses it like any change, so the app sends nothing then (`readOnly` in `hq.phone.info`) and shows no error for a chat that was only opened.
- **Pictures.** A phone gets smaller copies: the longest side is at most 1600 px, as JPEG, and never more bytes than the original. `mimeType` belongs to `data`, `fileName` and `sizeBytes` to the original. A picture under 200 KB comes as it is; a larger animation becomes a still. `chat.history` and the message event carry at most about 1.25 MB of picture bytes, the newest first, so that a chat opens in under 20 seconds at 100 KB a second. The rest are file rows without `data`, with name and size. A page of history that ends earlier (`offset`, `limit`) has its own 1.25 MB, and there is no other way to fetch one later. The Mac's own windows keep full pictures.
- **Bots' pictures** in `agents.list` and `agent.identity.get` are at most 256 px for a phone, as JPEG or, with see-through parts, PNG. One that can't be made smaller is an empty `avatar`, and the app draws its usual face.
- `sessions.patch` with nothing a phone may change is an error, so the app never shows a setting as saved that was left out.
- **Removing a phone** closes its sockets, fails its unfinished requests and forgets every “Allow in This Chat” it gave. It also takes back what the phone asked for:
  - Its waiting messages are not answered, also after a restart. They stay in the chat with “The phone that sent this was removed before the Bot read it, so it was not answered.” A Bot is never told about them later.
  - A reply that began with one of its messages stops, as Stop does, also a schedule it started with Run Now. So does a reply that was already handed one of its messages and has not said that it read it, because that can't be taken back.
  - What a Bot has read or done already stays. Messages of the Mac and of other phones that waited are answered next. So are those in a reply that stops here before it has said anything: it begins again without the removed phone's message, under the same run, and no `aborted` is sent for it.
  - Schedules stay as they are and run at their next time.
- **Turning phones off** closes the sockets and cancels nothing: what a phone sent is still answered.
- Both count at once even when they can't be saved. The person sees the error, because after a restart the old list would be back. Messages taken back stay taken back.
- When a phone gets or loses “Use Bots with full access”, every connected phone hears `agents.changed` and loads its Bots again.

### Bots from a phone

- The read-only `hq.bot.approvals` method advertises support. The editor reads `autoApprove` from `hq.bot.get`. Enabling it on creation or update requires a phone allowed to use Full access, fresh device authentication, and both `confirmFullAccess` and `confirmAutoApprove`. Older Macs omit the capability and the switch stays hidden.
- `hq.bot.get {agentId}` answers with everything a phone may see or change, and its `revision`. `agents.update` must send it as `expectedRevision`. A stale one is a `CONFLICT`, and one request is one save. Neither these nor any other answer or error names a folder.
- A new Bot asks first and gets a folder of its own, unless `access` says more. Everything is checked before anything is made. `avatar` is a picture as a `data:` address, or `null` to take it away. The app sends it only when the person changed it, because what it holds is a small copy.
- `agents.delete` never deletes the folder: “The files it made stay on your Mac.”
- **Notes and About you.** `revision` is a digest, as for windows. About you is read by every Bot, so a phone that may not use Bots with Full access can't save it while there is one: `canSave: false`, and a save is `FULL_ACCESS`.
- **Skills** can be turned on and off for one Bot, over the `revision` that was shown. Turning off one that is on for everyone turns it into a list of all other Bots there are, so later ones don't get it. One with a `problem` can only be turned off. Making, changing and deleting them stays on the Mac.

### Models & keys from a phone

- `hq.providers.list {refresh?}` answers `{storage, providers, canChange}`. Each has the same fields as on the Mac and `saved`: a key or an address is kept. `address` only comes for local and custom ones, `hint` is the last four characters of a longer key. No answer, event or error holds a key. Codex and Claude Code are listed with their state and a `detail` on how to sign in; that stays on the Mac.
- `hq.providers.connect {provider, key?, address?, name?, confirm?}` checks the key for free first (up to about 30 seconds) and saves nothing when that fails. Any paired phone may add a provider that is not saved yet.
- Changing a saved one, any server with an address of its own (`custom`, or an `address` for Ollama and LM Studio), `hq.providers.rename {provider, name}` and `hq.providers.disconnect {provider}` need `confirm: true` (`CONFIRM_REQUIRED`). While a Bot has Full access they also need a phone that may use such Bots (`FULL_ACCESS`, asked first). `canChange` says so ahead. All of it is asked again after the check: a phone that was removed, a Mac that became read-only or a key saved meanwhile (`CONFLICT`) saves nothing.
- A renamed server goes on with its replies. A key never follows to another address.
- After each change, on the Mac as well, everyone hears `hq.providers.changed {}` and `agents.changed {action: "updated"}`. For one by a phone the host also emits `hq.access.changed {kind: "provider", action: "added" | "changed" | "renamed" | "removed", phone, name, renamed?, at}` to its own listeners, and the Mac shows a notification. For a server of the person's own `name` has its address in it, as a name can say anything.

### Full access from a phone

Two rights: the Bot has Full access, and this phone may use such Bots.

- `hq.phone.full {on, confirm}` is only ever about the phone that asks. Turning it on requires `confirm: true` and approval in a separate system dialog on the Mac. A closed window, timeout or disconnection denies the request. Turning it off never asks and works on a read-only Mac. The phone gets `hq.phone.info` at once.
- `agents.create` and `agents.update` with a rise to `access: "full"` need that right first (`FULL_ACCESS`), then `confirmFullAccess: true` (`CONFIRM_REQUIRED`).
- The app asks for Face ID or the passcode, fresh every time, before it sends either yes. The Mac can't check that. So after each one the host emits `hq.access.changed {kind: "phone" | "bot", phone: {id, name}, agentId?, name?, renamed?, at}` to its own listeners, never to a phone, and the Mac shows a notification. `name` is what the Bot was called before the same request gave it another name (`renamed`). A Bot's name needs something that can be seen. Lowering, turning off and changes made on the Mac tell nothing.

### Sending into a chat that is gone

A phone can hold a message for a long time, and the chat may be deleted or started over on the Mac meanwhile. The message must not land in another conversation.

- The app keeps the chat's `sessionId` with a waiting message and sends it as `expectedSessionId` in `chat.send`. It comes with `sessions.create`, `chat.history`, `sessions.list` and every `chat` event, and stays the same until the chat is started over.
- When that is no longer the chat, `chat.send` fails with `CHAT_GONE`, nothing is saved and no chat is made. `details` is `{code: "CHAT_GONE", reason}`:

| `reason` | `message`, shown as written |
|---|---|
| `deleted` | “This chat was deleted, so your message was not sent.” |
| `startedOver` | “This chat was started over, so your message was not sent.” |

- From a phone, `chat.send` never makes a side chat, with or without `expectedSessionId`: one that is not there answers `CHAT_GONE` with `deleted`. Only `sessions.create` makes one. The Bot's main chat always exists. When the Bot itself was deleted the answer is `CHAT_GONE` with `deleted` too.
- The answer is final. The app keeps the message, marked as not sent, with this sentence. Sending it again needs a chat the person chose, so Try Again must not send the same `expectedSessionId`.
- A message that did arrive is still known by its id: the same `idempotencyKey` answers with the first result before any of this is checked.
- **The Bot had read it** before its chat was deleted or started over: the same id into the same chat still answers `CHAT_GONE` with the same `reason`, and `details` also has `read: true`. The `message` is then “Your Bot read this message before the chat was started over.” or “… before the chat was deleted.” After a `chat.rewind` it is “… before the chat was changed.”, with `change: "rewind"` beside the `reason`. The app must not call such a message “not sent” and must not offer to send it again. HQ knows these ids for 30 days.
- `CONFLICT` means that the chat is being deleted or started over at this moment. Asking again a moment later gives the real answer.
- `CHAT_ARCHIVED`, with `details: {code: "CHAT_ARCHIVED"}`, means that the chat is archived: “Restore this chat before sending a message.” Nothing is saved. It is final until the person restores the chat, so the app does not try again by itself. The same id may be sent then.
- A window hears the same when it names a version of the chat.

A message can also be accepted and never read, because the chat was started over or deleted while it waited. The Mac says so twice:

- **At once.** `sessions.changed` for it is `{action: "reset", reason: "startedOver", sessionKey, agentId, sessionId, previousSessionId, notRead: [<ids>]}`. `sessionId` is the new one. The app replaces everything it shows of the old conversation. For a deleted chat it is `{action: "delete", reason: "deleted", sessionKey, agentId, notRead}`; without `sessionKey` the whole Bot was deleted. `notRead` holds the ids (`idempotencyKey`) of the messages that were accepted and never read, whoever sent them. The app shows its own of these as not sent, with the sentence for that `reason`. A `chat` event `aborted` may come for such an id before; it says nothing about the reason.
- **Later**, to a phone that was away: `chat.history` with `inputRunIds` has a receipt `{runId, state: "cancelled", cancelled: true, queued: false, code: "CHAT_GONE", reason: "startedOver"}` for each of them, with `change: "rewind"` when only part of the chat was taken away (“This chat was changed, so your message was not sent.”). One that was read has `state: "consumed"` with the same `code` and `reason`. An id without a receipt is unknown to the Mac.

Sending such a message again in a chat the person chose may use the same id.

### Allowing from a phone

- `approval.resolve {id, revision, decision}` with the values in [Approvals](#approvals). The app sends the `revision` it showed. It asks for Face ID or the passcode before any `allow-*`, which holds for five minutes. For a connected app (`request.always: true`) it asks every time, and only `allow-once` and `deny` are offered. Denying never asks for Face ID.
- The host keeps the last 200 closed requests for an hour. Answering one of them fails with `ALREADY_ANSWERED` and `details: {code: "ALREADY_ANSWERED", decision, by?: {kind: "mac" | "phone", name}, reason: "answered" | "expired" | "wrote" | "stopped", at}`. `hq.approval.status {id}` returns `{state: "open" | "closed" | "unknown", ...}` with the same fields. `exec.approval.resolved` carries `by` and `reason` too.
- **Show a text once.** `request.command` is always filled in, because every client expects it. A request without a command of its own repeats its `description` or its `title` there, letter for letter. So a screen that shows `title` and `description` leaves `command` out when the whole string equals one of them, and shows it in every other case. Never compare parts: a short command can be part of any sentence.
- A sentence in `request.notes` names the button as the screen does. A phone gets “Allow in This Chat”, a window “Allow in this chat”. Everything else in a request, `revision` included, is the same on both.
- After a dropped connection the app asks for the status. It never sends an answer again by itself.
- Someone who pressed Don't Allow on a request that was already allowed must see that it was allowed, with Stop beside it.
- Only the card in the open chat may allow. Alerts, voice, widgets, Shortcuts and the watch cannot.

### Sleep

- On `suspend` the host saves the partial replies. On `resume` it closes the phones' sockets, so they dial again at once, ends requests whose time has passed, and gives a reply whose connection died 30 seconds, or five minutes when its model runs nearby and may have to load again. What arrives in the first two seconds may be left over and proves no connection. A running command and a waiting request need none. It then ends as “This Mac went to sleep before the reply was finished.” with Try Again, and is never sent again by itself.
- The app counts a ping unanswered for 10 seconds, or 75 seconds without `tick`, as disconnected.

### Not yet

Writing custom skills and editing skills on the phone, choosing a Bot's folder there, the Share sheet, Ask Bot and Shortcuts for these Bots, IPv6, Android, and pairing with Windows or Linux desktop windows.

## Decisions

Made by the owner on 2026-12-29.

- These Bots are first of all for people who are new to all this, with neither Hermes nor OpenClaw. Setup, words and defaults serve them before anyone else.
- Later added: phones may make, change and delete Bots and schedules, and may turn on Full access. Phone authorization requires the Mac’s approval as well as Face ID or the passcode. Revocation is immediate.
- When Bots can use connected apps, sending, buying and deleting there always ask, with Full access too. That answer is never remembered.

## Never

- Read, copy or store another app's sign-in. Codex and Claude Code are signed in through their own programs.
- Send a prompt to check a key, a model or a sign-in.
- Put a key in a log, an error, a transcript, a child's environment or a reply to a window.

## Importing a Hermes profile

In **New Bot**, including first setup, choose **Import from Hermes**. In an HQ window the Bot menu and search also open the import form. Choose the Hermes home folder for the default profile and its named profiles, or choose a single folder under `profiles`. The system picker issues temporary tickets to one window or paired device. On iPhone and iPad, bring HQ to the front on the Mac and choose the folder there. An older Mac without the three `hq.hermes.*` methods hides the option.

- The review shows categories, counts, skill and schedule names and omissions. HQ reads only supported local files, skips links and recognized credentials, and never calls Hermes. Check notes and instructions for private information before using a model. Text filters cannot identify every secret.
- `SOUL.md`, `AGENTS.md`, `PERSONA.md` and a simple selected personality become Bot instructions. User preferences and memories go into this Bot’s notes. Shared **About you**, existing Bots and provider settings stay unchanged. Choose a model in HQ. Each new Bot uses **Ask first** and its own folder.
- HQ rebuilds compatible text-only skills as new, unassigned skills. Existing names stay untouched. Compatible local prompt schedules are paused, with no delivery. Review them in **Skills** and **Jobs** before enabling them.
- Only **Include old chats** opens `state.db`. HQ reads a closed database up to 2 GiB without recovery or sidecar writes. It keeps recent user and assistant text only, up to 500 chats and 10,000 messages within the text budget. Imported chats are normal searchable side chats, available to the Bot and paired devices. No tools, attachments, provider sessions or pending actions are replayed.
- The main process rechecks the reviewed contents on submission. It records the source path digest with the new Bot’s ordinal in the same database transaction. A repeat import from that path is refused while that Bot exists. The local receipt is excluded from backups.
