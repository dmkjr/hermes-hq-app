# Messaging for standalone HQ Bots

Use **More → Connect Apps → Messaging** on desktop, or **More → Connectors → Messaging** on a paired iPhone or iPad. Messaging is a heading. Choose a service in the list. The desktop uses the Connect for picker. The phone and iPad show a Bot picker inside the service. No Composio account is involved.

Use a dedicated **Ask first** Bot with only the files, memory, skills and tools you are willing to share. Each allowed sender can prompt that Bot. Its replies may disclose information from any of those sources. Choose up to 50 trusted user IDs, separated by commas. Leave the destination empty for private messages, or choose one exact group, channel or Discord thread ID instead. Everyone with access to that conversation can see the replies. Choosing a service never starts a listener. Only **Enable automatic replies** saves an account. The paired device also checks Face ID or the passcode.

The original computer must be awake with HQ running and writable. Settings and credentials live in its encrypted private record, outside the chat database. Disconnecting drops the local grant and credentials, cancels work and leaves chat history in place. Revoke remote credentials at the service itself. To change the account or audience, disconnect and set up again. Copying a Bot doesn't copy its grant. Changing access away from Ask first pauses messaging.

## Provider setup

- [Slack Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/) uses a dedicated Slack app with an app-level token granting connections:write. Turn on Socket Mode, enable event subscriptions and subscribe to `message.im` for DMs, `app_mention` with `app_mentions:read` for mentions, `message.channels` for public channels or `message.groups` for private channels. For replies only when mentioned, subscribe to the mention event alone in channels. The same message arriving under two event types shares a receipt. Invite the app to the selected channel. Grant chat:write and the matching history scopes. Allow member IDs, such as U followed by the member identifier. Use the installed bot token or **Install with Slack**.
- For [Slack OAuth v2](https://docs.slack.dev/authentication/installing-with-oauth/), register a dedicated HTTPS landing page you control. Use a URL without a query or fragment and disable logging of query strings, redirects to third parties, analytics and third-party assets. Enter the client ID, redirect URL and audience, then open Slack. Copy the full returned address into HQ within ten minutes and enter the client secret and Socket Mode app token. HQ checks the original redirect, one-use state, caller, destination, Bot and revision, then exchanges the code directly with Slack. The client secret is used only for that exchange. Use an app without rotating tokens. The Socket Mode app must be dedicated to this installation.
- [Telegram Bot API](https://core.telegram.org/bots/api) uses a bot token from BotFather. Stop other polling clients and remove any webhook. Allow numeric user IDs. The user starts the private chat. In groups, use the negative chat ID and check the bot’s privacy settings. HQ preserves message topics and reply references.
- [Discord Gateway](https://docs.discord.com/developers/events/gateway) uses a bot token. Enable Message Content Intent and invite the bot with view, message history, send and, for threads, send-in-threads permissions. Use numeric IDs from Developer Mode. A thread has its own channel ID. HQ ignores bots and webhooks and suppresses outgoing mentions.
- [WhatsApp Cloud API](https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks/) needs an access token with business phone metadata and messaging permissions, phone number ID, Meta app secret and an operator-chosen verification token. Allow the international sender number, digits only. Forward the single public HTTPS callback path to http://127.0.0.1:18936/whatsapp on the computer running HQ. Preserve the method, query, raw body and X-Hub-Signature-256 header. Turn off proxy logging of query strings and payloads. Enable the route, register the callback and verification token with Meta and subscribe to messages for that business account. HQ validates challenges and the signature of each raw POST. One WhatsApp account per computer uses this port. An active listener does not verify the external proxy or subscription.

## Integration

The desktop calls the existing hqHost operation with channelStatus and channelChange. Paired devices use hq.channels.list and hq.channels.change only when advertised. Both share the revision and sanitized response in src/shared/hqChannels.ts. The only mutation actions are install, enable and remove. No general send method is exposed to a window, phone or model.

Supply an optional beforeChannelChat function in HQHostServiceDeps when constructing HQHostService. The exported types are in electron/hqHost/channels/index.ts. The hook runs after identity, audience and receipt checks, in order per session. The frozen event carries provider, agentId, routeId, sessionKey, sender, chat, optional thread, group, messageId, at in Unix seconds and text. Treat incoming text as untrusted. The signal aborts on disconnect, loss of access or shutdown. Avoid logging events.

    const beforeChannelChat: BeforeChannelChat = async (event, reply, signal) => {
      if (event.text !== "status") return false
      signal.throwIfAborted()
      await reply("Ready")
      return true
    }

Return true to consume the event. Returning false or nothing passes it to [Workflows](hq-workflows.md). Only messages that match no enabled workflow reach normal HQ chat. An exception stops processing. Only a successful final answer is sent. Input is marked as coming from an external app and kept separate from local approvals, pending questions and typed messages. The session key separates Bot, account grant, sender, conversation and topic.

Trusted main-process code can call service.sendChannel(event, text) for a later reply to the original message while its receipt remains current. A plain target of { provider, agentId, sender } sends to an allowed DM or the configured group. The service rechecks the live grant and sender. The provider may restrict who can receive a message, especially outside a WhatsApp service window.

This supports text only. Each Bot can have one dedicated account per service. The last 512 message receipts per route are committed before workflow or chat work, including across restarts. The receiver ignores older backlogs from before enrollment. A crash or delivery failure can lose a reply. HQ never retries uncertain sends. Slack and Discord reconnect without replaying missed events. Check the route with Refresh after enabling or if messages stop arriving.
