@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class, androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.hqbot.android

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable internal fun BotsPage(m: HqModel) {
    var query by rememberSaveable { mutableStateOf("") }
    var searching by rememberSaveable { mutableStateOf(false) }
    var addition by remember { mutableStateOf(false) }
    var addingLinked by rememberSaveable(m.account?.key) { mutableStateOf(false) }
    var sectionEditor by remember(m.account?.key) { mutableStateOf<SectionTarget?>(null) }
    var menu by remember { mutableStateOf<Bot?>(null) }
    var hidden by rememberSaveable { mutableStateOf(false) }
    var ordering by remember { mutableStateOf(false) }
    var options by remember { mutableStateOf<Pair<RosterOption, Bot?>?>(null) }
    var chatMenu by remember { mutableStateOf<ThreadRef?>(null) }
    var drawer by remember { mutableStateOf<Bot?>(null) }
    var showAll by remember { mutableStateOf(false) }
    var fromShortcuts by remember { mutableStateOf(false) }
    var revealed by remember { mutableStateOf("") }
    var filtering by remember { mutableStateOf(false) }
    var picking by remember { mutableStateOf<Boolean?>(null) }
    var activity by rememberSaveable { mutableStateOf(RosterActivity.ALL) }
    var show by rememberSaveable { mutableStateOf(RosterShow.ALL) }
    val action = m.resting(ActionPage.BOTS)
    val field = searching || query.isNotEmpty() || action == PageAction.SEARCH
    val listState = rememberLazyListState()
    val term = query.trim()
    LaunchedEffect(term, activity, show) {
        revealed = ""
        if (term.isNotEmpty() || activity != RosterActivity.ALL || show != RosterShow.ALL)
            listState.requestScrollToItem(0)
    }
    LaunchedEffect(listState.isScrollInProgress) { if (listState.isScrollInProgress) revealed = "" }
    fun chatsFor(bot: Bot, shortcutsOnly: Boolean = false) {
        fromShortcuts = shortcutsOnly
        showAll = false
        drawer = bot
        revealed = ""
    }
    val shortcuts = m.prefs.namesOf("botChatShortcuts").toSet()
    val pinned = botPins(m.bots, m.prefs)
    val excluded = hiddenBots(m.bots, m.prefs)
    val ordinary = m.ordinaryThreads
    val byBot = ordinary.filterNot { it.key in m.deletingKeys }.groupBy { it.profile }
    val tasks = m.taskLinks.rows.groupBy(ThreadRef::profile).mapValues { (_, chats) ->
        if (term.isBlank()) chats else chats.filter { it.title.contains(term, true) }
    }
    val previewSource = m.previewTransport()
    val marks = m.bots.filterNot { it.key in excluded }.mapNotNull(Bot::primaryMark)
    LaunchedEffect(previewSource, marks) {
        if (previewSource != null && marks.isNotEmpty()) m.requestBotPreviews(previewSource, marks)
    }
    val unreadBots by remember(m) {
        derivedStateOf { m.threads.filter { it.unread }.mapTo(hashSetOf()) { it.profile } }
    }
    val questionBots by remember(m) {
        derivedStateOf { m.chats.values.filter { it.questions.isNotEmpty() }.mapTo(hashSetOf()) { it.thread.profile } }
    }
    val runningBots by remember(m) {
        derivedStateOf { m.chats.values.filter { it.running }.mapTo(hashSetOf()) { it.thread.profile } }
    }
    val latest = m.bots.associate { bot ->
        val main = rosterChat(bot, byBot[bot.key].orEmpty(), m.deletingKeys)
        bot.key to if (m.engine == Engine.HERMES)
            m.botPreviews.show(bot, main, main?.let { m.chats[it.key] }) else main
    }
    val roster = orderedBots(m.bots.map(m::styled), m.prefs, latest)
    val editor = m.api?.takeIf { m.engine != Engine.OPENCLAW && !m.readOnly && !m.switching && m.currentGateway(it) }
    val members = roster.map(Bot::membership)
    val sections = remember(members, m.sectionDocument) {
        com.hqbot.android.botsections.botSections(members, m.sectionDocument)
    }
    val now = timeNow()
    val sectionNames = remember(sections) {
        sections.flatMap { row -> row.members.map { it to row.name } }.toMap()
    }
    val secondary = m.secondaryMatches(term).mapNotNull { group ->
        val keep = group.rows.filter { row ->
            show != RosterShow.ROOMS && activity.matches(
                row.recent?.working(null) == true, row.recent?.updated, now)
        }
        val rooms = if (show == RosterShow.BOTS || activity != RosterActivity.ALL) emptyList() else group.rooms
        if (keep.isEmpty() && rooms.isEmpty() && (show != RosterShow.ALL || activity != RosterActivity.ALL)) null
        else group.copy(rows = keep, rooms = rooms)
    }
    val rooms = if (show != RosterShow.BOTS && activity == RosterActivity.ALL && m.pages.any { it.id == "groups" })
        m.activeRooms.filter { it.title.contains(term, true) } else emptyList()
    val collapsedPrimary = m.together && query.isBlank() && m.account?.key in m.prefs.namesOf("collapsedGateways")
    val bots = roster.filter { bot ->
        show != RosterShow.ROOMS &&
            activity.matches(byBot[bot.key].orEmpty().any { !it.archived && it.working(m.chats[it.key]) },
                latest[bot.key]?.updated, now) &&
            (term.isBlank() || listOf(bot.key, bot.name, bot.description, sectionNames[bot.key].orEmpty(), latest[bot.key]?.preview.orEmpty())
                .any { it.contains(term, true) } || tasks[bot.key]?.isNotEmpty() == true)
    }
    val matchingChats = if (term.isEmpty() || show == RosterShow.ROOMS) emptyList() else ordinary.filter { thread ->
        thread.key !in m.deletingKeys && !thread.archived && !thread.hidden && !thread.fresh &&
            thread.profile !in excluded && activity.matches(thread.working(m.chats[thread.key]), thread.updated, now) &&
            listOf(thread.title, thread.preview, thread.project, m.drafts[thread.key]?.text.orEmpty()).any { it.contains(term, true) }
    }.sortedByDescending { it.updated }.take(40)
    val tops = pinned.mapNotNull { key -> bots.find { it.key == key && it.key !in excluded } }
    val faces = if (m.prefs.text("pinnedLook") == "rows" || term.isNotEmpty() ||
        androidx.compose.ui.platform.LocalDensity.current.fontScale >= 1.5f) emptyList() else tops.take(6)
    val faceOwners = faces.filter { bot ->
        !tasks[bot.key].isNullOrEmpty() ||
            byBot[bot.key].orEmpty().any { it.key in shortcuts && !it.archived && !it.hidden && !it.fresh }
    }
    val pinnedRows = tops.drop(faces.size)
    val other = bots.filter { it.key !in pinned && it.key !in excluded }
    val concealed = bots.filter { it.key in excluded }
    val homes = if (m.flatBots) emptyList() else sections.filter { it.id.isNotEmpty() }.map { it.name }.distinct()
    val counts = if (m.flatBots) mapOf("" to other.size) else roster.filterNot { it.key in pinned || it.key in excluded }
        .groupingBy { sectionNames[it.key]?.takeIf(homes::contains).orEmpty() }.eachCount()
    val narrowed = activity != RosterActivity.ALL || show != RosterShow.ALL || term.isNotEmpty()
    val links = linkedDirectory(m, term, homes, counts, pinnedRows.size, narrowed)
    val visibleLinks = links?.rows.orEmpty().filter {
        show != RosterShow.ROOMS && activity.matches(false, it.lastActive, now)
    }
    val linkedPins = visibleLinks.filter { it.row.pinned }
    val unpinnedLinks = visibleLinks.filterNot { it.row.pinned }
    Column(Modifier.fillMaxSize()) {
        Header("Bots", if (m.together) "All Gateways" else m.account!!.name, if (m.nav.stack.isNotEmpty() && m.nav.page != "conversation") m::back else null,
            onTitle = { m.navigate("gateway") }) {
            HeaderUsage(m, "bots", if (field) 1 else 2)
            Box(Modifier.controlPlate(m.prefs.optBoolean("contrast"))) {
                Row {
                    if (!field) ActionIcon("Search Bots", "search") { searching = true }
                    MenuButton("Bot actions") { close ->
                        @Composable fun option(label: String, icon: String, run: () -> Unit) {
                            DropdownMenuItem(text = { Text(label) }, leadingIcon = { HqIcon(icon) },
                                onClick = { close(); run() })
                        }
                        if (mainBotChoices(m.bots, m.prefs).isNotEmpty()) option("All Chats", "sessions") { showAll = true }
                        option("Filter and Sort", "settings") { filtering = true }
                        if (m.linked.available) {
                            option("Add Bots from gateways", "gateway") {
                                addingLinked = true
                                m.linked.read(chooser = true)
                            }
                        }
                        HorizontalDivider()
                        if (m.engine != Engine.OPENCLAW) {
                            if (m.online && !m.readOnly) option("New Bot", "bots") { addition = true }
                            if (editor != null) {
                                option("New Section", "folder") { sectionEditor = SectionTarget(editor, "create") }
                                option("Manage Sections", "settings") { sectionEditor = SectionTarget(editor, "manage") }
                            }
                            if (m.pages.any { it.id == "groups" }) {
                                if (m.online && !m.readOnly) option("New Group Chat", "group") {
                                    m.pendingRoom = ""; m.startGroup = true; m.navigate("groups")
                                }
                                option("Group Chats", "group") { m.navigate("groups") }
                            }
                        }
                        if (m.canStartChat()) {
                            option("New Chat", "edit") { m.composing = true }
                            option("Chat with…", "sessions") { picking = true }
                            option("Main Bot", "profile") { picking = false }
                        }
                        HorizontalDivider()
                        option("Reorder Bots", "edit") { ordering = true }
                        option("Refresh", "refresh", m::refresh)
                        option("Gateways", "gateway") { m.navigate("gateway") }
                    }
                }
            }
        }
        if (activity != RosterActivity.ALL || show != RosterShow.ALL) {
            InputChip(true, onClick = { show = RosterShow.ALL; activity = RosterActivity.ALL },
                label = { Text(listOfNotNull(show.title.takeIf { show != RosterShow.ALL },
                    activity.title.takeIf { activity != RosterActivity.ALL }).joinToString(" · ")) },
                modifier = Modifier.padding(horizontal = 18.dp).testTag("bots.filter-token"),
                trailingIcon = { Icon(Icons.Rounded.Close, "Clear Bot filters", Modifier.size(18.dp)) })
        }
        LazyColumn(Modifier.weight(1f).fillMaxWidth().testTag("bots.list")
            .pullToSearch(!searching) { searching = true }, state = listState, contentPadding = PaddingValues(bottom = 16.dp)) {
            if (m.together) item("active.gateway") { ActiveGatewayHeading(m, collapsedPrimary) }
            if (!collapsedPrimary) {
                fun LazyListScope.rows(members: List<Bot>, belowFace: Boolean = false) {
                    members.forEach { bot ->
                        item(key = "bot." + bot.key) {
                            BotSwipe(bot, revealed == bot.key, m.prefs.isMuted(bot.key, LocalMuteClock.current.now()),
                                reveal = { revealed = if (it) bot.key else "" },
                                chats = { chatsFor(bot) }, mute = { m.requestMute(bot.key) }, more = { menu = bot }) {
                                RosterRow(bot, latest[bot.key], m, bot.key in pinned,
                                    unread = bot.key in unreadBots,
                                    request = bot.key in questionBots,
                                    running = bot.key in runningBots) { menu = bot }
                            }
                        }
                        val linked = tasks[bot.key].orEmpty()
                        if (term.isEmpty() || linked.isNotEmpty()) underBot(m, bot, byBot[bot.key].orEmpty(),
                            if (term.isEmpty()) shortcuts else emptySet(),
                            menu = { chatMenu = it }, more = { chatsFor(it, true) },
                            linked = linked, explicitOnly = belowFace || term.isNotEmpty())
                    }
                }
                fun LazyListScope.merged(local: List<Bot>, linked: List<com.hqbot.android.linked.LinkedRow>) {
                    var offset = 0
                    linked.forEachIndexed { index, row ->
                        val end = if (narrowed) local.size else (row.position - index).coerceIn(offset, local.size)
                        if (offset < end) rows(local.subList(offset, end))
                        linkedRows(links, listOf(row))
                        offset = end
                    }
                    if (offset < local.size) rows(local.subList(offset, local.size))
                }
                if (faces.isNotEmpty()) item {
                    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(top = 39.dp, bottom = 17.dp, start = 14.dp, end = 14.dp),
                        horizontalArrangement = Arrangement.spacedBy(if (faces.size < 3) 44.dp else 16.dp, Alignment.CenterHorizontally)) {
                        faces.forEach { bot ->
                            Column(Modifier.width(88.dp).testTag("bot.face." + bot.key).combinedClickable(role = Role.Button,
                                onClick = { m.openBot(bot) }, onLongClick = { menu = bot }),
                                horizontalAlignment = Alignment.CenterHorizontally) {
                                Box {
                                    Face(bot, 74.dp)
                                    val unread = bot.key in unreadBots
                                    val silent = m.prefs.isMuted(bot.key, LocalMuteClock.current.now())
                                    if (unread || silent) Row(Modifier.align(Alignment.TopEnd),
                                        verticalAlignment = Alignment.CenterVertically) {
                                        if (silent) Icon(Icons.Rounded.NotificationsOff, "Alerts muted",
                                            Modifier.size(16.dp), tint = muted)
                                        if (unread) Box(Modifier.size(10.dp).background(if (silent) muted else accent, CircleShape)
                                            .semantics { contentDescription = "Unread" })
                                    }
                                }
                                Text(bot.name, Modifier.padding(top = 6.dp), fontWeight = FontWeight.Medium,
                                    fontSize = 14.sp, maxLines = 2, overflow = TextOverflow.Ellipsis,
                                    textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                            }
                        }
                    }
                }
                rows(faceOwners, belowFace = true)
                if (faces.isNotEmpty() && pinnedRows.isNotEmpty() || linkedPins.isNotEmpty()) item { Section("Pinned") }
                merged(pinnedRows, linkedPins)
                if (m.flatBots) merged(other, unpinnedLinks)
                else {
                    val visible = other.associateBy(Bot::key)
                    val collapsedIds = m.prefs.namesOf("collapsed")
                    for (row in sections) {
                        val listed = row.members.mapNotNull(visible::get)
                        val linkedHere = unpinnedLinks.filter { it.section == (if (row.id.isEmpty()) "" else row.name) }
                        val normal = activity == RosterActivity.ALL && show != RosterShow.ROOMS && term.isEmpty()
                        if (listed.isEmpty() && linkedHere.isEmpty() && (!normal || row.id.isEmpty() || row.members.isNotEmpty())) continue
                        val collapsed = term.isEmpty() && (row.collapseKey in collapsedIds || row.name in collapsedIds)
                        item("section." + row.id) {
                            val manage = if (editor != null && row.id.isNotEmpty()) {
                                { sectionEditor = SectionTarget(editor, "manage", section = row.id) }
                            } else null
                            RosterSectionHeading(m, row, collapsed, manage)
                        }
                        if (!collapsed) merged(listed, linkedHere)
                    }
                }
                if (concealed.isNotEmpty()) {
                    item { LinkRow("Hidden · " + concealed.size, onClick = { hidden = !hidden }) }
                    if (hidden || query.isNotBlank()) items(concealed, key = Bot::key) { bot ->
                        RosterRow(bot, latest[bot.key], m, bot.key in pinned,
                            unread = bot.key in unreadBots,
                            request = bot.key in questionBots,
                            running = bot.key in runningBots) { menu = bot }
                    }
                }
                if (matchingChats.isNotEmpty()) item { Section("Chats") }
                items(matchingChats, key = { "match." + it.key }) { thread ->
                    ChatRow(m, thread, { m.open(thread) }, { chatMenu = thread })
                }
                if (rooms.isNotEmpty()) item { Section("Group Chats") }
                items(rooms, key = { "primary.room." + it.key }) { room ->
                    LinkRow(room.title, "group", onClick = { m.openRoom(room.key) })
                }
            }
            secondaryGateways(m, secondary, query.isNotBlank())
            if (bots.isEmpty() && visibleLinks.isEmpty() && matchingChats.isEmpty() && secondary.isEmpty() && rooms.isEmpty() && !m.refreshing && !collapsedPrimary) item {
                if (activity != RosterActivity.ALL || show != RosterShow.ALL)
                    EmptyState("No matches", "Try another activity or roster filter.", "Clear filters") {
                        activity = RosterActivity.ALL; show = RosterShow.ALL
                    }
                else
                EmptyState(if (query.isNotBlank()) "No matching Bots" else "No Bots yet",
                    if (query.isNotBlank()) "Try a name or handle." else "Check the connection or select another gateway.", "Gateways") { m.navigate("gateway") }
            }
        }
        if (field) PageSearchBar(m, "Search Bots", query, { query = it }, searching, { searching = false; query = "" },
            onSubmit = {
                val first = (tops + other + concealed).firstOrNull()
                when {
                    first != null -> m.openBot(first)
                    matchingChats.isNotEmpty() -> m.open(matchingChats.first())
                    rooms.isNotEmpty() -> m.openRoom(rooms.first().key)
                }
            })
        else if (action == PageAction.CHAT) PageChatButton(ActionPage.BOTS, m)
    }
    if (filtering) RosterFilters(m, show, activity, hidden,
        setShow = { show = it; if (it == RosterShow.ROOMS) activity = RosterActivity.ALL },
        setActivity = { activity = it; if (it != RosterActivity.ALL && show == RosterShow.ROOMS) show = RosterShow.ALL },
        order = { ordering = true }, options = { options = it to null },
        toggleHidden = { hidden = !hidden }, close = { filtering = false })
    picking?.let { open -> MainBotPicker(m, open) { picking = null } }
    if (showAll) ChatDrawer(m, ThreadRef("", "", ""), false, allBots = true) { showAll = false }
    options?.let { (option, target) -> RosterPicker(m, option, target) { options = null } }
    chatMenu?.let { thread -> ChatOptions(m, thread) { chatMenu = null } }
    drawer?.let { bot ->
        ChatDrawer(m, ThreadRef(bot.key, "", ""), false, fromBots = fromShortcuts) { drawer = null }
    }
    if (addingLinked) links?.Manage { addingLinked = false }
    sectionEditor?.let { target ->
        RosterSectionEditor(m, target, members) { sectionEditor = null }
    }
    if (ordering) OrderBots(m, roster, pinned) { ordering = false }
    if (addition) NewBot(m) { addition = false }
    menu?.let { bot ->
        WorkspaceSheet(onDismissRequest = { menu = null }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Section(bot.name)
                LinkRow("Bot Info", "profile", onClick = { menu = null; m.openBot(bot); m.navigate("bot-info") })
                LinkRow("Chats", "sessions", onClick = { menu = null; chatsFor(bot) })
                if (m.canStartChat() && bot.key !in excluded) {
                    LinkRow("New Chat", "edit", onClick = { menu = null; m.newChat(bot) })
                    if (mainBot(m.bots, m.prefs, m.engine)?.key != bot.key)
                        LinkRow("Set as Main Bot", "bots", onClick = {
                            menu = null
                            if (mainBotChoices(m.bots, m.prefs).any { it.key == bot.key }) m.set(MAIN_CHAT_BOT, bot.key)
                        })
                }
                LinkRow(if (bot.key in pinned) "Unpin Bot" else "Pin Bot", "pin", onClick = {
                    m.set("botPins", org.json.JSONArray(if (bot.key in pinned) pinned - bot.key else pinned + bot.key)); menu = null
                })
                if (editor != null) LinkRow("Move to Section", "folder", onClick = {
                    menu = null
                    sectionEditor = SectionTarget(editor, "move", profile = bot.key)
                })
                LinkRow("Chats Under This Bot", "sessions", ChatsUnder.forBot(m.prefs, bot.key).title, {
                    menu = null
                    options = RosterOption.CHATS to bot
                })
                LinkRow(if (m.prefs.isMuted(bot.key)) "Unmute" else "Mute alerts", "notifications",
                    onClick = { m.requestMute(bot.key); menu = null })
                LinkRow(if (bot.key in excluded) "Show in Bots" else "Hide from Bots", "bots",
                    onClick = { m.set("hiddenBots", org.json.JSONArray(if (bot.key in excluded) excluded - bot.key else excluded + bot.key)); menu = null })
                if (m.nav.page == "bots" && m.origin == null && m.pages.any { it.id == "profiles" } && m.engine != Engine.OPENCLAW &&
                    !m.readOnly && m.online && !m.changing && !m.switching) {
                    LinkRow("Duplicate Bot", "profiles", onClick = {
                        menu = null
                        m.reviewBotProfile(bot.key, deleting = false)
                    })
                    if (!bot.isDefault && bot.key != "default") {
                        CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.error) {
                            LinkRow("Delete Bot", detail = "Review before deleting", onClick = {
                                menu = null
                                m.reviewBotProfile(bot.key, deleting = true)
                            }, trailing = { Icon(Icons.Rounded.DeleteOutline, null) })
                        }
                    }
                }
                Spacer(Modifier.height(12.dp))
            }
        }
    }
}

@Composable private fun RosterRow(
    bot: Bot, thread: ThreadRef?, m: HqModel, pinned: Boolean,
    unread: Boolean, request: Boolean, running: Boolean, menu: () -> Unit,
) {
    val silent = m.prefs.isMuted(bot.key, LocalMuteClock.current.now())
    val large = androidx.compose.ui.platform.LocalDensity.current.fontScale >= 1.4f
    val draft = m.drafts[thread?.key]?.text?.takeIf { it.isNotBlank() }
    val use = m.screens.active(bot.key)
    val preview = when {
        request -> "Waiting for your answer"
        use != null -> use.detail
        draft != null -> "Draft · $draft"
        else -> thread?.preview?.takeIf { it.isNotBlank() } ?: bot.description
    }
    val spacing = LocalRowSpacing.current
    val gap = spacing.padding
    val stamp = timeLabel(thread?.updated ?: 0L)
    @Composable fun marks() {
        if (silent) Icon(Icons.Rounded.NotificationsOff, "Alerts muted", Modifier.size(16.dp), tint = muted)
        if (pinned) Icon(Icons.Rounded.PushPin, "Pinned Bot", Modifier.size(15.dp), tint = muted)
        if (unread) Box(Modifier.size(9.dp).background(if (silent) muted else accent, CircleShape)
            .semantics { contentDescription = "Unread" })
    }
    Row(Modifier.fillMaxWidth().screenCard().combinedClickable(role = Role.Button, onClick = { m.openBot(bot) }, onLongClick = menu)
        .heightIn(min = (60 + gap * 2).dp).padding(horizontal = 20.dp, vertical = gap.dp),
        verticalAlignment = Alignment.CenterVertically) {
        ActivityFace(bot, running, 53.dp)
        Spacer(Modifier.width(11.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(bot.name, Modifier.weight(1f), fontWeight = FontWeight.Medium, fontSize = 17.sp,
                    lineHeight = 22.sp, letterSpacing = (-.15).sp, maxLines = if (large) 3 else 1, overflow = TextOverflow.Ellipsis)
                if (!large && stamp.isNotBlank()) Text(stamp, color = if (unread && !silent) accent else muted, fontSize = 13.sp)
            }
            if (preview.isNotBlank() || pinned || silent || unread) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    if (preview.isBlank()) Spacer(Modifier.weight(1f)) else Text(preview, Modifier.weight(1f),
                        color = if (draft != null || request || use != null) accent else muted,
                        fontSize = if (spacing == RowSpacing.Compact) 14.sp else 15.sp, lineHeight = 20.sp,
                        maxLines = if (large) 3 else 1,
                        letterSpacing = 0.sp, overflow = TextOverflow.Ellipsis)
                    if (!large) Row(Modifier.heightIn(min = 20.dp), horizontalArrangement = Arrangement.spacedBy(5.dp),
                        verticalAlignment = Alignment.CenterVertically) { marks() }
                }
            }
            if (large && (stamp.isNotEmpty() || pinned || silent || unread))
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (stamp.isNotEmpty()) Text(stamp, color = muted, fontSize = 13.sp)
                    marks()
                }
        }
    }
}

@Composable internal fun ProfileList(m: HqModel) {
    var adding by remember { mutableStateOf(false) }
    LazyColumn(Modifier.fillMaxWidth()) {
        if (m.engine != Engine.OPENCLAW) item {
            Column {
                LinkRow("New Bot", "add", onClick = { adding = true })
                LinkRow("Manage profiles", "profiles", "Templates, transfer, rename and delete", { m.navigate("profile-manager") })
                LinkRow("Compare Bots", "bots", "Models, skills, tools and project folders", { m.navigate("compare-bots") })
            }
        }
        items(m.bots, key = Bot::key) { bot ->
            LinkRow(m.styled(bot).name, "profile", "@" + bot.key + " · " + bot.model, {
                m.openBot(bot); m.navigate("bot-info")
            })
        }
    }
    if (adding) NewBot(m) { adding = false }
}

@Composable private fun NewBot(m: HqModel, close: () -> Unit) {
    var handle by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var description by remember { mutableStateOf("") }
    AlertDialog(onDismissRequest = close, title = { Text("New Bot") }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Create a Bot on " + m.account!!.name + ". Other devices can see it.")
            Input("Handle", handle) { handle = it }
            Input("Display name on this device", name) { name = it }
            Input("Description", description) { description = it }
        }
    }, confirmButton = { TextButton({ m.createBot(handle, name, description); close() },
        enabled = handle.isNotBlank() && m.online) { Text("Create Bot") } },
        dismissButton = { TextButton(close) { Text("Cancel") } })
}

@Composable internal fun NewChatSheet(m: HqModel, project: String = "", cwd: String = "",
                                      fromSessions: Boolean = false, filter: String = "", close: () -> Unit) {
    val roster = shortcutRoster(m.bots, m.prefs)
    val ask = fromSessions && project.isEmpty() && m.engine != Engine.OPENCLAW && m.prefs.optBoolean(ASK_PROJECT)
    val preselected = roster.singleOrNull { it.key == filter }
    var selected by remember(m.account?.key, filter) { mutableStateOf(preselected?.key) }
    val chosen = roster.singleOrNull { it.key == selected }
    if (!ask && preselected != null) {
        LaunchedEffect(preselected.key) { close(); m.newChat(preselected, project, cwd) }
        return
    }
    WorkspaceSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        if (ask && chosen != null) {
            NewChatProject(m, chosen, { selected = null }, close)
            return@WorkspaceSheet
        }
        Section(if (project.isEmpty()) "Choose a Bot" else "New chat in $project")
        if (roster.isEmpty()) Text("No visible Bots", Modifier.padding(20.dp), color = muted)
        LazyColumn(Modifier.fillMaxWidth().padding(bottom = 22.dp)) {
            items(roster, key = Bot::key) { raw ->
                val bot = m.styled(raw)
                Row(Modifier.fillMaxWidth().clickable {
                    if (ask) selected = raw.key else { close(); m.newChat(bot, project, cwd) }
                }
                    .padding(horizontal = 22.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Face(bot, 40.dp)
                    Column(Modifier.padding(start = 12.dp)) {
                        Text(bot.name, fontWeight = FontWeight.SemiBold)
                        val caption = if (ask && m.prefs.text(LAST_BOT) == bot.key) "Last used" else bot.model.ifBlank { "@" + bot.key }
                        Text(caption, color = muted, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        }
    }
}

@Composable internal fun SessionsPage(
    m: HqModel, offerDraft: Boolean = false, onOffered: () -> Unit = {},
) {
    val clock = LocalListClock.current
    var projectView by rememberSaveable { mutableStateOf(false) }
    var selectedProject by rememberSaveable { mutableStateOf("") }
    var searching by rememberSaveable { mutableStateOf(false) }
    var collapsed by rememberSaveable { mutableStateOf(emptyList<String>()) }
    val action = m.resting(ActionPage.SESSIONS)
    LaunchedEffect(m.keyboard.focus) {
        if (m.keyboard.focus?.target == KeyIntent.SESSIONS && m.nav.page == "sessions") {
            projectView = false
            selectedProject = ""
            searching = true
        }
    }
    var query by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableStateOf("All") }
    var botFilter by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(offerDraft, m.link, m.switching, m.inForeground) {
        if (offerDraft && m.online && !m.switching && m.inForeground && m.nav.page == "sessions" &&
            m.nav.stack.isEmpty()) {
            onOffered()
            if (!projectView && query.isEmpty() && !searching && filter == "All" && m.keyboard.focus == null &&
                !m.composing && m.share == null && m.entry.isEmpty() && m.pendingPicker == null) m.startSession(botFilter)
        }
    }
    val field = searching || query.isNotEmpty() || action == PageAction.SEARCH
    var filterSheet by remember { mutableStateOf(false) }
    var chooseBot by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf<ThreadRef?>(null) }
    var remoteIds by remember { mutableStateOf(emptySet<String>()) }
    val transport = m.api
    val claw = m.engine == Engine.OPENCLAW
    val canCreate = if (claw) m.canStartChat() && (transport as? ClawGateway)?.can("sessions.create") == true else !m.readOnly
    var remoteClaw by remember(transport, query) { mutableStateOf(emptyList<ThreadRef>()) }
    var archivedRows by remember(transport) { mutableStateOf(emptyList<ThreadRef>()) }
    var archivedOffsets by remember(transport) { mutableStateOf<Map<String, Int>>(emptyMap()) }
    var loadingArchived by remember { mutableStateOf(false) }
    var archivedError by remember { mutableStateOf("") }
    var archivedJob by remember { mutableStateOf<kotlinx.coroutines.Job?>(null) }
    var archivedGen by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()
    val chatScroll = rememberLazyListState()
    val projectScroll = rememberLazyListState()
    val detailScroll = rememberLazyListState()
    DisposableEffect(Unit) {
        onDispose {
            archivedJob?.cancel()
            archivedJob = null
            archivedGen++
        }
    }
    LaunchedEffect(filter, transport, m.online) {
        archivedJob?.cancel()
        archivedJob = null
        val gen = ++archivedGen
        archivedError = ""
        if (filter != "Archived" || transport == null || transport.demo || !m.online) {
            loadingArchived = false
            if (filter != "Archived") {
                archivedRows = emptyList()
                archivedOffsets = emptyMap()
            }
            return@LaunchedEffect
        }
        loadingArchived = true
        try {
            val (rows, next) = transport.archivedPage()
            if (archivedGen != gen) return@LaunchedEffect
            archivedRows = rows
            archivedOffsets = next
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            if (archivedGen == gen) archivedError = e.notice()
        } finally {
            if (archivedGen == gen) loadingArchived = false
        }
    }
    LaunchedEffect(query, transport, projectView) {
        remoteIds = emptySet()
        remoteClaw = emptyList()
        val term = query.trim()
        if (term.length < 3 || transport == null || transport.demo || projectView) return@LaunchedEffect
        delay(400)
        try {
            when {
                m.engine == Engine.HERMES -> {
                    val response = transport.request("/api/sessions/search?q=" + encode(term) + "&limit=80")
                    remoteIds = response.rows("results").map {
                        threadKey(it.text("profile", "profile_name").ifBlank { transport.profile }, it.text("session_id", "id"))
                    }.toSet()
                }
                transport is ClawGateway -> remoteClaw = transport.search(term)
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) { /* A local title match stays available without the search index. */ }
    }
    val ordinary = m.directoryThreads
    val now = if (claw) sessionTime(ordinary) else 0L
    val localByKey = ordinary.associateBy(ThreadRef::key)
    val baseThreads = if (filter == "Archived" && transport != null && !transport.demo) {
        val remoteArchived = archivedRows.filter { localByKey[it.key]?.archived != false && it.key !in m.taskLinks.excluded }
        (ordinary.filter { it.archived } + remoteArchived).distinctBy(ThreadRef::key)
    } else ordinary
    val term = query.trim()
    val remoteByKey = if (term.length >= 3 && transport is ClawGateway && filter != "Archived") {
        remoteClaw.associateBy(ThreadRef::key)
    } else emptyMap()
    val searchable = if (remoteByKey.isEmpty()) baseThreads else {
        val updated = baseThreads.map { row ->
            val hit = remoteByKey[row.key]
            if (hit != null && hit.preview.isNotBlank()) row.copy(preview = hit.preview) else row
        }
        val extra = remoteClaw.filter { it.key !in localByKey && !it.archived && it.key !in m.taskLinks.excluded }
        updated + extra
    }
    val searchBots = if (claw && term.isNotEmpty()) m.bots.map(m::styled).associateBy(Bot::key) else emptyMap()
    val visible = searchable.filter { thread ->
        thread.key !in m.deletingKeys && (!thread.hidden || m.chats[thread.key]?.questions?.isNotEmpty() == true) &&
            (claw || projectView || query.isNotBlank() || filter !in listOf("All", "Pinned") ||
                m.projectFor(thread)?.keepChats != true || m.chats[thread.key]?.questions?.isNotEmpty() == true) &&
            (claw || thread.archived == (filter == "Archived")) &&
            (botFilter.isBlank() || thread.profile == botFilter) &&
            (query.isBlank() || thread.key in remoteIds || thread.key in remoteByKey ||
                (claw && thread.clawMatch(term, searchBots[thread.profile])) ||
                listOf(thread.title, thread.preview, thread.project, thread.profile, m.drafts[thread.key]?.text.orEmpty()).any { it.contains(query, true) } ||
                m.chats[thread.key]?.rows?.any { it.text.contains(query, true) } == true) &&
            when {
                claw -> thread.clawFilter(filter, now, m.chats[thread.key], m.online, m.isPinned(thread))
                filter == "Unread" -> thread.unread
                filter == "Pinned" -> m.isPinned(thread)
                filter == "Working" -> thread.working(m.chats[thread.key])
                filter == "Needs You" -> thread.needsAnswer(m.chats[thread.key])
                else -> true
            }
    }.let { if (m.prefs.optBoolean("oldest")) it.sortedBy(ThreadRef::updated) else it.sortedByDescending(ThreadRef::updated) }
    val inSearch = searching || query.isNotBlank()
    val sections = if (claw) clawSessionGroups(visible, m.bots, now, collapsed, inSearch || filter != "All",
        needs = { it.needsAnswer(m.chats[it.key]) }, pinned = m::isPinned) else emptyList()
    val project = selectedProject.takeIf { projectView && it.isNotBlank() }
    val showProjects = projectView && m.engine != Engine.OPENCLAW && transport != null && m.online
    val dispatcher = androidx.activity.compose.LocalOnBackPressedDispatcherOwner.current?.onBackPressedDispatcher
    BackHandler(projectView) { if (project != null && !showProjects) selectedProject = "" else projectView = false }
    val directory = SessionDirectory(query, botFilter, filter, clear = { query = ""; searching = false },
        open = { searching = true }) { submit ->
        when {
            field -> PageSearchBar(m, "Search conversations", query, { query = it }, searching,
                onCancel = { searching = false; query = "" }, shortcut = KeyIntent.SESSIONS, onSubmit = submit,
                leading = { ActionIcon("Filter and Sort", Icons.Rounded.Tune) { filterSheet = true } })
            action == PageAction.CHAT -> PageChatButton(ActionPage.SESSIONS, m)
        }
    }
    LaunchedEffect(query, filter, botFilter) {
        if (query.isNotEmpty() || filter != "All" || botFilter.isNotEmpty()) chatScroll.requestScrollToItem(0)
    }
    val sessionHeader: @Composable (@Composable () -> Unit) -> Unit = { projectActions ->
        Header(if (showProjects) "Sessions" else project ?: "Sessions", m.account!!.name,
            if (projectView && !showProjects) ({ dispatcher?.onBackPressed() ?: run { projectView = false } })
            else if (m.nav.stack.isNotEmpty() && m.nav.page != "conversation") m::back else null,
            onTitle = { m.navigate("gateway") }) {
            if (!projectView && project == null) {
                val controls = (if (field) 0 else 2) + (if (m.readOnly) 0 else 1)
                HeaderUsage(m, "sessions", controlsAfter = controls)
            }
            projectActions()
            if (!field) {
                ActionIcon("Search conversations", "search") { searching = true }
                ActionIcon("Filter and Sort", Icons.Rounded.Tune) { filterSheet = true }
            }
            if (canCreate) PlateButton(m.prefs.optBoolean("contrast")) {
                ActionIcon("New Chat", "edit") {
                    if (project != null || !m.startSession(botFilter)) chooseBot = true
                }
            }
        }
        if (claw) Segments(listOf("Active", "Archived"), if (filter == "Archived") 1 else 0) {
            filter = if (it == 1) "Archived" else "All"
        } else if (project == null || showProjects) Segments(listOf("Chats", "Projects"), if (projectView) 1 else 0) {
            projectView = it == 1
            selectedProject = ""
        }
        SessionFilterStrip(m.bots.find { it.key == botFilter }?.let { m.styled(it).name } ?: botFilter,
            if (claw && filter == "Archived") "All" else filter) {
            botFilter = ""
            if (!claw || filter != "Archived") filter = "All"
        }
    }
    Column(Modifier.fillMaxSize()) {
        if (showProjects && transport != null) {
            CompositionLocalProvider(LocalSessionDirectory provides directory) {
                ProjectHost(m, transport, directoryHeader = sessionHeader)
            }
            return@Column
        }
        sessionHeader { }
        LazyColumn(modifier = Modifier.weight(1f).pullToSearch(!searching) { searching = true }.testTag("sessions.directory"), state = when { project != null -> detailScroll; projectView -> projectScroll; else -> chatScroll },
            contentPadding = PaddingValues(bottom = 8.dp)) {
            fun LazyListScope.list(threads: List<ThreadRef>, inPinned: Boolean = false, underYesterday: Boolean = false,
                                   hero: Boolean = false) {
                items(threads, key = ThreadRef::key) { row ->
                    ChatRow(m, row, { if (row.archived) menu = row else m.open(row) }, { menu = row }, inPinned, underYesterday,
                        hero = hero, showOwner = botFilter.isEmpty() && m.bots.size > 1)
                }
            }
            val waiting = m.unconfirmed.values.count { m.sending[it.thread.key] != true }
            if (waiting > 0 && !projectView && query.isEmpty() && (!claw || filter == "All" && botFilter.isEmpty())) item {
                LinkRow("Unconfirmed messages", "notifications", "$waiting to review", { m.navigate("unconfirmed") })
            }
            if (visible.isEmpty() && !m.refreshing && !loadingArchived && archivedError.isEmpty()) item { EmptyState(
                if (query.isNotEmpty() || filter != "All" || botFilter.isNotEmpty()) "No matching chats" else "No chats here yet",
                if (canCreate) "Try a different filter or start a conversation." else "Try a different filter.",
                if (canCreate) "New Chat" else "") {
                    if (project != null || !m.startSession(botFilter)) chooseBot = true
                }
            }
            if (projectView && project == null) {
                val folders = visible.filter { it.project.isNotBlank() }.groupBy { it.project }
                if (folders.isEmpty() && visible.isNotEmpty()) item { EmptyState("No projects yet", "Chats with a project will be grouped here.") }
                folders.forEach { (folder, entries) ->
                    item { LinkRow(folder, "projects", entries.size.toString() + if (entries.size == 1) " chat" else " chats",
                        onClick = { selectedProject = folder }) }
                }
                val loose = visible.filter { it.project.isEmpty() }
                if (loose.isNotEmpty()) { item { Section("Other chats") }; list(loose) }
            } else if (claw) {
                sections.forEach { group ->
                    val id = group.section.name
                    if (group.title.isNotEmpty()) item("heading.claw." + id) {
                        ClawSessionHeading(group) {
                            collapsed = if (id in collapsed) collapsed - id else collapsed + id
                        }
                    }
                    if (!group.folded) list(group.rows, inPinned = group.section == ClawSessionSection.PINNED, hero = group.hero)
                }
                if (transport is ClawGateway && !m.refreshing && sections.offersShortcuts(botFilter, inSearch, filter)) {
                    item("claw.foot") {
                        ClawSessionFoot(m, transport, sections.any { it.section == ClawSessionSection.MESSAGES }) { chooseBot = true }
                    }
                }
            } else {
                val groups = visible.filter { project == null || it.project == project }.groupBy { row ->
                    when {
                        row.needsAnswer(m.chats[row.key]) -> "Needs You"
                        row.working(m.chats[row.key]) -> "Working"
                        m.isPinned(row) -> "Pinned"
                        else -> clock.group(row.updated)
                    }
                }
                for (name in listOf("Needs You", "Working", "Pinned", "Today", "Yesterday", "This Week", "Older")) {
                    groups[name]?.let { rows ->
                        val folded = name in collapsed && query.isBlank()
                        item("heading." + name) {
                            SessionHeading(name, rows.size, folded) {
                                collapsed = if (folded) collapsed - name else (collapsed + name).distinct()
                            }
                        }
                        if (!folded) list(rows, inPinned = name == "Pinned", underYesterday = name == "Yesterday" && !searching)
                    }
                }
            }
            if (filter == "Archived" && transport != null && !transport.demo) {
                if (loadingArchived) item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
                if (archivedError.isNotEmpty()) item {
                    Text(archivedError, Modifier.padding(horizontal = 20.dp, vertical = 8.dp), color = MaterialTheme.colorScheme.error)
                }
                if (archivedOffsets.isNotEmpty() && !loadingArchived) item {
                    TextButton({
                        archivedJob?.cancel()
                        val gen = ++archivedGen
                        val currentOffsets = archivedOffsets
                        loadingArchived = true
                        archivedError = ""
                        archivedJob = scope.launch {
                            try {
                                val (more, next) = transport.archivedPage(currentOffsets)
                                if (archivedGen == gen) {
                                    archivedRows = (archivedRows + more).distinctBy(ThreadRef::key)
                                    archivedOffsets = next
                                }
                            } catch (e: kotlinx.coroutines.CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                if (archivedGen == gen) archivedError = e.notice()
                            } finally {
                                if (archivedGen == gen) {
                                    loadingArchived = false
                                    archivedJob = null
                                }
                            }
                        }
                    }, Modifier.fillMaxWidth()) { Text("Load more archived") }
                }
            }
        }
        directory.bar {
            visible.firstOrNull { project == null || it.project == project }?.let {
                if (it.archived) menu = it else m.open(it)
            }
        }
    }
    if (chooseBot) NewChatSheet(m, project.orEmpty(), visible.firstOrNull { it.project == project }?.cwd.orEmpty(),
        fromSessions = true, filter = botFilter) { chooseBot = false }
    if (filterSheet) WorkspaceSheet(onDismissRequest = { filterSheet = false }) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 20.dp)) {
            Section("Filter and Sort")
            val filters = listOf("All", "Unread", "Pinned", "Working", "Needs You", "Archived")
            filters.forEach { option ->
                LinkRow(option, onClick = { filter = option; filterSheet = false },
                    trailing = { if (option == filter) Icon(Icons.Rounded.Check, "Selected") })
            }
            val readable = if (claw) m.ordinaryThreads else m.threads
            if (readable.any { it.unread && !it.archived && !it.fresh })
                LinkRow("Mark all as read", "sessions", "All chats on " + m.account!!.name,
                    { filterSheet = false; m.markRead(readable.filter { it.unread }, false) })
            LinkRow("Oldest first", onClick = { m.set("oldest", !m.prefs.optBoolean("oldest")) },
                trailing = { Switch(m.prefs.optBoolean("oldest"), { m.set("oldest", it) }) })
            Section("Bot")
            LinkRow("All Bots", onClick = { botFilter = ""; filterSheet = false })
            m.bots.forEach { bot -> LinkRow(m.styled(bot).name, onClick = { botFilter = bot.key; filterSheet = false },
                trailing = { if (bot.key == botFilter) Icon(Icons.Rounded.Check, "Selected") }) }
        }
    }
    menu?.let { ChatOptions(m, it) { menu = null } }
}

internal fun HqModel.isPinned(thread: ThreadRef): Boolean {
    val pins = prefs.child("chatPins")
    return if (pins.has(thread.key) && !pins.isNull(thread.key)) pins.optBoolean(thread.key) else thread.pinned
}

@Composable internal fun ChatRow(m: HqModel, thread: ThreadRef, open: () -> Unit, menu: () -> Unit,
                                 inPinned: Boolean = false, underYesterday: Boolean = false, inDrawer: Boolean = false,
                                 hero: Boolean = false, showOwner: Boolean = true) {
    val bot = m.bots.firstOrNull { it.key == thread.profile }?.let(m::styled) ?: Bot(thread.profile, thread.profile)
    val draft = m.drafts[thread.key]
    val preview = when {
        draft?.canSend == true -> "Draft · " + draft.text.ifEmpty { "Attachment" }
        m.chats[thread.key]?.questions?.isNotEmpty() == true -> "Review request"
        else -> thread.preview
    }
    val showing = m.nav.page == "conversation" && m.selected?.key == thread.key
    val focus = if (showing) Modifier.background(accent.copy(alpha = .12f)).semantics { selected = true } else Modifier
    val claw = m.engine == Engine.OPENCLAW
    val main = claw && !thread.fresh && thread.sid == bot.primaryChat
    val state = if (claw) thread.clawState(m.chats[thread.key], m.online) else ""
    if (hero && main) {
        ClawMainCard(bot, preview, timeLabel(thread.updated), state, thread.unread, focus, open, menu)
        return
    }
    val title = when {
        main -> bot.name + " · Main chat"
        claw -> thread.clawTitle(thread.title, main = false)
        else -> thread.title
    }
    val detail = if (claw) listOf(state, thread.savedInfo.codingPlace(), preview)
        .filter(String::isNotBlank).joinToString(" · ") else preview
    Row(Modifier.fillMaxWidth().then(focus).combinedClickable(role = Role.Button, onClick = open,
            onLongClick = if (thread.planChat == null) menu else null)
        .heightIn(min = if (inDrawer) 60.dp else 66.dp).padding(start = 20.dp, end = 18.dp, top = 9.dp, bottom = 9.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Box {
            if (!inDrawer && claw) ClawPortrait(thread, bot, showOwner)
            else if (!inDrawer) Face(bot, 37.dp, Modifier.semantics { contentDescription = bot.name })
            if (thread.unread) Box(Modifier.offset(x = if (inDrawer) 0.dp else (-12).dp, y = if (inDrawer) 0.dp else 12.dp).size(8.dp)
                .background(accent, CircleShape).semantics { contentDescription = "Unread" })
            else if (inDrawer) Spacer(Modifier.width(8.dp))
        }
        Spacer(Modifier.width(if (inDrawer) 8.dp else 12.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(title, Modifier.weight(1f), fontWeight = FontWeight.Medium,
                    fontSize = 16.sp, letterSpacing = (-.15).sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (!inPinned && m.isPinned(thread)) HqIcon("pin", 15.dp, modifier = Modifier.padding(start = 5.dp))
                Spacer(Modifier.width(8.dp))
                Text(timeLabel(thread.updated, underYesterday), fontSize = 12.sp, color = if (inDrawer && thread.unread) accent else muted)
            }
            Text(detail.ifBlank { bot.name }, color = if (draft?.canSend == true) accent else muted,
                fontSize = 14.sp, letterSpacing = 0.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable internal fun ChatOptions(m: HqModel, thread: ThreadRef, naming: Boolean = false, close: () -> Unit) {
    DisposableEffect(m) {
        m.chatMenuVisible = true
        onDispose { m.chatMenuVisible = false }
    }
    var action by remember { mutableStateOf(if (naming) "rename" else "") }
    var title by remember { mutableStateOf(if (thread.fresh) m.drafts[thread.key]?.title.orEmpty() else thread.title) }
    when (action) {
        "info" -> SessionInfoHost(m, thread, listed = true, close = close)
        "delete" -> Confirm("Delete this chat and its draft?", "The unsent draft and messages in “" + thread.title + "” will be removed when Undo expires.",
            "Delete", close, true) { m.deleteAfterUndo(thread) }
        "rename" -> AlertDialog(onDismissRequest = close, title = { Text("Name Chat") }, text = {
            Input("Chat name", title) { title = it.take(100) }
        }, dismissButton = { TextButton(close) { Text("Cancel") } }, confirmButton = {
            TextButton({
                if (thread.fresh) {
                    if (m.selected?.key == thread.key && !m.switching && m.inForeground && m.sending[thread.key] != true)
                        m.edit(m.draft().copy(title = title.trim()))
                } else m.changeChat(thread, title = title.trim())
                close()
            }, enabled = title.isNotBlank() && !title.trim().equals("Bot Chat", true)) { Text("Save") }
        })
        else -> WorkspaceSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Section(thread.title)
                if (!thread.fresh) LinkRow("Session Info", "info", onClick = { action = "info" })
                if (!thread.archived && !m.isMain(thread)) LinkRow("Name Chat", "edit", onClick = { action = "rename" })
                if (!thread.fresh) {
                    if (m.canPinChat(thread))
                        LinkRow(if (m.isPinned(thread)) "Unpin" else "Pin", "pin", onClick = {
                            m.pinChat(thread, !m.isPinned(thread)); close()
                        })
                    if (!thread.archived) LinkRow(if (thread.unread) "Mark as read" else "Mark as unread", "notifications",
                        onClick = { m.markRead(listOf(thread), !thread.unread); close() })
                    val bot = m.bots.firstOrNull { it.key == thread.profile }?.let(m::styled)
                    if (bot != null && !thread.archived && !thread.hidden) {
                        val hasShortcut = thread.key in m.prefs.namesOf("botChatShortcuts")
                        LinkRow(if (hasShortcut) "Remove shortcut under " + bot.name else "Show under " + bot.name, "bots",
                            onClick = {
                                m.updateSet("botChatShortcuts", thread.key)
                                close()
                            })
                    }
                    if (!m.isMain(thread)) LinkRow(if (thread.archived) "Restore" else "Archive", "artifacts", onClick = {
                        m.changeChat(thread, archive = !thread.archived); close()
                    })
                    if (!m.readOnly && !m.isMain(thread) && m.engine != Engine.OPENCLAW) {
                        CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.error) {
                            LinkRow("Delete Chat", detail = "Permanent when Undo expires", onClick = {
                                if (m.drafts[thread.key]?.empty == false) action = "delete"
                                else {
                                    close()
                                    m.deleteAfterUndo(thread)
                                }
                            }, trailing = { Icon(Icons.Rounded.DeleteOutline, null) })
                        }
                    }
                }
                Spacer(Modifier.height(20.dp))
            }
        }
    }
}
