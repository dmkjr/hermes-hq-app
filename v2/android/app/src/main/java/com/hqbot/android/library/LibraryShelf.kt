package com.hqbot.android.library

import com.hqbot.android.ActionPage
import com.hqbot.android.pullToSearch

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal class ShelfState(private val host: LibraryHost, picker: Boolean = false, val fixedOwner: String? = null) {
    val finder = LibraryFinder(picker)
    val loader = LibraryLoad<ArtifactShelf>()
    val scroll = LazyListState()
    var profiles by mutableStateOf(fixedOwner ?: "all")
    var type by mutableStateOf("All types")
    var windows by mutableIntStateOf(1)
    var force by mutableStateOf(false)
    var deepScan by mutableStateOf(false)
    var hidden by mutableStateOf(host.prefs.hidden())
    var hiddenOnly by mutableStateOf(false)
    var selection by mutableStateOf<List<LibraryFile>>(emptyList())

    fun request(owner: String) {
        if (fixedOwner != null && owner != fixedOwner) return
        profiles = owner
        windows = 1
        force = false
        deepScan = false
        selection = emptyList()
        loader.refresh(true)
    }
    fun refresh() {
        force = true
        loader.refresh()
    }
    fun visible(file: LibraryFile) = file.isHidden(hidden) == hiddenOnly
    fun hide(file: LibraryFile, hide: Boolean) {
        hidden = hidden - file.hiddenKey - file.id
        if (hide) hidden = hidden + file.id
        host.prefs.hide(hidden)
    }
    fun toggle(file: LibraryFile) {
        if (selection.any { it.id == file.id }) {
            selection = selection.filterNot { it.id == file.id }
        } else {
            if (selection.size >= 12) { host.problem("Choose up to 12 items."); return }
            val first = selection.firstOrNull()
            if (first != null && (file.profile != first.profile || file.session != first.session)) {
                host.problem("Choose items from the same chat.")
                return
            }
            selection = selection + file
        }
    }
}

private val artifactDateFormat = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)

private fun artifactDay(time: Long): String {
    if (time <= 0) return "Earlier"
    val date = Instant.ofEpochMilli(time).atZone(ZoneId.systemDefault()).toLocalDate()
    val today = LocalDate.now()
    return when (date) {
        today -> "Today"
        today.minusDays(1) -> "Yesterday"
        else -> artifactDateFormat.format(date)
    }
}

private fun Artifact.subtitle(host: LibraryHost): String =
    joinDetails(host.botName(file.profile), file.chat, if (count > 1) "×$count" else "", byteLabel(file.bytes))

@Composable
internal fun ArtifactsPage(host: LibraryHost, state: ShelfState, picker: TileBoard? = null, select: ((LibraryFile) -> Unit)? = null) {
    val search = state.finder
    val query = search.query.trim()
    val load = state.loader
    val owner = state.profiles
    val reading = owner to state.windows
    val selecting = state.selection.isNotEmpty() && select == null
    val pins = host.artifactPins
    if (select == null) pins.read { host.client.board() }
    val board = pins.result.takeIf { select == null }
    val refresh = { state.refresh(); pins.refresh() }
    LibraryKeys(host, search, refresh)
    if (select == null) DisposableEffect(selecting, state.hiddenOnly) {
        host.rootBack = when {
            selecting -> { { state.selection = emptyList() } }
            state.hiddenOnly -> { { state.hiddenOnly = false } }
            else -> null
        }
        onDispose { host.rootBack = null }
    }
    load.read(owner) {
        val owners = if (owner == "all" && state.fixedOwner == null) host.client.bots else listOf(owner)
        host.index.load(owners, reading.second, state.force, deepScan = state.deepScan) { partial ->
            withContext(Dispatchers.Main) {
                if (reading == (state.profiles to state.windows) && !state.force &&
                    partial.scanned >= (load.result?.scanned ?: 0)) load.result = partial
            }
        }.also { withContext(Dispatchers.Main) { state.force = false } }
    }
    val shelf = load.result
    val pinned = remember(board, owner) { board?.pinnedArtifacts(owner).orEmpty() }
    val byFile = remember(pinned) { pinned.associateBy { it.file.id } }
    val shown = remember(shelf, query, state.type, state.hidden, state.hiddenOnly, picker, byFile) {
        mergePinnedArtifacts(pinned, shelf?.artifacts.orEmpty()).filter { artifact ->
            val file = artifact.file
            (state.fixedOwner == null || file.profile == state.fixedOwner) &&
            (picker == null || file.profile in picker.owners && !picker.contains(file)) &&
                state.visible(file) && artifact.matches(query) && when (state.type) {
                    "Images" -> file.kind == "image"
                    "Files" -> file.kind == "file"
                    "Links" -> file.kind == "link"
                    else -> true
                }
        }
    }
    val groups = remember(shown, byFile) {
        shown.groupBy { if (it.file.id in byFile) "Pinned" else artifactDay(it.file.time) }
    }
    val first = shown.firstOrNull()
    fun open(artifact: Artifact) {
        when {
            selecting -> state.toggle(artifact.file)
            select != null -> select(artifact.file)
            else -> host.showFile(artifact.file, mentions = artifact.mentions)
        }
    }
    search.track(state.scroll, owner, query, state.type, state.hiddenOnly)
    Column(Modifier.fillMaxSize().testTag(if (select == null) "artifacts.list" else "tiles.files")) {
        if (selecting) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { state.selection = emptyList() }) { Text("Cancel") }
                LibDetail("${state.selection.size} selected", Modifier.weight(1f))
                TextButton(onClick = {
                    host.offerPin(state.selection) { state.selection = emptyList() }
                }) { Text("Add to Tiles") }
            }
        } else Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            LibMenu("Filter by type", Modifier.weight(1f), text = if (state.hiddenOnly) "Hidden" else state.type) { dismiss ->
                listOf("All types", "Images", "Files", "Links").forEach { type ->
                    LibItem(type, dismiss, selected = state.type == type && !state.hiddenOnly) {
                        state.type = type
                        state.hiddenOnly = false
                    }
                }
                if (select == null && state.hidden.isNotEmpty()) LibItem("Hidden", dismiss, Icons.Outlined.VisibilityOff,
                    selected = state.hiddenOnly) { state.type = "All types"; state.hiddenOnly = true }
            }
            if (state.fixedOwner == null) LibMenu("Filter by Bot", Modifier.weight(1f), text = if (owner == "all") "All Bots" else host.botName(owner)) { dismiss ->
                host.botChoices(host.client.bots, true).forEach { (id, name) ->
                    LibItem(name, dismiss, selected = owner == id) { state.request(id) }
                }
            }
            if (select == null && !search.visible) LibIcon(Icons.Outlined.Search, "Search artifacts") { search.focus() }
            LibIcon(Icons.Outlined.Refresh, "Refresh artifacts", !load.loading, action = refresh)
        }
        if (select != null) LibSearch(search, "Find a file or link", Modifier.padding(bottom = 6.dp)) { first?.let { open(it) } }
        LazyColumn(Modifier.weight(1f).fillMaxWidth().pullToSearch(select == null && !selecting && !search.visible) {
            search.focus()
        }, state = state.scroll, contentPadding = PaddingValues(bottom = 12.dp)) {
            if (select == null && pins.failure != null) item {
                LibNotice(LibraryNotice("Couldn’t refresh pinned files.", true, "Retry") { pins.refresh() })
            }
            if (load.loading) item {
                LoadingLine(if (shelf == null) "Checking recent chats…" else "Checked ${shelf.scanned} chats…")
            }
            load.failure?.let { error -> item { LibNotice(LibraryNotice(error, true, "Retry", refresh)) } }
            if (shelf != null && !load.loading && (shelf.skipped > 0 || shelf.missingBots > 0)) item {
                val chats = if (shelf.skipped > 0) "${shelf.skipped} chats unavailable" else ""
                val bots = if (shelf.missingBots > 0) "${shelf.missingBots} Bots unavailable" else ""
                LibNotice(LibraryNotice(joinDetails(chats, bots), true, "Retry", refresh))
            }
            if (shown.isEmpty() && !load.loading && load.failure == null && (select != null || !pins.loading)) item {
                when {
                    query.isNotEmpty() || state.type != "All types" || owner != "all" ->
                        LibEmpty("No matches", "Try a different name, type or Bot.", "Clear filters") {
                            search.close()
                            state.type = "All types"
                            if (owner != "all") state.request("all")
                        }
                    state.hiddenOnly -> LibEmpty("No hidden items", "Hidden items stay on this device.", "Show all") {
                        state.hiddenOnly = false
                    }
                    select != null -> LibEmpty("No new files or links", "Files shared in recent chats will appear here.", "Refresh", refresh)
                    else -> LibEmpty("No artifacts yet", "Files, images and links shared in chats will appear here.", "Refresh", refresh)
                }
            }
            groups.forEach { (day, group) ->
                item { LibTitle(day) }
                libRows(group, { it.file.id }, query.isNotEmpty() && group.first() == first) { record ->
                    val file = record.file
                    val active = state.selection.any { it.id == file.id }
                    LibLine(file.name, record.subtitle(host), fileIcon(file.path, file.kind),
                        trailing = {
                            when {
                                selecting -> Checkbox(checked = active, onCheckedChange = { state.toggle(file) })
                                select != null -> LibIcon(Icons.Outlined.Add, "Add ${file.name} to Tiles") { select(file) }
                                else -> LibMenu("Actions for ${file.name}") { dismiss ->
                                    LibItem("Open", dismiss, Icons.AutoMirrored.Outlined.OpenInNew) { open(record) }
                                    val pin = board?.pins?.singleOrNull { it.profile == file.profile && it.value == file.path }
                                    if (pin == null) {
                                        LibItem("Add to Tiles", dismiss, Icons.Outlined.Dashboard) { host.offerPin(listOf(file)) }
                                    } else if (!board.readOnly) {
                                        LibItem("Unpin from Tiles", dismiss, Icons.Outlined.RemoveCircleOutline) {
                                            host.confirm("Unpin “" + pin.name + "”?",
                                                "Remove this tile on your connected devices. The file and its scheduled jobs stay in place.",
                                                "Unpin", true) {
                                                host.submit(request = { host.client.commit(board, BoardEdit.Remove(pin.id)) },
                                                    failed = { failure -> pins.refresh(); host.problem(failure.reason()) }) { updated ->
                                                    pins.result = updated
                                                    host.message("Unpinned from Tiles")
                                                }
                                            }
                                        }
                                    }
                                    if (!state.hiddenOnly) LibItem("Select items", dismiss, Icons.Outlined.CheckBox) { state.toggle(file) }
                                    LibItem(if (file.kind == "link") "Copy link" else "Copy path", dismiss, Icons.Outlined.ContentCopy) {
                                        host.transfers.copy(file.path)
                                    }
                                    val hide = !state.hiddenOnly
                                    LibItem(if (hide) "Hide on this device" else "Show again", dismiss,
                                        if (hide) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility) {
                                        state.hide(file, hide)
                                        host.message(if (hide) "Hidden in Artifacts" else "Restored to Artifacts", "Undo") { state.hide(file, !hide); host.notice = null }
                                    }
                                }
                            }
                        }) { open(record) }
                }
            }
            if (shelf != null && !load.loading) item {
                Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    LibDetail(joinDetails("${shown.size} " + if (shown.size == 1) "item" else "items",
                        "${shelf.scanned} chats checked"), Modifier.weight(1f))
                    if (shelf.hasDeep && !state.deepScan) TextButton(onClick = { state.deepScan = true; load.refresh() }) {
                        Text("Deep scan")
                    }
                    if (shelf.hasOlder) TextButton(onClick = { state.windows++; load.refresh() }) { Text("Older chats") }
                }
            }
        }
        if (select == null && !selecting) LibraryField(ActionPage.ARTIFACTS, search, "Find an artifact",
            open = { first?.let { open(it) } })
    }
}
