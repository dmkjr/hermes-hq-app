# Workflows for standalone Bots

Open **More → Jobs → Workflows** on desktop, iPhone or iPad. A Jobs pin or a Jobs search result saves one selection. New workflow opens the form. Save enables a new trigger without starting a manual run. Choose a workflow to run it, pause future triggers, review progress, approve or decline a step, stop a run, retry a failure, edit or delete. An existing run keeps its own definition and results. Editing and deleting wait for active runs to finish or stop.

The owner receives the result in a new unread chat. For message triggers the owner is also the Bot that received the original message. A step uses the selected Bot's model and receives the most recent completed result, falling back to the event text. **Only if input contains** does a case-insensitive literal check. An empty condition always matches. A skipped step leaves the last output in place. If every step is skipped, nothing is delivered. A workflow can have 1–12 steps, with up to 4,000 characters of instructions each and 16,000 characters per input or result. A five-field cron expression follows the computer's clock. HQ needs to be open and the computer awake. Missed occurrences coalesce, and a schedule skips an occurrence while a previous run is active.

## A reviewed Slack reply with Notion

1. In **Connect Apps** on desktop or **Connectors** on a paired device, choose the Bot. Sign in directly to Notion and connect [Slack messaging](hq-messaging.md). Choose an Ask first Bot with a local or API model. Limit Slack to the intended people and channel.
2. In **Jobs → Workflows**, choose **Slack reply with Notion**. Review the two prompts and the destination. You can choose a different Bot for each step. Give the first Bot direct Notion access. Save only when ready to accept incoming messages.
3. An allowed request appears in the workflow’s run history. Check the sender and input before approving research. This step exposes only the first-party Notion read tools, even if the Bot usually has write access. The lookup and results go to the selected model. Changing the connection invalidates the saved permission.
4. The second Bot drafts a reply from those facts. Review the exact result and original thread before choosing **Approve and send**. Declining leaves the draft in HQ. Automatic tool approval cannot grant either workflow decision.

For a scheduled example, choose **Weekday briefing**. Review the default 9 AM schedule, the Bot and its task access. The result arrives as a new chat. Templates are editable drafts and do nothing until saved.

## Messaging behavior

The service binds the authenticated [messaging adapters](hq-messaging.md) to the workflow engine before listening. The transport checks the account, sender and audience and records each receipt before dispatch. It ignores the Bot's own messages. An enabled matching workflow consumes the event even if it is already recorded, at capacity or no longer authorized. Unmatched events use normal Bot chat. Multiple independently enabled workflows can match the same event. Configure only one reply workflow per audience if you want one answer.

A workflow accepts up to 20 events a minute and 10 active runs. Its event key includes platform, account grant, channel and event ID. The workflow retains receipts for at least seven days. The messaging account also retains its last 512 receipts. Delivery rechecks the receipt, Bot, sender, original grant and thread. Removing and reconnecting an account invalidates delivery for the old grant. An interrupted delivery never retries automatically. A reviewed retry skips all message parts previously acknowledged and recorded by HQ. If an external service accepted a part but its response was lost, inspect the conversation before trying again.

Incoming messages and webhooks run without prior chats, skills, notes or personal details. They require a local or API model. Only a reviewed message step can request read-only Notion access. Webhooks have no tools. Manual and scheduled steps can use the Bot’s ordinary tools and installed model providers. Existing access and spending limits still apply.

## Local webhook

Select Webhook and enter a random 32–128 character token of letters and digits. Only the SHA-256 verifier is stored. A blank replacement keeps the existing verifier. Enter a new token to rotate it. Jobs shows a local URL when saved. Use the endpoint on the computer running HQ.

```http
POST /workflows/<workflow-id> HTTP/1.1
Host: 127.0.0.1:18937
Authorization: Bearer <token>
Content-Type: application/json

{"eventId":"order-123","text":"The proofs arrived."}
```

Only enabled webhooks open the IPv4 loopback listener. It rejects browser origins and credentials in the URL. The body limit is 64 KiB. A valid event or duplicate returns 202, a bad token or endpoint 401, bad data 400, unsupported content type 415, oversize 413 and temporary unavailability 503. The sender chooses a unique event ID and keeps it for retries. The endpoint never accepts a Bot choice, prompt override, approval, callback URL or destination from the body.

## State and access

The shared [wire types](../src/shared/hqWorkflows.ts) describe `hq.workflows.list`, `hq.workflows.get` and `hq.workflows.change`. The first two are read methods. The third requires management access or an authenticated, permitted paired device. The desktop uses the corresponding `hqHost` operations in its own HQ account only. A phone hides the control on older Macs. It never caches drafts or decisions in shared preferences.

Mutations name the owner and current revision. Decisions, stop and retry also name the run and its version. Every referenced Bot is checked before and after an edit, including an otherwise hidden Full access Bot that an edit would drop. Each dispatch rechecks the recorded device grants and Bot identity, model, folder and access. If those settings change, review and save the definition again. Removing a participating Bot removes the associated workflows and run records. Pausing stops future triggers. A manual run and in-progress work are separate.

The host owns three auxiliary tables in its private SQLite database. They contain workflows, run snapshots with per-step receipts, and deduplication keys. They stay on this installation and are omitted from portable backups. A save never copies the webhook token into run history. Completed history is trimmed on admission to about 30 runs per workflow. A run with 100 receipts cannot retry again.

Each transition commits before dispatch. A queued step resumes on restart. A running step with a durable successful Bot reply consumes that reply without launching again. Otherwise the run fails for review. Waiting gates survive restart. Retry reuses prior completed outputs and retries only the failed step, with fresh approval where applicable. Inspect partial work before retrying a step that might have changed something. No database transaction can undo an external tool effect or guarantee exactly-once delivery by another service. Delivery to the owner's new HQ chat commits in the same transaction as completion.
