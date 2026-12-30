@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class, androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.hqbot.android

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Reply
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.hqbot.android.memorecorder.MemoHold
import androidx.compose.ui.viewinterop.AndroidView
import io.noties.markwon.Markwon
import io.noties.markwon.ext.strikethrough.StrikethroughPlugin
import io.noties.markwon.ext.tables.TablePlugin
import io.noties.markwon.linkify.LinkifyPlugin
import kotlinx.coroutines.launch

internal fun shareText(context: Context, value: String) {
    context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, value)
    }, "Share"))
}

/** Disambiguate duplicate row keys forward from oldest so prepending older history never shifts existing keys. */
internal fun stableConversationKeys(rows: List<Bubble>): List<String> {
    val seen = HashMap<String, Int>(rows.size)
    val keys = ArrayList<String>(rows.size)
    for (row in rows) {
        val count = seen[row.key] ?: 0
        seen[row.key] = count + 1
        keys.add(if (count == 0) row.key else "${row.key}#$count")
    }
    return keys
}

private data class MarkwonCacheKey(val appIdentity: Int, val densityDpi: Int, val links: Boolean)

private val markdownCache = android.util.LruCache<MarkwonCacheKey, Markwon>(8)

internal fun cachedMarkwon(context: Context, links: Boolean): Markwon {
    val appContext = context.applicationContext ?: context
    val key = MarkwonCacheKey(
        System.identityHashCode(appContext),
        appContext.resources.configuration.densityDpi,
        links,
    )
    return synchronized(markdownCache) {
        markdownCache.get(key) ?: Markwon.builder(appContext)
            .usePlugin(StrikethroughPlugin.create())
            .usePlugin(TablePlugin.create(appContext))
            .usePlugin(LinkifyPlugin.create(android.text.util.Linkify.WEB_URLS))
            .usePlugin(object : io.noties.markwon.AbstractMarkwonPlugin() {
                override fun configureConfiguration(builder: io.noties.markwon.MarkwonConfiguration.Builder) {
                    builder.linkResolver { view, url ->
                        if (links && url.startsWith("https://")) (view as? ReplyTextView)?.review?.invoke(url)
                    }
                }
            }).build().also { markdownCache.put(key, it) }
    }
}

@Composable internal fun Conversation(
    m: HqModel, tablet: Boolean, currentHold: () -> MemoHold?, holdMemo: (MemoHold) -> Unit,
) {
    val ref = m.selected ?: return
    val bot = m.bot?.let(m::styled) ?: return
    val state = m.chat
    val reactionsEnabled = m.prefs.opt("messageReactions") as? Boolean
    LaunchedEffect(m.api, state?.runtime, ref.key, m.online, reactionsEnabled) {
        if (reactionsEnabled != null && m.online) m.reactionDelivery.mirror()
    }
    val children = m.childrenOf(ref)
    val side = ref.origin != null || m.threadLinks().any { it.key == ref.key }
    val draft = m.draft()
    val commands = rememberCommands(m, ref, draft)
    val shareChat = rememberChatShare(m, ref, bot.name)
    val ctx = LocalContext.current
    val normalScroll = rememberLazyListState()
    val findScroll = rememberLazyListState()
    val scope = rememberCoroutineScope()
    var sheet by remember(m.account?.key, ref.key) { mutableStateOf("") }
    LaunchedEffect(ref.key, m.memoFor) {
        if (m.memoFor == ref.key) { m.memoFor = null; sheet = "voice" }
    }
    var sideRequest by remember(ref.key) { mutableStateOf<SideRequest?>(null) }
    fun chooseEdge(action: ChatEdge) {
        when (action) {
            ChatEdge.CHATS -> sheet = "drawer"
            ChatEdge.SIDE -> sideRequest = SideRequest(SideKind.QUESTION, "")
            ChatEdge.THREADS -> sheet = "thread-drawer"
            ChatEdge.BROWSER -> m.navigate(if (m.engine != Engine.OPENCLAW && m.online && m.api?.profile == ref.profile) "watch-browser" else "browser")
            ChatEdge.OFF -> Unit
        }
    }
    var bubble by remember { mutableStateOf<Bubble?>(null) }
    var branch by remember(m.api, ref.key) { mutableStateOf<BranchReview?>(null) }
    val branching = branch != null
    fun reviewBranch(row: Bubble? = null) {
        val reviewed = m.chat?.takeIf { it.thread.key == ref.key } ?: return
        branch = BranchReview(reviewed, row)
    }
    var revision by remember(ref.key) { mutableStateOf<TurnPlan?>(null) }
    var excerpt by remember(ref.key) { mutableStateOf<Bubble?>(null) }
    val historyAvailable = !m.readOnly && m.online && !m.changing && m.engine != Engine.OPENCLAW && !ref.fresh &&
        state != null && !state.running && state.queue.isEmpty() && state.questions.isEmpty() && !state.held
    var query by rememberSaveable { mutableStateOf("") }
    var finding by rememberSaveable { mutableStateOf(false) }
    var insert by remember { mutableStateOf<String?>(null) }
    var fact by remember { mutableStateOf<String?>(null) }
    val speech = rememberReader(m)
    val title = ref.planChat?.title ?: if (ref.hidden) bot.name else draft.title.ifBlank { ref.title }
    val override = ModelChoice.parse(m.prefs.child("chatModels").child(ref.key))
    val currentModel = override.takeIf { it.model.isNotBlank() } ?: state?.model?.takeIf { it.model.isNotBlank() }
        ?: ModelChoice(bot.model, bot.provider)
    val changesStyle = m.prefs.fileChangeStyle()
    val changes = remember(state?.rows, state?.running, query, changesStyle) {
        if (state != null && query.isBlank() && changesStyle != "off") replyChanges(state.rows, state.running)
        else emptyMap()
    }
    val timeline = state?.timeline(m.prefs, query) ?: ToolTimeline(emptyList(), emptyList(), "line")
    val protected = remember(children, timeline.rows) {
        if (children.isEmpty()) emptySet() else timeline.rows.filter { row -> children.any { it.anchor.matches(row) } }
            .mapTo(mutableSetOf()) { it.key }
    }
    val activity = activityRows(timeline.rows, protected, query.isBlank() && !finding)
    val rows = activity.rows
    val rowKeys = remember(rows) { stableConversationKeys(rows) }
    val previousTimes = remember(rows) {
        var previous = 0L
        LongArray(rows.size) { i ->
            val last = previous
            if (rows[i].time > 0) previous = rows[i].time
            last
        }
    }
    val previews = rememberLinkCards(m, ref.profile)
    val comparisons = chatComparisons(m, state)
    val shoppingCards = shoppingCardCheck(m, ref)
    val proposals = chatWorkCards(m, state)
    val decisions = chatCommunicationCards(m, state)
    val suggestions = chatSuggestionCards(m, state)
    val scroll = if (query.isNotBlank()) findScroll else normalScroll
    val matches = remember(rows, query) { ChatIndex.find(rows, query) }
    var chosen by remember(query) { mutableStateOf<ChatHit?>(null) }
    val activeMatch = chosen?.takeIf { it in matches.hits } ?: matches.hits.firstOrNull()
    val targetRow = if (activeMatch == null) -1 else rows.asReversed().indexOfFirst { it.key == activeMatch.row }
    LaunchedEffect(targetRow, activeMatch) {
        if (targetRow >= 0) findScroll.scrollToItem(targetRow)
    }
    val viewTools = { m.navigate("tool-calls") }
    val waiting = m.loading[ref.key] == true
    val sending = m.sending[ref.key] == true
    val claw = m.api as? ClawGateway
    val canModels = m.engine != Engine.OPENCLAW ||
        (claw?.can("models.list") == true && claw.can("sessions.patch")) || override.model.isNotBlank()
    if (sheet == "personal-tools") {
        val account = m.account?.key
        key(account, ref.key) {
            com.hqbot.android.device.DeviceTools(demo = m.engine == Engine.DEMO, current = {
                account == m.account?.key && m.selected?.key == ref.key && m.nav.page == "conversation" &&
                    !m.switching && m.sending[ref.key] != true && !m.draft().uncertain && sheet == "personal-tools"
            }, onDraft = { text ->
                sheet = ""
                if (account == m.account?.key && m.selected?.key == ref.key && m.nav.page == "conversation") {
                    if (m.draft().empty) m.append(text) else insert = text
                }
            }, onClose = { sheet = "" })
        }
        return
    }
    BackHandler(finding) { query = ""; finding = false }
    val requestId = state?.questions?.lastOrNull()?.id
    LaunchedEffect(rows.size, requestId, query) {
        // A keyboard resize can move the anchor several rows up. Show the request or the
        // message just sent even then, but leave people reading older replies in place.
        if (query.isEmpty() && (requestId != null || rows.lastOrNull()?.role == "user" || scroll.firstVisibleItemIndex < 2) &&
            (requestId != null || rows.isNotEmpty())) scroll.requestScrollToItem(0)
    }
    val attachmentActions = rememberAttachmentActions(m)
    val latestSpeech = rows.lastOrNull { it.readableAloud }
    val voiceBusy = m.nav.page != "conversation" || m.pendingPicker != null || sheet == "voice" ||
        m.activeMemo != null || sending || m.switching || m.activeQuestion != null
    val speak = rememberReadAction(m, speech, rows, voiceBusy)
    val playback = rememberMemoPlayback(m, ref, speech, !voiceBusy && sheet.isEmpty() && !finding &&
        sideRequest == null && !branching && revision == null && m.pendingExit == null)
    AutomaticReplyReader(m, ref, speech, voiceBusy || finding || sheet.isNotEmpty() || playback.clip != null ||
        sideRequest != null || branching || revision != null || m.pendingExit != null)
    val composerLocked = waiting || sending || commands.working || ref.key in m.transfers
    val callAvailable = m.canOfferCall(ref)
    val waveform = callAvailable && !draft.canSend && !draft.uncertain && !composerLocked && state?.running != true
    fun startCall() {
        if (!m.canOfferCall(ref) || m.selected?.key != ref.key || !m.inForeground || m.switching ||
            m.activeQuestion != null || m.pendingPicker != null || m.activeMemo != null || m.dictating) return
        playback.stop()
        speech.stop()
        if (m.prefs.optBoolean(IN_APP_TIPS, true) && !m.prefs.optBoolean(TALK_TIP_SEEN)) m.set(TALK_TIP_SEEN, true)
        m.prepareCall()
    }
    Column(Modifier.fillMaxSize().onPreviewKeyEvent {
        if (m.prefs.dictationInput(it.nativeKeyEvent)) {
            if (m.inForeground && m.nav.page == "conversation" && m.selected?.key == ref.key &&
                !composerLocked && !draft.uncertain && !finding && !m.switching && !m.changing &&
                sheet.isEmpty() && sideRequest == null && !branching && revision == null &&
                m.activeQuestion == null && m.activeMemo == null && m.pendingPicker == null) {
                attachmentActions.dictate()
            }
            true
        } else if (it.type == KeyEventType.KeyDown && it.nativeKeyEvent.workspaceKey()?.command == KeyIntent.FIND) {
            finding = true
            true
        } else false
    }) {
        ChatHeading(m, ref, bot, title, currentModel.model, state?.running == true, tablet,
            canCall = callAvailable && !waveform, onCall = ::startCall) {
            ChatActionMenu(m, ref, shareChat, find = { finding = true }, info = { sheet = "session-info" }) { close ->
                ChatChoice("New Chat", "edit", close) { m.newChat(bot) }
                ChatChoice("This Bot’s chats", "sessions", close) { chooseEdge(ChatEdge.CHATS) }
                if (children.isNotEmpty()) ChatChoice("Threads", "chat", close) { sheet = "threads" }
                ChatChoice("Inspector", "inspector", close) { m.navigate("inspector") }
                ChatChoice("Browser", "browser", close) { m.navigate("browser") }
                if (m.engine != Engine.OPENCLAW && m.online && m.api?.profile == ref.profile) {
                    ChatChoice("Watch Browser", "live", close) { m.navigate("watch-browser") }
                    ChatChoice("Computer", "devices", close) { m.navigate("watch-computer") }
                }
                ReadRepliesChoice(m)
                ChatMenuDivider()
                ChatChoice("Tool Calls", "capabilities", close, viewTools)
                if (shoppingCards != null) ChatChoice("Check shopping cards", "capabilities", close, shoppingCards)
                if (m.canPinChat(ref)) {
                    val pinned = m.isPinned(ref)
                    ChatChoice(if (pinned) "Unpin" else "Pin", "pin", close) {
                        if (m.selected?.key == ref.key && !m.switching && m.canPinChat(ref)) m.pinChat(ref, !pinned)
                    }
                }
                if (canModels) ChatChoice("Model & thinking", "models", close) { sheet = "model" }
                ChatChoice(if (m.engine == Engine.OPENCLAW) "Side Chat" else "Side Question", "ask", close) {
                    chooseEdge(ChatEdge.SIDE)
                }
                if (!m.readOnly && m.engine != Engine.OPENCLAW)
                    ChatChoice("Background task", "tasks", close) { sideRequest = SideRequest(SideKind.BACKGROUND, "") }
                ChatMenuDivider()
                if (historyAvailable) ChatChoice("Branch in New Chat", "spawn", close) { reviewBranch() }
                if (!ref.fresh && m.online) ChatChoice("Save transcript", "attach", close) { m.exportChat() }
                if (m.origin == null) ChatChoice("Sessions", "history", close) { m.navigate("sessions") }
                if (m.engine != Engine.OPENCLAW) ChatChoice("Files", "files", close) { m.navigate("files") }
                ChatChoice("Bot Info", "bots", close) { m.navigate("bot-info") }
                ChatChoice("Chat Background", "appearance", close) { m.navigate(BackgroundPlace.THREAD.route) }
                ChatChoice("Chat options", "settings", close) { sheet = "chat" }
                if (m.origin == null) ChatChoice("Gateways", "gateway", close) { m.navigate("gateway") }
                else ChatChoice("Return to Bots", "bots", close) { m.leaveLinked() }
            }
        }
        if (!finding) BrowserLine(m, bot)
        if (timeline.layout == "header") ActiveToolLine(timeline.live, viewTools)
        if (finding) FindInChat(query, { query = it.take(512) }, matches, activeMatch, { chosen = it },
            state?.older != null, waiting, m::loadOlder) { query = ""; finding = false }
        if (waiting) LinearProgressIndicator(Modifier.fillMaxWidth())
        else if (state?.running == true && m.prefs.optBoolean(TOP_EDGE)) {
            if (m.prefs.optBoolean("reduceMotion")) Box(Modifier.fillMaxWidth().height(3.dp).background(accent))
            else LinearProgressIndicator(Modifier.fillMaxWidth().height(3.dp).testTag("chat.activity"))
        }
        val backdrop = LocalChatLook.current
        Box(Modifier.weight(1f).fillMaxWidth().background(if (m.prefs.optBoolean("tintedChat"))
            accent.copy(alpha = .055f) else MaterialTheme.colorScheme.surface)) {
            if (backdrop.active) {
                BackgroundArt(m, backdrop, Modifier.matchParentSize())
                if (m.prefs.optBoolean("contrast") || m.prefs.optBoolean("plainReplies") || rows.isEmpty())
                    Box(Modifier.matchParentSize().background(MaterialTheme.colorScheme.surface.copy(alpha = .83f)))
            } else if (m.engine == Engine.OPENCLAW && m.prefs.optBoolean("clawLines", true) && !m.prefs.optBoolean("contrast"))
                ContourLines(Modifier.matchParentSize().clip(androidx.compose.ui.graphics.RectangleShape))
            val introduce = rows.isEmpty() && !waiting && !side && !finding && ref.plainSessionDraft() && draft.seed.isEmpty()
            if (!introduce && rows.isEmpty() && !waiting && (query.isNotEmpty() || side || m.prefs.optBoolean(EMPTY_GREETING, true))) {
                Column(Modifier.fillMaxWidth().align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
                    if (query.isEmpty()) Face(bot, 68.dp)
                    EmptyState(if (query.isNotBlank()) "No matching messages" else if (ref.fresh) "Chat with " + bot.name else title,
                        if (query.isNotBlank()) "Search the loaded messages or clear your search."
                        else if (side) "This thread uses recent context from the parent chat. Your reply stays here."
                        else if (!m.online) "You can keep writing a draft while offline."
                        else if (m.engine == Engine.DEMO && m.prefs.optBoolean(IN_APP_TIPS, true)) "Try /approval or /question in this sample chat."
                        else bot.description.ifBlank { "Write a message to get started." },
                        if (ref.fresh && !ref.hidden) "Name Chat" else "") { sheet = "chat" }
                }
            }
            LazyColumn(state = scroll, modifier = Modifier.fillMaxSize().testTag("transcript"), reverseLayout = true,
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy((LocalRowSpacing.current.chatGap - 3).coerceAtLeast(2).dp,
                    Alignment.Bottom)) {
                if (query.isEmpty()) {
                    if (m.engine != Engine.OPENCLAW && !ref.fresh) item(key = "phone-results") {
                        val service = m.phones.service
                        val owner = m.phones.owner()
                        if (service != null && owner != null && owner.session == ref.sid && owner.profile == ref.profile)
                            com.hqbot.android.phone.PhoneChatCards(service, owner, m.phones::show)
                    }
                    state?.questions?.asReversed()?.forEach { question ->
                        item(key = "question/${question.kind}/${question.family}/${question.id}") { QuestionCard(m, question) }
                    }
                    if (timeline.live.isNotEmpty() && timeline.layout == "line") item(key = "active-tool-line") { ActiveToolLine(timeline.live, viewTools) }
                    if (state?.running == true && state.questions.isEmpty() && !rows.hasActiveStep() &&
                        timeline.live.isEmpty()) {
                        item(key = "working-indicator") { Row(Modifier.padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                            Text(state.providerWait ?: (bot.name + " is working"),
                                Modifier.padding(start = 8.dp).testTag("chat.waiting")
                                    .semantics { liveRegion = LiveRegionMode.Polite },
                                style = MaterialTheme.typography.bodySmall, color = muted)
                        } }
                    }
                }
                itemsIndexed(rows.asReversed(), key = { index, _ -> rowKeys[rows.lastIndex - index] }) { index, row ->
                    val at = rows.lastIndex - index
                    val itemKey = rowKeys[at]
                    val earlier = rows.getOrNull(at - 1)
                    val next = rows.getOrNull(at + 1)
                    fun joins(a: Bubble, b: Bubble) = joinReplies(a, b) &&
                        m.reactionDelivery.visible(ref, a).isEmpty() && !m.prefs.optBoolean("timestamps") &&
                        !m.prefs.optBoolean(DESKTOP_LOOK)
                    val above = earlier != null && joins(earlier, row)
                    val below = next != null && joins(row, next)
                    val gap = LocalRowSpacing.current.chatGap
                    val pad = if (earlier == null || above) 0 else if (earlier.role == row.role) 2 else gap + 3
                    val stamp = transcriptStamp(previousTimes[at], row.time)
                    Column(Modifier.fillMaxWidth().padding(top = pad.dp)) {
                        if (stamp != null) {
                            Text(stamp, Modifier.align(Alignment.CenterHorizontally).testTag("chat.timestamp")
                                .padding(top = 4.dp, bottom = 10.dp),
                                color = muted, fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium)
                        }
                        if (!row.decisionOnly && activity.inline(row)?.canReplace != true && (row.text.isNotEmpty() || row.media.isNotEmpty() || row.comparisons.isEmpty() && row.workOffers.isEmpty())) {
                            val play = !voiceBusy && !finding && row === latestSpeech && state?.running != true
                            MessageBubble(m, ref.key, row, bot, matches, activeMatch, previews, above, below, playback,
                                reading = play && speech.isReading(row.text, row.key),
                                onRead = if (play) ({ speak(row) }) else null, visible = {
                                    !finding && query.isBlank() && sheet.isEmpty() && bubble == null && sideRequest == null &&
                                        scroll.layoutInfo.visibleItemsInfo.any { it.key == itemKey }
                                }) { bubble = row }
                        }
                        if (row.role == "assistant") changes[row.key]?.let { patches ->
                            FileChangesCard(m, patches, changesStyle)
                        }
                        if (comparisons != null && !row.failed && !row.partial && query.isBlank())
                            InlineComparisons(m, row, ref.key, comparisons)
                        if (proposals != null && row.workOffers.isNotEmpty() && !row.partial && !row.failed && query.isBlank())
                            WorkCards(m, row, proposals)
                        if (query.isBlank() && !row.partial && !row.failed && (row.decisionDemo != null || decisions != null))
                            ChatDecisionLine(m, row, decisions)
                        if (query.isBlank() && suggestions != null && suggestions.row == row.key)
                            SuggestionLine(m, suggestions, bot)
                        if (query.isBlank() && m.engine != Engine.OPENCLAW) PhoneContent(m, row)
                        ActivityLines(activity, row)
                        if (query.isEmpty()) children.filter { it.anchor.matches(row) }.forEach { SideThreadLine(m, it) }
                    }
                }
                if (state?.older != null) item(key = "load-older") {
                    TextButton(m::loadOlder, Modifier.fillMaxWidth(), enabled = !waiting) { Text("Load earlier messages") }
                }
            }
            if (introduce) SessionIntroduction(m, ref, bot, draft, composerLocked)
            if (!finding) ChatEdgeHandle(m, ref, ::chooseEdge)
            // Keep the floating shortcut clear of an inline checkout's review controls.
            val orderRows = remember(rows, rowKeys) {
                rows.mapIndexedNotNull { index, row ->
                    if (row.comparisons.any { it.card.route == com.hqbot.android.compare.ComparisonRoutes.ORDERS })
                        rowKeys[index] else null
                }.toSet()
            }
            val showJump by remember(scroll, orderRows) { derivedStateOf {
                scroll.firstVisibleItemIndex > 3 && scroll.layoutInfo.visibleItemsInfo.none { it.key in orderRows }
            } }
            if (showJump) {
                SmallFloatingActionButton({ scope.launch { scroll.animateScrollToItem(0) } },
                    modifier = Modifier.align(Alignment.BottomEnd).padding(12.dp), shape = CircleShape) {
                    Icon(Icons.Rounded.ArrowDownward, "Latest message")
                }
            }
        }
        if (timeline.layout == "bottom") ActiveToolLine(timeline.live, viewTools)
        if (!finding) LocalChatTeam.current?.let {
            com.hqbot.android.teammates.TeammateShelf(it, Modifier.padding(horizontal = 12.dp),
                holdProgress = waiting || state?.questions?.isNotEmpty() == true, visibleRequests = activity.requestKeys)
        }
        if (!finding) ClawChatProgress(m)
        if (!finding && sideRequest == null) SideStatus(m, ref) { sideRequest = it }
        if (state != null && (state.held || state.queue.isNotEmpty())) {
            val queued = state.queue.filter { it.status == "queued" }
            val interrupted = state.queue.any { it.status == "unknown" }
            val label = when {
                interrupted -> "Interrupted reply"
                state.held -> "Queue paused"
                else -> queued.size.toString() + " queued"
            }
            val hint = if (interrupted) "Check progress before continuing" else queued.firstOrNull()?.text.orEmpty().take(80)
            LinkRow(label, "history", hint, { sheet = "queue" })
        }
        if (draft.uncertain && !sending) {
            Row(Modifier.background(well).padding(horizontal = 14.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text("Delivery unconfirmed. Check the chat before retrying.", Modifier.weight(1f),
                    color = MaterialTheme.colorScheme.error, fontSize = 13.sp)
                val pending = m.unconfirmed[draft.input]
                if (pending != null && m.engine != Engine.DEMO)
                    TextButton({ m.checkPending(pending) }, enabled = m.reviewing[pending.id] != true) { Text("Check delivery") }
                else TextButton(m::refreshChat) { Text("Refresh") }
            }
        }
        if (ref.key in m.transfers) {
            val transfer = m.progress[ref.key]
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(if (transfer == null) "Preparing attachments…" else
                        (if (transfer.total > 0) "Uploading " else "Saving ") + transfer.index + " of " + transfer.count + " · " + transfer.name,
                        style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (transfer != null && transfer.total > 0) LinearProgressIndicator(
                        progress = { transfer.bytes.toFloat() / transfer.total }, modifier = Modifier.fillMaxWidth())
                    else LinearProgressIndicator(Modifier.fillMaxWidth())
                }
                TextButton({ m.cancelTransfer(ref.key) }) { Text("Cancel") }
            }
        }
        com.hqbot.android.speech.SpeechControls(speech)
        TalkTip(m, bot, waveform && !voiceBusy && rows.isNotEmpty() && draft.empty && !finding &&
            sheet.isEmpty() && !speech.speaking && playback.clip == null && scroll.firstVisibleItemIndex == 0)
        if (commands.working) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (!finding && !draft.uncertain && !sending && !waiting && ref.key !in m.transfers)
            CommandDrawer(commands, draft.text)
        fun composerCovered() = finding || sheet.isNotEmpty() || sideRequest != null || branch != null ||
            revision != null || bubble != null || excerpt != null || insert != null || fact != null ||
            commands.open || commands.working || commands.review != null || commands.replacing != null || commands.result != null
        Composer(m, bot, draft, state?.running == true, composerLocked, currentModel, canModels, attachmentActions, playback,
            promptBlocked = { currentHold() != null || composerCovered() },
            onTalk = if (callAvailable && !composerLocked && !draft.uncertain && state?.running != true) ::startCall else null,
            spaceAvailable = { hold -> currentHold() === hold && !composerCovered() },
            onHold = { hold ->
                playback.stop()
                speech.stop()
                holdMemo(hold)
            },
            choose = { if (it == "commands") commands.open = true else sheet = it }, send = {
                playback.stop()
                speech.stop()
                val request = parseSideRequest(draft.text, m.engine == Engine.OPENCLAW)
                when {
                    m.readOnly -> m.notice = READ_ONLY_MESSAGE
                    draft.uncertain -> sheet = "retry"
                    request != null && (draft.files.isNotEmpty() || draft.links.isNotEmpty()) -> m.notice = "Remove the attachments before asking a side question."
                    request != null -> sideRequest = request.copy(selection = draft.quote)
                    !commands.handle(draft, { sheet = it }) { reviewBranch() } -> m.send()
                }
            })
    }

    CommandDialogs(m, commands)
    sideRequest?.let { SideQuestionSheet(m, ref, it) { sideRequest = null } }
    when (sheet) {
        "demo-helpers" -> if (m.engine == Engine.DEMO) {
            WorkspaceSheet({ sheet = "" }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
                Header("Helpers & progress", "Studio · Demo", { sheet = "" })
                com.hqbot.android.teammates.TeammateSample(Modifier.fillMaxSize())
            }
        }
        "drawer", "thread-drawer" -> key(sheet, m.account?.key, ref.key) {
            ChatDrawer(m, ref, sheet == "thread-drawer") { sheet = "" }
        }
        "session-info" -> SessionInfoHost(m, ref) { sheet = "" }
        "model" -> WorkspaceSheet({ sheet = "" }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
            ModelPicker(m, false) { sheet = "" }
        }
        "chat" -> ChatOptions(m, ref) { sheet = "" }
        "retry" -> Confirm("Try sending again?", "If the first message arrived, sending it again could create a duplicate. Check the chat first.",
            "Retry", { sheet = "" }) { m.send() }
        "threads" -> WorkspaceSheet({ sheet = "" }) { ThreadsSheet(m, children) { sheet = "" } }
        "queue" -> WorkspaceSheet({ sheet = "" }) { QueueSheet(m) { sheet = "" } }
        "prompts" -> PromptLibrary(m) { sheet = "" }
        "save-prompt" -> PromptLibrary(m, draft.text) { sheet = "" }
        "favorites" -> WorkspaceSheet({ sheet = "" }) { Favorites(m) { sheet = "" } }
        "send-mode" -> SendModeReview(m, draft) { sheet = "" }
        "voice" -> VoiceSheet(m) { sheet = "" }
        "attach-link" -> LinkEditor(m, ref) { sheet = "" }
    }
    branch?.let { review ->
        val row = review.row
        val scopeText = if (row == null) "This copies the entire conversation into a separate chat."
            else "Only messages through the selected one will be copied."
        Confirm("Branch in a new chat?", scopeText + row?.let { "\n\n" + it.text.take(320) }.orEmpty(), "Branch",
            { branch = null }) { m.branchChat(review) }
    }
    revision?.let { plan -> TurnReview(m, plan) { revision = null } }
    excerpt?.let { row ->
        ExcerptReview(row, { excerpt = null }, reply = { chosen ->
            if (m.selected?.key == ref.key && m.chat?.rows?.contains(row) == true)
                m.edit(m.draft().editing().copy(quote = chosen))
            excerpt = null
        }, ask = if (!ref.fresh && row.role in setOf("assistant", "user")) ({ chosen ->
            sideRequest = SideRequest(SideKind.QUESTION, "", chosen)
            excerpt = null
        }) else null)
    }
    bubble?.let { row ->
        val memo = row.memoPresentation()
        val message = memo?.copyText ?: if (row.partial && row.role == "assistant")
            m.streamingText(ref.key, row.key, row.text) else row.text
        val key = ref.key + "/" + row.key
        val saved = savedInThread(ref.key, row, m.prefs.child("saved"))
        WorkspaceSheet({ bubble = null }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 12.dp)) {
                ReactionChoices(m, ref, row) { bubble = null }
                if (memo != null) {
                    if (!voiceBusy && m.online && !finding) {
                        val clip = MemoClip(row.key, memo.file)
                        val playing = playback.clip == clip && playback.player?.playing == true
                        LinkRow(if (playing) "Pause Voice Memo" else "Play Voice Memo", "audio", onClick = {
                            bubble = null
                            playback.toggle(clip)
                        })
                    }
                    LinkRow("Open audio attachment", "files", onClick = {
                        playback.stop()
                        bubble = null
                        m.preview(memo.file)
                    })
                }
                SelectionContainer { Text(message, Modifier.padding(20.dp), maxLines = 5, overflow = TextOverflow.Ellipsis) }
                LinkRow("Copy", "copy", onClick = {
                    ctx.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Message", message))
                    bubble = null
                })
                if (message.isNotBlank() && !row.partial) LinkRow("Select text", "edit", onClick = {
                    excerpt = if (memo == null) row else row.copy(text = message)
                    bubble = null
                })
                LinkRow("Reply", "sessions", onClick = { m.edit(draft.editing().copy(quote = message.take(4000))); bubble = null })
                if (!ref.fresh && !row.partial && message.isNotBlank() && row.role in setOf("user", "assistant"))
                    LinkRow("Ask about this", "sessions", onClick = {
                        sideRequest = SideRequest(SideKind.QUESTION, "", message.take(16000))
                        bubble = null
                    })
                if (m.engine != Engine.OPENCLAW && !ref.fresh && !side && row.role in listOf("assistant", "user") && !row.partial) {
                    LinkRow("Reply in thread", "sessions", onClick = { bubble = null; m.startThread(row) })
                }
                if (historyAvailable && !side && state != null) TurnOptions(m, state, row) {
                    revision = it
                    bubble = null
                }
                if (historyAvailable && row.role in listOf("assistant", "user") && !row.partial &&
                    (m.engine == Engine.DEMO || row.rowId != null)) {
                    LinkRow("Branch from here", "sessions", onClick = { bubble = null; reviewBranch(row) })
                }
                LinkRow("Use in draft", "edit", onClick = {
                    if (draft.text.isEmpty()) m.append(message) else insert = message
                    bubble = null
                })
                if (row.inLibrary() && message.isNotBlank()) LinkRow(if (saved) "Remove Bookmark" else "Bookmark",
                    "favorites", if (saved) "Remove from Favorites" else "Save to Favorites", onClick = {
                        if (m.selected?.key == ref.key && m.chat?.rows?.contains(row) == true &&
                            saved == savedInThread(ref.key, row, m.prefs.child("saved"))) {
                            m.setScoped("saved", key, if (saved) null else message)
                        }
                        bubble = null
                    })
                if (m.engine != Engine.OPENCLAW) LinkRow("Save to GBrain", "knowledge", onClick = { fact = message; bubble = null })
                if (!voiceBusy && row.readableAloud)
                    LinkRow(if (speech.isReading(message, row.key)) "Stop reading" else "Read aloud", "audio",
                        onClick = { bubble = null; speak(row) })
                LinkRow("Share", "messaging", onClick = { shareText(ctx, message); bubble = null })
            }
        }
    }
    insert?.let { text -> Confirm("Insert this message?", "Keep your current draft and add the selected message below it.",
        "Insert", { insert = null }) { m.append(text) } }
    fact?.let { text -> SaveFact(m, text) { fact = null } }
    m.activeQuestion?.let { question -> if (state?.questions?.contains(question) == true) QuestionReview(m, question) }
}

@Composable private fun StreamingReplyText(m: HqModel, chatKey: String, bubbleKey: String, fallback: String, color: Color) {
    val text = m.streamingText(chatKey, bubbleKey, fallback)
    Text(text, color = color, fontSize = 17.sp, lineHeight = 23.sp)
}

@Composable private fun MessageBubble(m: HqModel, chatKey: String, row: Bubble, bot: Bot, matches: ChatIndex, active: ChatHit?,
                                      previews: com.hqbot.android.weblinks.WebLinkPreviews, above: Boolean, below: Boolean, playback: MemoPlayback,
                                      reading: Boolean, onRead: (() -> Unit)?, visible: () -> Boolean, menu: () -> Unit) {
    val mine = row.role == "user"
    val memo = remember(row) { row.memoPresentation() }
    val technical = row.role in listOf("tool", "reasoning", "system")
    var expanded by rememberSaveable { mutableStateOf(false) }
    if (expanded && row.role == "tool") ToolDetail(m, row) { expanded = false }
    val palette = LocalSkin.current
    val bubble = LocalChatPaint.current
    val fill = if (mine) (bubble?.fill ?: palette.outgoing).paintColor
        else if (m.prefs.optBoolean("plainReplies")) Color.Transparent else palette.bubble.paintColor
    val color = if (!mine) ink else (bubble?.text ?: palette.outgoingText).paintColor
    Row(Modifier.fillMaxWidth(), horizontalArrangement = if (mine) Arrangement.End else Arrangement.Start,
        verticalAlignment = Alignment.Bottom) {
        if (!mine && !technical && m.prefs.optBoolean("showFaces", false)) {
            if (below) Spacer(Modifier.width(28.dp)) else Face(bot, 28.dp)
            Spacer(Modifier.width(6.dp))
        }
        Column(Modifier.weight(1f, fill = false), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
            val round = if (m.prefs.optBoolean(DESKTOP_LOOK)) 6.dp else 19.dp
            val shape = RoundedCornerShape(if (!mine && above) 6.dp else round, if (mine && above) 6.dp else round,
                if (mine && below) 6.dp else round, if (!mine && below) 6.dp else round)
            val largeText = LocalDensity.current.fontScale >= 1.5f
            val fraction = when {
                technical -> .96f
                mine -> if (largeText) .9f else .8f
                largeText || onRead != null || m.prefs.optBoolean("plainReplies") || m.prefs.optBoolean(DESKTOP_LOOK) -> 1f
                else -> .88f
            }
            // 80% of 400 dp caps ordinary prompts at 320. At accessibility sizes
            // let them use the reading column, as on the iPad.
            Column(Modifier.widthIn(max = if (mine && !largeText) 400.dp else 720.dp).fillMaxWidth(fraction),
                horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
                if (mine) MyMessageLabel()
                Surface(shape = shape, color = if (technical && m.prefs.text("toolStyle") != "bubbles") Color.Transparent else fill, contentColor = color,
                    modifier = Modifier.testTag("bubble-" + row.role).clip(shape).combinedClickable(onLongClick = menu,
                        onClick = { if (technical) expanded = !expanded else menu() })) {
                    Column(Modifier.padding(horizontal = 14.dp, vertical = 8.dp)) {
                        if (row.quote.isNotBlank()) Text(row.quote, fontSize = 13.sp, maxLines = 3, color = color.copy(alpha = .82f))
                        row.media.forEachIndexed { index, item ->
                            if (item != memo?.file) MediaLink(m, item, row.key, index)
                        }
                        when {
                            matches.term.isNotEmpty() -> HighlightedMessage(row, matches, active, color)
                            memo != null -> {
                                MemoWords(memo, color)
                                MemoReplay(MemoClip(row.key, memo.file), playback)
                            }
                            row.text.isEmpty() && row.media.isNotEmpty() -> Unit
                            technical -> {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    if (row.failed) Icon(Icons.Rounded.ErrorOutline, "Failed", tint = MaterialTheme.colorScheme.error)
                                    else HqIcon(if (row.role == "tool") "terminal" else "activity", 17.dp, tint = muted)
                                    Text(row.label.ifBlank { if (row.role == "reasoning") "Thinking" else "Activity" },
                                        Modifier.padding(horizontal = 7.dp), fontWeight = FontWeight.SemiBold, color = muted, fontSize = 14.sp)
                                    row.thinkingTime()?.let { elapsed ->
                                        Text(elapsed, color = muted, style = MaterialTheme.typography.labelSmall)
                                    }
                                    Icon(if (expanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore, "Details", tint = muted)
                                }
                                if (expanded && row.role != "tool") SelectionContainer {
                                    Text(row.text, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
                                }
                            }
                            row.partial && row.role == "assistant" -> StreamingReplyText(m, chatKey, row.key, row.text, color)
                            row.partial -> Text(row.text, color = color, fontSize = 17.sp, lineHeight = 23.sp)
                            else -> LinkedMessage(m, row, color, previews, visible, menu)
                        }
                    }
                }
                if (memo != null && memo.secondary.isNotEmpty() && matches.term.isEmpty()) {
                    Spacer(Modifier.height(4.dp))
                    Surface(shape = shape, color = fill, contentColor = color,
                        modifier = Modifier.testTag("memo.caption").clip(shape).combinedClickable(onLongClick = menu, onClick = menu)) {
                        Box(Modifier.padding(horizontal = 14.dp, vertical = 8.dp)) {
                            LinkedMessage(m, row.copy(text = memo.secondary, media = emptyList()), color, previews, visible, menu)
                        }
                    }
                }
                if (!technical) m.selected?.let { ReactionBadges(m, it, row) }
                if (m.prefs.optBoolean("timestamps") && row.time > 0L)
                    Text(timeLabel(row.time), Modifier.padding(horizontal = 4.dp), color = muted, fontSize = 11.sp)
            }
        }
        if (onRead != null) IconButton(onClick = onRead, modifier = Modifier.testTag("speech.latest")) {
            Icon(if (reading) Icons.Rounded.Stop else Icons.Rounded.VolumeUp,
                if (reading) "Stop reading" else "Read aloud", Modifier.size(18.dp), tint = if (reading) accent else muted)
        }
    }
}

@Composable internal fun Markdown(value: String, color: Color, links: Boolean, menu: () -> Unit, onOpen: (String) -> Unit) {
    val context = LocalContext.current
    val density = LocalDensity.current
    val face = com.hqbot.android.bodyTypeface()
    val px = with(density) { 17.sp.toPx() }
    val linkColor = accent
    val reviewLink by rememberUpdatedState(onOpen)
    val renderer = remember(context, links) { cachedMarkwon(context, links) }
    AndroidView(factory = { ReplyTextView(it).apply {
        includeFontPadding = false
        setLineSpacing(0f, 1.12f)
    } }, update = { view ->
        view.menu = menu
        view.review = { url ->
            val address = url.takeIf { links && it.startsWith("https://") }?.let(::webLocation)
            if (address == null) menu() else reviewLink(address)
        }
        view.typeface = face
        view.setTextColor(color.toArgb())
        view.setLinkTextColor(linkColor.toArgb())
        view.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, px)
        if (view.tag != value) {
            view.tag = value
            try { renderer.setMarkdown(view, value) } catch (_: Exception) { view.text = value }
            view.movementMethod = null
            view.isClickable = true
            view.isLongClickable = true
        }
    })
}

@Composable private fun Composer(m: HqModel, bot: Bot, draft: Draft, running: Boolean, locked: Boolean,
                                 choice: ModelChoice, canModels: Boolean, actions: AttachmentActions, playback: MemoPlayback,
                                 onTalk: (() -> Unit)?, spaceAvailable: (MemoHold?) -> Boolean, onHold: (MemoHold) -> Unit,
                                 promptBlocked: () -> Boolean, choose: (String) -> Unit, send: () -> Unit) {
    val strong = m.prefs.optBoolean("contrast")
    val slim = androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp < 360
    val offerSwipe = canModels && m.engine != Engine.OPENCLAW && m.prefs.optBoolean(THINKING_SWIPE, true) &&
        !locked && !running && !draft.uncertain && m.online && !m.readOnly && m.inForeground &&
        !m.switching && m.activeQuestion == null && m.pendingPicker == null && !promptBlocked()
    val swipe = remember(m.account?.key, m.selected?.key, choice, offerSwipe) {
        if (offerSwipe) ThinkingSwipe() else null
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = if (slim) 10.dp else 20.dp, vertical = 6.dp)) {
        if (draft.quote.isNotEmpty()) Row(Modifier.background(well, RoundedCornerShape(14.dp)).padding(start = 12.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.AutoMirrored.Rounded.Reply, null, tint = muted)
            Text(draft.quote, Modifier.weight(1f).padding(8.dp), maxLines = 2, color = muted, overflow = TextOverflow.Ellipsis)
            ActionIcon("Remove reply", Icons.Rounded.Close) { m.edit(draft.editing().copy(quote = "")) }
        }
        if (draft.files.isNotEmpty()) AttachmentStrip(m, draft, locked, playback)
        if (draft.links.isNotEmpty()) LinkTray(m, draft, locked)
        ComposerTools(m, draft, locked, running)
        if (swipe != null && swipe.shown) {
            BackHandler { swipe.close() }
            Row(Modifier.fillMaxWidth().padding(bottom = 6.dp).testTag("composer.thinking"),
                verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) {
                    ModelPicker(m, inline = false, swipe = swipe,
                        onBrowse = { swipe.close(); choose("model") }, close = swipe::close)
                }
                ActionIcon("Close thinking controls", Icons.Rounded.Close, swipe::close)
            }
        }
        Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).controlPlate(strong, RoundedCornerShape(26.dp)).padding(horizontal = 3.dp),
            verticalAlignment = Alignment.CenterVertically) {
            // Retire an open popup immediately if its originating draft becomes unavailable.
            key(m.account?.key, m.selected?.key, locked) {
                Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
                    Box(Modifier.size(38.dp).controlPlate(strong))
                    var plus by remember { mutableStateOf(false) }
                    IconButton({ swipe?.close(); plus = true }, enabled = !locked,
                        modifier = Modifier.semantics { contentDescription = "Add to message" }) {
                        HqIcon("add", tint = if (locked) muted else ink)
                    }
                    if (plus && !locked) ComposerAddSheet(m, bot, draft, canModels, actions, onTalk, choose) {
                        plus = false
                    }
                }
            }
            key(m.account?.key, m.selected?.key) {
                ComposerInput(m, bot, draft, locked, swipe, promptBlocked, send)
            }
            if (!locked && !running && !draft.uncertain) {
                ComposerMic(m, actions.dictate, openRecorder = { choose("voice") },
                    spaceAvailable = spaceAvailable, start = onHold)
            }
            if (locked) Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp) }
            else if (m.readOnly) ActionIcon("Read-only gateway", Icons.Rounded.Lock) { m.navigate("gateway") }
            else if (draft.canSend) {
                IconButton(send, enabled = m.online, modifier = Modifier.testTag("send")
                    .semantics {
                        contentDescription = if (running) {
                            val mode = m.prefs.replyMode(m.engine == Engine.OPENCLAW, draft)
                            if (mode != ReplyMode.QUEUE && m.chat?.canCorrect(draft) == true &&
                                (m.engine != Engine.HERMES || m.chat?.modelSession == true)) "Guide current reply" else "Queue message"
                        } else "Send message"
                    }) {
                    Box(Modifier.size(36.dp).background(if (m.online) accent else muted, CircleShape), contentAlignment = Alignment.Center) {
                        HqIcon("send", 21.dp, tint = MaterialTheme.colorScheme.onPrimary)
                    }
                }
            } else if (running) ActionIcon("Stop reply", "stop", m::interrupt)
            else ComposerWaveform(m, bot, onTalk, actions.dictate) { choose("voice") }
        }
    }
}
