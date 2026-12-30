package com.hqbot.android.clawpages

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.hqbot.android.HqApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The host supplies its existing route, profile and permission check. No navigation controller of our own. */
@Composable
fun ClawWorkspace(route: String, api: HqApi, can: (String) -> Boolean, onDraft: (String) -> Unit) =
    ClawWorkspace(route, api, can, { true }, onDraft)

@Composable
internal fun ClawWorkspace(route: String, api: HqApi, can: (String) -> Boolean, committed: () -> Boolean,
                           onDraft: (String) -> Unit) {
    val account = api.accountId
    val profile = api.profile
    val demo = api.demo
    val activeApi by rememberUpdatedState(api)
    val activeCan by rememberUpdatedState(can)
    val hostIsCurrent by rememberUpdatedState(committed)
    val activeDraft by rememberUpdatedState(onDraft)
    val allowed = workspaceScopes.keys.filterTo(mutableSetOf(), can)
    val available = workspaceAvailable(route, allowed::contains)
    // Keep navigation, summaries, drafts and review state in this composition only.
    // A scope change evicts the corresponding snapshots even if the route stays open.
    key(api, account, profile, demo, route, allowed) {
        val current: () -> Boolean = {
            activeApi.accountId == account && activeApi.profile == profile && activeApi.demo == demo
        }
        val reader: () -> ClawReader = {
            ClawReader(profile, { it in allowed && activeCan(it) }, current) { method, params ->
                val target = activeApi
                if (target.accountId != account || target.profile != profile || target.demo != demo) throw AccessUnavailable()
                if (method == "question.resolve" && target is com.hqbot.android.ClawGateway) target.fixedChoices(params) { current() && activeApi === target && hostIsCurrent() }
                else target.rpc(method, params)
            }
        }
        val draft: ((String) -> Unit)? = if (route == "openclaw:custodian" && can("chat.send")) {
            { text -> if (current() && activeCan("chat.send")) activeDraft(text) }
        } else null
        val title = workspaceTitles[route] ?: "OpenClaw"
        if (!available || profile.isBlank()) {
            ClawMessage(title, "This page isn’t available for the current Bot and gateway.")
        } else {
            WorkspaceBody(route, display(profile) ?: "Current Bot", reader, draft, api) {
                activeApi === api && current() && hostIsCurrent()
            }
        }
    }
}

/** Frames are kept while a detail is open, including the visible tab's scroll, search and filters. */
private class ClawFrame(val link: ClawLink) {
    var data by mutableStateOf<ClawPage?>(null)
    var error by mutableStateOf<String?>(null)
    var loading by mutableStateOf(false)
    var generation by mutableIntStateOf(0)
    var selected by mutableIntStateOf(0)
    var children by mutableStateOf<List<ClawFrame>>(emptyList())
    var query by mutableStateOf("")
    var searching by mutableStateOf(false)
    var filter by mutableStateOf<String?>(null)
    var alphabetical by mutableStateOf(false)
    var appliedView: Triple<String, String?, Boolean> = Triple("", null, false)
    val list = LazyListState()
    val tabList = LazyListState()
    val boardList = LazyListState()
    val boardColumns = mutableMapOf<String, LazyListState>()
    var showForm by mutableStateOf(false)
    var formQuery by mutableStateOf("")
    var from by mutableStateOf<java.time.LocalDate?>(null)
    var to by mutableStateOf<java.time.LocalDate?>(null)
    var choice by mutableStateOf<String?>(null)
    var answers by mutableStateOf<Map<String, List<String>>>(emptyMap())
    var sending by mutableStateOf(false)
    var message by mutableStateOf<String?>(null)

    fun reload() {
        generation++
        data = null
        error = null
        children = emptyList()
    }

    fun clearSearch() {
        searching = false
        query = ""
    }
}

@Composable
private fun LoadFrame(frame: ClawFrame, reader: () -> ClawReader) {
    LaunchedEffect(frame, frame.generation) {
        if (frame.data != null || frame.error != null) return@LaunchedEffect
        frame.loading = true
        try {
            val data = withContext(Dispatchers.IO) { reader().load(frame.link) }
            frame.children = data.tabs.map { ClawFrame(it) }
            val selected = if (frame.generation == 0) data.initialTab else frame.selected
            frame.selected = selected.coerceIn(0, data.tabs.lastIndex.coerceAtLeast(0))
            frame.data = data
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: AccessUnavailable) {
            frame.error = "This connection no longer has access. Check the gateway and try again."
        } catch (_: QuestionChanged) {
            frame.error = "This question has changed or expired. Return to Questions and refresh."
        } catch (_: IncompletePage) {
            frame.error = "OpenClaw didn’t return the expected information. Try refreshing."
        } catch (_: Exception) {
            frame.error = "Couldn’t load this page. Check the connection and try again."
        } finally {
            frame.loading = false
        }
    }
}

@Composable
private fun WorkspaceBody(route: String, profile: String, reader: () -> ClawReader, draft: ((String) -> Unit)?,
                          api: HqApi, committed: () -> Boolean) {
    val stack = remember { mutableStateListOf(ClawFrame(workspaceRoot(route))) }
    val root = stack.last()
    LoadFrame(root, reader)
    val tab = root.children.getOrNull(root.selected)
    if (tab != null) LoadFrame(tab, reader)
    val frame = tab ?: root
    val page = frame.data
    val focus = LocalFocusManager.current
    var discard by remember { mutableStateOf(false) }
    val hasBack = stack.size > 1 || frame.searching || frame.showForm
    val pop: () -> Unit = {
        focus.clearFocus()
        when {
            frame.sending -> Unit
            frame.searching -> frame.clearSearch()
            frame.showForm -> frame.showForm = false
            frame.answers.isNotEmpty() -> discard = true
            stack.size > 1 -> stack.removeAt(stack.lastIndex)
        }
    }
    val open: (ClawLink) -> Unit = { destination ->
        if (!frame.sending && stack.last() === root) {
            focus.clearFocus()
            stack.add(ClawFrame(destination))
        }
    }
    val refresh: () -> Unit = {
        focus.clearFocus()
        if (!frame.sending) {
            if (tab != null && !tab.link.local && root.data?.partial != true) tab.reload() else root.reload()
        }
    }
    BackHandler(enabled = hasBack, onBack = pop)
    if (discard) {
        AlertDialog(
            onDismissRequest = { discard = false },
            title = { Text("Discard your selections?") },
            text = { Text("This question will stay open for $profile.") },
            dismissButton = { TextButton(onClick = { discard = false }) { Text("Keep editing") } },
            confirmButton = {
                TextButton(onClick = {
                    discard = false
                    frame.answers = emptyMap()
                    if (stack.size > 1) stack.removeAt(stack.lastIndex)
                }) { Text("Discard") }
            },
        )
    }
    val hasSearch = page?.search != null
    val scroller = frame.list
    val search: () -> Unit = {
        if (hasSearch) {
            if (frame.searching) {
                frame.clearSearch()
                focus.clearFocus()
            } else {
                frame.searching = true
            }
        }
    }
    BoxWithConstraints(
        Modifier.fillMaxSize().imePadding().testTag(route).onPreviewKeyEvent { event ->
            when {
                event.type != KeyEventType.KeyDown -> false
                event.key == Key.Escape && hasBack -> {
                    pop()
                    true
                }
                event.key == Key.F && (event.isCtrlPressed || event.isMetaPressed) && hasSearch -> {
                    frame.searching = true
                    true
                }
                else -> false
            }
        },
        contentAlignment = Alignment.TopCenter,
    ) {
        val gutter = if (maxWidth >= 600.dp) 28.dp else 16.dp
        val usable = minOf(maxWidth, 980.dp) - gutter * 2
        val columns = when {
            usable >= 864.dp -> 3
            usable >= 572.dp -> 2
            else -> 1
        }
        val boardHeight = (maxHeight - 212.dp).coerceIn(280.dp, 1024.dp)
        Column(Modifier.widthIn(max = 980.dp).fillMaxSize()) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 4.dp).heightIn(min = 56.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (stack.size > 1) {
                    IconButton(onClick = pop, enabled = !frame.sending) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back")
                    }
                } else Spacer(Modifier.width(gutter - 4.dp))
                Column(Modifier.weight(1f).padding(vertical = 4.dp)) {
                    Text(root.link.title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold,
                        maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { heading() })
                    Text(profile, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                if (hasSearch) {
                    IconButton(onClick = search) {
                        if (frame.searching) Icon(Icons.Default.Close, "Close search")
                        else Icon(Icons.Default.Search, page?.search ?: "Search")
                    }
                }
                if ((!root.link.local || !frame.link.local) && page?.blocks?.none { it is ClawQuestion } != false) {
                    IconButton(onClick = refresh, enabled = !frame.loading && !root.loading && !frame.sending) {
                        Icon(Icons.Default.Refresh, "Refresh ${root.link.title}")
                    }
                }
            }
            if (root.children.size > 1) {
                LaunchedEffect(root, root.selected, root.children) {
                    if (root.selected !in root.tabList.layoutInfo.visibleItemsInfo.map { it.index }) {
                        root.tabList.scrollToItem(root.selected)
                    }
                }
                LazyRow(
                    state = root.tabList, contentPadding = PaddingValues(horizontal = gutter),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    itemsIndexed(root.children, key = { index, child -> "tab:$index:${child.link.title}" }) { index, child ->
                        FilterChip(selected = root.selected == index, onClick = {
                            focus.clearFocus()
                            root.selected = index
                        }, label = { Text(child.link.title) })
                    }
                }
            }
            key(frame) {
                if (frame.searching && page?.search != null) {
                    val requester = remember { FocusRequester() }
                    OutlinedTextField(
                        value = frame.query, onValueChange = { frame.query = it.take(256) },
                        modifier = Modifier.fillMaxWidth().padding(horizontal = gutter).padding(bottom = 6.dp)
                            .focusRequester(requester),
                        label = { Text(page.search) }, singleLine = true, shape = MaterialTheme.shapes.medium,
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
                    )
                    LaunchedEffect(requester) { requester.requestFocus() }
                }
                when {
                    frame.error != null -> ClawMessage("Couldn’t load ${frame.link.title}", frame.error.orEmpty(), refresh)
                    page == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            CircularProgressIndicator(Modifier.size(30.dp))
                            Text("Loading ${frame.link.title}…", style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                    else -> WorkspaceList(
                        page = page, frame = frame, profile = profile, gutter = gutter, reader = reader, draft = draft,
                        columns = columns, boardHeight = boardHeight,
                        open = open, partial = root.data?.partial == true || page.partial, refresh = refresh,
                        rootMessage = root.message,
                        boardApi = if (route == "openclaw:workboard") api as? com.hqbot.android.ClawGateway else null,
                        current = { committed() && stack.lastOrNull() === root && (root.children.getOrNull(root.selected) ?: root) === frame },
                        answered = { notice ->
                            if (stack.last() === root) {
                                while (stack.size > 1) stack.removeAt(stack.lastIndex)
                                stack.first().message = notice
                                stack.first().reload()
                            }
                        },
                    )
                }
                LaunchedEffect(frame.query, frame.filter, frame.alphabetical) {
                    val view = Triple(frame.query, frame.filter, frame.alphabetical)
                    if (view != frame.appliedView) {
                        scroller.scrollToItem(0)
                        frame.appliedView = view
                    }
                }
            }
        }
    }
}

@Composable
private fun WorkspaceList(
    page: ClawPage, frame: ClawFrame, profile: String, gutter: androidx.compose.ui.unit.Dp,
    columns: Int, boardHeight: androidx.compose.ui.unit.Dp,
    reader: () -> ClawReader, draft: ((String) -> Unit)?, open: (ClawLink) -> Unit,
    partial: Boolean, refresh: () -> Unit, rootMessage: String?,
    boardApi: com.hqbot.android.ClawGateway?, current: () -> Boolean, answered: (String) -> Unit,
) {
    val tags = remember(page) { page.blocks.filterIsInstance<ClawGroup>().flatMap { group ->
        group.rows.mapNotNull { it.tag }
    }.distinct() }
    val filter = frame.filter?.takeIf { it in tags }
    val blocks = remember(page, frame.query, filter, frame.alphabetical) {
        visibleBlocks(page, frame.query, filter, frame.alphabetical)
    }
    val filtered = filter != null || frame.query.isNotBlank()
    val board = if (page.layout == ClawLayout.Board && columns > 1) blocks.filterIsInstance<ClawGroup>() else emptyList()
    LazyColumn(
        state = frame.list, modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = gutter, end = gutter, top = 4.dp, bottom = 32.dp),
    ) {
        val notice = frame.message ?: rootMessage
        if (notice != null) item {
            Text(notice, Modifier.padding(vertical = 12.dp).semantics { liveRegion = LiveRegionMode.Polite },
                color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodyMedium)
        }
        if (boardApi != null && !partial && (page.layout == ClawLayout.Board || page.cardId != null)) item {
            com.hqbot.android.clawboard.WorkboardActions(
                boardApi, page.cardId, page.boardId, boardApi::can, current,
                { boardApi.submitBoard(it, current) }, answered,
            )
        }
        if (partial) item {
            ClawInlineNotice("Some details couldn’t be loaded.", refresh)
        }
        if (page.form != null) item {
            val form = page.form
            ClawFilterForm(form, frame.showForm, frame.formQuery, frame.from, frame.to, frame.choice,
                expand = { frame.showForm = it }, edit = { frame.formQuery = it },
                fromChanged = { frame.from = it }, toChanged = { frame.to = it }, choiceChanged = { frame.choice = it },
                open = open)
        }
        if ((tags.size > 1 && page.filterName != null) || page.allowTitleSort) item {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (page.allowTitleSort) item {
                    FilterChip(selected = frame.alphabetical, onClick = { frame.alphabetical = !frame.alphabetical },
                        label = { Text(if (frame.alphabetical) "Title A–Z" else "Recently updated") })
                }
                if (page.filterName != null && tags.size > 1) {
                    item {
                        FilterChip(selected = filter == null, onClick = { frame.filter = null },
                            modifier = Modifier.semantics { contentDescription = "${page.filterName}, show all" },
                            label = { Text("All") })
                    }
                    itemsIndexed(tags, key = { _, label -> "tag:$label" }) { _, label ->
                        FilterChip(selected = filter == label, onClick = { frame.filter = if (label == filter) null else label },
                            label = { Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 208.dp)) })
                    }
                }
            }
        }
        if (blocks.isEmpty() && (page.form == null || filtered)) item {
            if (filtered) ClawInlineNotice("No matches.", {
                frame.query = ""
                frame.filter = null
            }, "Show all") else ClawNoteCard(ClawNote(page.empty))
        }
        blocks.forEach { block ->
            when (block) {
                is ClawGroup -> when {
                    board.size > 1 -> {
                        if (block === board.first()) item {
                            ClawBoardColumns(board, columns, boardHeight, frame.boardList, frame.boardColumns, open, reader)
                        }
                    }
                    page.layout == ClawLayout.Gallery -> {
                        itemsIndexed(block.rows.chunked(columns), key = { idx, cards ->
                            "gallery:${block.title}:$idx:${cards.firstOrNull()?.label.orEmpty()}"
                        }) { _, cards ->
                            Row(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                cards.forEach { card ->
                                    Box(Modifier.weight(1f)) { ClawListRow(card, true, true, open, reader) }
                                }
                                repeat(columns - cards.size) { Spacer(Modifier.weight(1f)) }
                            }
                        }
                    }
                    else -> {
                        val cards = page.layout == ClawLayout.Board
                        item(key = "heading:${block.title}") { ClawHeading(if (cards) "${block.title} · ${block.rows.size}" else block.title) }
                        itemsIndexed(block.rows, key = { i, row ->
                            "row:${block.title}:$i:${row.label}:${row.detail.orEmpty()}"
                        }) { i, row ->
                            if (cards && i > 0) Spacer(Modifier.height(8.dp))
                            ClawListRow(row, cards || i == 0, cards || i == block.rows.lastIndex, open, reader)
                        }
                        if (block.note != null) item { ClawFootnote(block.note) }
                    }
                }
                is ClawNight -> item { ClawDreamScene(block) }
                is ClawNote -> item { ClawNoteCard(block) }
                is ClawStats -> item { ClawMetrics(block) }
                is ClawChart -> item { ClawGraph(block) }
                is ClawTable -> item { ClawReportTable(block) }
                is ClawConversation -> item {
                    val jump = LocalClawConversation.current?.invoke(block)
                    if (jump == null) ClawFootnote("The linked chat isn’t in the active gateway’s session list.")
                    else OutlinedButton(onClick = jump,
                        modifier = Modifier.padding(top = 12.dp).fillMaxWidth().heightIn(min = 48.dp)) { Text("Open linked chat") }
                }
                is ClawNext -> item {
                    OutlinedButton(onClick = { open(block.destination) },
                        modifier = Modifier.padding(top = 12.dp).fillMaxWidth().heightIn(min = 48.dp)) { Text(block.label) }
                }
                is ClawTurn -> item { ClawBubble(block) }
                is ClawDraft -> if (draft != null) item { ClawDraftReview(block.text, profile, draft) }
                is ClawQuestion -> item {
                    ClawAnswers(block.review, frame.answers, { frame.answers = it }, frame.sending, { frame.sending = it },
                        reader, answered)
                }
            }
        }
    }
}
