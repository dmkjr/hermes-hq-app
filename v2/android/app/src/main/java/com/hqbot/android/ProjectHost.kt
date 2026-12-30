package com.hqbot.android

import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import com.hqbot.android.projects.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal fun List<ProjectSummary>.forChat(chat: ThreadRef): ProjectSummary? {
    val owned = filter { it.profile == chat.profile }
    if (chat.projectId.isNotBlank()) return owned.singleOrNull { it.id == chat.projectId }
    if (chat.cwd.isNotBlank()) return owned.singleOrNull { it.folder.isNotBlank() && it.folder.trimEnd('/') == chat.cwd.trimEnd('/') }
    return owned.singleOrNull { chat.project.isNotBlank() && it.name == chat.project }
}

internal fun ProjectSummary.newThread(bot: String, demo: Boolean): ThreadRef {
    val useId = saved && (demo || bot == profile)
    if (archived || (!useId && folder.isBlank())) throw GatewayError("Reopen this project with its own Bot to start a chat.")
    // Saved projects belong to one Bot. Other Bots get the chosen working folder only.
    return ThreadRef(bot, "", "New chat", project = name, cwd = folder, projectId = if (useId) id else "")
}

private fun HqModel.projectDirectorySource(origin: MobileGateway, target: MobileGateway, only: String): ProjectSource {
    val primary = projectSource(target)
    if (target.demo) return primary
    return SessionProjects(primary, roster = {
        withContext(Dispatchers.Main.immediate) {
            if (api !== origin || !currentGateway(target)) throw GatewayError("Reopen Projects.")
            projectRoster(only)
        }
    }, resolve = { name ->
        withContext(Dispatchers.Main.immediate) { projectSource(profileGateway(origin, name)) }
    }).apply { cacheScope = only }
}

internal val ProjectSummary.destination get() = "projects-for/$profile/$id"

internal fun projectMatches(
    query: String, profiles: Set<String>, primary: String, index: Map<String, List<ProjectSummary>>,
): List<ProjectSummary> {
    if (query.isBlank()) return emptyList()
    val eligible = (listOf(primary) + profiles).distinct().filter { it in profiles }.flatMap { owner ->
        index[owner].orEmpty().filter { it.profile == owner && !it.archived && '/' !in owner &&
            matchesWords(query, it.name, it.id, it.description, it.folder) }
    }.distinctBy { it.profile to it.id }
    val collisions = eligible.groupBy { sharedProjectFolder(it.folder) }.filterValues { group ->
        group.distinctBy { it.profile }.size != group.size
    }.keys
    val seen = hashSetOf<String>()
    return eligible.filter {
        val root = sharedProjectFolder(it.folder)
        root == null || root in collisions || seen.add(root)
    }.take(20)
}

@Composable internal fun findProjects(m: HqModel, query: String): List<ProjectSummary> {
    val owner = m.api?.takeIf { m.engine != Engine.OPENCLAW && m.online }
    var rows by remember(owner) { mutableStateOf<Map<String, List<ProjectSummary>>>(emptyMap()) }
    val active = owner != null && query.length >= 2
    LaunchedEffect(owner, active) {
        if (owner != null && active && rows.isEmpty()) {
            val cached = ProjectDirectoryCache.peek(ProjectDirectoryCache.Key(owner.accountId, owner.profile, ""))
            if (cached != null) {
                val prefs = cached.entry.prefs ?: ProjectPreferences()
                rows = cached.entry.directory.projects.map { it.summary(prefs[it.key]) }.groupBy { it.profile }
                if (cached.fresh) return@LaunchedEffect
            }
            delay(250)
            try {
                val source = m.projectDirectorySource(owner, owner, "")
                val found = withContext(Dispatchers.IO) {
                    val catalog = source.directory(includeRecents = false)
                    val prefs = optionalRead { source.preferences() } ?: ProjectPreferences()
                    if (source is SessionProjects) source.summaries(prefs)
                    else catalog.projects.map { it.summary(prefs[it.key]) }.groupBy { it.profile }
                }
                if (m.api === owner && m.currentGateway(owner)) rows = found
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { /* Local chat and destination search stays available. */ }
        }
    }
    if (!active) return emptyList()
    val profiles = m.origin?.let { setOf(it.profile) } ?: m.bots.mapTo(linkedSetOf()) { it.key }
    return projectMatches(query, profiles, owner!!.profile, m.projectIndex.toMap() + rows)
}

/** Sessions and Projects share the exact same locally visible conversation set.
 * Read it on Main and pass immutable rows to the background directory load. */
internal fun HqModel.projectRoster(only: String): ProjectRoster {
    val owners = bots.filter { (only.isEmpty() || it.key == only) && (origin == null || it.key == origin.profile) }
        .associateBy { it.key }
    val excluded = mutableSetOf<String>()
    val rows = threads.mapNotNull { thread ->
        val bot = owners[thread.profile] ?: return@mapNotNull null
        if (thread.fresh) return@mapNotNull null
        if (thread.sid == bot.primaryChat || thread.key in deletingKeys || thread.key in taskLinks.excluded ||
            thread.planChat != null || !ordinaryChat(thread.sid, "", thread.title, thread.preview, thread.hidden)) {
            excluded.add(thread.profile + "\u001f" + thread.sid)
            return@mapNotNull null
        }
        if (thread.archived) return@mapNotNull null
        val snapshot = chats[thread.key]
        ProjectChat(
            id = thread.sid, profile = thread.profile, title = thread.title, preview = thread.preview,
            time = thread.updated.takeIf { it > 0 }, cwd = thread.cwd, projectId = thread.projectId.ifBlank { null },
            pinned = isPinned(thread), unread = thread.unread, working = thread.working(snapshot),
            needsInput = thread.needsAnswer(snapshot),
        )
    }
    return ProjectRoster(rows, excluded, owners.keys)
}

internal fun ProjectSummary.matchesSelection(project: Project) =
    profile == project.profile && id == project.id && !archived && !project.archived &&
        saved == project.saved && normalized(folder) == normalized(project.root)

@Composable internal fun ProjectHost(
    m: HqModel, origin: MobileGateway, project: String = "", profile: String = "",
    directoryHeader: (@Composable (@Composable () -> Unit) -> Unit)? = null,
) {
    LaunchedEffect(origin.accountId) {
        ProjectDirectoryCache.clearExcept(origin.accountId)
    }
    // Back from another Bot's conversation must restore the selected folder in its original namespace.
    val filtered = LocalSessionDirectory.current?.profile ?: profile
    val owner = rememberSaveable(origin.accountId, project, filtered) { filtered.ifBlank { origin.profile } }
    var source by remember(origin, owner) { mutableStateOf(origin.takeIf { it.profile == owner }) }
    var failed by remember(origin, owner) { mutableStateOf(false) }
    var retry by remember { mutableIntStateOf(0) }
    LaunchedEffect(origin, owner, retry) {
        failed = false
        try { source = m.profileGateway(origin, owner) }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { failed = true }
    }
    val api = source
    if (failed || api == null) directoryHeader?.invoke { }
    when {
        failed -> EmptyState("Projects unavailable", "Reconnect to the project’s Bot and try again.", "Retry") { retry++ }
        api == null -> CircularProgressIndicator()
        else -> {
            val scope = rememberCoroutineScope()
            var target: String? = null
            var busy by remember(api) { mutableStateOf(false) }
            val only = if (project.isNotEmpty()) "" else filtered
            val source = remember(api, only) { m.projectDirectorySource(origin, api, only) }
            ProjectsPage(api, project, source, directoryHeader, canStart = !busy && m.canStartChat(),
                onOpen = { bot, sid ->
                    target = m.openProjectChat(api, bot, sid)
                },
                onNew = new@{ bot, folder, current ->
                    if (busy || !m.canStartChat() || !m.inForeground || !m.currentGateway(api) || !current()) return@new
                    busy = true
                    scope.launch {
                        try {
                            val targetApi = if (folder.profile == owner || api.demo) api
                                else m.profileGateway(origin, folder.profile)
                            val choice = projects(targetApi).singleOrNull { it.matchesSelection(folder) }
                                ?: throw GatewayError("The project changed. Reopen it and review the destination.")
                            if (current() && m.api === origin && m.currentGateway(api) && m.currentGateway(targetApi) &&
                                m.canStartChat() && m.inForeground) m.beginProjectChat(choice, bot)
                        } catch (e: CancellationException) { throw e }
                        catch (e: Exception) { m.notice = e.notice() }
                        finally { busy = false }
                    }
                },
                onDraft = { text ->
                    if (target != null && target == m.selected?.key && m.nav.page == "conversation") m.append(text)
                    target = null
                },
                onDirectory = { catalog ->
                    if (m.api === origin && m.currentGateway(api)) {
                        for ((profileKey, entries) in catalog) {
                            if (m.bots.any { it.key == profileKey }) m.projectIndex[profileKey] = entries
                        }
                        m.saveQuietProjects()
                    }
                }
            )
        }
    }
}
