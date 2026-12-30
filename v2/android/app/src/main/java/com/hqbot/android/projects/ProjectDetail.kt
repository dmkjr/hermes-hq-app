package com.hqbot.android.projects

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private data class ChatRead(val epoch: Int, val page: Int, val project: String)

@Composable
internal fun ColumnScope.ProjectDetail(
    state: ProjectsState, project: Project, directory: ProjectDirectory,
    query: String, changeQuery: (String) -> Unit, search: FocusRequester, callbacks: ProjectCallbacks,
    canStart: Boolean, onBack: (() -> Unit)?,
) {
    val options = state.prefs[project.key]
    var page by remember { mutableStateOf<ChatPage?>(null) }
    var more by remember { mutableIntStateOf(0) }
    val request = ChatRead(state.loadedEpoch, more, project.id)
    var completed by remember { mutableStateOf<ChatRead?>(null) }
    // A fast refresh can start and finish between frames with identical chat rows.
    // Reviews must run for the completed request, even if the spinner never appeared.
    val loading = completed != request
    var chatError by remember { mutableStateOf<String?>(null) }
    var checking by remember { mutableStateOf(false) }
    var reviewError by remember { mutableStateOf<String?>(null) }
    var linked by remember(project.key) { mutableStateOf<RepositoryLink?>(null) }
    var linksKnown by remember(project.key) { mutableStateOf(false) }
    var reviews by remember { mutableStateOf<Map<String, ReviewStatus>>(emptyMap()) }
    var filter by remember(options.coding) { mutableStateOf(ProjectFilter()) }
    var pickingLane by remember { mutableStateOf(false) }
    var reviewGeneration by remember { mutableStateOf<Pair<Int, Int>?>(null) }
    var folded by remember { mutableStateOf(setOf("Done")) }
    var expanded by remember { mutableStateOf(emptySet<String>()) }
    val position = rememberLazyListState()
    LaunchedEffect(request) {
        if (request.epoch < 0 || request.epoch != state.epoch) return@LaunchedEffect
        val prior = if (completed?.epoch == request.epoch && more > 0) page else null
        chatError = null
        try {
            val result = withContext(Dispatchers.IO) {
                state.source.chats(project, prior) { interim ->
                    withContext(Dispatchers.Main.immediate) {
                        if (request.epoch == state.epoch) page = interim
                    }
                }
            }
            if (request.epoch == state.epoch) page = result
        } catch (e: Exception) {
            chatError = problem(e, "Couldn’t load this project’s chats. Showing available previews.")
        }
        completed = request
    }

    val hidden = remember(project.hiddenKeys, page?.hiddenKeys) { project.hiddenKeys + page?.hiddenKeys.orEmpty() }
    val chats = remember(project.chats, page, hidden) {
        mergeChats(project.chats, page?.chats.orEmpty()).filterNot { it.key in hidden }
    }
    val repos = remember(page?.repos, project.repos) { mergedRepos(project.repos, page?.repos.orEmpty()) }
    val lanes = remember(repos, chats) {
        repos.flatMap { it.lanes }.ifEmpty {
            chats.mapNotNull { c -> c.branch.takeIf(String::isNotBlank)?.let { BranchLane(it, repository = normalized(c.repo)) } }
                .distinctBy { it.identity }
        }
    }
    val effectiveFilter = filter.lane?.let { old ->
        filter.copy(lane = lanes.firstOrNull { it.identity == old.identity } ?: old)
    } ?: filter
    val full = remember(project, chats, repos, hidden) { project.copy(chats = chats, repos = repos, hiddenKeys = hidden) }
    val now = remember(chats, state.epoch) { System.currentTimeMillis() }

    LaunchedEffect(project.key, options.coding, state.reviewEpoch, state.loadedEpoch) {
        linksKnown = false
        linked = null
        if (!options.coding || state.loadedEpoch != state.epoch || !validFolder(project.key, false)) return@LaunchedEffect
        val links = optionalRead { withContext(Dispatchers.IO) { state.source.forProject(project).links() } }
        linksKnown = links != null
        linked = links?.firstOrNull { it.project == project.key }
    }
    val matches = searchChats(state, directory, full, query)
    val reviewTargets = remember(chats, matches.chats, hidden) {
        (chats + matches.chats).distinctBy { it.key }.filterNot { it.key in hidden }
    }
    LaunchedEffect(reviewTargets, options.coding, state.reviewEpoch, request, loading) {
        reviewError = null
        if (!options.coding) {
            reviews = emptyMap()
            reviewGeneration = null
            checking = false
            return@LaunchedEffect
        }
        if (loading || request.epoch != state.epoch || reviewTargets.isEmpty()) return@LaunchedEffect
        checking = true
        try {
            val generation = request.epoch to state.reviewEpoch
            val currentKeys = reviewTargets.map { it.key }.toSet()
            val refreshed = linkedMapOf<String, ReviewStatus>()
            if (generation == reviewGeneration) refreshed.putAll(reviews.filterKeys { it in currentKeys })
            // A new cursor page should not refetch every previously reviewed chat.
            for (batch in reviewTargets.filterNot { it.key in refreshed }.chunked(32)) {
                val response = withContext(Dispatchers.IO) { state.source.reviews(batch, detail = false) }
                if (request.epoch != state.epoch || generation.second != state.reviewEpoch) return@LaunchedEffect
                refreshed.putAll(response)
                reviews = reviews + response
            }
            reviews = refreshed.toMap()
            reviewGeneration = generation
            if (reviewTargets.any { it.key !in refreshed }) reviewError = "Some chats have no review status. Refresh to check again."
        } catch (e: Exception) {
            reviewError = problem(e, "Couldn’t check pull requests. Check the HQ add-on or try again.")
        } finally {
            checking = false
        }
    }
    val searching = query.isNotBlank()
    val filtered = filter.active || searching
    val visible = remember(chats, query, matches, state.prefs, reviews, hidden) {
        if (!searching) chats else mergeChats(
            chats.filter {
                it.matches(query) || matchesWords(query, it.title, state.prefs.botName(it.profile),
                    reviews[it.key]?.items.orEmpty().joinToString(" ") { pr -> "${pr.label} ${pr.title} ${pr.branch}" })
            }, matches.chats,
        ).filterNot { it.key in hidden }
    }
    val groups = remember(visible, options, reviews, effectiveFilter, now) {
        groupChats(visible, options, reviews, now, effectiveFilter)
    }
    val focus = LocalFocusManager.current
    fun open(chat: ProjectChat) {
        focus.clearFocus()
        callbacks.open(chat.profile, chat.id)
    }
    fun setFilter(value: ProjectFilter) {
        filter = value
        position.requestScrollToItem(0)
    }
    val statuses = listOf(ChatState.Needs, ChatState.New, ChatState.Working)
    val statusCounts = remember(chats, options.coding) {
        if (!options.coding) chats.groupingBy { it.state }.eachCount() else emptyMap()
    }
    val pullCounts = remember(chats, reviews, options.coding) {
        if (options.coding) buildMap {
            for (chat in chats) {
                reviews[chat.key]?.states?.forEach { pr -> put(pr, (get(pr) ?: 0) + 1) }
            }
        } else emptyMap()
    }
    val stageCounts = remember(chats, options, reviews, now) {
        if (options.coding) chats.groupingBy { chat ->
            stageOf(chat, reviews[chat.key], isDone(chat, options, reviews[chat.key], now))
        }.eachCount() else emptyMap()
    }
    if (onBack != null) ProjectTopBar(state, full, canStart && !loading, callbacks, onBack)
    LazyColumn(Modifier.fillMaxWidth().weight(1f), state = position, contentPadding = PaddingValues(top = 6.dp, bottom = 20.dp)) {
        item(key = "project-info") {
            DetailHeader(state, full, options, linked, callbacks, canStart, onBack != null)
            ProjectWarnings(state, directory)
            if (loading) BusyLine("Loading project chats")
            chatError?.let { RetryNote(it) { state.refresh() } }
            page?.warning?.let { Hint(it) }
            if (checking) BusyLine("Checking pull requests")
            if (!checking && !loading && options.coding) {
                val unmatched = chats.isNotEmpty() && chats.all { reviews[it.key]?.state == PullState.Unknown }
                val failure = reviewError
                if (failure != null) RetryNote(failure) { state.reviewEpoch++ }
                else if (linksKnown && unmatched) {
                    ProjectRow(if (linked == null) "Link a repository to track pull requests"
                        else "No chats matched this repository",
                        "Review the folder and public repository.", Icons.Filled.AccountTree, enabled = state.canEdit) {
                        state.sheet = ProjectSheet.Repository(full)
                    }
                }
            }
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (options.coding) {
                    Stage.entries.forEach { stage ->
                        val count = stageCounts[stage] ?: 0
                        if (count > 0 || filter.stage == stage) {
                            val selected = filter.stage == stage
                            FilterChip(selected, { setFilter(filter.copy(stage = if (selected) null else stage)) },
                                label = { Text("${stage.label} · $count") }, modifier = Modifier.heightIn(min = 48.dp))
                        }
                    }
                } else {
                    statuses.forEach { status ->
                        val count = statusCounts[status] ?: 0
                        if (count > 0 || filter.chatState == status) {
                            val selected = filter.chatState == status
                            FilterChip(selected, { setFilter(filter.copy(chatState = if (selected) null else status)) },
                                label = { Text("${status.label} · $count") }, modifier = Modifier.heightIn(min = 48.dp))
                        }
                    }
                }
            }
            if (filter.active) {
                FilterSummary(listOfNotNull(filter.profile?.let(state.prefs::botName), filter.chatState?.label,
                    filter.stage?.label, filter.pull?.let { "PR · ${it.label}" }, filter.lane?.name).joinToString(" · ")) {
                    setFilter(ProjectFilter())
                }
            }
            if (matches.searching) BusyLine("Searching this project")
            if (matches.failed) RetryNote("Some chats couldn’t be searched. Showing available matches.") { state.refresh() }
        }

        for (group in groups) {
            val title = group.title
            val closed = !filtered && title in folded
            val capped = !filtered && title in listOf("Active", "Done", "Working", "Earlier") &&
                group.chats.size > 16 && title !in expanded
            val shown = if (capped) group.chats.take(15) else group.chats
            item(key = "heading/$title") {
                val row = if (filtered) Modifier else Modifier.clickable(role = Role.Button) {
                    folded = if (closed) folded - title else folded + title
                }
                Row(Modifier.fillMaxWidth().then(row).heightIn(min = 48.dp).padding(horizontal = 12.dp)
                    .semantics(mergeDescendants = true) {
                        heading()
                        if (!filtered) stateDescription = if (closed) "Collapsed" else "Expanded"
                    }, verticalAlignment = Alignment.CenterVertically) {
                    Text("$title · ${group.chats.size}", Modifier.weight(1f, fill = false),
                        style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (!filtered) Icon(if (closed) Icons.Filled.ChevronRight else Icons.Filled.ExpandMore, null,
                        modifier = Modifier.padding(start = 4.dp).size(21.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            if (!closed) {
                groupRows("row/", shown, { it.key }) { chat ->
                    ProjectChatRow(state, chat, full, reviews[chat.key], options.coding,
                        showBranch = options.branchRows, onOpen = { open(chat) })
                }
                if (capped) item(key = "expand/$title") {
                    TextButton(onClick = { expanded = expanded + title }, modifier = Modifier.fillMaxWidth()) {
                        Text("Show ${group.chats.size - 15} more")
                    }
                }
            }
        }
        if (groups.isEmpty() && !loading && chatError == null && !matches.searching && !matches.failed) item(key = "empty") {
            when {
                filtered -> EmptyProjectView("No matching chats", "Try another phrase or clear a filter.", Icons.Filled.Search)
                project.count == 0 && !project.hasMore -> EmptyProjectView("No chats yet", "Start a chat in this project.")
                else -> EmptyProjectView("No recent chats", "Search this project for older chats.")
            }
        }
        if (page?.hasMore == true) item(key = "more") {
            TextButton(onClick = { more++ }, enabled = !loading && state.canEdit, modifier = Modifier.fillMaxWidth()) {
                Text("Load more chats")
            }
        }
    }
    ProjectSearchBar(query, {
        changeQuery(it)
        position.requestScrollToItem(0)
    }, "Search this project", search, filter.active, submit = {
        groups.firstOrNull()?.chats?.firstOrNull()?.let(::open)
    }) { dismiss ->
        ProjectSort.entries.forEach { order ->
            MenuItem(order.label, Icons.Filled.Sort, enabled = state.canSet, checked = options.sort == order) {
                dismiss()
                state.option(full, options.copy(sort = order))
            }
        }
        val owners = chats.map { it.profile }.distinct()
        if (owners.size > 1) {
            HorizontalDivider()
            for (id in owners) {
                MenuItem(state.prefs.botName(id), Icons.Filled.Person, checked = id == filter.profile) {
                    setFilter(filter.copy(profile = id.takeUnless { it == filter.profile }))
                    dismiss()
                }
            }
        }
        if (options.coding) {
            HorizontalDivider()
            PullState.entries.forEach { pr ->
                val count = pullCounts[pr] ?: 0
                if (count > 0 || filter.pull == pr) {
                    MenuItem("${pr.label} · $count", Icons.Filled.AccountTree, checked = filter.pull == pr) {
                        setFilter(filter.copy(pull = pr.takeUnless { it == filter.pull }))
                        dismiss()
                    }
                }
            }
        }
        if (lanes.isNotEmpty()) {
            HorizontalDivider()
            if (lanes.size > 8) {
                MenuItem("Filter branches · ${lanes.size}", Icons.Filled.CallSplit, checked = filter.lane != null) {
                    dismiss()
                    pickingLane = true
                }
            } else lanes.forEach { lane ->
                val chosen = lane.identity == filter.lane?.identity
                val place = lane.repository.takeIf { repos.size > 1 && it.isNotEmpty() }?.let(::folderName)
                val label = listOfNotNull(lane.name, place, "Main".takeIf { lane.main }).joinToString(" · ")
                MenuItem(label, Icons.Filled.CallSplit, checked = chosen) {
                    setFilter(filter.copy(lane = lane.takeUnless { chosen }))
                    dismiss()
                }
            }
        }
        if (filter.active) MenuItem("Clear filters", Icons.Filled.FilterAltOff) { setFilter(ProjectFilter()); dismiss() }
    }
    if (pickingLane) {
        SearchChoiceDialog("Filter branches", "Search branches and worktrees", lanes, { lane -> lane.identity }, { lane, term ->
            matchesWords(term, lane.name, lane.path, lane.repository)
        }, { pickingLane = false }) { lane ->
            val chosen = filter.lane?.identity == lane.identity
            val subtitle = listOfNotNull(lane.path.ifBlank { lane.repository }.takeIf(String::isNotBlank),
                "Main branch".takeIf { lane.main }).joinToString(" · ")
            ProjectRow(lane.name, subtitle, Icons.Filled.CallSplit, selected = chosen) {
                pickingLane = false
                setFilter(filter.copy(lane = lane.takeUnless { chosen }))
            }
        }
    }
}

@Composable
private fun <T> SearchChoiceDialog(
    title: String, field: String, rows: List<T>, key: (T) -> Any, matches: (T, String) -> Boolean, close: () -> Unit,
    row: @Composable (T) -> Unit,
) {
    var query by remember { mutableStateOf("") }
    val filtered = remember(rows, query) { rows.filter { matches(it, query) } }
    val list = rememberLazyListState()
    ProjectDialog(title, close, scroll = false) {
        OutlinedTextField(query, { query = it; list.requestScrollToItem(0) }, Modifier.fillMaxWidth(),
            label = { Text(field) }, singleLine = true)
        LazyColumn(state = list) {
            if (filtered.isEmpty()) item(key = "empty") { Hint("No matches. Try a different search.") }
            items(filtered, key = key) { option -> row(option) }
        }
    }
}

@Composable
private fun DetailHeader(
    state: ProjectsState, project: Project, options: ProjectOptions, linked: RepositoryLink?, callbacks: ProjectCallbacks,
    canStart: Boolean, hasToolbar: Boolean,
) {
    val archived = project.archived || options.archived
    var menu by remember { mutableStateOf(false) }
    var switcher by remember { mutableStateOf(false) }
    val choices = remember(state.directory, state.prefs) { state.directory?.sorted(state.prefs, false).orEmpty() }
    val suffixes = remember(choices) { projectSuffixes(choices) }
    val preferred = state.defaultBot(project)
    val colors = MaterialTheme.colorScheme
    val look = project.effectiveLook(options)
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(top = 6.dp, start = 8.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { state.sheet = ProjectSheet.Look(project) }, enabled = state.canSet,
                modifier = Modifier.size(48.dp).semantics { contentDescription = "Change icon and color, ${lookName(look)}" }) {
                ProjectMark(project.name, project.key, if (look.empty) look.copy(style = "letters") else look, 40.dp)
            }
            Box(Modifier.weight(1f)) {
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp)
                    .clickable(enabled = choices.any { it.selection != project.selection }, role = Role.Button, onClickLabel = "Switch project") {
                        switcher = true
                    }.padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(project.name, Modifier.weight(1f, fill = false).semantics { heading() }, style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.SemiBold, maxLines = if (LocalDensity.current.fontScale > 1.35f) 5 else 3,
                        overflow = TextOverflow.Ellipsis)
                    if (choices.any { it.selection != project.selection }) Icon(Icons.Filled.ExpandMore, null, Modifier.size(20.dp))
                }
                if (switcher && choices.size > 10) {
                    SearchChoiceDialog("Switch project", "Search projects and folders", choices,
                        { p -> p.selection }, { p, term -> p.matches(term) }, { switcher = false }) { p ->
                        ProjectRow(p.name, p.root.ifBlank { suffixes[p.selection] ?: state.prefs.botName(p.profile) },
                            Icons.Filled.Folder, selected = project.selection == p.selection) {
                            switcher = false
                            state.pick(p)
                        }
                    }
                } else DropdownMenu(expanded = switcher, onDismissRequest = { switcher = false }) {
                    choices.forEach { p ->
                        val label = listOfNotNull(p.name, suffixes[p.selection]).joinToString(" · ")
                        MenuItem(label, Icons.Filled.Folder, checked = project.selection == p.selection) { switcher = false; state.pick(p) }
                    }
                }
            }
            PIcon(if (options.favorite) Icons.Filled.Star else Icons.Filled.StarBorder,
                if (options.favorite) "Remove from favorites" else "Add to favorites", state.canSet,
                if (options.favorite) colors.primary else colors.onSurfaceVariant) {
                state.option(project, options.copy(favorite = !options.favorite))
            }
            Box {
                PIcon(Icons.Filled.MoreHoriz, "Actions for ${project.name}", state.canEdit) { menu = true }
                ProjectActionsMenu(state, project, menu, { menu = false }, onDirectory = false)
            }
        }
        if (project.description.isNotBlank()) Hint(project.description)
        val meta = listOfNotNull(
            if (archived) "Archived" else if (project.active) "Active project" else null,
            if (project.auto) "Discovered folder" else null,
            state.prefs.botName(project.profile),
            project.chats.firstOrNull { it.branch.isNotEmpty() }?.branch,
        ).joinToString(" · ")
        Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f).clickable(role = Role.Button, onClickLabel = "Show folders") {
                state.sheet = ProjectSheet.Folders(project)
            }.heightIn(min = 48.dp).padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Column(Modifier.weight(1f, fill = false), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(project.root.ifBlank { "Link a working folder" }, style = MaterialTheme.typography.bodyMedium,
                        maxLines = 2, overflow = TextOverflow.Ellipsis, color = colors.onSurfaceVariant)
                    if (!hasToolbar || archived || project.active || options.coding) {
                        Text(meta, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                    }
                }
                Icon(Icons.Filled.Info, "Folder details", Modifier.size(16.dp), tint = colors.onSurfaceVariant)
            }
            if (hasToolbar) {
                project.chatCount()?.let { count ->
                    Text(if (count == 1) "1 open chat" else "$count open chats",
                        style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                }
                PIcon(Icons.Filled.Refresh, "Refresh project", state.canRefresh) { state.refresh() }
            }
        }
        if (options.coding && linked != null) {
            ProjectRow("Linked repository", listOf(linked.publicRepo ?: folderName(linked.path), linked.main).joinToString(" · "),
                Icons.Filled.AccountTree, enabled = state.canEdit) { state.sheet = ProjectSheet.Repository(project) }
        }
        if (archived || !hasToolbar || (options.coding && linked == null)) Row(
            Modifier.padding(horizontal = 12.dp, vertical = 8.dp).fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            if (!hasToolbar || archived) Button(
                onClick = { if (archived) state.archive(project) else state.startChat(project, callbacks) },
                enabled = state.canEdit && if (archived) {
                    (project.saved && !options.archived) || state.canSet
                } else canStart && validFolder(project.root) && state.availableBots(project).isNotEmpty(),
                modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
            ) {
                Icon(if (archived) Icons.Filled.Unarchive else Icons.Filled.Add, null, Modifier.size(20.dp))
                Spacer(Modifier.width(6.dp))
                Text(if (archived) "Restore project" else if (preferred == null || !state.settingsReady) "New chat"
                    else "New chat with ${state.prefs.botName(preferred)}")
            }
            if (hasToolbar && !archived) Spacer(Modifier.weight(1f))
            if (options.coding && linked == null) PIcon(Icons.Filled.AccountTree, "Repository and branches", state.canEdit) {
                state.sheet = ProjectSheet.Repository(project)
            }
            if (!hasToolbar) PIcon(Icons.Filled.Refresh, "Refresh project", state.canRefresh) { state.refresh() }
        }
    }
}

@Composable
internal fun ProjectActionsMenu(
    state: ProjectsState, project: Project, open: Boolean, close: () -> Unit, onDirectory: Boolean,
    shown: List<Project> = emptyList(),
) {
    val options = state.prefs[project.key]
    val archived = project.archived || options.archived
    fun show(sheet: ProjectSheet) {
        close()
        state.sheet = sheet
    }
    DropdownMenu(expanded = open, onDismissRequest = close) {
        if (onDirectory) MenuItem("Open project", Icons.Filled.FolderOpen) { close(); state.pick(project) }
        MenuItem("Project settings", Icons.Filled.Settings) { show(ProjectSheet.Settings(project)) }
        if (!onDirectory) MenuItem("Coding project", Icons.Filled.Code, state.canSet, checked = options.coding) {
            close()
            state.option(project, options.copy(coding = !options.coding))
        }
        if (onDirectory) MenuItem(if (options.favorite) "Remove from favorites" else "Add to favorites",
            if (options.favorite) Icons.Filled.StarBorder else Icons.Filled.Star, state.canSet) {
            close()
            state.option(project, options.copy(favorite = !options.favorite))
        }
        if (onDirectory && open) {
            movedProjectOrder(shown, project, -1, state.prefs)?.let { order ->
                MenuItem("Move up", Icons.Filled.ArrowUpward, state.canSet) { close(); state.reorder(order) }
            }
            movedProjectOrder(shown, project, 1, state.prefs)?.let { order ->
                MenuItem("Move down", Icons.Filled.ArrowDownward, state.canSet) { close(); state.reorder(order) }
            }
        }
        MenuItem("Folders", Icons.Filled.Folder) { show(ProjectSheet.Folders(project)) }
        MenuItem("Repository and branches", Icons.Filled.AccountTree) { show(ProjectSheet.Repository(project)) }
        MenuItem("Default Bot", Icons.Filled.Person, state.canSet) { show(ProjectSheet.Bots(project, true)) }
        if (!archived && validFolder(project.root)) MenuItem("New chat with…", Icons.Filled.AddComment, state.canEdit) {
            show(ProjectSheet.Bots(project, false))
        }
        HorizontalDivider()
        if (project.saved) {
            MenuItem("Edit project", Icons.Filled.Edit, state.canEdit) { show(ProjectSheet.Editor(project)) }
            if (!archived) {
                val label = if (project.active) "Clear active project" else "Set active project"
                MenuItem(label, Icons.Filled.CheckCircleOutline, state.canEdit) {
                    close()
                    state.decision = Decision("$label?", "This changes the active project for ${state.prefs.botName(project.profile)} on Hermes.",
                        if (project.active) "Clear" else "Set active") {
                        state.change(project, ProjectChange.Activate(!project.active))
                    }
                }
            }
        } else if (project.auto && !archived) {
            MenuItem("Save as project", Icons.Filled.CreateNewFolder, state.canEdit) { show(ProjectSheet.Editor(project)) }
        }
        MenuItem(if (archived) "Restore project" else "Archive project", if (archived) Icons.Filled.Unarchive else Icons.Filled.Archive,
            if (!project.saved || options.archived) state.canSet else state.canEdit) { close(); state.archive(project) }
        if (project.saved) MenuItem("Remove saved project", Icons.Filled.DeleteOutline, state.canEdit, danger = true) {
            close()
            state.remove(project)
        }
    }
}

/** The preview can give up space to its Bot. Titles and folder names can be
 * identical across profiles, so an ellipsis must not swallow the owner. */
@Composable
private fun ProjectPreview(preview: String, botName: String, large: Boolean) {
    val color = MaterialTheme.colorScheme.onSurfaceVariant
    val style = MaterialTheme.typography.bodyMedium
    if (large) {
        Text(preview, style = style, color = color, maxLines = 4, overflow = TextOverflow.Ellipsis)
        if (botName.isNotBlank()) Text(botName, style = style, color = color)
    } else {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(preview, Modifier.weight(1f, fill = false), style = style, color = color,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (botName.isNotBlank()) Text(" · $botName", Modifier.widthIn(max = 116.dp),
                style = style, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
internal fun ProjectChatRow(
    state: ProjectsState, chat: ProjectChat, project: Project?, review: ReviewStatus?, coding: Boolean,
    showBranch: Boolean = false, showProject: Boolean = false, onOpen: () -> Unit,
) {
    var menu by remember { mutableStateOf(false) }
    val options = project?.let { state.prefs[it.key] }
    val local = options?.pins?.contains(chat.key) == true
    val botName = state.prefs.botName(chat.profile)
    val colors = MaterialTheme.colorScheme
    val large = LocalDensity.current.fontScale > 1.35f
    val stamp = remember(chat.time) { shortTime(chat.time) }
    val activity = when {
        chat.needsInput -> "Waiting for you"
        chat.working -> "Working"
        chat.unread -> "Unread"
        chat.archived -> "Archived"
        else -> null
    }
    val simple = !coding && !showProject && !local && activity == null && chat.preview.isNotBlank()
    val status = listOfNotNull(botName, activity, if (showProject) project?.name else null,
        if (local) "Pinned here" else if (chat.pinned) "Pinned" else null,
        if (coding && showBranch) chat.branch.takeIf(String::isNotBlank) else null,
        chat.preview.takeIf(String::isNotBlank),
    ).joinToString(" · ")
    val reviewLabel = review?.takeUnless { it.state == PullState.None }?.let { answer ->
        val verdict = if (answer.manual || !answer.lead.pending) null else when (answer.lead.checks?.state) {
            CheckState.Failed -> "Checks failing"
            CheckState.Passed -> "Checks passed"
            CheckState.Running -> "Checks running"
            null -> null
        }
        listOfNotNull(answer.summary, verdict, answer.lead.size?.counts).joinToString(" · ")
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).rowClick(onOpen) { menu = true }.heightIn(min = 60.dp)
            .padding(start = 6.dp, top = 7.dp, bottom = 7.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            BotMark(chat.profile)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(chat.title, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium,
                        maxLines = if (large) 4 else 2, overflow = TextOverflow.Ellipsis,
                        fontWeight = if (chat.unread || chat.needsInput) FontWeight.SemiBold else FontWeight.Medium)
                    if (stamp.isNotEmpty() && !large && !coding) Text(stamp, style = MaterialTheme.typography.bodySmall,
                        color = colors.onSurfaceVariant)
                }
                if (simple) ProjectPreview(chat.preview, botName, large)
                else Text(status, style = MaterialTheme.typography.bodySmall, maxLines = when {
                    large -> 5
                    chat.needsInput || showBranch -> 3
                    else -> 2
                }, overflow = TextOverflow.Ellipsis,
                    color = when { chat.needsInput -> colors.tertiary; chat.unread -> colors.primary; else -> colors.onSurfaceVariant })
                if (review != null && reviewLabel != null) Text(reviewLabel, style = MaterialTheme.typography.labelMedium,
                    color = if (review.lead.checks?.state == CheckState.Failed && !review.manual) colors.error else colors.primary)
                if (large && stamp.isNotEmpty()) Text(stamp, style = MaterialTheme.typography.labelSmall, color = colors.onSurfaceVariant)
            }
        }
        if (coding && project != null) {
            PIcon(Icons.Filled.AccountTree, "Review branches and pull requests for ${chat.title}", state.canEdit) {
                state.sheet = ProjectSheet.Review(project, chat)
            }
        }
        Box {
            PIcon(Icons.Filled.MoreHoriz, "Actions for ${chat.title}", state.canEdit) { menu = true }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                MenuItem("Open chat", Icons.Filled.ChatBubbleOutline) { menu = false; onOpen() }
                if (project != null) {
                    MenuItem("Branch and pull requests", Icons.Filled.AccountTree) {
                        menu = false
                        state.sheet = ProjectSheet.Review(project, chat)
                    }
                }
                val label = when {
                    local -> "Unpin from project"
                    chat.pinned -> "Unpin everywhere"
                    options?.localPins == true -> "Pin in project"
                    else -> "Pin everywhere"
                }
                val canPin = if (project == null) state.canEdit else state.canSet
                MenuItem(label, Icons.Filled.PushPin, canPin && !chat.archived) {
                    menu = false
                    state.togglePin(project, chat)
                }
                if (!chat.archived && !chat.working) MenuItem("Move to project", Icons.Filled.DriveFileMove) {
                    menu = false
                    state.sheet = ProjectSheet.Move(project, chat)
                }
            }
        }
    }
}
