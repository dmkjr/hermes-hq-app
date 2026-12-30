package com.hqbot.android.work

import android.text.format.DateUtils
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.key.*
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import com.hqbot.android.LocalActionModel
import com.hqbot.android.Engine
import com.hqbot.android.HqModel
import com.hqbot.android.LocalBotPortraits
import com.hqbot.android.Segments
import com.hqbot.android.darkMode
import com.hqbot.android.rosterSwipeEnd
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.first
import kotlin.math.roundToInt

internal val LocalInboxBadge = staticCompositionLocalOf<MutableIntState?> { null }

/** A pinned Inbox can be visible before its first visit. Refresh on a foreground
 * or schedule change, yielding to the directory while it owns the live feed. */
@Composable
internal fun rememberInboxBadge(model: HqModel): MutableIntState? {
    val source = model.workspaceApi() ?: return null
    if (model.engine == Engine.OPENCLAW || "inbox" !in model.pins || model.switching ||
        !model.currentGateway(source)) return null
    val count = remember(source, model.workEpoch) { mutableIntStateOf(0) }
    if (model.inForeground && model.online && model.nav.page != "inbox") {
        LaunchedEffect(count, model.scheduleRevision, source.profiles) {
            delay(800)
            val client = WorkClient(source)
            val profiles = client.profiles
            val feed = try {
                withContext(Dispatchers.IO) { JobRepository(client).inboxFeed(profiles) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                return@LaunchedEffect
            }
            if (model.currentGateway(source) && feed.failed.isEmpty())
                count.intValue = feed.unread
        }
    }
    return count
}

@Composable
internal fun LoadInbox(state: Schedules, standalone: Boolean) {
    val owner = state.inboxOwner
    val roster = state.host.client.profiles
    val profiles = if (owner == "all") roster else listOf(owner)
    if (standalone && owner != "all" && owner !in roster) {
        LaunchedEffect(owner) { state.switchInbox("all") }
    }
    state.inbox.Load(profiles) { state.repo.inboxFeed(profiles) }
    // A filtered view or a single Bot's Jobs panel cannot replace the workspace total.
    val badge = LocalInboxBadge.current
    if (badge != null && standalone && owner == "all") {
        val feed = state.inbox.data
        if (state.inbox.error == INBOX_UNAVAILABLE) SideEffect { badge.intValue = 0 }
        else if (feed != null && feed.failed.isEmpty()) SideEffect { badge.intValue = feed.unread }
    }

    // Jobs observes the same invalidations for its own, scoped Inbox.
    val model = LocalActionModel.current
    if (standalone && model != null) LaunchedEffect(state, model) {
        snapshotFlow {
            if (model.inForeground && model.online) model.api to model.scheduleRevision else null
        }.drop(1).collectLatest { change ->
            if (change != null) {
                delay(250)
                snapshotFlow { !state.host.busy }.first { it }
                state.inbox.refresh()
            }
        }
    }
}

@Composable
internal fun InboxActions(state: Schedules) {
    val finder = state.inboxFinder
    WorkIcon(Icons.Outlined.Search, "Search deliveries", tag = "inbox.search") {
        if (finder.open) finder.close() else finder.open = true
    }
    WorkIcon(Icons.Outlined.Refresh, "Refresh Inbox", !state.inbox.loading) { state.inbox.refresh() }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun InboxBody(state: Schedules, nested: Boolean) {
    val host = state.host
    val owner = state.inboxOwner
    val profiles = host.client.profiles
    val bots = LocalBotPortraits.current
    val load = state.inbox
    val unavailable = load.error == INBOX_UNAVAILABLE
    val page = load.data.takeUnless { unavailable }
    val finder = state.inboxFinder
    val query = finder.query.trim()
    val unread = state.onlyUnread
    val results = remember(page, query, unread, bots, profiles) {
        page?.rows.orEmpty().filter {
            it.owner in profiles && (!unread || it.unread) && (query.isBlank() ||
                parts(it.title, it.preview, masked(it.row.str("job_id")), it.owner, bots[it.owner]?.name).contains(query, true))
        }
    }
    fun open(item: Delivery) {
        if (host.busy || item.owner !in host.client.profiles || load.data?.find(item.owner, item.session) !== item) return
        host.push { DeliveryResult(state, item.owner, item.session) }
        // Only an explicit open marks read. Back, restoration and refresh just read the list.
        state.mark(item, opened = true)
    }
    fun refresh() {
        if (!load.loading && !host.busy) load.refresh()
    }
    val colors = MaterialTheme.colorScheme
    val surface = if (darkMode || nested) colors.surfaceContainer else colors.surface
    Column(Modifier.fillMaxSize().onPreviewKeyEvent {
        if (it.type == KeyEventType.KeyDown && (it.isMetaPressed || it.isCtrlPressed) && it.key == Key.R) {
            refresh()
            true
        } else false
    }) {
        if (nested) DetailTop("Inbox") { if (profiles.size == 1) InboxActions(state) }
        if (profiles.size > 1) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            MenuButton(if (owner == "all") "All Bots" else "Bot · $owner", Modifier.weight(1f),
                tag = "inbox.owner", sectionPicker = true) { close ->
                if (!nested) MenuChoice("All Bots", owner == "all") { close(); state.switchInbox("all") }
                profiles.forEach { bot ->
                    MenuChoice(bot, bot == owner) { close(); state.switchInbox(bot) }
                }
            }
            InboxActions(state)
        }
        SearchBox(finder, "Search deliveries") { results.firstOrNull()?.let { open(it) } }
        PullToRefreshBox(isRefreshing = load.loading, onRefresh = ::refresh, modifier = Modifier.weight(1f)) {
            key(owner, query, unread) {
                WorkList(Modifier.testTag("cron-inbox.list").padding(horizontal = 4.dp)) {
                    item("filter") {
                        Surface(Modifier.fillMaxWidth().padding(bottom = 18.dp).testTag("cron-inbox.filter"),
                            color = surface, shape = RoundedCornerShape(16.dp)) {
                            val count = page?.unread ?: 0
                            Segments(listOf("All", if (count > 0) "Unread ($count)" else "Unread"),
                                if (unread) 1 else 0) { state.onlyUnread = it == 1 }
                        }
                    }
                    val error = load.error
                    val missing = page?.failed.orEmpty()
                    if (unavailable) item {
                        EmptyGroup("Not Available on This Hermes", INBOX_UNAVAILABLE)
                    } else if (error != null && page?.rows.isNullOrEmpty()) item {
                        EmptyGroup("Couldn’t Load Inbox", error, "Retry", ::refresh)
                    } else if (page != null) {
                        if (error != null || missing.isNotEmpty()) item {
                            NoticeBox(Notice(error ?: "Couldn’t load Inbox for ${missing.joinToString()}.",
                                true, "Retry", ::refresh))
                        }
                        if (results.isEmpty() && missing.isEmpty()) item {
                            when {
                                query.isNotEmpty() -> EmptyGroup("No matching results", "Try another name or keyword.",
                                    "Clear search") { finder.close() }
                                unread -> EmptyGroup("All Caught Up", "You have no unread scheduled job deliveries.")
                                else -> EmptyGroup("No Inbox Deliveries Yet", "Scheduled jobs delivering to Inbox will appear here.")
                            }
                        }
                        itemsIndexed(results, key = { _, item -> item.key }) { index, item ->
                            val first = if (index == 0) 16.dp else 0.dp
                            val last = if (index == results.lastIndex) 16.dp else 0.dp
                            Column(Modifier.clip(RoundedCornerShape(first, first, last, last)).background(surface)) {
                                if (index > 0) HorizontalDivider(Modifier.padding(start = 34.dp), thickness = Dp.Hairline)
                                val bot = if (owner == "all" && profiles.size > 1) bots[item.owner]?.name ?: item.owner else null
                                InboxRow(item, bot, !host.busy && !load.loading && !item.readOnly,
                                    { open(item) }, { state.mark(item) })
                            }
                        }
                        if (page.limited) item { Hint("Showing up to 200 recent deliveries per Bot.") }
                    }
                }
            }
        }
    }
}

@Composable
private fun InboxRow(item: Delivery, bot: String?, canMark: Boolean, open: () -> Unit, mark: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val tray = with(LocalDensity.current) { 84.dp.toPx() }
    val label = if (item.unread) "Mark Read" else "Mark Unread"
    val icon = if (item.unread) Icons.Outlined.MarkEmailRead else Icons.Outlined.MarkEmailUnread
    var menu by remember(item, canMark) { mutableStateOf(false) }
    var revealed by remember(item, canMark) { mutableStateOf(false) }
    var drag by remember(item, canMark, tray, rtl) { mutableFloatStateOf(0f) }
    val action by rememberUpdatedState(mark)
    fun toggle() {
        revealed = false
        menu = false
        if (canMark) action()
    }
    BackHandler(revealed) { revealed = false }
    val swipe = if (!canMark) Modifier else Modifier.pointerInput(item, revealed, rtl, tray) {
        detectHorizontalDragGestures(onDragCancel = { drag = 0f }, onDragEnd = {
            val result = rosterSwipeEnd(drag, size.width.toFloat(), tray, revealed)
            drag = 0f
            revealed = result == 1
            if (result == 2) toggle()
        }) { change, dx ->
            change.consume()
            drag += if (rtl) -dx else dx
        }
    }
    val offset = ((if (revealed) tray else 0f) + drag).coerceIn(0f, tray).roundToInt()
    Box(Modifier.fillMaxWidth().then(swipe)) {
        Row(Modifier.fillMaxWidth().offset { IntOffset(offset, 0) }.testTag("cron-inbox.row.${item.key}")
            .onPreviewKeyEvent {
                if (canMark && it.type == KeyEventType.KeyDown && it.isShiftPressed && it.key == Key.F10) {
                    menu = true
                    true
                } else false
            }
            .combinedClickable(role = Role.Button, onClick = { if (revealed) revealed = false else open() },
                onLongClickLabel = if (canMark) "Delivery actions" else null,
                onLongClick = if (canMark) ({ menu = true }) else null)
            .semantics {
                stateDescription = if (item.unread) "Unread" else "Read"
                if (canMark) customActions = listOf(CustomAccessibilityAction(label) { toggle(); true })
            }
            .heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 13.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Spacer(Modifier.padding(top = 7.dp).size(8.dp)
                .then(if (item.unread) Modifier.background(colors.primary, CircleShape) else Modifier))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                DeliveryHeading(item, bot)
                if (item.preview.isNotBlank()) Text(item.preview, color = colors.onSurfaceVariant,
                    fontSize = 13.sp, lineHeight = 17.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
        if (offset > 0) Box(Modifier.matchParentSize()) {
            Box(Modifier.width(84.dp).fillMaxHeight().offset { IntOffset(offset - tray.roundToInt(), 0) }
                .background(colors.primary).clickable(role = Role.Button, onClick = ::toggle),
                contentAlignment = Alignment.Center) {
                Icon(icon, label, tint = colors.onPrimary)
            }
        }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            DropdownMenuItem(text = { Text(label) }, leadingIcon = { Icon(icon, null) }, onClick = ::toggle)
        }
    }
}

@Composable
private fun DeliveryHeading(item: Delivery, bot: String?) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val whenText = item.delivered?.takeIf { it.epochSecond > 0 }?.let {
        runCatching {
            DateUtils.getRelativeTimeSpanString(it.toEpochMilli(), System.currentTimeMillis(),
                DateUtils.MINUTE_IN_MILLIS, DateUtils.FORMAT_ABBREV_RELATIVE).toString()
        }.getOrNull()
    }
    val running = item.row.activeResult
    val detail = if (running) "Running" else bot
    val large = LocalDensity.current.fontScale > 1.3f
    @Composable fun JobName(modifier: Modifier) {
        Text(item.title, modifier, color = MaterialTheme.colorScheme.onSurface,
            fontWeight = if (item.unread) FontWeight.SemiBold else FontWeight.Normal,
            fontSize = 17.sp, lineHeight = 22.sp, maxLines = if (large) 2 else 1, overflow = TextOverflow.Ellipsis)
    }
    if (large) JobName(Modifier)
    if (large && detail.isNullOrBlank() && whenText == null) return
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (!large) JobName(Modifier.weight(1f, fill = false))
            if (!detail.isNullOrBlank()) Text(detail, Modifier.widthIn(max = if (large) Dp.Unspecified else 86.dp),
                color = muted, fontSize = 11.sp, lineHeight = 14.sp,
                fontWeight = if (running) FontWeight.SemiBold else FontWeight.Normal,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (whenText != null) Text(whenText, Modifier.widthIn(max = 106.dp), color = muted,
            fontSize = 12.sp, lineHeight = 16.sp, maxLines = if (large) 2 else 1, overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"))
    }
}
