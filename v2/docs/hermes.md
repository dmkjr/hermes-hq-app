# Hermes in HQ Bot

Click the gear on the far-left rail or press **⌘ ,** to open **Settings**. With Local Hermes, the sidebar sliders and **⇧ ⌘ ,** open the same window at **Bot → Advanced settings**. In a narrow window, click **Settings navigation** at the upper left to see the sections and Bot picker.

| Section | What changes |
| --- | --- |
| **This Mac** | Local preferences such as the theme, typing shortcuts, notifications, microphone and speaking voice. **Backup & recovery** covers appearance, layout, pins and unconfirmed messages. Find saved prompts under **+ → Prompt library**. |
| **Bot** | Instructions, model defaults, permissions and memory settings for the named Bot. Other Hermes clients using that profile see these changes. |
| **Hermes services** | Providers, apps, channels, keys, usage and setup. Some accounts and maintenance commands affect multiple Bots. |

Check the name and handle under **Bot** before editing. Settings starts with the Bot selected in your workspace or chat. A group chat opens the primary profile. Use the picker to choose a member or another Bot without switching conversations.

Choose **Settings → Add gateway** to enter a Hermes address. Use **Switch** beside a saved gateway, or type its name in **Search settings** and press Return. The selected gateway opens in its own window. Click the connection above the Settings list to manage saved gateways, SSH, Cloud and OpenClaw from any page.

In a remote window, **Read aloud** keeps the speaking voice and speed on this Mac. Use **Gateway transcription** to enable recording on a supported remote Hermes gateway. The advanced editor, local keys, task lists and Kanban require Local Hermes. Unsupported pins stay saved. Choose **System status** to see the remote gateway’s setup status and activity.

In an individual conversation, **Activity → Jobs** and **Activity → Chat history** open that Bot’s work directly. The draft stays in the composer. In **Skills**, check the Bot name and handle beside the switch before changing access.

![Settings showing the three sections, Bot picker and advanced options](hermes-settings.png)

## Open work directly

The rail starts with **Chat**, **Kanban**, **Jobs** and **Files**. Use **More** to open any work tool in two clicks, or pin it there for one-click access. Press **⌘ K** and search for “Jobs”, “Routines” or “cron” to open the scheduler.

The Bot picker in the work header lets you inspect another profile while your conversation stays open. The board is shared across profiles on this Mac, with an assignee filter. Subagents need a matching chat. Files shows attachments and file links from loaded conversations with the selected Bot. Group files stay within the group.

## Find a setting

Use **Search settings** or press **⌘ K** to open a control by name. In Settings, **⌘ F** also focuses the search field. Try “Theme”, “Usage analytics”, “Messaging routes”, “Dashboard password” or “Manage MCP servers”. For a Hermes key, choose **Search Hermes settings for…**.

1. In **Advanced settings**, search by name, phrase or Hermes path such as `agent.max_turns`, `reasoning effort` or `memory.provider`. **Customized** filters to settings explicitly present in the saved profile.
2. Change a value, switch categories, and keep working. **Review changes** shows the affected keys, their old values and the proposed replacements. Undo an individual edit or discard the batch.
3. Choose **Save to Hermes** to commit. If a different client has written to the profile, choose **Reload and compare**. Resolve each conflicting field before retrying. A new conversation or service restart may be needed to apply the change.

**Tools & permissions** switches take effect immediately for the named Bot. Profile instructions, provider sign-in, environment changes, channel setup and interactive tools have their own save or confirmation controls.

![Memory and context fields, showing the underlying Hermes names](hermes-fields.png)

## This Mac

| Destination | What you can do |
| --- | --- |
| General | Add, switch or manage gateways. Change your local name, photo, startup page, date language and time zone. Set attachment limits or troubleshoot graphics acceleration. |
| Appearance | Choose a theme, accent color, sidebar layout, chat styling and composer toolbar. |
| Chat & browser | Choose how to show reactions, tool steps, result cards, file changes and thinking summaries. Set where links open and how the browser remembers tabs and sign-ins. |
| Typing & shortcuts | Check spelling, switch the send key between Return and ⌘ Return, choose a Bot and project for new chats or view keyboard shortcuts. |
| Notifications | Enable desktop alerts and decide whether to preview messages, task names and job updates. |
| Voice & microphone | Select a microphone and choose a local speaking voice and speed for the named Bot. Hermes handles transcription. |
| Device Access | Review which Mac services the gateway can request and check past requests. |
| Backup & recovery | Back up or restore appearance, layout and pins. Review unconfirmed messages. |
| About HQ Bot | Check installed versions, copy version details and find keyboard shortcuts. |

## Bot settings

| Destination | What you can do |
| --- | --- |
| Profile & instructions | Edit the Bot’s identity, review its instructions in `SOUL.md`, and open its history. **Bot Info → Instructions** opens the same editor. A save checks for newer instructions before sending an update. |
| Model & reasoning | Set the Bot’s default model, reasoning effort, service tier and context window. Use **+ → Model** beside the message field for a single chat. |
| Tools & permissions | Enable or disable toolsets and MCP servers for this Bot. **Bot Info → Profile & connections → Tools & permissions** opens this page for that Bot. |
| Memory settings | Configure the memory provider, context and compression. Edit the Bot’s notes in **More → Memory**. |
| Advanced settings | Search the installed Hermes schema. Set behavior, approvals, budgets, delegation, workspace, terminal, browser, computer use, voice, tools, storage, display, logging and other options. Lists support an item editor and bulk JSON where applicable. |

## Hermes services

| Destination | What you can do |
| --- | --- |
| Models & providers | Choose a profile default or a chat override, inspect provider availability, manage supported API keys, and open sign-in. Order fallback providers, set delegation fallbacks, and edit reference models. Use the mixture wizard for the aggregator. |
| Apps & extensions | Connect apps, enable skills and toolsets, configure plugin options, and manage MCP servers. Browse the MCP catalog, add a server, check its tools, and open authorization. Plugin installation and package updates use Hermes commands. |
| Channels & pairing | Configure messaging platforms, review required and optional fields, route messages, manage pending and approved accounts, and inspect webhook subscriptions. New webhook routes start disabled with local log delivery. Use Webhook commands for advanced delivery or script configuration. |
| Vault & keys | Inspect vault metadata. Choose **Keys & environment** to search configured or available variable names, replace a value, add a custom variable, or review a removal. Existing values are hidden. Channel credentials link to **Channels & pairing**. |
| Usage | Review the current chat’s usage, plus any plan, status, allowance or renewal details supplied by the provider. Searching for “billing” also opens Usage. Open **Usage analytics** to inspect a day in the graph with the mouse or arrow keys. |
| System & setup | Review gateway and setup status, usage and local diagnostics. Filter logs by severity, component and text. Open Hermes Doctor, backups, profiles and CLI help. |
| System & setup → Interactive setup | Launch a supported Hermes wizard, the full interactive chat client, or an idle saved conversation in the embedded terminal. Search the installed CLI reference for other operations. |
| System & setup → Hermes Console | Search command syntax, run a command, and review any confirmation requested by the installed console engine. Confirmation is specific to the profile and command. |

## Work and chat tools

| Destination | What you can do |
| --- | --- |
| Kanban | Browse boards and create boards and tasks. Edit, assign, comment, block, unblock, complete and archive eligible tasks. View results and run history. **Factory** shows the same cards as Find, Build, Check and Ship, puts the ones that need you first and flags quiet workers, repeated failures and cards held up by model credits or limits. A new task starts blocked. Unblocking it can allow a worker to start. Boards may be shared across profiles. |
| Jobs | Create, pause, resume or remove scheduled jobs. Advanced schedule commands live in **Hermes Console**. |
| Files | Find shared files in loaded chats, browse a local folder or inspect Git changes. |
| More → Tasks | Organize shared to-do lists, due dates, Bot assignments and goals. |
| More → Tiles | Organize dashboard pages and pin files or links. |
| More → Inbox | Review deliveries and read scheduled results. **Manage jobs** opens **Jobs**. |
| More → Projects | Create, edit, activate, archive and restore projects. Manage linked folders, choose a primary folder, and open project chats. Removing a link leaves the folder on disk. |
| More → Memory | Edit individual Bot notes and user details. View storage limits and learning history. External providers maintain their own memory stores. |
| More → Skills | Browse and enable installed skills for a Bot. |
| More → Subagents | Inspect the current goal, loop, heartbeat, subgoals, delegated work and processes. Manage supported states, send subagent guidance, or stop work with confirmation. |
| Inspector | View **Activity** or open **Library** for saved messages, files and links. Direct chats also have **Tool calls** and **Sessions**. |
| + → Context & tokens | Inspect the current chat’s model, context use, working folder, token counts and checkpoint diffs. Change reasoning or the working folder and preview compression before applying it. **View activity** opens **Subagents**. Use the full interactive client for checkpoint restoration. |
| + → Chat commands | Search this Bot’s commands, skills and plugins. Run supported reports, send skill requests, or open the matching control. Interactive commands are available in the full terminal client. |

## Chat commands and setup

Type `/` in a direct chat and press Return to browse commands. A command draft opens for review. Reports such as `/context` run against an open Hermes session. A skill can include its instructions for the model while the short command stays visible in the transcript. Sending a skill, using a model, enabling a channel, or starting a worker can contact configured services and incur charges.

Interactive setup runs the installed Hermes CLI in a terminal inside HQ Bot. The launch screen lists the selected profile and arguments. Use the arrow keys and Return for prompts. **End session** stops the client. It does not undo changes already applied by Hermes. The terminal does not save a transcript in HQ Bot. Its contents are controlled by Hermes and its plugins. Review output before copying or sharing it.

## Coverage and boundaries

The catalog is discovered at runtime. During the local release check on December 13, 2026, the default profile returned **966 settings**. Of these, 935 were editable inline, 24 were protected, and seven used specialized controls. The same installation exposed 429 environment entries, 29 messaging platform types, 185 console commands, and 307 chat commands. These totals reflect that profile, installation, and time. Other profiles can have different capabilities.

- The main model, toolsets, fallback lists, default reference models, messaging routes, and plugin launcher use their own controls. Reordering an existing route preserves fields that stay out of the editor.
- Existing secrets are excluded from the settings forms. Auxiliary model and delegation keys use Hermes’s own environment reference writer. Clearing a key override leaves the environment variable intact. The dashboard wizard takes a password at a hidden prompt and stores a hash. Shared or administrator-managed settings can be read-only.
- Drafts stay on this Mac. Dictation uses Hermes transcription. HQ Bot reads replies with the Mac’s speech synthesizer.
- **Open local settings** is available on the offline screen for recognized local profiles. It allows configuration and recovery without a running gateway. Chat, live activity, profile editing through the gateway, and some extension features require a connection.
- The complete local panel requires the standard Hermes Agent source installation, its managed Python runtime, and a matching local profile directory. A standalone or remote CLI may provide fewer capabilities. The app honors the profile selected in HQ Bot. Shared provider accounts, boards, and some maintenance commands may affect more than one Bot.
- This is a client of the installed Hermes services. A catalog entry does not guarantee the corresponding provider, plugin, account, platform permission, or gateway service is available. Some operations require an interactive wizard, a command in the system terminal, or an external provider’s browser sign-in. The usage view displays Hermes records and estimates, which can differ from provider invoices.

[Return to the HQ Bot guide](../README.md)
