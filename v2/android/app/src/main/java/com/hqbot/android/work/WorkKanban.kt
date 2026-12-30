package com.hqbot.android.work

import com.hqbot.android.ActionPage
import com.hqbot.android.pullToSearch

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ViewList
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import org.json.JSONObject

private class BoardView(val host: WorkHost, val scope: kotlinx.coroutines.CoroutineScope) {
    val estimates = BoardEstimates()
    val repo = BoardRepository(host.client)
    val selection = BoardSelection(scope, read = repo::fetch)
    val load get() = selection.load
    val finder = Finder()
    var assignee by mutableStateOf<String?>(null)
    var compact by mutableStateOf(false)
    var factory by mutableStateOf(false)
    var lane by mutableStateOf("all")
    val captures = host.drafts.cards
    val comments = host.drafts.comments

    fun pick(slug: String?, archived: Boolean = false) {
        if (selection.select(slug, force = archived)) {
            assignee = null
            lane = "all"
            finder.close()
            host.notice = null
        }
    }

    fun open(board: BoardSnapshot, id: String) {
        val detail = WorkLoad<JSONObject>()
        host.push { CardDetails(this, board, id, detail) }
    }

    fun newCard(board: BoardSnapshot) {
        val capture = captures[board.slug]?.takeIf { it.text.isNotBlank() }?.recognized(board.people.map { it to it })
        if (capture != null) captures[board.slug] = capture
        editor(board, CardForm(title = capture?.text.orEmpty(), assignee = capture?.owner ?: board.fallback,
            priority = (capture?.priority ?: 0).toString()), capture)
    }

    fun editor(board: BoardSnapshot, initial: CardForm, draft: CardCapture? = null, base: JSONObject? = null) {
        host.push { CardEditor(this, board, initial, draft, base) }
    }

    fun saved(board: BoardSnapshot, result: CardReceipt, draft: CardCapture?) {
        host.pop()
        if (draft != null && captures[board.slug] == draft) captures.remove(board.slug)
        load.refresh()
        val card = result.card
        if (result.warning != null) {
            host.problem(result.warning)
            return
        }
        host.haptic()
        if (card != null && card.status in setOf("blocked", "triage")) {
            host.info("Saved in ${card.status.human()}.", "Undo") {
                host.ask("Archive this card?", "Undo archives “${card.title}” if nobody has changed it or started work.", "Archive") {
                    host.submit({ repo.undo(board.slug, card) }, { e ->
                        load.refresh()
                        host.problem(e.workReason())
                    }) {
                        if (draft != null && captures[board.slug]?.text.isNullOrBlank()) captures[board.slug] = draft
                        load.refresh()
                        host.info("Card archived.")
                    }
                }
            }
        } else host.info("Card saved. Check its status on the board.")
    }
}

@Composable
internal fun KanbanPage(host: WorkHost) {
    val scope = rememberCoroutineScope { kotlinx.coroutines.Dispatchers.Main }
    val state = remember(host) { BoardView(host, scope) }
    val shortcuts = com.hqbot.android.LocalWorkShortcuts.current
    val launch = shortcuts?.visit?.takeIf { it.route == "kanban" }
    val preset = launch?.preset
    val preferred = preset?.view?.ifBlank { null } ?: state.selection.slug
    DisposableEffect(state) { onDispose { state.selection.close() } }
    LaunchedEffect(state, launch) { state.selection.select(preferred) }
    val active = state.load
    val loadedBoard = active.data
    LaunchedEffect(launch, active, loadedBoard, active.error) {
        if (state.load !== active || state.selection.slug != preferred) return@LaunchedEffect
        if (shortcuts == null || launch == null || preset == null || loadedBoard == null && state.load.error == null) return@LaunchedEffect
        if (!shortcuts.consume(launch)) return@LaunchedEffect
        when {
            state.load.error != null || loadedBoard == null || preferred != null && loadedBoard.slug != preferred ->
                host.info("This board is unavailable. Choose it again in Favorites.")
            preset.column.isNotEmpty() && preset.column !in loadedBoard.lanes ->
                host.info("The selected column isn’t available on this board.")
            else -> {
                state.assignee = preset.owner.ifBlank { null }
                state.lane = preset.column.ifBlank { "all" }
                state.compact = preset.column.isNotBlank()
                state.factory = false
            }
        }
    }
    WorkFrame(host, wide = state.factory || !state.compact, actions = {
        WorkIcon(Icons.Outlined.Search, "Search this board") {
            if (state.finder.open) state.finder.close() else state.finder.open = true
        }
        state.load.data?.takeIf { it.canWrite }?.let { active ->
            WorkIcon(Icons.Outlined.Add, "New Kanban task", tag = "kanban.new") { state.newCard(active) }
        }
    }) {
        val board = state.load.data
        Column(Modifier.fillMaxSize()) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                MenuButton(board?.selected?.boardName ?: "Boards", Modifier.weight(1f), tag = "kanban.board", sectionPicker = true) { close ->
                    WorkTabChoice(close)
                    MenuChoice("Refresh Kanban") { close(); state.load.refresh() }
                    MenuChoice("How Kanban works") { close(); host.push { BoardHelp() } }
                    if (board != null) {
                        MenuChoice("Factory", state.factory) { close(); state.factory = !state.factory }
                        MenuChoice("All boards (${board.choices.size})") { close(); host.push { BoardList(state, board) } }
                        HorizontalDivider()
                        board.choices.take(8).forEach { choice ->
                            val slug = choice.str("slug")
                            MenuChoice(choice.boardName, board.slug == slug) { close(); state.pick(slug) }
                        }
                        if (board.canWrite) {
                            HorizontalDivider()
                            MenuChoice("New board") { close(); host.push { CreateBoard(state, board) } }
                            MenuChoice("Manage board") { close(); host.push { ManageBoard(state, board) } }
                        }
                    }
                }
                if (board != null) {
                    MenuButton(state.assignee?.ifBlank { "Unassigned" } ?: "All assignees", Modifier.weight(1f),
                        tag = "kanban.assignee") { close ->
                        MenuChoice("All assignees", state.assignee == null) { close(); state.assignee = null }
                        MenuChoice("Unassigned", state.assignee == "") { close(); state.assignee = "" }
                        board.owners.forEach { owner -> MenuChoice(owner, state.assignee == owner) { close(); state.assignee = owner } }
                    }
                    val toBoard = state.factory || state.compact
                    WorkIcon(if (toBoard) Icons.Outlined.ViewColumn else Icons.AutoMirrored.Outlined.ViewList,
                        if (toBoard) "Show board" else "Show list", tag = "kanban.layout") {
                        state.compact = !toBoard
                        state.factory = false
                    }
                }
            }
            LoadStatus(state.load, "Kanban")
            if (board != null) {
                if (!board.canWrite) ScopeLine("Read-only")
                val filtered = remember(board, state.finder.query, state.assignee) { board.filtered(state.finder.query, state.assignee) }
                key(board.slug) {
                    Box(Modifier.weight(1f).fillMaxWidth().pullToSearch(!state.finder.open) { state.finder.open = true }) {
                        when {
                            board.cards.isEmpty() -> EmptyGroup("No cards yet", "New cards start Blocked so you can review them first.",
                                if (board.canWrite) "New task" else null) { state.newCard(board) }
                            filtered.isEmpty() -> EmptyGroup("No matching cards", "Try a different title or assignee.", "Clear filters") {
                                state.finder.close()
                                state.assignee = null
                            }
                            state.factory -> {
                                val factory = remember(board, filtered) { FactoryBoard(filtered, board.unattended) }
                                Column(Modifier.testTag("kanban.factory")) {
                                    FactoryPace(factory)
                                    BoardLanes(state, board, factory.groups, factoryStages)
                                }
                            }
                            state.compact -> CompactBoard(state, board, filtered)
                            else -> {
                                val grouped = remember(filtered) { filtered.groupBy { it.status } }
                                BoardLanes(state, board, grouped, board.lanes)
                            }
                        }
                    }
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
                        Column(Modifier.widthIn(max = 820.dp)) {
                            WorkField(ActionPage.KANBAN, state.finder, "Search cards", board.canWrite, first = {
                                filtered.firstOrNull { state.factory || !state.compact || state.lane == "all" || it.status == state.lane }?.let {
                                    state.open(board, it.id)
                                }
                            }) { CardQuickEntry(state, board) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun BoardLanes(state: BoardView, board: BoardSnapshot, groups: Map<String, List<JSONObject>>, lanes: List<String>) {
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val large = androidx.compose.ui.platform.LocalDensity.current.fontScale >= 1.3f
        val width = when {
            maxWidth >= 990.dp -> ((maxWidth - 32.dp) / 4).coerceAtMost(330.dp)
            maxWidth >= 690.dp -> (maxWidth - 24.dp) / 3
            maxWidth >= 510.dp -> (maxWidth - 16.dp) / 2
            large -> (maxWidth * .85f).coerceAtMost(340.dp)
            else -> (maxWidth * .625f).coerceIn(212.dp, 320.dp).coerceAtMost(maxWidth)
        }
        val order = remember(lanes, groups) { lanes.filter { !groups[it].isNullOrEmpty() } }
        LazyRow(Modifier.fillMaxSize().testTag("kanban.board.columns"), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            items(order, key = { it }) { lane ->
                val rows = groups[lane].orEmpty()
                Column(Modifier.width(width).fillMaxHeight()) {
                    LaneHeader(lane, rows.size)
                    WorkList(Modifier.weight(1f)) {
                        items(rows, key = { card -> card.id }) { card ->
                            CardRow(state, board, card, false,
                                if (state.factory) factoryLines(card, board.unattended) else emptyList())
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun CompactBoard(state: BoardView, board: BoardSnapshot, filtered: List<JSONObject>) {
    val groups = remember(filtered) { filtered.groupBy { it.status } }
    Column {
        Chips(listOf("all" to "All ${filtered.size}") + board.lanes.map { it to "${it.human()} ${groups[it]?.size ?: 0}" },
            state.lane) { state.lane = it }
        key(state.lane) {
            WorkList {
                if (state.lane != "all" && groups[state.lane].isNullOrEmpty()) item {
                    EmptyGroup("No cards in ${state.lane.human()}", "Choose another lane.", "Show all") { state.lane = "all" }
                }
                board.lanes.filter { it == state.lane || state.lane == "all" }.forEach { lane ->
                    val cards = groups[lane].orEmpty()
                    if (cards.isNotEmpty()) {
                        item(key = "lane:$lane") { Heading(parts(lane.human(), "${cards.size} tasks")) }
                        items(cards, key = { card -> "$lane:${card.id}" }) { card -> CardRow(state, board, card, true) }
                    }
                }
            }
        }
    }
}

@Composable
private fun CardRow(state: BoardView, board: BoardSnapshot, card: JSONObject, compact: Boolean, lines: List<FactoryLine> = emptyList()) {
    KanbanOverviewCard(card, compact, lines) { state.open(board, card.id) }
}

@Composable
private fun CardQuickEntry(state: BoardView, board: BoardSnapshot) {
    val raw = state.captures[board.slug] ?: CardCapture()
    val parsed = remember(raw, board.people) { raw.recognized(board.people.map { it to it }) }
    val owner = parsed.owner
    val priority = parsed.priority
    fun update(draft: CardCapture) { state.captures[board.slug] = draft }
    QuickEntry("Add to this board", raw.text, { update(raw.update(it)) },
        "Review new card", "kanban.capture", submit = { state.newCard(board) }, details = { state.newCard(board) }) {
        if (raw.text.isNotBlank()) Row(Modifier.horizontalScroll(rememberScrollState())) {
            MenuButton(owner?.ifBlank { "Unassigned" } ?: "Assign", tag = "kanban.capture.chip.assignee") { close ->
                (listOf("") + board.people).forEach { id -> MenuChoice(id.ifEmpty { "Unassigned" }, id == owner) {
                    close()
                    update(parsed.copy(owner = id))
                } }
            }
            MenuButton(priority?.let(::cardPriorityName) ?: "Priority", tag = "kanban.capture.chip.priority") { close ->
                listOf(0, 1, 2, 3, 5, 10).forEach { n -> MenuChoice(when (n) {
                    0 -> "No priority"
                    10 -> "Priority 10"
                    else -> "${cardPriorityName(n)} priority"
                }, n == priority) {
                    close()
                    update(parsed.copy(priority = n))
                } }
            }
            if (parsed.text != raw.text.trim() || raw.literal) Action(if (raw.literal) "Recognize words" else "Keep words") {
                update(raw.copy(literal = !raw.literal, priority = null, owner = null))
            }
        }
    }
}

@Composable
private fun CardEditor(state: BoardView, board: BoardSnapshot, initial: CardForm, capture: CardCapture?, original: JSONObject?) {
    val host = state.host
    var draft by remember { mutableStateOf(initial) }
    var base by remember { mutableStateOf(original) }
    var conflict by remember { mutableStateOf<JSONObject?>(null) }
    val projects by produceState(emptyList<Pair<String, String>>()) { if (original == null) value = state.repo.projects() }
    val before = base?.let { CardForm.read(it) } ?: initial
    val error = draft.validate()
    val changes = if (error == null) draft.editBody().delta(before.editBody()) else obj()
    val creating = original == null
    val ready = creating && draft.start == "ready"
    val label = if (ready) "Queue task" else "Save task"
    fun save() {
        val form = draft
        val previous = base
        if (state.load.data?.slug != board.slug) {
            host.problem("The board changed. Check which board is open before saving.")
            return
        }
        fun perform() {
            if (previous == null) {
                host.submit({ state.repo.create(board.slug, form) }, {
                    host.problem("Check ${board.selected.boardName} before retrying. Your draft is still here. ${it.workReason()}")
                }) { result -> state.saved(board, result, capture) }
            } else {
                host.submit({ state.repo.patch(board.slug, previous, changes) }, { e ->
                    if (e is WorkConflict) conflict = e.latest
                    host.problem(e.workReason())
                }) {
                    host.pop()
                    state.load.refresh()
                    host.info("Card updated.")
                }
            }
        }
        if (ready) host.ask("Queue this task?", "${form.title} on ${board.selected.boardName} may start immediately. Model and tool charges may apply.",
            "Queue task", proceed = ::perform)
        else if (previous != null && previous.status in setOf("running", "ready", "review", "scheduled")) {
            host.ask("Edit this active card?", "A worker may already be using the saved instructions. These changes won’t stop that work.", "Save changes",
                proceed = ::perform)
        } else perform()
    }
    WorkEditor(if (creating) "New card" else "Edit card", label, draft != before,
        error == null && conflict == null && (creating || changes.length() > 0), ::save,
        saveTag = if (creating) "kanban.new.add" else "kanban.edit.save") {
        Hint("Shared board · ${board.selected.boardName}")
        conflict?.let { latest ->
            ConflictBox(base ?: latest, latest, changes, canCombine = error == null, useLatest = {
                base = latest
                draft = CardForm.read(latest)
                conflict = null
            }, combine = {
                base = latest
                draft = CardForm.read(latest.withChanges(changes))
                conflict = null
            })
        }
        Field("What needs doing?", draft.title, { draft = draft.copy(title = it) }, tag = "kanban.new.title")
        Field("Details", draft.body, { draft = draft.copy(body = it) }, lines = 4)
        if (creating) WorkGroup {
            Choice("Assign to", draft.assignee, listOf("" to "Unassigned") + board.people.map { it to it }) {
                draft = draft.copy(assignee = it)
            }
            if (draft.assignee.isEmpty()) Hint("The board may assign its default Bot when a card is ready.")
            Text("Start in", style = MaterialTheme.typography.titleSmall)
            Chips(listOf("blocked", "triage", "ready").map { it to it.human() }, draft.start) { draft = draft.copy(start = it) }
            when (draft.start) {
                "ready" -> Text("Hermes can start work immediately. Model and tool charges may apply.", color = MaterialTheme.colorScheme.error)
                "triage" -> Hint("Save in Triage for review without queuing work.")
                else -> Hint("The task stays blocked until you unblock it.")
            }
        }
        WorkGroup {
            Field("Priority", draft.priority, { draft = draft.copy(priority = it) }, keyboard = KeyboardType.Number)
            Hint("Higher numbers go first. Use 0 for no priority.")
            if (creating) {
                Field("Skills, separated by commas", draft.skills, { draft = draft.copy(skills = it) })
                ToggleRow("Goal mode", draft.goalMode) { draft = draft.copy(goalMode = it) }
            }
        }
        if (creating) WorkGroup {
            Text("Build options", style = MaterialTheme.typography.titleSmall)
            if (projects.isNotEmpty()) Choice("Project", draft.project, listOf("" to "Board default") + projects) {
                draft = draft.copy(project = it)
            }
            Choice("Review by", draft.reviewer, listOf("" to "No review card") + board.people.map { it to it }) {
                draft = draft.copy(reviewer = it)
            }
            if (draft.reviewer.isNotEmpty()) Hint("Adds a review card that starts when this card is done.")
            Field("Time limit in hours", draft.hours, { draft = draft.copy(hours = it) }, keyboard = KeyboardType.Number)
        }
        if (error != null && draft != initial) Text(error, color = MaterialTheme.colorScheme.error)
    }
}


@Composable
private fun BoardHelp() {
    Column {
        DetailTop("How Kanban works")
        FormContent {
            Text("Boards are shared across Bots. Filtering by assignee changes only what you see.")
            WorkGroup {
                Text("Starting a card", style = MaterialTheme.typography.titleMedium)
                Hint("A new card is saved through Triage to Blocked. Check the card if HQ can’t confirm its final lane.")
                Hint("Ready cards can run immediately and use paid models or tools. Unassigned cards may use a default Bot.")
            }
            laneOrder.forEach { lane -> WorkGroup {
                Text(lane.human(), style = MaterialTheme.typography.titleSmall)
                Hint(laneHelp[lane].orEmpty())
            } }
            Hint("Hermes manages Running, Scheduled and Review. Archiving a card doesn’t stop a run that has already started.")
        }
    }
}

@Composable
private fun BoardList(state: BoardView, board: BoardSnapshot) {
    val finder = remember { Finder() }
    val choices = remember(board.choices, finder.query) {
        board.choices.filter { it.boardName.contains(finder.query, true) || it.str("slug").contains(finder.query, true) }
    }
    Column {
        DetailTop("Boards") { WorkIcon(Icons.Outlined.Search, "Search boards") { finder.open = true } }
        SearchBox(finder, "Search boards")
        WorkList {
            items(choices, key = { item -> item.str("slug") }) { item ->
                WorkRow(item.boardName, parts(item.str("slug"), if (item.has("total")) "${item.optInt("total")} tasks" else null,
                    if (board.slug == item.str("slug")) "Selected" else null),
                    onClick = { state.host.pop(); state.pick(item.str("slug")) })
            }
            if (choices.isEmpty()) item { EmptyGroup("No matching boards", "Try another name.") }
        }
    }
}

@Composable
private fun CreateBoard(state: BoardView, board: BoardSnapshot) {
    val host = state.host
    var name by rememberSaveable { mutableStateOf("") }
    var customId by rememberSaveable { mutableStateOf<String?>(null) }
    val form = NewBoard(name.trim(), customId ?: NewBoard.suggestion(name))
    val issue = form.issue() ?: if (board.choices.any { it.str("slug") == form.slug }) "Choose a different board ID." else null
    WorkEditor("New board", "Create", name.isNotBlank() || customId != null, issue == null && board.canWrite, {
        host.ask("Create this shared board?", "Everyone on this gateway can see “" + form.name +
            "”. Its board ID, " + form.slug + ", stays the same if you rename it.", "Create board") {
            host.submit({ state.repo.addBoard(form) }, { error ->
                state.load.refresh()
                host.problem("Check the board list before trying again. " + error.workReason())
            }) { slug ->
                host.pop()
                state.pick(slug)
                host.info("Board created.")
            }
        }
    }) {
        Field("Board name", name, { name = it })
        Field("Board ID", form.slug, { customId = it })
        if (customId != null) Action("Use suggested ID") { customId = null }
        Hint(if (name.isNotEmpty() && issue != null) issue else "Shared with the other Bots and people on this gateway.")
    }
}

@Composable
private fun ManageBoard(state: BoardView, board: BoardSnapshot) {
    val host = state.host
    val base = board.selected
    var name by remember { mutableStateOf(base.boardName) }
    val changed = name.trim() != base.boardName
    fun save(newName: String?) {
        host.submit({ state.repo.manageBoard(base, newName) }, { failure ->
            state.load.refresh()
            host.problem(failure.workReason())
        }) { choices ->
            host.pop()
            if (newName == null) {
                state.pick(null, archived = true)
                host.info("Board archived on the gateway.")
            } else {
                state.load.update { existing ->
                    BoardSnapshot(choices, board.slug, existing.raw, existing.people, existing.fallback, existing.canWrite, existing.unattended)
                }
                state.load.refresh()
                host.info("Board renamed.")
            }
        }
    }
    WorkEditor("Manage board", "Rename", changed, changed && name.isNotBlank(), {
        host.ask("Rename this shared board?", "“${base.boardName}” will appear as “${name.trim()}” for everyone.", "Rename") {
            save(name.trim())
        }
    }) {
        Field("Board name", name, { name = it })
        Hint("The board ID stays ${board.slug}.")
        if (board.slug != "default") Action("Archive board", danger = true) {
            host.ask("Archive “${base.boardName}”?", "This removes the board with ${board.cards.size} cards on all devices. Hermes keeps an archived copy. Active work may continue.",
                "Archive board", true) { save(null) }
        } else Hint("The default board can be renamed and always stays available.")
    }
}

private data class CardBoardSummary(
    val status: String,
    val title: String,
    val assignee: String,
    val priority: Int,
    val summary: String,
)

@Composable
private fun CardDetails(state: BoardView, board: BoardSnapshot, id: String, load: WorkLoad<JSONObject>) {
    val host = state.host
    val repo = state.repo
    val slug = board.slug
    load.Load { repo.detail(slug, id) }
    val detail = load.data
    val card = detail?.optJSONObject("task")
    val editable = board.canWrite && detail?.readOnly() != true && card != null && load.error == null && !load.loading
    var tab by rememberSaveable { mutableStateOf("Details") }
    var log by remember { mutableStateOf<String?>(null) }
    val panel = remember { host.stack.lastOrNull() }
    val estimates = state.estimates
    var lastBoardSummary by remember(slug, id) { mutableStateOf<CardBoardSummary?>(null) }
    LaunchedEffect(card) {
        val next = card?.let {
            CardBoardSummary(it.status, it.title, it.str("assignee"), it.optInt("priority"), it.cardSummary())
        } ?: return@LaunchedEffect
        val prev = lastBoardSummary
        lastBoardSummary = next
        if (prev != null && prev != next) {
            state.load.refresh()
        }
    }
    fun refresh() {
        load.refresh()
        state.load.refresh()
    }
    fun failed(e: Exception) {
        host.problem(e.workReason())
        refresh()
    }
    Column {
        DetailTop("Card") {
            WorkIcon(Icons.Outlined.Refresh, "Refresh card", !load.loading) { refresh() }
            if (card != null && editable) WorkIcon(Icons.Outlined.Edit, "Edit card") {
                state.editor(board, CardForm.read(card), base = card)
            }
        }
        LoadStatus(load, "card")
        if (card == null) return@Column
        RefreshRunning(card.status in setOf("running", "review") && !load.loading && load.error == null) {
            load.refresh()
        }
        // Opening a log opts into its updates while this tab is visible. A final
        // status refresh also reads the last output when the worker completes.
        LaunchedEffect(detail, tab) {
            if (tab == "Runs" && log != null && !host.client.demo && load.error == null) {
                try {
                    log = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { repo.log(slug, id) }
                } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
                catch (_: Exception) { host.problem("Couldn’t refresh the worker log. Showing the last reading.") }
            }
        }
        val comments = remember(detail) { detail.rows("comments") }
        val events = remember(detail) { detail.rows("events").asReversed() }
        val runs = remember(detail) { detail.rows("runs").asReversed() }
        val attachments = remember(detail) { detail.rows("attachments") }
        val tabs = listOf("Details", "Comments", "Activity", "Runs", "Files")
        Chips(tabs.map { label ->
            val count = detail.rows(when (label) {
                "Activity" -> "events"
                "Files" -> "attachments"
                else -> label.lowercase()
            }).size
            label to if (count > 0) "$label $count" else label
        }, tab) { tab = it }
        key(tab) {
            WorkList(Modifier.weight(1f)) {
                item {
                    WorkGroup {
                        Hint(parts(board.selected.boardName, card.status.human(), card.str("assignee").orNull() ?: "Unassigned"))
                        SelectionContainer { Text(masked(card.title), style = MaterialTheme.typography.titleLarge) }
                        Hint(parts(card.id, if (card.optInt("priority") > 0) "Priority ${card.optInt("priority")}" else null,
                            dateLabel(card.str("created_at"))))
                        if (card.status == "blocked" && card.str("block_kind").isNotEmpty()) Hint(masked(card.cardSummary()))
                    }
                }
                when (tab) {
                    "Details" -> item {
                        if (card.str("body").isNotBlank()) WorkGroup {
                            Hint("Details")
                            SelectionContainer { Text(masked(card.str("body"))) }
                        }
                        listOf("result" to "Result", "latest_summary" to "Latest update", "last_failure_error" to "Last error")
                            .forEach { (key, heading) ->
                                val text = card.str(key)
                                if (text.isNotBlank() && !(key == "latest_summary" && text == card.str("result"))) WorkGroup {
                                    Text(heading, style = MaterialTheme.typography.titleMedium)
                                    SelectionContainer { Text(masked(text)) }
                                }
                            }
                        card.rows("diagnostics").forEach { issue -> WorkGroup {
                            Text(masked(issue.title), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.error)
                            Hint(masked(issue.str("detail")))
                        } }
                        if (editable) WorkGroup {
                            val lanes = (manualLanes - "archived").filter { it in board.lanes || it == card.status }
                            Choice("Move to", card.status, lanes.map { it to it.human() }) { next ->
                                if (next != card.status) {
                                    val warning = when {
                                        next == "ready" -> "Hermes may start immediately and use paid models or tools."
                                        card.status in listOf("running", "review") -> "A worker is active. Moving this card may interrupt work or leave a run active."
                                        next == "done" -> "This can release dependent cards for work."
                                        else -> "This changes the shared board for all Bots."
                                    }
                                    host.ask("Move to ${next.human()}?", warning, if (next == "ready") "Queue task" else "Move card") {
                                        host.submit({ repo.patch(slug, card, obj("status" to next)) }, ::failed) {
                                            refresh()
                                            host.info("Moved to ${next.human()}.")
                                        }
                                    }
                                }
                            }
                            Hint(laneHelp[card.status].orEmpty())
                            Choice("Assignee", card.str("assignee"), listOf("" to "Unassigned") + board.people.map { it to it }) {
                                who -> if (who != card.str("assignee")) {
                                    val label = if (who.isEmpty()) "Unassign" else "Assign to $who"
                                    host.ask("$label?", "Hermes reclaims active work first. Ready cards can run immediately, including with a default Bot.", label) {
                                        host.submit({ repo.action(slug, card, "reassign", who) }, ::failed) {
                                            refresh()
                                            host.info("Assignment updated.")
                                        }
                                    }
                                }
                            }
                            if (card.status == "running") Action("Reclaim task") {
                                host.ask("Reclaim this task?", "This interrupts the current worker and returns the task to Ready. A new run can start and incur charges.",
                                    "Reclaim", true) {
                                    host.submit({ repo.action(slug, card, "reclaim") }, ::failed) {
                                        refresh()
                                        host.info("Reclaimed. Check the new status.")
                                    }
                                }
                            }
                            Action("Estimate effort", enabled = !estimates.pending(slug, id)) {
                                host.ask("Request an estimate?", "Hermes will make a model call for this card. Charges may apply.", "Estimate") {
                                    estimates.request(state.scope, slug, card, { original ->
                                        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                                            repo.action(slug, original, "estimate")
                                        }
                                    }) { error -> if (host.stack.lastOrNull() === panel) failed(error) }
                                }
                            }
                            estimates.label(slug, card)?.let { Text(it, Modifier.testTag("kanban.estimate")) }
                        }
                        WorkGroup {
                            Text("Related work", style = MaterialTheme.typography.titleSmall)
                            val links = detail.optJSONObject("links")
                            val related = detail.rows("link_tasks")
                            val parents = links?.strings("parents").orEmpty()
                            val children = links?.strings("children").orEmpty()
                            if (parents.isEmpty() && children.isEmpty()) Hint("No linked cards.")
                            (parents + children).distinct().filterNot { it == id }.forEach { other ->
                                val row = related.firstOrNull { it.id == other }
                                WorkRow(masked(row?.title ?: other), parts(if (other in parents) "Depends on" else "Child task", row?.status?.human()),
                                    onClick = { state.open(board, other) })
                            }
                            detail.rows("child_results").forEach { child ->
                                Hint(masked(parts(child.title, child.str("result"), child.str("summary"))))
                            }
                            Action("Draft a question") { host.draft("About “${masked(card.title)}” on ${board.selected.boardName} (${card.id}), can you explain the next step?") }
                        }
                        if (editable) Actions {
                            Action("Archive card") {
                                host.ask("Archive this card?", "This hides it from the shared board. Archiving doesn’t stop work already underway.", "Archive") {
                                    host.submit({ repo.patch(slug, card, obj("status" to "archived")) }, ::failed) {
                                        host.pop()
                                        state.load.refresh()
                                        host.info("Card archived.")
                                    }
                                }
                            }
                            Action("Delete card", danger = true) {
                                host.ask("Delete “${masked(card.title)}”?", "This permanently removes the shared card with its comments and history. Work already underway may continue.",
                                    "Delete card", true) {
                                    host.submit({ repo.remove(slug, card) }, ::failed) {
                                        host.pop()
                                        state.load.refresh()
                                        host.info("Card deleted.")
                                    }
                                }
                            }
                        }
                    }
                    "Comments" -> {
                        if (comments.isEmpty()) item { Hint("No comments yet.") }
                        itemsIndexed(comments, key = { i, comment ->
                            comment.id.ifEmpty { "comment:$i:${comment.str("created_at")}" }
                        }) { _, comment -> WorkGroup {
                            Hint(parts(if (comment.str("author") == "desktop") "You" else comment.str("author"),
                                dateLabel(comment.str("created_at"))))
                            SelectionContainer { Text(masked(comment.str("body"))) }
                        } }
                    }
                    "Activity" -> {
                        if (events.isEmpty()) item { Hint("No activity yet.") }
                        itemsIndexed(events, key = { i, event ->
                            event.id.ifEmpty { "event:$i:${event.str("kind")}:${event.str("created_at")}" }
                        }) { _, event ->
                            val payload = event.optJSONObject("payload") ?: runCatching { JSONObject(event.str("payload")) }.getOrNull()
                            WorkGroup {
                                Text(parts(event.str("kind").human(), dateLabel(event.str("created_at"))), style = MaterialTheme.typography.titleSmall)
                                if (payload != null) Hint(masked(parts(payload.status.human(), payload.str("assignee"),
                                    payload.str("author"), payload.str("note"), payload.str("reason"), payload.str("summary"))))
                            }
                        }
                    }
                    "Runs" -> {
                        item {
                            Action(if (log == null) "View worker log" else "Refresh worker log") {
                                host.submit({ repo.log(slug, id) }) { log = it }
                            }
                            log?.let { WorkGroup { SelectionContainer { Text(it, style = MaterialTheme.typography.bodySmall) } } }
                            if (runs.isEmpty()) Hint("No runs yet.")
                        }
                        itemsIndexed(runs, key = { i, run ->
                            run.id.ifEmpty { "run:$i:${run.str("started_at")}:${run.str("outcome")}" }
                        }) { _, run ->
                            WorkGroup {
                                Text(parts(run.str("outcome").human(), run.status.human(), run.str("profile")), style = MaterialTheme.typography.titleMedium)
                                Hint(parts(dateLabel(run.str("started_at")), dateLabel(run.str("ended_at"))))
                                SelectionContainer { Text(masked(parts(run.str("summary"), run.str("error")))) }
                            }
                        }
                    }
                    "Files" -> {
                        item {
                            if (detail.optJSONArray("attachments") == null) Hint("This gateway doesn’t report card attachments.")
                            else {
                                if (editable) ChooseWorkFile(card.title, 25, { repo.attach(slug, card, it) }, ::refresh)
                                if (attachments.isEmpty()) Hint("No files attached.")
                            }
                        }
                        itemsIndexed(attachments, key = { i, item ->
                            item.id.ifEmpty { "file:$i:${item.str("filename")}" }
                        }) { _, item ->
                            val name = item.str("filename", "Attachment")
                            WorkGroup {
                                Text(name, style = MaterialTheme.typography.titleSmall)
                                if (item.has("size")) Hint("${item.optLong("size")} bytes")
                                Actions {
                                    Action("View file") {
                                        host.submit({
                                            require(item.optLong("size") <= 25L * 1024 * 1024) { "This file exceeds 25 MB." }
                                            WorkFile(name, checkNotNull(repo.attachment(slug, card, item, false)))
                                        }) { file -> host.push { FileResult(file) } }
                                    }
                                    if (editable) Action("Remove file", danger = true) {
                                        host.ask("Remove “$name”?", "This removes the attachment from the shared card.", "Remove file", true) {
                                            host.submit({ repo.attachment(slug, card, item, true) }, ::failed) {
                                                refresh()
                                                host.info("File removed.")
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if (tab == "Comments" && board.canWrite && !detail.readOnly()) {
            val key = slug to id
            val text = state.comments[key].orEmpty()
            val canPost = editable && text.isNotBlank() && !host.busy
            val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
            fun post(restart: Boolean) {
                if (!canPost || host.busy || state.comments[key] != text || host.stack.lastOrNull() !== panel) return
                host.submit({ repo.action(slug, card, "comments", text) }, ::failed) {
                    if (state.comments[key] == text) state.comments.remove(key)
                    if (!restart) {
                        refresh()
                        host.info("Comment posted.")
                    } else if (host.stack.lastOrNull() !== panel ||
                        !lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) {
                        refresh()
                        host.info("Comment posted. Check the card before restarting it.")
                    } else {
                        host.submit({ repo.restartAfterFeedback(slug, detail, text) }, {
                            refresh()
                            host.problem("Comment posted. Restart unconfirmed. Check Details before reclaiming the task.")
                        }) {
                            refresh()
                            host.info("Comment posted. Restart requested.")
                        }
                    }
                }
            }
            BoardCommentField(text, { state.comments[key] = it }, canPost) { post(false) }
            Actions {
                Action("Post comment", canPost) { post(false) }
                if (card.status == "running" && text.isNotBlank()) Action("Post and Start Over", canPost) {
                    host.ask("Post and start over?",
                        "Post your comment, then interrupt the current worker and return this task to Ready. A new run may incur charges.",
                        "Post and Start Over", true) { post(true) }
                }
            }
        }
    }
}
