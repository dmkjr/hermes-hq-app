package com.hqbot.android.library

import org.json.JSONObject
import org.json.JSONArray
import com.hqbot.android.namesOf
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.hqbot.android.HqApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal val libraryRoutes = setOf("files", "review", "artifacts", "pinned")

/** The parent owns root navigation and the current chat. Panels replace the root heading. */
@Composable
fun LibraryPage(route: String, api: HqApi, sessionId: String, cwd: String, settings: JSONObject, names: Map<String, String>,
                save: (String, Any?) -> Unit, onDraft: (String, String, String) -> Unit, folder: String? = null,
                onBoard: () -> Unit = {}, folderOwner: String? = null, artifactOwner: String? = null) {
    if (artifactOwner != null && (route != "artifacts" || artifactOwner != api.profile)) return
    LaunchedEffect(api.accountId, api.demo) {
        ArtifactIndexStore.clearExcept(api.accountId, api.demo)
    }
    key(route, api.accountId, api.profile, api.profiles.toList(), api.demo, sessionId, cwd, artifactOwner) {
        val scope = rememberCoroutineScope()
        val draft by rememberUpdatedState(onDraft)
        val host = remember {
            LibraryHost(LibraryClient(api, sessionId, cwd), settings, save, scope) { bot, sid, text -> draft(bot, sid, text) }
        }
        val workspace = remember(folderOwner, folder) {
            WorkspaceState(host, route == "review").apply {
                if (route == "files" && folder != null) {
                    val owner = folderOwner ?: host.client.primary
                    if (GatewayPath.normal(folder) == folder && owner in host.client.bots) {
                        select(owner)
                        enter(folder)
                    } else host.problem("The saved folder or its Bot is unavailable.")
                }
            }
        }
        val chats = com.hqbot.android.LocalWorkspaceChats.current
        val returningFile = chats?.back as? com.hqbot.android.WorkspaceDetail.File
        LaunchedEffect(returningFile) {
            if (returningFile != null && chats != null) {
                chats.consumed()
                if (returningFile.item.profile in host.client.bots &&
                    (artifactOwner == null || artifactOwner == returningFile.item.profile)) {
                    host.showFile(returningFile.item, returningFile.canPin, returningFile.mentions)
                } else host.problem("The original Bot is no longer available.")
            }
        }
        val shelf = remember { ShelfState(host, fixedOwner = artifactOwner) }
        val tiles = remember { TileWorkspace(host) }
        val holder = rememberSaveableStateHolder()
        val panel = host.panels.lastOrNull()
        val focus = LocalFocusManager.current
        SideEffect {
            host.names = names
            host.forget = { holder.removeState(it) }
            host.clearFocus = { focus.clearFocus() }
        }
        LibraryTransfers(host)
        BackHandler(enabled = panel != null || host.busy || host.finder?.active == true || host.rootBack != null) {
            host.back()
        }
        val header = com.hqbot.android.LocalPageHeader.current
        Column(
            Modifier.fillMaxSize().imePadding().onKeyEvent { e ->
                when {
                    e.type != KeyEventType.KeyDown -> false
                    e.key == Key.Escape && (panel != null || host.finder?.active == true || host.rootBack != null) -> {
                        host.back()
                        true
                    }
                    (e.isCtrlPressed || e.isMetaPressed) && e.key == Key.F && host.finder != null -> {
                        host.finder?.focus()
                        true
                    }
                    (e.isCtrlPressed || e.isMetaPressed) && e.key == Key.R && host.reload != null && !host.busy -> {
                        host.reload?.invoke()
                        true
                    }
                    else -> false
                }
            }, horizontalAlignment = Alignment.CenterHorizontally
        ) {
            if (panel == null && header != null) header {
                if (route == "pinned") TileToolbar(tiles)
            }
            val width = if (route == "pinned" && panel == null) 1160.dp else 820.dp
            Column(Modifier.widthIn(max = width).fillMaxWidth().weight(1f).padding(horizontal = 12.dp)) {
                if (host.client.demo && header == null) Text("Demo · Fictional workspace", style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(start = 8.dp, top = 3.dp))
                if (host.busy) LinearProgressIndicator(Modifier.fillMaxWidth().semantics { contentDescription = "Working" })
                if (panel != null) {
                    Row(Modifier.fillMaxWidth().heightIn(min = 58.dp), verticalAlignment = Alignment.CenterVertically) {
                        LibIcon(Icons.AutoMirrored.Outlined.ArrowBack, "Go back", !host.busy) { host.back() }
                        Column(Modifier.weight(1f).padding(vertical = 6.dp)) {
                            Text(panel.title, Modifier.semantics { heading() }, maxLines = 2,
                                overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleLarge,
                                fontWeight = FontWeight.Bold)
                            val parent = com.hqbot.android.Directory[route]?.label
                            if (parent != null) Text(if (host.client.demo) parent + " · Demo" else parent,
                                color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelMedium)
                        }
                        panel.actions?.invoke()
                    }
                }
                host.notice?.let { note ->
                    LibNotice(note) { host.notice = null }
                }
                Box(Modifier.fillMaxWidth().weight(1f)) {
                    holder.SaveableStateProvider(panel?.id ?: 0) {
                        if (panel != null) panel.body()
                        else when (route) {
                            "files", "review" -> WorkspacePage(host, workspace)
                            "artifacts" -> ArtifactsPage(host, shelf)
                            "pinned" -> TilesPage(host, tiles, onBoard)
                            else -> LibEmpty("Unavailable", "Choose Files, Changes, Artifacts or Tiles.")
                        }
                    }
                }
            }
        }
        host.decision?.let { choice ->
            AlertDialog(
                onDismissRequest = { host.decision = null },
                title = { Text(choice.title) },
                text = { SelectionContainer { Text(choice.detail, Modifier.verticalScroll(rememberScrollState())) } },
                confirmButton = {
                    TextButton(onClick = { host.decision = null; choice.confirm() }) {
                        Text(choice.action, color = if (choice.destructive) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
                    }
                },
                dismissButton = { TextButton(onClick = { host.decision = null }) { Text(choice.cancel) } }
            )
        }
    }
}

internal class LibraryPrefs(settings: JSONObject, private val save: (String, Any?) -> Unit, private val client: LibraryClient) {
    private val account = fingerprint(client.account, client.demo.toString())
    private val prefs = JSONObject(settings.toString())
    private fun set(key: String, value: Any?) {
        prefs.put(key, value)
        save(key, value)
    }
    private fun folderKey(bot: String) = "folder." + fingerprint(bot)
    fun folder(bot: String): String? = prefs.optString(folderKey(bot)).takeIf(String::isNotBlank)?.let(GatewayPath::normal)
    fun choose(bot: String, path: String?) = set(folderKey(bot), path?.let { requireNotNull(GatewayPath.normal(it)) })
    var page: String
        get() = prefs.optString("page", "main")
        set(value) { set("page", value) }
    var layout: String
        get() = prefs.optString("layout").takeIf { it in listOf("Grid", "Cards", "List") } ?: "Grid"
        set(value) { set("layout", value) }
    var names: Boolean
        get() = prefs.optBoolean("names")
        set(value) { set("names", value) }

    private fun previewKey(pin: TilePin) = "preview." + fingerprint(account, pin.source)
    fun approved(pin: TilePin): Boolean = prefs.optBoolean(previewKey(pin), client.demo &&
        (pin.live != null || pin.value.endsWith("/Leads.tile.json") || pin.value.endsWith("/Sunrise.png")))
    fun approve(pin: TilePin, allow: Boolean) = set(previewKey(pin), allow)
    private var hiddenFiles by mutableStateOf(prefs.namesOf("hidden").toSet())
    fun hidden(): Set<String> = hiddenFiles
    fun hide(keys: Set<String>) {
        hiddenFiles = keys
        set("hidden", JSONArray(keys.toList()))
    }
    fun visible(pin: TilePin): Boolean = hiddenFiles.isEmpty() || pin.file?.isHidden(hiddenFiles) != true
}

internal class LibraryPanel(
    val id: Int, val title: String, val actions: (@Composable () -> Unit)?, val body: @Composable () -> Unit
) {
    var dirty: () -> Boolean = { false }
    var cancel: (() -> Unit)? = null
}

internal data class LibraryNotice(
    val message: String, val error: Boolean = false, val action: String? = null, val run: (() -> Unit)? = null
)
internal data class LibraryDecision(
    val title: String, val detail: String, val action: String, val destructive: Boolean, val cancel: String, val confirm: () -> Unit
)

internal class LibraryHost(
    val client: LibraryClient, settings: JSONObject, save: (String, Any?) -> Unit, val scope: CoroutineScope, private val onDraft: (String, String, String) -> Unit
) {
    var names by mutableStateOf<Map<String, String>>(emptyMap())
    val prefs = LibraryPrefs(settings, save, client)
    val index = ArtifactIndex(client)
    val artifactPins = LibraryLoad<TileBoard>()
    // Versions belong to the file. Updating a design never silently rewrites the shared pins document.
    val verifiedVersions = mutableStateMapOf<String, Int>()
    val panels = mutableStateListOf<LibraryPanel>()
    var transfers = TransferActions()
    private var serial = 0
    var forget: (Int) -> Unit = {}
    var clearFocus: () -> Unit = {}
    var finder by mutableStateOf<LibraryFinder?>(null)
    var reload: (() -> Unit)? = null
    var rootBack by mutableStateOf<(() -> Unit)?>(null)
    var busy by mutableStateOf(false)
    var notice by mutableStateOf<LibraryNotice?>(null)
    var decision by mutableStateOf<LibraryDecision?>(null)

    fun push(title: String, actions: (@Composable () -> Unit)? = null, body: @Composable () -> Unit) {
        if (busy) return
        clearFocus()
        notice = null
        panels.add(LibraryPanel(++serial, title, actions, body))
    }

    fun pop(count: Int = 1) {
        clearFocus()
        notice = null
        repeat(minOf(count, panels.size)) { forget(panels.removeAt(panels.lastIndex).id) }
    }

    fun back() {
        if (busy) return
        val current = panels.lastOrNull()
        val search = finder
        if (search?.active == true) {
            search.close()
            clearFocus()
        } else if (current == null) rootBack?.invoke()
        else if (current.dirty()) {
            confirm("Discard changes?", "Your edits are only on this device.", "Discard changes", true, "Keep editing") {
                current.cancel?.invoke() ?: pop()
            }
        } else current.cancel?.invoke() ?: pop()
    }

    fun confirm(
        title: String, detail: String, action: String, danger: Boolean = false, cancel: String = "Cancel", run: () -> Unit
    ) {
        if (!busy) decision = LibraryDecision(title, detail, action, danger, cancel, run)
    }

    fun message(text: String, action: String? = null, run: (() -> Unit)? = null) {
        notice = LibraryNotice(text, action = action, run = run)
    }

    fun problem(text: String, action: String? = null, run: (() -> Unit)? = null) {
        notice = LibraryNotice(text, true, action, run)
    }

    fun draft(text: String, owner: String = client.primary, session: String = "") {
        if (busy || text.isBlank()) return
        if (client.readOnly) return problem("This gateway is read-only. You can still view or copy the file.")
        try { client.checkScope() } catch (error: IllegalStateException) {
            problem(error.reason())
            return
        }
        if (owner !in client.bots) {
            problem("The original Bot is no longer available.")
            return
        }
        fun prepare() {
            if (client.readOnly) return problem("This gateway is read-only.")
            clearFocus()
            onDraft(owner, session, text.trim())
        }
        if (owner != client.profile) {
            confirm("Open a draft with $owner?", "Your current draft stays with ${client.primary}. Review the new message before sending.",
                "Review in chat", run = ::prepare)
        } else if (!client.demo && session.isNotBlank() && session != client.session) {
            confirm("Open the source chat?", "This file belongs to another conversation with ${botName(owner)}. Your current draft stays here.",
                "Review in chat", run = ::prepare)
        } else prepare()
    }

    fun <T> submit(request: suspend () -> T, failed: (Exception) -> Unit = { problem(it.reason()) }, success: (T) -> Unit) {
        if (busy) return
        busy = true
        notice = null
        // The IO result can trigger focus changes, document pickers or navigation.
        scope.launch(Dispatchers.Main.immediate) {
            val answer = try {
                withContext(Dispatchers.IO) {
                    client.checkScope()
                    request().also { client.checkScope() }
                }
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (failure: Exception) {
                busy = false
                failed(failure)
                return@launch
            } finally {
                busy = false
            }
            success(answer)
        }
    }
}

internal class LibraryLoad<T : Any> {
    var result by mutableStateOf<T?>(null)
    var loading by mutableStateOf(false)
        private set
    var failure by mutableStateOf<String?>(null)
        private set
    private var generation by mutableIntStateOf(0)
    private var completed = -1
    private var loadedKey: Any? = null

    fun refresh(clear: Boolean = false) {
        if (clear) result = null
        failure = null
        generation++
    }

    @Composable
    fun read(key: Any? = Unit, request: suspend () -> T) {
        val current = generation
        LaunchedEffect(this, current, key) {
            if (loadedKey == key && current == completed) return@LaunchedEffect
            withContext(Dispatchers.Main.immediate) { fetch(current, key, request) }
        }
    }

    private suspend fun fetch(current: Int, key: Any?, request: suspend () -> T) {
        if (key != loadedKey) result = null
        loading = true
        failure = null
        try {
            val data = withContext(Dispatchers.IO) { request() }
            if (current == generation) {
                result = data
                loadedKey = key
                completed = current
            }
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (error: Exception) {
            if (current == generation) failure = error.reason()
        } finally {
            if (current == generation) loading = false
        }
    }
}

internal class LibraryFinder(val permanent: Boolean = false) {
    var visible by mutableStateOf(permanent)
    var query by mutableStateOf("")
    var focusRequest by mutableIntStateOf(0)
    val active get() = if (permanent) query.isNotEmpty() else visible
    var focusedRequest = 0
    private var priorFilter: List<Any?>? = null

    /** Returning from a detail page keeps the reader's place. Only a changed query or filter jumps to the top. */
    @Composable
    fun track(list: LazyListState, vararg filters: Any?) {
        val current = filters.toList()
        LaunchedEffect(this, list, current) {
            if (priorFilter != null && priorFilter != current) list.requestScrollToItem(0)
            priorFilter = current
        }
    }

    fun focus() { visible = true; focusRequest++ }
    fun close() { visible = permanent; query = "" }
}

@Composable
internal fun LibraryKeys(host: LibraryHost, finder: LibraryFinder? = null, reload: (() -> Unit)? = null) {
    val panel = host.panels.lastOrNull()
    SideEffect {
        host.finder = finder
        host.reload = reload
    }
    DisposableEffect(panel) {
        onDispose {
            if (host.finder === finder) host.finder = null
            host.reload = null
        }
    }
}

@Composable
internal fun GuardEdits(host: LibraryHost, dirty: () -> Boolean, cancel: (() -> Unit)? = null) {
    val panel = host.panels.lastOrNull() ?: return
    SideEffect { panel.dirty = dirty; panel.cancel = cancel }
}

@Composable
internal fun LibIcon(
    icon: ImageVector, label: String, enabled: Boolean = true, modifier: Modifier = Modifier,
    tint: Color = Color.Unspecified, action: () -> Unit
) {
    IconButton(onClick = action, enabled = enabled, modifier = modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)) {
        Icon(icon, label, Modifier.size(22.dp), tint = if (tint == Color.Unspecified) LocalContentColor.current else tint)
    }
}

@Composable
internal fun LibSearch(finder: LibraryFinder, hint: String, modifier: Modifier = Modifier, open: (() -> Unit)? = null) {
    if (!finder.visible) return
    val focus = remember { FocusRequester() }
    val manager = LocalFocusManager.current
    val request = finder.focusRequest
    LaunchedEffect(finder, request) {
        if (request != finder.focusedRequest) {
            focus.requestFocus()
            finder.focusedRequest = request
        }
    }
    OutlinedTextField(
        value = finder.query, onValueChange = { finder.query = it.take(240) }, singleLine = true,
        label = { Text(hint, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        modifier = modifier.fillMaxWidth().focusRequester(focus).testTag("library.search"),
        shape = RoundedCornerShape(18.dp), textStyle = MaterialTheme.typography.bodyMedium,
        leadingIcon = { Icon(Icons.Outlined.Search, null, Modifier.size(20.dp)) },
        trailingIcon = {
            if (finder.query.isNotEmpty() || !finder.permanent) {
                LibIcon(Icons.Outlined.Close, if (finder.query.isEmpty()) "Close search" else "Clear search") {
                    if (finder.query.isNotEmpty()) finder.query = "" else { finder.close(); manager.clearFocus() }
                }
            }
        },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { manager.clearFocus(); open?.invoke() })
    )
}

@Composable
internal fun LibTitle(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier.then(Modifier.semantics { heading() }).padding(horizontal = 8.dp, vertical = 9.dp),
        color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelLarge)
}

@Composable
internal fun LibDetail(text: String, modifier: Modifier = Modifier, lines: Int = Int.MAX_VALUE, error: Boolean = false) {
    if (text.isNotEmpty()) Text(text, modifier, style = MaterialTheme.typography.bodySmall, maxLines = lines,
        overflow = TextOverflow.Ellipsis, color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
internal fun LibSurface(modifier: Modifier = Modifier, selected: Boolean = false, body: @Composable ColumnScope.() -> Unit) {
    val colors = MaterialTheme.colorScheme
    Surface(modifier.fillMaxWidth(), shape = RoundedCornerShape(16.dp),
        color = if (selected) colors.secondaryContainer else colors.surfaceContainerLow,
        border = if (colors.surface.luminance() > .5f) BorderStroke(1.dp, colors.outlineVariant.copy(alpha = .55f)) else null) {
        Column(content = body)
    }
}

@Composable
internal fun LibLine(
    title: String, detail: String = "", icon: ImageVector? = null, selected: Boolean = false,
    enabled: Boolean = true, trailing: (@Composable () -> Unit)? = null, iconColor: Color? = null,
    click: (() -> Unit)? = null
) {
    val tap = if (click == null) Modifier else Modifier.clickable(enabled = enabled, role = Role.Button, onClick = click)
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).then(tap)
        .padding(start = 12.dp, top = 7.dp, bottom = 7.dp, end = if (trailing == null) 12.dp else 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (icon != null) Icon(icon, null, Modifier.size(22.dp),
            tint = if (enabled) iconColor ?: MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, maxLines = 3,
                color = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                overflow = TextOverflow.Ellipsis)
            LibDetail(detail, lines = 3)
        }
        when {
            trailing != null -> trailing()
            selected -> Icon(Icons.Outlined.Check, "Selected", Modifier.size(20.dp), tint = MaterialTheme.colorScheme.primary)
            enabled && click != null -> Icon(Icons.Outlined.ChevronRight, null, Modifier.size(19.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** One continuous rounded group, while only visible rows are composed. */
internal fun <T> LazyListScope.libRows(
    rows: List<T>, key: (T) -> String, highlight: Boolean = false, content: @Composable (T) -> Unit
) {
    items(rows.size, key = { key(rows[it]) }) { i ->
        val colors = MaterialTheme.colorScheme
        val top = if (i == 0) 16.dp else 0.dp
        val bottom = if (i == rows.lastIndex) 16.dp else 0.dp
        Surface(Modifier.fillMaxWidth(), color = if (highlight && i == 0) colors.secondaryContainer else colors.surfaceContainerLow,
            shape = RoundedCornerShape(top, top, bottom, bottom)) {
            Column {
                content(rows[i])
                if (i != rows.lastIndex) HorizontalDivider(Modifier.padding(start = 44.dp), thickness = .5.dp,
                    color = colors.outlineVariant.copy(alpha = .62f))
            }
        }
    }
}

@Composable
internal fun LibEmpty(title: String, detail: String, action: String? = null, run: (() -> Unit)? = null) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 30.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(7.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium)
        LibDetail(detail)
        if (action != null && run != null) TextButton(onClick = run) { Text(action) }
    }
}

@Composable
internal fun LibNotice(note: LibraryNotice, dismiss: (() -> Unit)? = null) {
    val colors = MaterialTheme.colorScheme
    Surface(Modifier.fillMaxWidth().padding(vertical = 4.dp).semantics { liveRegion = LiveRegionMode.Polite },
        shape = RoundedCornerShape(12.dp), color = if (note.error) colors.errorContainer else colors.secondaryContainer) {
        Row(Modifier.padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(note.message, Modifier.weight(1f).padding(vertical = 10.dp), style = MaterialTheme.typography.bodySmall)
            if (note.action != null && note.run != null) TextButton(onClick = note.run) { Text(note.action) }
            if (dismiss != null) LibIcon(Icons.Outlined.Close, "Dismiss message", action = dismiss)
        }
    }
}

@Composable
internal fun LoadingLine(label: String) {
    Row(Modifier.fillMaxWidth().padding(vertical = 12.dp, horizontal = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
        LibDetail(label, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
    }
}

@Composable
internal fun LibMenu(
    label: String, modifier: Modifier = Modifier, text: String? = null, icon: ImageVector = Icons.Outlined.MoreVert,
    enabled: Boolean = true, content: @Composable ColumnScope.(dismiss: () -> Unit) -> Unit
) {
    var expanded by remember { mutableStateOf(false) }
    Box(modifier) {
        if (text == null) LibIcon(icon, label, enabled) { expanded = true }
        else TextButton(onClick = { expanded = true }, enabled = enabled,
            modifier = Modifier.semantics { contentDescription = label }, contentPadding = PaddingValues(horizontal = 8.dp)) {
            Text(text, Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.titleSmall)
            Icon(Icons.Outlined.ArrowDropDown, null, Modifier.size(20.dp))
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            content { expanded = false }
        }
    }
}

@Composable
internal fun LibItem(
    title: String, dismiss: () -> Unit, icon: ImageVector? = null, selected: Boolean = false,
    enabled: Boolean = true, danger: Boolean = false, action: () -> Unit
) {
    DropdownMenuItem(
        text = { Text(title, color = if (danger && enabled) MaterialTheme.colorScheme.error else Color.Unspecified) },
        enabled = enabled, onClick = { dismiss(); action() },
        leadingIcon = if (icon != null) { { Icon(icon, null, Modifier.size(20.dp)) } } else null,
        trailingIcon = if (selected) { { Icon(Icons.Outlined.Check, "Selected", Modifier.size(19.dp)) } } else null
    )
}

@Composable
internal fun LibChoice(label: String, value: String, choices: Map<String, String>, choose: (String) -> Unit) {
    var show by remember { mutableStateOf(false) }
    Box {
        LibLine(label, choices[value] ?: value, trailing = {
            Icon(Icons.Outlined.ArrowDropDown, null, Modifier.padding(end = 8.dp))
        }) { show = true }
        DropdownMenu(expanded = show, onDismissRequest = { show = false }) {
            choices.forEach { (id, name) ->
                LibItem(name, { show = false }, selected = id == value) { choose(id) }
            }
        }
    }
}

internal fun LibraryHost.botName(id: String) = names[id]?.let(::safeLabel)?.takeIf(String::isNotBlank)
    ?: if (id == "default") "Hermes" else safeLabel(id)
internal fun LibraryHost.botChoices(owners: List<String>, includeAll: Boolean = false) = linkedMapOf<String, String>().apply {
    if (includeAll) put("all", "All Bots")
    owners.forEach { put(it, botName(it)) }
}
