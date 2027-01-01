# Using Tiles

On desktop, iPhone and iPad open **More → Tiles**, or pin Tiles for one-click or one-tap access. The page is shared across Bots. Each tile keeps its own Bot and source.

Type in **Describe a new tile** and press Return or tap **Add Tile**. Your description opens in **Ask a Bot** for review. Use the magnifying glass to search existing tiles.

You can also open **Add Tile** with an empty field. Type what you want to see, or pick a Bot under **Made By** and choose an idea. **Fit** marks ideas that match the Bot’s name or role. **More Ideas** shows the full list. You can edit any suggestion before sending.

- For a custom tile, try “Show new leads, open deals and monthly sales.” Choose **Full report** for several sections in one file. Choose **Review in chat** to check the draft, then send it when ready. Use **Add to Tiles** on the reply. On iOS, this action is in the reply menu.
- For **Token usage** or **Scheduled jobs**, choose **Live data** and select a Bot. The preview refreshes every 30 seconds while visible without sending a prompt.
- For an existing file or link, choose **Files**. On iPhone and iPad, search files and links from chats. On desktop, choose **Add a file**, **From chat** or **Web link**.

You can switch between sources and return to your prompt while the form is open. See Add Tile on [desktop](tiles-add-desktop.png), [iPhone](tiles-add-iphone.png) and [iPad](tiles-add-ipad.png).

Choose **Show preview** on a synced card to allow just that source on this device. Tap an approved card to open the full report. Each device reads live data from its own connection. A file on your Mac needs to be accessible through the same Bot’s gateway to work on iOS.

Approved HTML tiles that need a script to draw can now display a preview automatically. HQ draws the tile offline at the size of its space on the board. It redraws the preview when the file updates. The drawing has no access to HQ, chats, other files or the network. **Hide previews** turns off the approval on this device.

Open an interactive tile to use it right away. It runs offline until you stop it, close it or the file changes. Reopen the tile to start again. Requests to a Bot still need your review. On iPhone and iPad, **Use as Preview** keeps the current view as a still image on this board until the file changes, you hide previews or the board closes. If an offline script cannot draw, HQ can show saved readings from the tile’s data instead.

Choose **Edit** to move, resize or remove tiles, then **Done**. Removing a tile leaves the source file intact. Pages, order, sizes and source paths sync. On desktop, the tile menu also provides keyboard controls. Escape cancels a drag and **Undo tile change** reverses the last move or edit.

To keep approved cards in view while chatting, use **Page options → Open dashboard window** on desktop. On iOS, **Page report** in the Bot filter or **View As** menu opens a resizable report for the approved native cards on this page.

![Example Tiles board with sales, launch progress, signups and service status](native-tiles.png)

<img src="tiles-iphone.png" height="410" alt="iPhone board with token usage, launch progress, leads and jobs"> <img src="tiles-add-iphone.png" height="410" alt="Add Tile on iPhone with a prompt, Bot portraits and suggested ideas"> <img src="tiles-ipad.png" height="410" alt="iPad in dark mode showing the launch report over the board">

## Tiles of Bots that run in HQ

The page is the same for Bots that run in HQ. Ask on the page, or ask in a chat and choose **Add to Tiles** under the reply. The Bot saves the tile in its own folder, and a changed tile is drawn again in its place. Phones linked to this HQ share the board.

- **Files** lists the pages a Bot wrote with its file tools and named in a chat. Other files on this computer can’t be chosen.
- Tiles that load something from the network aren’t saved. The Bot puts the data in the tile and uses a schedule to keep it fresh.
- **Token usage** shows once HQ counts usage for these Bots.
- Earlier versions, page updates and widgets on other devices aren’t available for these tiles.

## Select emails to trash or file

Open **Add Tile → Ask a Bot** and choose a Bot with access to your mail. Pick **Unread emails I can select to trash or file**, or describe the messages you want and set **Format** to **Email triage**. Review the request in chat, send it, then choose **Add to Tiles** on the reply.

Open the tile and select one or more messages. Choose **Trash** to move them to Trash or **File** to enter an existing folder or label. **Review in chat** opens an unsent draft for the tile’s Bot. Check the mailbox, action and selected message IDs before sending. Only the Bot can make the change, and it needs permission from your mail provider. Check its reply for the result.

Selection stays on this device. **Clear** deselects all messages. If the file changes during review, refresh and check the messages again. The tile shows the last report the Bot wrote. Ask the Bot to update it for a fresh view of your mailbox.

## Read and share a report

Open a tile for its full contents. **As of** comes from the data source. **Checked** records the last successful read. A linked job has its own run status. When a refresh fails, the open preview keeps its last successful data and offers a retry. Rereading a file does not generate fresh data. A scheduled Bot update can use model tokens.

Choose **Comment** on a native section. For a custom HTML tile, select an element with **Ask Bot** on desktop or **Comment on the Page** on iOS. Add several comments and choose **Review in chat** to edit the draft before sending.

**Save password-protected report** makes an offline HTML copy of all native sections and their source labels. Check the contents before sharing. Use a unique passphrase of at least 10 characters and send it separately. Anyone with the file and password can read the snapshot. HQ cannot recover the password or revoke a copy. No report is uploaded. For a snapshot of the tile face, use **Save tile as PNG** on desktop or **Share as Image** on iOS.

## Author a native tile

Save this example as `launch.tile.json` and add it from **File**. The first card appears on the board. Open it to see both cards.

```json
{
  "source": "Launch checklist",
  "seconds": 60,
  "cards": [
    { "kind": "progress", "title": "Launch", "value": 18, "max": 25, "shape": "ring" },
    { "kind": "chart", "title": "Signups", "points": [12, 30, 26], "labels": ["Mon", "Tue", "Wed"], "style": "bar" }
  ]
}
```

For HTML, put the same JSON inside `<script type="application/json" id="hq-tile">…</script>` and include a static fallback for other readers. Escape literal `<` in JSON strings as `\u003c`. The static preview stays scriptless. If the page needs a script to draw, HQ uses a separate offline view for the approved tile. In an existing static page with one unmarked JSON block, `<span data-hq-field="count"></span>` shows the top-level string or number named `count`. Set the HTML refresh interval with `<meta name="hq-tile-refresh" content="60">`.

The native document accepts a single card or 1–12 cards, up to 64,000 characters of JSON. Optional fields include `source`, an ISO timestamp in `asOf`, and `seconds` for the refresh interval. The default is 30 seconds. Choose 30–86400 whole seconds or 0 for manual refresh. Give each card a title and an optional caption.

| Kind | Data |
| --- | --- |
| `metric`, `trend` | A value, optional change and tone. A trend needs 2–120 numeric points. |
| `chart` | 2–120 numeric points, optional matching labels and a bar or line style. |
| `progress` | A nonnegative value, positive max and a bar or ring shape. |
| `metrics`, `list`, `status` | Items with label, value and optional tone. Up to 6 metrics or 24 rows. |
| `list` with `selection: "email"` | One `mailbox` address or account ID and 0–24 items. Give each item a unique provider message `id`, sender as `label` and subject as `value`. |
| `text` | Up to 3,000 characters of text. |

Use `good`, `bad` or `neutral` for tone.

For email selection, use the provider's stable ID for each individual message. Thread IDs, row numbers and subject lines can refer to the wrong mail. Ordinary lists and exported reports provide no mail actions.

```json
{
  "kind": "list",
  "title": "Inbox",
  "selection": "email",
  "mailbox": "studio@example.com",
  "items": [
    { "id": "m-01", "label": "Paper House", "value": "Your print order is ready" },
    { "id": "m-02", "label": "Studio team", "value": "Friday design review" }
  ]
}
```

## Optional Bot tools

Configure these tools once on the Mac that runs the Bot. A request from iPhone or iPad can use tools already configured on that Bot. For a local Bot, open **Advanced Bot settings → Apps & extensions → Manage MCP servers → Tile tools**. Review the access and choose **Add server**. Hermes needs Node.js on its command path. Start a new conversation if needed.

The bundled server offers `tiles_list`, `tiles_get`, `tiles_create`, `tiles_update` and `tiles_refresh`. It operates on managed files for that Bot, including unpinned files. It cannot pin anything. To change a managed document, get its ID and revision first. Refresh preserves the section titles and kinds. Use update for a redesign. Return the file as a MEDIA attachment for review.


## Cross-platform checks

`npm run check` exercises desktop Tiles and passes native documents through the same bundle used by iOS. On a Mac with Xcode and the mobile build source available, run `npm run test:ios-tiles` to check the Swift and web export formats, tab placements, and iPhone and iPad workflows using disposable simulators and a fictional gateway.
