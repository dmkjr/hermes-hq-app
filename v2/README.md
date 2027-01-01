<img src="assets/hq-bot.svg" width="72" height="72" alt="">

# HQ Bot

HQ Bot can run Bots on your computer or connect to Hermes and OpenClaw. Use the same Bots on Mac, iPhone and iPad. Open a Bot, switch chats, choose a model and review requests in HQ. Each gateway keeps its own accounts and conversations.

![Conversation with a synthetic design assistant, the Bot sidebar, and the Activity panel](docs/hq-bot.png)

**Changing the interface?** Start with the [design guide](DESIGN.md#before-opening-a-pr) and [click and tap limits](DESIGN.md#navigation-limits) for desktop, iPhone and iPad. Use the [PR examples and checks](CONTRIBUTING.md) to show the route, design evidence and test results. Run `npm run check:design` for desktop.

## HQ migration preview

Moving from HQ 1? Open **More → HQ 2 guide** on Mac, iPhone or iPad. Start before sign-in from **Welcome**, or search for **walkthrough** in the app. The guide works offline and remembers the last topic you opened on this device. Start with a familiar Bot and conversation, then check any unsent work on the device where you wrote it. The Mac guide also explains how to import a copy of local HQ 1 drafts.

[Review the Mac carryover](docs/parity-v2/mac-carryover.md), [filter the checklist](docs/parity-v2/mac-carryover.csv) or [look up a preference](docs/parity-v2/mac-preferences.csv). The [previous build review](docs/parity-v2/current.md) and [258-workflow inventory](docs/parity-v2/current-workflows.csv) document earlier builds.

[Read the 0.5 handoff](docs/hq-0.5.md) and [filter the 258-workflow checklist](docs/hq-delivery.csv). Keep the prior HQ clients available while testing migration. The Mac bundle includes a separate **HQ Workspace** window built from native HQ. It has its own sign-in and gateway selector. Starting it never transfers the current Bot, tokens, files or draft.

### GBrain

Open **More → GBrain** on a Hermes connection. Choose a Bot to browse recent pages, search by keyword, follow linked pages and read their history. **Facts** shows the information you saved. Search for **GBrain** directly or pin it for one-step access. Opening a page leaves the conversation and draft in place.

- On Mac, in a private chat, use **+ → Ask GBrain** to look up sources the Bot can read. **Ask in chat** sends the question separately and keeps your draft intact. On iPhone and iPad, look things up in **More → GBrain**. Automatic recall is optional and starts off.
- Open a message’s menu and choose **Save to GBrain**. Review the text before saving. **Private** excludes it from Bot recall. **Shared** lets agents connected to the same knowledge base recall it. People who can access the database can still read private facts.
- Open **Facts** and choose **Correct fact** to replace the text while keeping its original audience. Corrections appear when the host can verify and replace that record.
- The Hermes host needs an initialized GBrain database and the HQ GBrain plugin. Version `0.1.0-beta.3` adds verified source previews, faster initial page reads and support for corrections. Saving a fact yourself does not enable autonomous Bot writes.

### Marketplace and connections

Open **More** on Mac, iPhone or iPad. The **Marketplace** section follows the active gateway. Search for a destination by name or pin it to open it in one step.

- For **Bots running in HQ**, open **More → Connect Apps**. On a Mac, choose a Bot and share Calendar, Reminders, a Gmail inbox in Apple Mail or a folder in Google Drive for desktop without an API key. These connections can only read. Results go to the Bot’s model. For more apps, connect a Composio project, open an app and choose which Bots can read each account or ask before making changes. If a Bot has project-wide access, turn it off first.
- On **Hermes**, **Connect Apps** opens two choices. Start with **Built-in Connectors** from Nous Research to connect apps without a separate project. Choose **Composio** for a wider selection. Search by name, choose a first letter or sort A–Z or Z–A directly on the page. Before setup, HQ searches a local copy of [Composio’s public directory](https://docs.composio.dev/toolkits). After setup, it searches your project and lets you filter by connection status or choose **No sign-in**. Authorizing an account and granting Bot access are separate decisions.
- **Skills & Plugins** opens the Nous Research catalog built into Hermes. Check the selected Bot and any setup requirements before installing.
- On **OpenClaw**, look for **Skills** and **Plugins**. HQ offers ClawHub search and the plugin catalog when your gateway supports them. If you can only view installed items, the section is called **Installed**.

On Mac, **⇧ ⌘ A** still opens the combined view of connected apps and installed skills. In builds with HQ Workspace, use **Connectors** or **Composio** to open its separate account window. On iPhone and iPad, open **More → Settings** and choose either page under **Connections**.

- **Connectors** lists the selected Bot’s MCP servers, with any that need attention first. Open a server to check its status or review tools. Apps managed by Nous follow the Nous account.
- **Composio** uses your own project. Use an existing gateway key or paste a project API key. HQ checks it with Composio before saving it in this device’s Keychain. Connect an app, then open **Bot access**. Enabling a Bot stores the key on its gateway and gives it access to every connected Composio app.

## Start

On the development Mac, open **HQ Bot** from your user Applications folder.

```sh
open "$HOME/Applications/HQ Bot.app"
```

To run HQ from source, use Node.js 24 and npm.

```sh
npm ci
npm run dev
```

If HQ can already reach your Bots, it opens your chats. Otherwise, [connect an existing OpenClaw gateway](#connect-openclaw-to-hq) or choose where Hermes runs. OpenClaw works without installing Hermes.

### Run Bots with HQ

In new builds HQ offers to run Bots on your computer alongside the Hermes and OpenClaw choices. A Bot runs on the computer where you create it.

1. Choose **Run Bots on this Mac** on the welcome screen, or in **More → Gateways → More ways to connect**.
2. Choose what runs the Bot. HQ lists what is ready first: your own copy of Claude Code or Codex, a local server such as Ollama or LM Studio, or an API key for Anthropic, OpenAI or OpenRouter. **Custom address** takes any server that works with OpenAI’s chat format. If nothing is ready yet, HQ first asks what you have: a Claude or ChatGPT plan, nothing to pay, or an API key. HQ looks again when you come back from installing something.
3. Give the Bot a name and check its model, folder and what it may do. **Ask first** is the default. Choose **Create Bot**. HQ sends nothing until you write the first message.

HQ uses Claude Code and Codex as you installed and signed in to them, and their use is billed to your own account. Keys are encrypted on this Mac. Change them later in **Settings → Models & keys**.

Each Bot has its own folder in **HQ › Bots** in your home folder. These Bots work while HQ is open. Schedules run while HQ is open and this Mac is awake. A missed one runs once when both are true again. iPhone, iPad and Android can’t run them, but an iPhone or iPad can use them from your Mac: **Settings → Phones**.

Use **Settings → General → Start HQ at login** to run in the background on supported desktop installations. Quit stops the host. A sleeping or offline Mac can’t answer your phone. Pair on Wi-Fi first. If your build includes **Connect away from home**, turn it on in **Settings → Phones** and reconnect each phone locally before leaving. Otherwise use your private network or Tailscale. On iPhone and iPad, choose alerts in **More → Settings → Notifications**.

**More → Token Usage** shows reported costs and estimates. Set prices and shared or per-Bot daily and monthly limits on the computer. A limit stops the next request. The current request can take you over it. A missing usage report may require your review. Provider billing limits still apply.

**Settings → Backup & recovery → Back up Bots** saves an encrypted file. Keep the password separately. On a fresh computer choose **Run Bots on this Mac → Restore Bots** before connecting a provider. Check the imported chats, review schedules and reconnect accounts and phones. Custom folders and skills need separate copies. Use backups only from a source you trust.

HQ keeps its own chat history. When you send a message, the provider you chose can receive the conversation, instructions, file contents and connected app results. A local server may forward requests. Removing the local gateway stops the Bots. To erase their local records, open **Run Bots on this Mac → Delete saved Bot data** and review the system confirmation. Exported files and provider records remain under your control outside HQ.

**Memory** in **More** or Bot Info shows the notes a Bot saved. Add, edit or delete them there. **About you** is one text that every Bot reads, and only you can change it.

**Skills** are written steps your Bots follow when a task calls for them. Write your own, or choose **Add skills…** to copy ones you have in Claude Code, Codex, Hermes or a folder. Choose which Bots have each skill. A skill never lets a Bot do more than you allow. Add only skills you trust.

### Use this Mac

**Already have Hermes?** Choose **Start Hermes**. If you started it elsewhere, choose **Try again**. To change models before connecting, choose **Set up Hermes → Set up a model in HQ** when available. If HQ can’t start Hermes, the guide includes a diagnostic command you can run in Terminal.

**New to Hermes?** Install it once on this Mac.

1. Choose **I’m starting from scratch → Open installation guide** (**Set up Hermes** where HQ can run Bots itself). In the [Hermes Agent guide](https://hermesagent.com/docs/getting-started/installation), find “Without Hermes Desktop” and copy the macOS command.
2. Press ⌘ Space, type Terminal and press Return. Paste the command and review it before pressing Return. Follow the prompts to choose a provider, sign in and select a model.
3. Return to HQ and choose **Check installation**, then **Start Hermes** if prompted.

**Your first chat** opens with your Bot’s existing messages. In an empty first chat HQ checks the gateway, Bot and model without sending a prompt. If the model needs setup, choose **Models & providers**. Older gateways can leave the model unverified. In a new empty chat, **Draft a first question** puts a suggestion in the composer. Edit it or write your own. HQ only creates a missing main conversation when you send.

HQ looks for the standard Hermes source installation in `~/.hermes/hermes-agent`, then the `hermes` command. For a different install, set `HQ_BOT_HERMES` to the absolute path of the command before launching HQ. Local profile editing requires a matching source installation. In chat, open **Settings → System & setup** to return to interactive setup.

## Open a chat from Bots

With **Show Quick Action Field** enabled and Bots set to **Chat with Main Bot**, choose **Chat with Hermes** at the bottom of the Bot list to open Hermes’s primary conversation and focus the composer. The field follows your selected Bot and opens the same conversation as its row. Use **New Chat** to start a separate session.

On iPhone and iPad, open **More → Settings → Appearance**. Under **Quick Actions by Page**, turn on **Show Quick Action Field**. Choose search, chat with your Main Bot or **Hide field** for each page. The **Connect Apps** choice applies to both **Composio** after setup and **All Apps**. Tap the magnifying glass to search whenever **Search apps** is hidden. Jobs, Tasks, Kanban and Tiles also offer quick entry. The switch starts off and remembers your choices on this device when you turn it off again.

When the field is hidden, tap the magnifier to search or **+ → Quick Add** to type or dictate. Pull down on More to search. On the Bots list, find **Chat with…** and **Main Bot** under **⋯** on iPhone or **+** on iPad. This choice stays on the device.

Tap the down arrow beside the Bot’s name to pick your main Bot, or hold a Bot and choose **Set as Main Bot**. On desktop, click a Bot’s row to open its primary chat. Right-click the row to set your main Bot. **Ask Every Time** lets you choose which Bot’s chat to open each time. The choice stays on this device for this gateway and leaves pins in place.

- On iPhone and iPad, the same choice is in **More → Settings → Chat → Sending & New Chats → Main Bot**. Use the magnifier or ⌘F to search Bots.
- On Mac, **Settings → This Mac → Typing & shortcuts → Bot for new chats** also sets the Bot for ⌘N. Your shortcut can still open **Bot Chat**.

## Chat with a Bot from another gateway

Start in the gateway where you want the Bot to appear. Sign in to the other gateway on the same device.

- **On Mac**, click the arrow next to **+** in the Bots sidebar, then choose **Add Bots from gateways**. You can also use **More → Gateways → Add Bots from gateways** or search with ⌘ K.
- **On iPhone and iPad**, open **Bots** from its tab or **More → Bots**. Tap **⋯** on iPhone or **+** on iPad, then **Add Bots from gateways**. Use **Refresh Bots** if a gateway’s list is empty.

Choose individual Bots or turn on **All Bots** for an OpenClaw gateway to include future Bots. Select a linked Bot in **Bots** or search for its name to open its main chat here. The gateway shown with the Bot handles the conversation. Use **Chats** on Mac or tap the chat title on iPhone and iPad to switch conversations or start a new chat. Each chat keeps its own draft. Use the paperclip to attach files or photos. Select an available attachment in a message to save it on Mac or preview it on iPhone and iPad.

When a tool needs approval, check the Bot, gateway and requested action. For a Hermes request, choose **Allow once** or **Deny** when offered. Review OpenClaw requests here and respond in OpenClaw. A read-only gateway lets you review chats and files. It can’t send messages or approve actions.

Links are saved on this device for the gateway you started in. Turn off a switch to remove the link. Turning off **All Bots** restores your individual choices. The original conversations stay intact.

See the [HQ 2 cross-device checks](docs/parity-v2/phase-1.md) for shared state, offline Tasks and gateway requirements. See the [Phase 2 guide](docs/parity-v2/phase-2.md) for updated routes, account controls, simulator coverage and remaining limits.

## Connect OpenClaw to HQ

**On Mac**, choose **Connect to OpenClaw** on the welcome screen or **More → Gateways → Connect to OpenClaw** from a chat. You can also search for **OpenClaw** with ⌘ K.

1. Enter the gateway’s WebSocket address. Use `wss://` for a remote computer. HQ also accepts an HTTPS address and preserves a gateway path. **Use this Mac** fills in `ws://127.0.0.1:18789`.
2. Check the address, give the gateway an optional name, and enter its token or password. If you have a **Setup code**, paste it there and verify the decoded address before choosing **Connect**. If a certificate fingerprint appears, compare it with the SHA-256 fingerprint from the gateway owner before confirming. Leave **Request management access** off unless you need to administer the gateway. If OpenClaw requests pairing, review the matching device request in OpenClaw and choose **Try again** in HQ.
3. Open a Bot or choose **Sessions** for another chat. **More** lets you pin destinations. To renew access without losing this window’s drafts or pins, choose **Gateways → Sign in again**.

For a gateway running on this Mac at the default port, you can generate a limited setup code in Terminal. Paste the output into **Setup code** in HQ. Keep the code private. The loopback address below works only on the same Mac.

```sh
openclaw qr --limited --setup-code-only --url ws://127.0.0.1:18789
```

HQ uses OpenClaw gateway protocol 4. The desktop saves an encrypted device key and device token on this Mac. The shared token or password is used only to pair. If the gateway cannot issue a device token, HQ leaves the connection unsaved. Use **Read-only gateway** to browse, or remove the sign-in from another window after closing this one.

On Mac, open **Bot Info → Brain** to see both the Bot’s default model and the model for this chat. **Instructions** previews `SOUL.md` when the gateway allows it. Choose **Agent files** to manage the Bot’s files. If the gateway offers schedules, open **Jobs** from its pin, **More → Jobs** or search. Existing pins stay in place.

Both gateways offer the same HQ themes. OpenClaw keeps its additional themes and its saved selection.

OpenClaw owns its chat history, session titles and model choices. Use **Bot Info → Brain → Default model** to change the model for one Bot with management access. To change only this conversation, use the model picker in chat. Bot names, faces, sections and pins you edit in desktop HQ are local to that account. Review command requests in the live chat and respond in OpenClaw. A supported gateway can also show questions in chat. Open **Questions** for private or complex requests. HQ Workspace, when installed, opens additional OpenClaw tools such as Workboard, Skills and Devices in a separate window with its own account selection.

**On iPhone and iPad**, choose **Connect to OpenClaw** on the welcome screen. Scan a gateway QR code, paste a setup code or enter the address and sign-in details. When a setup code includes a certificate fingerprint, verify it with the gateway owner before connecting. A new account opens **Bots**. Tap **Sessions** for chat history or **Jobs** for schedules. Touch and hold a Bot and choose **Bot Info** to see its details. Find Workboard in **More** and agent and gateway configuration in **Settings**. Sign in on each device separately. Drafts, device keys and pending approval decisions stay on that device.

## Ask Hermes for your address

On Mac, iPhone or iPad, choose **Help me connect my Bot → Copy message for Hermes**. Open the chat where you already talk to your Hermes agent, paste the message and send it. Review changes before approving them. When your agent replies, copy its HTTPS address and return to **I have the address** in HQ. If you already have the address, skip the message and choose **I have an address** on the welcome screen.

The default message is for Mac or Linux and keeps access private with Tailscale. For Windows, change the computer selection on Mac or choose **Use Terminal or set up Windows** on iPhone or iPad. If someone else manages the Bot, ask them for its address.

## Remote chat on Mac

Click the gateway name at the bottom of **Bots** to switch windows, add a gateway or choose **Manage gateways** to rename a connection or remove a saved sign-in. A check marks the gateway in this window. With multiple gateways, the same menu opens from the name under a page title or the **Switch gateway** arrows on the compact sidebar.

1. Choose **I have an address** on the welcome screen, or **Help me connect my Bot** to find it. **Advanced setup** offers Hermes Cloud, SSH and Cloudflare Access. From a chat, click the gateway name and choose **Add gateway**. You can also pin **More → Gateways**, find it with ⌘ K or open it with ⌥ ⌘ G.
2. Paste the HTTPS address of the computer running Hermes, including its port if shown. Leave out passwords and one-time links. If you need an address, choose **Find your address** for a message to send to your own Hermes chat or instructions for [setting up remote access](https://hermesagent.com/docs/user-guide/features/webapp-auth).
3. Give the gateway an optional name and choose **Continue**. Check the destination and choose an offered sign-in method. Complete browser sign-in in the window HQ indicates, or use a gateway username and password if supported. For Cloudflare Access, only enter the service token after verifying the address.
4. The gateway opens in a separate chat window with its name in the sidebar. To return to this Mac, click the gateway name and choose **Local Hermes**. If a saved sign-in expires, choose **Manage gateways → Sign in again** to reuse the address.

The desktop saves the sign-in in an encrypted file on this Mac and restores the last selected gateway at launch. Each account has its own desktop data and browser session. To remove a saved sign-in, close that gateway’s window and remove it from another window’s Gateways dialog. Chats on the server remain intact. Remote chat accepts selected file uploads. Local folders, CLI tools, the local terminal and settings that require a local installation stay with Local Hermes.

**Browse all Bots** groups results by gateway. To track one after closing its window, open that window’s Gateways dialog and enable **Check in the background**. HQ Bot checks the roster each minute and on wake. The Dock counts unread Bots until you quit. This is a local choice for each gateway.

In **Edit Bot**, saving a new name keeps the same handle. Choose **Change handle** to rename a non-default profile on a compatible Hermes host. Resolve active chats, unsent files and unconfirmed messages first. Hermes can stop the Bot’s gateway. HQ waits for one confirmed new handle before relinking text drafts, pins and local preferences. Website sessions and file permissions stay separate. Check any scripts or external links that refer to the old handle.

## Connect an iPhone or iPad

Choose **I have an address** to sign in directly, **Help me connect my Bot** to find its address, or **I’m starting from scratch** for computer and cloud options. The guide starts with **Private Tailscale network** on. Connect both devices to the same Tailscale network and keep the host computer awake. Turn the switch off only if you want a public address with sign-in. The simulator preview uses its own app link format, so enter the HTTPS address printed below the HQ Connect QR code.

Sign in, check the connected Bot and choose **Open chat**. Write your own question or pick a starter to edit in the composer. It stays on this device until you send it. For other connections, choose **Connect to OpenClaw** or **Advanced setup · Cloud, SSH & more** on the welcome screen.

## Workspace rail

The slim bar on the far left switches views. Choose **Chat** to return to the same conversation, draft and scroll position. A dot on Chat signals unread messages. The workspace Bot picker changes the target for work without replacing the open chat.

Click the [sidebar button beside the Mac window controls](docs/window-controls.png) or press **⌘ B** to hide the Bot pane. Click the same spot to restore your saved pane width. While the pane is hidden, the active Bot stays in the conversation header and Search sits above Settings on the rail.

For a quick switch, click **Chat** while you’re already in a conversation. The Bot list opens temporarily with your pins at the top. Pick a Bot or press Escape to return.

| Destination | What opens |
| --- | --- |
| **Kanban** | Shared boards with task columns, assignee filters and task details. New cards start blocked by default. Explicitly choose ready work to allow dispatch. |
| **Jobs** | The selected Bot’s Hermes routines. Search schedules, create or edit a prompt job, use a blueprint, check past runs or pause a job. Results are in **More → Inbox**. |
| **Files** | Files shared in loaded chats for one Bot or the current group. Choose **Browse folder** to inspect files on this Mac, then select **Changes** for a Git diff. |
| **More → Tasks** | [Your shared HQ list](docs/workspace-tasks.png). Choose a view from the sidebar or the page title. Select the waiting count to see questions and ready work. Reply opens a conversation for review. Use the time or calendar on a row to change its day while keeping the time and reminder. Choose Manual order to drag tasks or move them with Option + Up or Down. Review suggestions, recurring work and Goals. |
| **More → Tiles** | [Your HQ dashboard](docs/workspace-tiles.png). Add a page, pin a chat file, local file or link, choose a size, reorder tiles or return to the source chat. Choose **Show preview** on a synced card. Use **Edit** to arrange tiles. Review generation requests, schedules, version history and recovery from the tile menu. |
| **More** | All work destinations, including Projects, Subagents, Inbox, Memory and Skills. Use the pin beside any row to add or remove its shortcut. |
| **Settings** | Preferences for this Mac, the selected Bot and Hermes services. |

Press **⌘ K** and type a tool name to open it directly. In **More**, use ↑ and ↓ to move between destinations and ← and → to reach the pin controls. **Reset pins** restores the three original work shortcuts and keeps your pinned Bots.

Tasks uses the installed Hermes HQ push add-on on the primary local Hermes profile. The same lists are available across Bots. Changes are shared with HQ. Kanban continues to use its own boards. If a task has changed on another device, review the new version before saving.

Tile pages, sizes and pins sync with HQ through the default profile. Files stay with their source. The selected page and per-file preview choices stay on this Mac. Choose **Add Tile** and describe what you want, or pick a Bot and try one of its suggested ideas. Review the draft in chat and pin the result from the reply. For usage or scheduled jobs choose **Live data**. For existing files or links choose **Files**. Use **Page options → Open dashboard window** to watch approved dashboards while you chat. [Using and authoring Tiles](docs/tiles.md) covers refreshes, comments, protected reports and optional Bot tools.

[View the workspace menu](docs/workspace-more.png) · [Kanban](docs/workspace-kanban.png) · [Jobs](docs/workspace-jobs.png) · [Files](docs/workspace-files.png)

## Settings

Click the gear on the rail or press **⌘ ,**. **Settings** opens to **General**, with the gateway for this window first.

- To connect another Hermes gateway, choose **Add gateway**, enter its address and follow the sign-in steps.
- To switch, click a saved gateway. HQ brings its window forward or opens it. Your chats and drafts stay in their original windows.
- Choose **Manage gateways** to rename or remove a saved connection, connect with SSH, manage Hermes Cloud or connect to OpenClaw. You can also click the current gateway above the Settings list from any page.

![General showing the current and saved gateways](docs/settings-gateways.png)

Use **Search settings** to find a page, control or saved gateway by name. Press **⌘ F** to focus search within Settings. Press ↑ or ↓ to select a result, Return to open it and Escape to clear a search.

- **This Mac** controls appearance, chat, typing, notifications, voice and local backups. Use **Chat & browser** for reactions, tool calls and how links open.
- **Bot** controls the selected Bot’s instructions, model, reasoning, permissions and memory settings. Check the name under **Bot** before editing. Changes follow that Bot across Hermes clients.
- **Hermes services** manages providers, apps, channels, keys, usage and setup. Some accounts and services are shared across Bots.

The rings around provider icons in the far-left rail show how much of each allowance remains. Two rings indicate two time windows. Hover for percentages and time until reset. Click or press Enter for exact reset dates, usage by model and **Refresh usage limits**. The meters follow the selected Bot in Chat and work views, even with the Bot list closed. The current provider comes first and each login has its own meter. Open **+N** to see providers that don’t fit.

For an OpenRouter chat, open the provider meter or **Settings → Usage** to see the credit balance and API key spending reported by Hermes. A key with a spending cap also shows the percentage left when available. On iPhone and iPad, tap the usage rings in **More**.

With Local Hermes, the sidebar sliders and **⇧ ⌘ ,** jump straight to **Bot → Advanced settings** in the same window. Use **⌘ K** to find a control by name, such as “Theme” or “Reasoning effort”. When a local gateway is offline, choose **Open local settings** for setup and recovery.

You can add and switch gateways without HQ Workspace. Remote windows keep supported settings and hide local-only controls. **Usage** shows chat totals and the details reported by the provider. You can still find it by searching for “billing”.

[See all Hermes features, keyboard commands, and configuration details](docs/hermes.md)

![Settings with a Bot picker and searchable advanced options](docs/hermes-settings.png)

## Use the app

| To | In HQ Bot |
| --- | --- |
| Open a Bot | Click its pinned tile or sidebar row. Search also finds hidden Bots. |
| Organize the sidebar | Right-click a Bot to choose **Pin Bot**, hide, mute, mark unread, or move it. Drag rows and pins to reorder them. Drag a panel edge to resize it or double-click to reset. |
| Start a Bot | Click **+** in the sidebar, choose a name and a face or photo, then **Create**. The new profile shares Hermes sign-in. It has its own chat history and does not duplicate messaging channels. |
| Change a Bot’s face | Right-click the Bot in the sidebar and choose **Edit Bot**. Choose **HQ** for 23 shapes, including all ten V1 shapes, or choose **Shapes**, **Matrix**, **Robot**, **Dots**, **Orb**, **Pixel** or **Emoji**. Click **Save**. HQ opens existing V1 faces on the same Hermes profile automatically. **Basic** keeps the original Mac shapes available. A photo covers the drawing until you remove it. |
| Open the right sidebar | Click **Inspector** at the far right of the chat header or click the chat title. Choose **Activity**, **Library**, **Tool calls** or **Sessions**. |
| Browse beside chat | Click the globe for the [in-app browser](docs/chat-browser.png). Enter an address or search, open another tab with **+**, or select **Ask** to add the current page title and link to your draft. Close the browser to return to the previous pane. |
| Play a game in chat | Ask your Bot for a self-contained HTML file under 2 MB or a complete document in an `html` code block. Include scripts, styles and images in the document so it works offline. Choose **Run in chat** on the reply. **Expand** and **Collapse** keep your progress. **Stop** ends the run. |
| Switch open chats on Mac | Use the tabs above the page to switch between Bots and chats. Drag within either group or right-click to pin, move or close tabs. The arrow buttons revisit chats and work pages. Use All open tabs to close inactive tabs. Closing a tab keeps its draft and conversation. |
| Combine Mac tabs | Choose **More → Gateways → All Gateways Together** to see Hermes and OpenClaw tabs in one strip on this Mac. Select a tab or a Bot in another sidebar group to bring its gateway window forward. Turn it off to return to each gateway’s own tabs and pins. |
| Switch sessions | Open **Sessions** from a pin, **More** or ⌘ K. Pick a chat to keep the list on the left and open the conversation on the right. **Expand Sessions** restores the full list. **Chat** brings back Bots and keeps the conversation open. In narrow windows, use **Show sidebar** to switch chats. Each chat keeps its own draft. |
| Open a project chat | In **Sessions → Projects**, select a project, then choose a conversation or **New chat**. Scroll for older chats. Hover over a conversation or focus it with the keyboard to see its actions. |
| Change a project’s defaults | Go to **More → Projects** and select the project to change the default Bot, notifications and completion rules. On iPhone and iPad, open the project in Sessions and choose **⋯ → Project Settings**. |
| Change a project icon | Open **Sessions → Projects**, choose a project and select the icon beside its name. Pick a style to browse the options, then choose an icon to save it. Select **Emoji** to enter your own. |
| Review tool calls | Click the action beside the typing dots to open **Tool calls** in the right sidebar. In a reply thread, the steps open in place. After the Bot replies, expand the summary above its bubble to review the steps. Turn off **Show steps in all chats** to hide actions and summaries in chat. The sidebar stays available. Use **Load earlier messages** for older calls. |
| Start another conversation | Choose **+ → New chat** beside the message field. **+ → Chat history** also opens the saved chat picker. |
| Work in parallel | Right-click a saved message and choose **Reply in a thread**. Sending the first reply creates a Hermes branch through that message. Each side has its own composer and Stop button. |
| Send context | Paste, drop, or pick files. The **+** menu also accepts folders in direct chats. For groups, each message can carry up to eight files, 15 MB each and 25 MB combined, on supported gateways. |
| Manage an active reply | Expand tool steps, respond to a request, stop a turn, or queue another message. Bots that HQ runs take messages at any time: keep writing and sending, and HQ handles the rest. Choose **×** beside a queued message to cancel just that message. On iPhone and iPad, a waiting bubble also offers **Cancel**. |
| Start a group | Choose **New group chat** from the account menu or the **+** menu beside the message field and select two to six eligible profiles. Type `@` to address members. Edit members in **Activity**. |
| Find a file or link | Click the chat title to open details, then **Library**. Save a message from its context menu. Load earlier pages to include older files and links. |
| Switch models | Hover over the model below the chat title for its full ID. Choose **+ → Model** for this chat. On either gateway, **Bot Info → Brain** shows **Default model** for the Bot and **Model & effort · This chat** for the open conversation. Changing an OpenClaw Bot’s default requires management access. Manage Hermes provider accounts in **Settings → Models & providers**. |
| Manage a Bot | Right-click a Bot and choose **Bot Info**, or choose **⋯ → Bot Info** in the chat header. Click the face to edit it. Under **Profile & connections**, connect apps, inspect MCP servers or open **Tools & permissions** for that Bot. |
| Send a voice memo | Choose **+ → Voice memo**. Tap to record hands-free, then stop to listen, edit a transcript, or choose **Add to draft** for a caption. Holding for a second and releasing can send immediately in an idle, empty chat. Slide left to cancel or up to lock. Turn off **Send memo on release** in voice settings to always review first. On a remote account, turn on **Settings → Read aloud → Gateway transcription** to enable recording. |
| Talk | Use the microphone to dictate a draft, or the waveform button to start hands-free Talk. Standard Talk sends speech after a pause. Select the speaking voice and speed in **Activity** or **Settings → Voice & microphone**. On Mac, press ⇧⌘D to start or finish dictation. Choose **Dictation shortcut → Record shortcut…** to change it or **Off** to use only the menu and button. |
| Live voice transcript | Enable **Review transcript after call** before starting GPT-Live or Grok Live. Ending the call stops the microphone. You can then copy the words, discard them or send a message to the original chat. This is separate from sharing recent chat with the voice provider and sending an individual request to another Bot. Older Voice Chat messages open from the transcript in chat. |
| View a computer | Choose **Inspector → Activity → Bot’s computer**, then **View screen**. Viewing starts without control. Use **Take control** and **Give control back** explicitly. Available actions depend on the Hermes display service. |
| Share locally | Choose **⋯ → Share** to save a Markdown transcript or a JSON Bot card. The card contains the name, description, color, and face shape. Neither action publishes anything. |

![A reply thread alongside the parent conversation with separate drafts](docs/thread.png)

**Tool calls** and **Sessions** appear for individual Bots. Group chats keep **Activity** and **Library**. Use the left and right arrows to move between tabs, or Home and End to jump to either end. In a narrow window the sidebar opens over the chat and closes when you choose a session.

## Keyboard

| Shortcut | Action | Shortcut | Action |
| --- | --- | --- | --- |
| ⌘ K | Search | ⌘ F | Find in chat |
| ⌘ N | New Chat or Bot Chat | ⇧ ⌘ N | New Chat With… |
| ⌥ ⌘ N | New Chat Here | ⌥ ⇧ ⌘ N | New Bot |
| ⌘ W | Close Chat | ⇧ ⌘ W | Close Window |
| ⌃ ⌘ A | Archive chat | ⌘ Delete | Review deletion |
| ⌘ G | Find next | ⇧ ⌘ G | Find previous |
| ⇧ ⌘ K | Favorites | ⇧ ⌘ F | Search Sessions |
| ⌘ L | Focus message | ⌃ ⌘ E | Expand message |
| ⌃ Return | Message actions | Esc | Close or stop reply |
| ⌘ ↑ / ↓ | Previous or next chat | ⌘ [ / ] | Back or forward on Mac |
| ⌃ ⌘ S | Toggle navigation | ⇧ ⌘ L | Toggle Bot list |
| ⌘ 1–9 | Pinned destinations | ⌃ ⌘ L | Tasks sidebar |
| ⇧ ⌘ [ / ] | Previous or next tab | ⌘ T | New terminal tab |
| ⌃ Tab / ⌃ ⇧ Tab | Next or previous tab on Mac | Delete on a focused tab | Close tab |
| ⌘ O | Add files | ⇧ ⌘ E | Export conversation |
| ⌘ B | Compact sidebar | ⌘ I | Inspector |
| ⌘ + / − | Make text bigger or smaller on Mac | ⌘ 0 | Reset text size. With a shell focused, these keys change only Terminal. |
| ⌥ ⌘ B | Toggle browser | ⌘ L | Select browser address |
| ⇧ ⌘ A | Connect apps | ⌘ R | Refresh |
| ⌘ , | Settings | ⌘ / | Keyboard shortcuts |
| ⇧ ⌘ , | Advanced Bot settings | / then Return | Chat commands in a direct chat |
| Return | Send by default | ⇧ Return | New line |

Change the send shortcut to ⌘ Return in **Settings → Typing & shortcuts**. Escape closes the current overlay. The sidebar and details move into drawers at narrow window widths.

## Change how the app looks

Open **Settings → Appearance** on desktop or **More → Settings → Appearance** on iPhone and iPad. Chat layout includes the Files button, other chats at the top and the greeting in empty chats. The message bar starts with one row and grows as you type. Use **+** for models and chat commands.

- On iPhone and iPad, turn on **Show Quick Action Field** under **Quick Actions by Page** to customize the field above the tabs. You can also search for “bottom input”, “Show Bottom Text Field” or “Show Input Outside Chats”.
- For wallpaper, open **App Background** or **Chat Background**. Choose a photo or a built-in design. **Remove Background** sits under the preview. If chats use the app background, turn off **Use App Background** to choose a separate picture or leave chats plain.
- On desktop, choose a preview under **Chat background**. Choose **None** to clear just the pattern or tint.

## Conversation tools

- Use **Inspector → Sessions** to filter chats, pin a chat, change read state, archive, restore or delete. Confirm destructive changes and use the temporary Undo control immediately if needed. Right-click a message to branch or revise a turn. Rewind removes later turns in that session.
- Choose **+ → Context & tokens** in a direct chat to inspect context usage, review checkpoints or preview compression. **View activity** opens **Subagents** for that conversation.
- Choose **+ → Prompt library** to save a draft, favorite a command or append text for review. **Settings → Backup & recovery → Unconfirmed messages** lists interrupted sends that have a recovery copy. Check the original conversation first. Recovery never resubmits a turn on launch.
- In **Settings → Chat & browser**, enable **Show tool steps** and choose a layout under **Live tool calls**. The default shows the current action beside the typing dots. The header layout keeps the model visible. Turn off **Show completed tool summaries** to reveal successful turns individually. Failed steps remain visible when tool steps are enabled.
- **Settings → Backup & recovery → Back up appearance, layout and pins** previews local appearance, layout and destination changes before applying them. Retired or unknown destinations stay inactive unless an explicit migration exists.

## What is stored and shared

- Hermes owns the durable messages, uploaded group files, model settings, instructions, connected services, routines, and Bot identities. Messages, files, and audio may be processed by providers configured in Hermes. Normal usage charges can apply.
- The packaged app keeps its window size, text drafts, saved prompts, hidden file identifiers, bookmarks, thread links, and display preferences in its local Electron user data directory. These local copies are not encrypted by HQ Bot. Pasted files and opened group downloads are kept under `Attachments` there so references can be reopened. The development build uses `HQ Bot Development`.
- A separate encrypted journal uses Electron safe storage when available. It contains the turn text, destination, time, receipt if known and file names. Reattach files after restart. Never store credentials or secret answers in saved prompts. Normal draft storage remains separate.
- Task reminders and optional per-Bot Inbox alerts require the desktop app to be running. Permissions and notification previews still apply.
- You can play a voice memo before sending it. In chat, a small microphone marks the transcript and any caption. If neither is available, the message reads “Voice memo (no transcript)”. The Bot still receives the recording, even if you turn off transcription. A memo added to a draft waits for you to send it.
- In **Settings → Voice & microphone**, review whether dictation uses Mac speech recognition or gateway transcription. Mac recognition needs a supported device, language and speech authorization. Gateway transcription requires a configured provider. The computer view requires a compatible Hermes display service and macOS permissions.
- The desktop process handles short-lived gateway connections and file selection. The sandboxed renderer has no direct network access. Chat links and connector sign-in still open in the system browser. The Vault view lists metadata only.
- The in-app browser uses an isolated, in-memory web session per conversation. Tabs survive hiding the pane and close when the app quits. Searches go to Google. Use the system browser for downloads and permission prompts. **Ask** adds only the page title and URL to the draft. The Bot has no automatic access to the page or your sign-ins.
- Profile settings, instructions, keys, channels, and task changes are shared with other Hermes clients. The local settings panel and embedded terminal require a matching local Hermes source installation. A setup tool can affect accounts shared across Bots. Provider billing, external account access, and software distribution remain with the associated services. This independent client does not implement Grok's hosted workspaces, public sharing service, payment flows, or updater.

## Build and verify

```sh
npm run check
npm run test:isolated
npm run package
```

- `npm run test:openclaw -- "$(command -v openclaw)"` runs a disposable loopback gateway using an installed OpenClaw CLI. Add `--password` for password pairing or `--setup` to generate a limited pairing code. Add `--turn` to verify model selection, a document upload, a streamed reply, history and read marks against a local fictional model. With token or password pairing, `--management` also tests a paused job, a local agent, a project, terminal permissions and full-text memory search in the disposable environment. Limited setup codes support the chat checks only. It uses a temporary home and does not need a personal account. After `npm run build:ios`, use `HQ_SIM_OPENCLAW=1 npm run test:ios-native` to exercise the native flow with a fictional gateway.
- `npm run check:design` builds the app and checks CSS variables, type, palette roles, responsive layout, keyboard focus and reduced motion. On macOS it also compares selected components with saved screenshots.
- Run `bash scripts/check-share-chats.sh` to check iPhone and iPad share destinations against the pinned native source. The share sheet lists pinned and recent chats from the current account. Search by title, Bot name or handle, then check the Bot and chat on Send. Each share requires a fresh selection.
- For the iPhone and iPad setup walkthrough, run `npm run build:ios` followed by `HQ_SIM_SETUP=1 npm run test:ios-native`. Run again with `HQ_SIM_SETUP=missing-model` to exercise the provider prompt. Both runs use a disposable simulator and verify that editing a starter leaves the fictional gateway’s prompt history empty. Use `HQ_SIM_DEVICE` for a simulator device type identifier, `HQ_SIM_APPEARANCE=dark` for dark mode or `HQ_SIM_REDUCE_MOTION=1` for reduced motion.
- Compare the two mobile gateways with `HQ_SIM_PARITY=1 npm run test:ios-native` and `HQ_SIM_PARITY=1 HQ_SIM_OPENCLAW=1 npm run test:ios-native`. Both runs open Otto’s fictional chat, cancel the default model picker, then reopen it and select Haiku. Check that only Otto’s default changes and the draft stays unsent.
- For the fictional Composio service, run `npm run build:ios -- --debug-simulator` followed by `HQ_SIM_CONNECTIONS=1 HQ_SIM_APP="$PWD/release/ios-debug/HQ Bot.app" npm run test:ios-native`. Add `HQ_SIM_GATEWAY_KEY=1` to the test environment to switch between manual entry and a key held by the fictional gateway. This runs on a new simulator and rejects Release builds, which always use the production service.
- `npm run test:ios-drawer` runs the touch drawer with fictional chats inside a disposable iPhone simulator using Xcode, XcodeGen and an installed iOS runtime. This checks the gesture in WebKit. The packaged HQ Bot client runs on macOS.
- `npm run check` includes the design checks, unit tests and the full Electron suite against a temporary local gateway fixture. It covers light and dark themes, narrow and wide windows, keyboard navigation, accessibility, streaming, voice lifecycle, and a simulated interactive display. The screenshots above use fictional data from this suite.
- The settings integration tests use temporary homes and the installed Hermes schema. They cover profile isolation, conflict handling, hidden credentials, keyboard access, interactive setup, and local recovery. Tests that need a local Hermes source installation skip when it is absent.
- `npm run test:isolated` requires the local Hermes source installation and `ffmpeg`. It starts two temporary sessions-only gateways with a local test provider, exercises the desktop and the Hermes APIs, then removes the test homes. It does not require a paid model call. To exercise a packaged build, pass the path to the app bundle after `--`.
- `npm run test:isolated -- --workflows` verifies all 16 attachments at the local provider and in reopened history, command completion, reviewed execution, context compression and project membership.
- `npm run test:isolated -- --decisions` runs two clients against one temporary gateway. It exercises competing approvals and a connection loss after an accepted send, then counts provider calls and final replies.
- `npm run test:isolated -- --imports` imports fictional Claude Code and Codex logs. It checks the reopened messages and a repeated import.
- `npm run test:isolated -- --scheduler` runs a recurring job locally, including a manual run while paused. It checks that each run preserves the schedule and pause state.
- `npm run test:isolated -- --sync` exercises two clients with separate local preferences, concurrent edits and shared settings. `npm run test:isolated -- --backup` checks a one-time restore, conflicting writes, a corrupt backup and an incorrect account.
- `npm run test:isolated -- --remote` uses a temporary TLS endpoint and a password generated for that run. It checks authenticated chat, files, jobs, audit, backup, restoration, logout and peer isolation on loopback. It also checks active work and cancels a simulated waiting updater through the real gateway.
- `npm run test:isolated -- --mcp` requires the optional `mcp` extra in the isolated Hermes Python environment. It registers a temporary local command server, checks discovery and per-tool permissions, then removes the server. No tool is invoked.
- `npm run test:isolated:plugins` prepares a temporary Hermes installation from the installed Git revision. The package manager can download Python and dependencies. A local Git fixture exercises plugin review, installation, upgrade and removal. To choose an exact source archive instead, pass a trusted gzip tarball containing one top-level Hermes source directory after `--`.
- `npm run test:isolated -- --commands` checks the live command catalog and reports, side questions, background tasks, temporary session approvals, workspace paths and reviewed Git changes against a disposable Hermes home. Append the path to a packaged app bundle to test it.
- After building, run `npm run test:isolated -- --memo`. The test records a synthetic tone, transcribes it with a local test command, stops its own disposable gateway and reconnects. It checks a single send, the exact WAV bytes and the transcript and caption in a fresh client after deleting the first test client’s storage. It also verifies a maximum-length WAV upload without submitting a turn. The remote gateway fixture in `tests/remote-voice.spec.ts` checks consent, a failed upload, explicit retry and text-only display without downloading the audio.
- `npm run test:isolated -- --history` checks a model change, a failed tool, a saved task receipt, a proposed list and a folded voice transcript with recoverable original turns in a temporary Hermes store. It also checks file indexing and interrupted sends across two pages of a 114-row conversation. Append the app bundle path after `--history` or `--memo` to test the packaged build.
- Use `HQ_SIM_PAGE_INPUTS=1 npm run test:ios-native` to verify that choosing a main Bot, switching drafts and searching create no sessions. Use `HQ_SIM_MAIN_BOT=1 npm run test:ios-native` to check **Ask Every Time** and send a single message to Ivy on the fictional gateway.
- Run `HQ_SIM_PAGE_INPUTS=toggle npm run test:ios-native` to verify **Show Quick Action Field** starts off, turn it on and off, relaunch the app and exercise search, Quick Add and artifact questions. The test turns the setting back on through search, hides the Sessions field and switches Jobs between quick entry, search and chat while checking the drafts.
- To exercise the page inputs with Reduce Transparency, set `HQ_SIM_APP` to the Debug simulator app and run `HQ_SIM_REDUCE_TRANSPARENCY=1 HQ_SIM_PAGE_INPUTS=1 npm run test:ios-native`. The runner requires a Debug app because the accessibility override is compiled out of Release.
- `npm run test:isolated -- --registry` checks handle changes on an isolated Hermes gateway serving multiple profiles. It uses a disposable Bot, an inactive job fixture and a loopback chat provider. It verifies the original session, pin and job, then removes only the test Bot.
- `npm run test:live` and `npm run test:desktop` are optional read-only smoke tests against the installed gateway. The latter uses a temporary desktop data directory and accepts an app bundle path after `--`.
- `npm run package:workspace` produces the combined Mac build. On Apple silicon, use `npm run package:workspace -- --arch=x64` for Intel. `npm run build:ios` builds the native Swift simulator preview. See the [build prerequisites and limits](docs/hq-0.5.md#reproduce-the-builds).
- On iPhone, open **More → Settings → Appearance → App Icon** or search More for an icon name. Choose HQ Bot, Lagoon, Mint, Ember, Rose, Slate or a previous design such as Halo. **System** follows the Home Screen. **Light** and **Dark** keep a fixed look. Run `HQ_SIM_ICONS=1 npm run test:ios-native` to check the picker and switching on a fresh simulator.
- The native iPhone preview has a [bottom tab bar](DESIGN.md#native-iphone-navigation) under the composer. Tap the chat title to open [Bot Info and model controls](docs/hq-0.5.md#bot-info-and-model-controls). Tap a destination or hold the selected tab, slide and release. Hold an unselected pin and drag it to reorder, or hold and choose **Unpin from tab bar**. Use **More → Settings → Edit Tabs** to change the full layout. Run `npm run test:ios-tabs` for the saved layout tests and `npm run test:ios-native` for the simulator flow. Use `HQ_SIM_PAGE_INPUTS=1 npm run test:ios-native` to check the [page composers](DESIGN.md#iphone-and-ipad-work).
- With **Show Quick Action Field** on and the default actions selected, search from the bottom of Sessions, More and Artifacts. On Tiles, use the toolbar to search. Return opens the highlighted result. Type or dictate “Summarize my emails every morning at 8” in Jobs, “Call Alex tomorrow at 3” in Tasks, or “Fix login, assign to Ivy, high priority” in Kanban if Ivy is on the board. Tap a suggestion to edit it, or tap **+** for more options. Review jobs and cards before saving. The Tasks checkmark saves immediately and keeps the keyboard open.
- `npm run package` builds an app for the current Mac architecture under `release/HQ Bot-darwin-<arch>/HQ Bot.app`. The build uses an ad hoc signature for local use. Distribution to other Macs would need the appropriate signing and notarization.

### Private HQ 2 builds

`npm run package:mac-preview` builds and signs **HQ 2 Preview** for the host Mac. Use `--arch=arm64` for Apple silicon or `--arch=x64` for Intel after the npm argument separator, for example `npm run package:mac-preview -- --arch=x64`. Apple silicon output stays in `release/mac-preview/`. Intel output goes in `release/mac-preview/x64/`. The same options work with `package`, `package:local-v2` and `test:workspace`. Building for Intel on Apple silicon requires Rosetta to run the packaged app and native checks.

Use Xcode, XcodeGen, the pinned HQ source and a Developer ID Application certificate. Set `HQ_PREVIEW_SIGNING_SHA1` when more than one identity is available. The native Workspace companion requires macOS 26 or newer on both architectures.

For a private build at the current preview version, run `npm run package:mac-preview -- --private`. It signs an app and ZIP in `release/private-preview/` with automatic updates disabled. The command does not install, notarize or publish the app. This build uses the same identity and storage as earlier HQ 2 Preview builds. Use a separate macOS test account for isolated checks.

Set `HQ_PREVIEW_WORKSPACE_PROFILE` to a Mac Catalyst Developer ID provisioning profile for `com.hqbot.preview2.mac.workspace` matching the signing certificate. It defaults to `release/mac-preview/workspace.provisionprofile`. Workspace needs this profile to save gateway and Nous Cloud sign-ins in Keychain. The package check uses disposable Keychain items to verify that a second process can restore the first process’s saved data. Run it again with `bash scripts/check-preview-vault.sh 'release/mac-preview/HQ 2 Preview.app'`.

The preview can run alongside HQ. Starting with 2.0.4 it uses the separate HQ 2 Preview Desktop data folder. Earlier desktop preferences and Workspace sign-ins stay in their original locations. Workspace keeps its own Keychain service and URL scheme. Conversations, tasks and Bot configuration on a connected Hermes gateway are shared. Use `npm run test:workspace -- --mac-preview` for the packaged menu check and `npm run test:isolated -- 'release/mac-preview/HQ 2 Preview.app'` to test against temporary gateways.

Use **More → Gateways** for an existing HTTPS gateway. For SSH or cloud provisioning, search for **SSH and Cloud in HQ Workspace**. Those tools still use the separate Workspace window, which includes its version in the app name. If the Nous window doesn’t appear, choose **Cancel Sign-In** or press Escape. **Sign In via Browser** opens your default browser and uses its signed-in account. Finish there and return to Workspace. This option works with HTTPS and stays hidden when a gateway requires Cloudflare Access headers.

If Keychain refuses a verified first sign-in, **Connect Once** keeps the login in memory until you sign out or quit Workspace. **Cancel** stays on the sign-in form. If you report an error, share just the version, operation and numeric status.

The standalone preview command creates a signed ZIP for local use. It has no update feed. For downloadable HQ 2 builds, follow the [coordinated desktop release instructions](docs/mac-beta.md). Both Mac processors and [Windows x64 and ARM64](docs/windows-beta.md) share the same desktop source and beta version.

For manual native builds, apply [project-icons.patch](native/project-icons.patch) and run `node --import tsx scripts/project-icons.mjs <archive-directory>` once before XcodeGen. This gives the native picker the same [project icons](src/icons/projects.ts) as desktop. The workspace build script does both steps automatically.

For iOS, the simulator build uses a separate identity. An internal release applies the phone patches and four phone Swift files to a clean HQ release source archive, keeping HQ’s original signing configuration and entitlements. Include [connections.patch](native/connections.patch) and [preview-models.patch](native/preview-models.patch) alongside the common native changes. Apply [dashboard.patch](native/dashboard.patch) after the other phone patches, then run `node scripts/dashboard-ios.mjs --install <archive-directory>` from HQ Bot before XcodeGen. This installs the three Swift files and the shared dashboard bundle for device builds. After applying [phone-icons.patch](native/phone-icons.patch), run `node scripts/ios-icons.mjs <archive-directory>` from HQ Bot once before XcodeGen. Verify the archive with its `scripts/check-default-icon.py`. Verify the App Store Connect audience is `INTERNAL_ONLY` before assigning the build to the existing internal group.

For the iPhone and iPad share extension, apply [phone-share-chats.patch](native/phone-share-chats.patch) after the phone roster patch. Copy [ShareDestinations.swift](native/ShareDestinations.swift) into `ShareKit/` and [ShareChatPicker.swift](native/ShareChatPicker.swift) into `ShareExtension/` before XcodeGen. Keep the app and extension on the same App Group for the roster and delivery receipt.

For setup, follow the assembly order in [workspace.py](scripts/workspace.py). After the platform patches, apply [onboarding.patch](native/onboarding.patch) followed by [openclaw-hq.patch](native/openclaw-hq.patch). Copy [SetupGuide.swift](native/SetupGuide.swift) to `App/Onboarding/WelcomeView.swift` in the archive. Run `node scripts/setup-art.mjs <archive-directory>` before XcodeGen to include the welcome artwork on the device.

- `npm run format:check` checks the authored source. The existing HQ helpers and the Hermes gateway client retain their upstream formatting and licenses.
- `python3 -B scripts/hermes-upstream-audit.py --check-latest` checks the vendored Hermes revision against the published release. Exit 2 means a new release needs [compatibility review](docs/hermes-upstream-parity.md).
- `python3 -B scripts/openclaw-upstream-audit.py` checks OpenClaw’s latest and extended-stable releases. Exit 2 flags a change in versions or gateway declarations for [compatibility review](docs/upstream-compatibility.md).

The desktop integration lives in [electron](electron/), the interface in [src](src/), and the verification harnesses in [tests](tests/) and [scripts](scripts/). See [third-party acknowledgements](THIRD_PARTY.md) for the reused HQ and Hermes code, fonts, icons, and display client.
