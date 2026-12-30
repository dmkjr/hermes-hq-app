package com.hqbot.android.projects

import com.hqbot.android.HqApi
import java.net.URLEncoder
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** No session creation, selection, read marking or message submission is performed by this lookup. */
suspend fun projects(api: HqApi): List<ProjectSummary> = withContext(Dispatchers.IO) {
    val source = projectSource(api)
    val prefs = async { optionalRead { source.preferences() } ?: ProjectPreferences() }
    val rows = source.directory(includeRecents = false).projects
    val settings = prefs.await()
    rows.map { it.summary(settings[it.key]) }
}

internal class ProjectFailure(val words: String) : Exception(words)

private val occupiedCode = Regex("""(?:^|\b(?:rpc|code|error)\s*[:=]?\s*)[-(]?5063\b""", RegexOption.IGNORE_CASE)
private fun occupiedFolder(message: String) =
    occupiedCode.containsMatchIn(message) || message.contains("already belongs to project", ignoreCase = true)

internal fun problem(error: Throwable, fallback: String): String {
    if (error is CancellationException) throw error
    if (error is ProjectFailure) return error.words
    // Raw HTTP and RPC errors can include a URL, server output or the submitted body.
    val reason = error.message.orEmpty().lowercase()
    return when {
        "permission_denied" in reason || "403" in reason || "read_only" in reason || "read-only" in reason ->
            "This connection can’t make that change. Check your access."
        "session_busy" in reason -> "The chat is still working. Try again when it finishes."
        "revision_conflict" in reason || "stale_generation" in reason -> "The chat changed. Refresh and try again."
        occupiedFolder(reason) -> "Another project already uses this folder."
        "5062" in reason -> "This project is no longer available. Refresh projects."
        "not_a_repository" in reason -> "That folder isn’t a Git repository on the gateway."
        "invalid_public_repo" in reason -> "Enter a GitHub repository as owner/repo."
        "-32601" in reason -> "This version of Hermes doesn’t support that action."
        else -> fallback
    }
}

internal suspend fun <T> optionalRead(block: suspend () -> T): T? = try {
    block()
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (_: Exception) {
    null
}

internal sealed interface ProjectChange {
    data class Create(val name: String, val description: String, val folder: String) : ProjectChange
    data class Edit(val name: String, val description: String) : ProjectChange
    data class Link(val path: String, val label: String) : ProjectChange
    data class Primary(val path: String) : ProjectChange
    data class Unlink(val path: String) : ProjectChange
    data class Activate(val enabled: Boolean) : ProjectChange
    data class Archive(val archived: Boolean) : ProjectChange
    data object Delete : ProjectChange
}

internal fun validateChange(target: Project?, change: ProjectChange) {
    fun validateName(name: String) {
        if (name.trim().length !in 1..96 || name.any { it.isISOControl() })
            throw ProjectFailure("Enter a project name of up to 96 characters.")
    }
    if (change is ProjectChange.Create) {
        validateName(change.name)
        if (change.folder.isNotBlank() && !validFolder(change.folder))
            throw ProjectFailure("Choose a folder or enter a full gateway path.")
        return
    }
    if (target == null || !target.saved || target.home || !validIdentifier(target.id))
        throw ProjectFailure("Choose a saved project first.")
    when (change) {
        is ProjectChange.Edit -> validateName(change.name)
        is ProjectChange.Link -> {
            if (!validFolder(change.path)) throw ProjectFailure("Choose a folder or enter a full gateway path.")
            if (target.folders.any { normalized(it.path) == normalized(change.path) })
                throw ProjectFailure("This folder is already linked.")
        }
        is ProjectChange.Primary, is ProjectChange.Unlink -> {
            val path = if (change is ProjectChange.Primary) change.path else (change as ProjectChange.Unlink).path
            if (target.folders.none { it.path == path }) throw ProjectFailure("This folder is no longer linked.")
        }
        is ProjectChange.Activate -> if (target.archived && change.enabled)
            throw ProjectFailure("Restore the project before making it active.")
        else -> Unit
    }
}

internal interface ProjectSource {
    val accountId: String get() = ""
    val cacheScope: String get() = ""
    val profile: String
    val profiles: List<String>
    fun forProject(project: Project?): ProjectSource = this
    fun restoreDirectory(directory: ProjectDirectory) {}
    suspend fun directory(includeRecents: Boolean = true): ProjectDirectory
    suspend fun preferences(): ProjectPreferences
    suspend fun settings(key: String, before: ProjectOptions, next: ProjectOptions): ProjectPreferences
    suspend fun reorder(before: List<String>, next: List<String>): ProjectPreferences
    suspend fun change(project: Project?, action: ProjectChange): Project?
    suspend fun chats(project: Project, previous: ChatPage? = null): ChatPage
    suspend fun chats(project: Project, previous: ChatPage? = null, onActive: (suspend (ChatPage) -> Unit)?): ChatPage =
        chats(project, previous).also { onActive?.invoke(it) }
    suspend fun search(text: String, directory: ProjectDirectory, scoped: Project?): ChatSearch
    suspend fun folder(path: String?, typed: String = ""): FolderPage
    suspend fun models(profile: String): List<ProjectModel>
    suspend fun links(): List<RepositoryLink>
    suspend fun link(project: Project, before: RepositoryLink?, path: String?, publicRepo: String): RepositoryLink?
    suspend fun reviews(chats: List<ProjectChat>, detail: Boolean): Map<String, ReviewStatus>
    suspend fun mark(chat: ProjectChat, closed: Boolean)
    suspend fun pin(chat: ProjectChat, pinned: Boolean)
    suspend fun move(chat: ProjectChat, target: Project)
}

internal fun projectSource(api: HqApi): ProjectSource = if (api.demo) demoSource(api.accountId, api.profile) else GatewayProjects(api)

internal const val REVIEW_ROOT = "/api/plugins/hermes-hq-push/sessions/"
internal const val ADD_ON_REQUIRED = "Repository links and pull requests need the HQ add-on on this gateway."
internal const val VERIFY_CHANGE = "Hermes didn’t confirm the change. Refresh projects before trying again."
internal fun encoded(value: String): String = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
private const val MAX_SEARCH_HYDRATION = 8

private class GatewayProjects(private val api: HqApi) : ProjectSource {
    @Volatile private var directoryIndex: ProjectIndex? = null
    @Volatile private var hiddenKeys: Set<String> = emptySet()
    override val accountId = api.accountId
    override val profile = api.profile
    override val profiles = (listOf(profile) + api.profiles).filter(::validIdentifier).distinct()

    override fun restoreDirectory(directory: ProjectDirectory) {
        directoryIndex = ProjectIndex(directory.projects)
        hiddenKeys = directory.hiddenKeys
    }

    // The parent supplies the connection for this profile. Never switch it by injecting a profile into an RPC.
    private fun requireOwner(project: Project) {
        if (project.profile != profile) throw ProjectFailure("Open this project with its own Bot.")
    }

    override suspend fun preferences() = readSessionDocument(api).preferences()
    override suspend fun settings(key: String, before: ProjectOptions, next: ProjectOptions) =
        updateSettings(api, key, before, next).also { ProjectDirectoryCache.invalidate(accountId) }
    override suspend fun reorder(before: List<String>, next: List<String>) =
        updateSessionDocument(api) { it.reordered(before, next) }.also { ProjectDirectoryCache.invalidate(accountId) }

    private suspend fun saved() = readListing(api.rpc("projects.list"), profile, false)

    private suspend fun recent(archived: Boolean = false): List<ProjectChat> {
        val mode = if (archived) "only" else "exclude"
        val min = if (archived) 0 else 1
        val reply = api.request("/api/profiles/sessions?limit=200&offset=0&min_messages=$min&archived=$mode&order=recent", profile = profile)
        return reply.requiredRows("sessions", "Couldn’t load recent chats.").mapNotNull { row ->
            readChat(row, profile)?.takeIf { it.profile == profile }?.let { if (archived) it.copy(archived = true) else it }
        }
    }

    override suspend fun directory(includeRecents: Boolean): ProjectDirectory = coroutineScope {
        // Some dashboard versions expose only projects.tree and acknowledge unknown
        // reads with {}. This is usable for browsing, never proof that a save succeeded.
        var noCatalog = false
        val listing = async {
            optionalRead {
                val reply = api.rpc("projects.list")
                noCatalog = reply.length() == 0
                readListing(reply, profile, false)
            }
        }
        val tree = async { optionalRead { readListing(api.rpc("projects.tree", json("preview_limit" to 3)), profile, true) } }
        val recents = if (includeRecents) async { optionalRead { recent() } } else null
        val saved = listing.await()
        val nodes = tree.await()
        if (saved == null && nodes == null) throw ProjectFailure("Couldn’t load projects from Hermes. Check the connection and try again.")
        val recent = recents?.await()
        val own = if (nodes.orEmpty().any { it.auto }) {
            optionalRead { api.request("/api/fs/default-cwd", profile = profile).word("cwd")?.let(::normalized) }
        } else null
        val warning = when {
            saved == null && !noCatalog -> "Saved project details are unavailable. Refresh before editing."
            nodes == null -> "Project previews are unavailable. Open a project to load its chats."
            recents != null && recent == null -> "Recent chats couldn’t be refreshed. Showing the project tree."
            else -> null
        }
        combineDirectory(saved.orEmpty(), nodes.orEmpty(), recent.orEmpty(), setOfNotNull(own), warning)
            .copy(treeOnly = noCatalog && nodes != null)
            .also {
                directoryIndex = ProjectIndex(it.projects)
                hiddenKeys = it.hiddenKeys
            }
    }

    private fun verified(reply: JSONObject, id: String? = null): Project {
        if (reply.opt("ok") == false || reply.has("error") && !reply.isNull("error")) throw ProjectFailure(VERIFY_CHANGE)
        val record = reply.optJSONObject("project") ?: throw ProjectFailure(VERIFY_CHANGE)
        val project = readProject(record, profile, null, false) ?: throw ProjectFailure(VERIFY_CHANGE)
        if (id != null && project.id != id) throw ProjectFailure(VERIFY_CHANGE)
        return project
    }

    private suspend fun create(action: ProjectChange.Create): Project {
        val name = action.name.trim()
        val chosen = normalized(action.folder)
        val automatic = chosen.isEmpty()
        for (attempt in 1..5) {
            val folder = if (!automatic) chosen else {
                val requested = suggestedFolder(name, attempt)
                val result = try {
                    api.request("/api/files/mkdir", "POST", json("path" to requested), profile)
                } catch (e: Exception) {
                    throw ProjectFailure(problem(e, "Couldn’t make the folder. Choose an existing folder instead."))
                }
                if (result.opt("ok") == false || result.word("error") != null)
                    throw ProjectFailure("Couldn’t make the folder. Choose an existing folder instead.")
                (result.word("path") ?: requested.takeIf { result.flag("ok") && result.isNull("path") })
                    ?.takeIf { validFolder(it) }
                    ?: throw ProjectFailure("Hermes couldn’t confirm the new folder. Choose a folder instead.")
            }
            try {
                val params = json("name" to name, "description" to action.description.trim(),
                    "folders" to JSONArray(listOf(folder)), "use" to false)
                return verified(api.rpc("projects.create", params))
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                val message = e.message.orEmpty()
                // Never retry timeouts or ambiguous receipts. Only an explicitly occupied auto-folder advances.
                if (!automatic || attempt == 5 || !occupiedFolder(message)) throw e
            }
        }
        throw ProjectFailure(VERIFY_CHANGE)
    }

    override suspend fun change(project: Project?, action: ProjectChange): Project? {
        validateChange(project, action)
        if (action is ProjectChange.Create) return create(action).also { ProjectDirectoryCache.invalidate(accountId) }
        val target = project ?: throw ProjectFailure("Choose a project.")
        requireOwner(target)
        val current = saved().firstOrNull { it.id == target.id } ?: throw ProjectFailure("This project is no longer available.")
        if (target.root != current.root || target.name != current.name || target.description != current.description ||
            target.archived != current.archived || target.folders != current.folders || target.active != current.active
        ) throw ProjectFailure("The project changed. Refresh projects and review the current version.")
        val params = json("id" to target.id)
        when (action) {
            is ProjectChange.Archive -> {
                val reply = api.rpc("projects.archive", params.put("restore", !action.archived))
                val updated = readListing(reply, profile, false).firstOrNull { it.id == target.id && it.archived == action.archived }
                    ?: throw ProjectFailure(VERIFY_CHANGE)
                ProjectDirectoryCache.invalidate(accountId)
                return updated
            }
            ProjectChange.Delete -> {
                val after = readListing(api.rpc("projects.delete", params), profile, false)
                if (after.any { it.id == target.id }) throw ProjectFailure(VERIFY_CHANGE)
                ProjectDirectoryCache.invalidate(accountId)
                return null
            }
            is ProjectChange.Activate -> {
                if (current.active == action.enabled) return current
                val reply = api.rpc("projects.set_active", json("id" to target.id.takeIf { action.enabled }))
                if (!reply.has("active_id") || reply.word("active_id") != target.id.takeIf { action.enabled })
                    throw ProjectFailure(VERIFY_CHANGE)
                ProjectDirectoryCache.invalidate(accountId)
                return current.copy(active = action.enabled)
            }
            else -> Unit
        }
        val answer = when (action) {
            is ProjectChange.Edit -> api.rpc("projects.update", params.put("name", action.name.trim())
                .put("description", action.description.trim()))
            is ProjectChange.Link -> {
                params.put("path", normalized(action.path))
                if (action.label.isNotBlank()) params.put("label", action.label.trim())
                api.rpc("projects.add_folder", params)
            }
            is ProjectChange.Primary -> api.rpc("projects.set_primary", params.put("path", action.path))
            is ProjectChange.Unlink -> api.rpc("projects.remove_folder", params.put("path", action.path))
            else -> error("Unexpected project change")
        }
        val result = verified(answer, target.id).copy(active = current.active)
        val receipt = answer.optJSONObject("project") ?: throw ProjectFailure(VERIFY_CHANGE)
        val consistent = when (action) {
            is ProjectChange.Edit -> result.name == action.name.trim() && result.description == action.description.trim()
            is ProjectChange.Link -> !receipt.has("folders") || result.folders.any { folder ->
                folder.path == normalized(action.path) || (action.path.startsWith("~/") && folder.path.endsWith(action.path.drop(1)))
            }
            is ProjectChange.Primary -> result.root == normalized(action.path)
            is ProjectChange.Unlink -> result.folders.none { it.path == normalized(action.path) }
            else -> true
        }
        if (!consistent) throw ProjectFailure(VERIFY_CHANGE)
        ProjectDirectoryCache.invalidate(accountId)
        return result
    }

    override suspend fun chats(project: Project, previous: ChatPage?): ChatPage = chats(project, previous, null)

    override suspend fun chats(
        project: Project, previous: ChatPage?, onActive: (suspend (ChatPage) -> Unit)?,
    ): ChatPage = coroutineScope {
        requireOwner(project)
        val cursor = previous?.cursor
        val limit = if (cursor == null) ((previous?.limit ?: 0) + 50).coerceAtMost(500) else 50
        val params = json("project_id" to project.id)
        // A cursor returned by this gateway is evidence for paging. Older gateways accept session_limit.
        if (cursor != null) params.put("cursor", cursor).put("limit", limit) else params.put("session_limit", limit)
        val archived = if (previous == null && !project.home) async { optionalRead { recent(archived = true) } } else null
        val page = readChatPage(api.rpc("projects.project_sessions", params), project, limit)
        val index = directoryIndex ?: ProjectIndex(listOf(project))
        val hidden = hiddenKeys + page.hiddenKeys + previous?.hiddenKeys.orEmpty()
        val activeChats = mergeChats(previous?.chats.orEmpty(), page.chats).filterNot { it.key in hidden }
        val stalled = page.hasMore && ((cursor != null && cursor == page.cursor) || (page.cursor == null && limit >= 500))
        val repos = mergedRepos(previous?.repos.orEmpty(), page.repos)
        val activePage = page.copy(
            chats = activeChats, hasMore = page.hasMore && !stalled, hiddenKeys = hidden, repos = repos,
            warning = if (stalled) "This gateway couldn’t page further. Search to find older chats." else null,
        )
        if (archived != null && onActive != null) onActive(activePage)
        val older = archived?.await()
        if (archived == null) return@coroutineScope activePage
        val combined = mergeChats(previous?.chats.orEmpty(), page.chats, older.orEmpty().filter { chat ->
            index.owner(chat)?.selection == project.selection
        }).filterNot { it.key in hidden }
        activePage.copy(
            chats = combined,
            warning = when {
                stalled -> "This gateway couldn’t page further. Search to find older chats."
                older == null -> "Older archived chats couldn’t be checked."
                else -> null
            },
        )
    }

    override suspend fun search(text: String, directory: ProjectDirectory, scoped: Project?): ChatSearch {
        if (text.isBlank()) return ChatSearch()
        // A scoped connection may still have shared projects with rows stamped by other Bots.
        val visibleBots = if (scoped != null) listOf(scoped.profile) + scoped.chats.map { it.profile }
            else listOf(profile) + directory.other.map { it.profile } + directory.projects.flatMap { p -> p.chats.map { it.profile } }
        val owners = visibleBots.distinct().filter { it in profiles }
        val path = "/api/sessions/search?q=" + encoded(text.trim())
        val excluded = directory.hiddenKeys + scoped?.hiddenKeys.orEmpty()
        var partial = false
        val lists = mutableListOf<List<ProjectChat>>()
        for (group in owners.chunked(4)) {
            val answers = coroutineScope {
                group.map { owner ->
                    async {
                        optionalRead {
                            val result = api.request(path, profile = owner)
                            result.requiredRows("results", "Chat search is unavailable.").mapNotNull { row ->
                                readChat(row, owner, searchHit = true)?.takeIf { it.profile == owner && it.key !in excluded }
                            }.distinctBy { it.key }
                        }
                    }
                }.awaitAll()
            }
            if (answers.any { it == null }) partial = true
            lists.addAll(answers.filterNotNull())
        }
        val hits = buildList<ProjectChat> {
            repeat(lists.maxOfOrNull { it.size } ?: 0) { i ->
                lists.forEach { rows -> rows.getOrNull(i)?.let { add(it) } }
            }
        }
        if (scoped == null) return ChatSearch(hits, partial)
        val index = ProjectIndex(directory.projects)
        val known = scoped.chats.associateBy { it.key }
        // Search answers often lack a folder. Never present a hit from another project as a scoped result.
        val found = mutableListOf<ProjectChat>()
        val unresolved = mutableListOf<ProjectChat>()
        hits.forEach { hit ->
            val row = known[hit.key]
            when {
                row != null -> found += row.copy(preview = hit.preview.ifBlank { row.preview })
                index.owner(hit)?.selection == scoped.selection -> found += hit
                hit.cwd.isBlank() && hit.projectId == null -> unresolved += hit
            }
        }
        val toResolve = if (unresolved.size > MAX_SEARCH_HYDRATION) {
            partial = true
            unresolved.take(MAX_SEARCH_HYDRATION)
        } else unresolved
        if (toResolve.isNotEmpty()) {
            val gate = Semaphore(3)
            val records = coroutineScope {
                toResolve.map { hit ->
                    async {
                        gate.withPermit {
                            val record = optionalRead { api.request("/api/sessions/" + encoded(hit.id), profile = hit.profile) }
                            hit to record
                        }
                    }
                }.awaitAll()
            }
            for ((hit, record) in records) {
                if (record == null) {
                    partial = true
                    continue
                }
                val chat = readChat(record, hit.profile) ?: continue
                if (chat.key == hit.key && index.owner(chat)?.selection == scoped.selection)
                    found += chat.copy(preview = hit.preview.ifBlank { chat.preview })
            }
        }
        return ChatSearch(found, partial)
    }

    override suspend fun folder(path: String?, typed: String): FolderPage {
        suspend fun list(dir: String): FolderPage {
            if (dir != "/" && !validFolder(dir, false)) throw ProjectFailure("Choose a folder on the gateway.")
            val reply = api.request("/api/fs/list?path=" + encoded(dir), profile = profile)
            return readFolder(dir, reply)
        }
        if (path != null) return list(normalized(path))
        val homes = optionalRead { api.request("/api/profiles", profile = profile).rows("profiles") }.orEmpty()
        val default = homes.firstOrNull { it.flag("is_default") } ?: homes.firstOrNull { it.word("name") == "default" }
        val home = default?.word("path")?.let { Regex("^(/.+?)/\\.hermes(?:/.*)?$").matchEntire(it)?.groupValues?.get(1) }
        val cwd = optionalRead { api.request("/api/fs/default-cwd", profile = profile).word("cwd") }
        for (dir in folderStarts(typed, home, cwd)) {
            optionalRead { list(dir) }?.let { return it }
        }
        throw ProjectFailure("No gateway folder could be opened. Type the folder path or try again.")
    }

    override suspend fun models(profile: String): List<ProjectModel> =
        readModels(api.request("/api/model/options?explicit_only=1", profile = profile))

    override suspend fun links(): List<RepositoryLink> {
        val reply = api.request(REVIEW_ROOT + "pr-repos", profile = profile)
        return reply.requiredRows("repos", ADD_ON_REQUIRED).mapNotNull { row ->
            val repo = readLink(row)
            if (repo == null && row.word("project") != null)
                throw ProjectFailure("Hermes returned an incomplete repository link. Refresh before editing.")
            repo
        }
    }

    override suspend fun link(
        project: Project, before: RepositoryLink?, path: String?, publicRepo: String,
    ): RepositoryLink? {
        requireOwner(project)
        val key = project.key
        if (!validFolder(key, false)) throw ProjectFailure("Link a primary project folder first.")
        val existing = links().filter { it.project == key }
        if (existing.size > 1 || existing.firstOrNull() != before)
            throw ProjectFailure("The repository link changed. Reopen it and check the current folder.")
        val endpoint = REVIEW_ROOT + "pr-repos"
        if (path == null) {
            if (before == null) throw ProjectFailure("This repository is no longer linked.")
            val result = api.request("$endpoint?project=" + encoded(key), "DELETE", profile = profile)
            if (!result.flag("ok")) throw ProjectFailure(VERIFY_CHANGE)
            return null
        }
        val target = normalized(path)
        if (!validFolder(target, false)) throw ProjectFailure("Choose an absolute folder on the gateway.")
        val repo = publicRepository(publicRepo) ?: throw ProjectFailure("Enter a GitHub repository as owner/repo.")
        val body = json("project" to key, "path" to target, "public_repo" to repo.ifBlank { null })
        val result = api.request(endpoint, "PUT", body, profile)
        val saved = result.optJSONObject("repo")?.let(::readLink)
        if (saved == null || saved.project != key || saved.path != target) throw ProjectFailure(VERIFY_CHANGE)
        return saved
    }

    override suspend fun reviews(chats: List<ProjectChat>, detail: Boolean): Map<String, ReviewStatus> {
        val targets = chats.distinctBy { it.key }.filter { validIdentifier(it.id) && it.profile in profiles }
        val result = mutableMapOf<String, ReviewStatus>()
        for (group in targets.groupBy { it.profile }.values) {
            for (chunk in group.chunked(if (detail) 1 else 32)) {
                val body = json("sessions" to JSONArray(chunk.map { json("profile" to it.profile, "id" to it.id) }))
                if (detail) body.put("fresh", true).put("detail", true)
                val reply = api.request(REVIEW_ROOT + "pr-status", "POST", body, chunk.first().profile)
                val requested = chunk.associateBy { it.profile to it.id }
                reply.requiredRows("sessions", ADD_ON_REQUIRED).forEach { row ->
                    val owner = row.word("profile") ?: return@forEach
                    val id = row.word("id") ?: return@forEach
                    val chat = requested[owner to id] ?: return@forEach
                    result[chat.key] = readReview(row, detail)
                }
                // An omitted row is unknown. Only an explicit "none" establishes that a chat has no PR.
                if (!detail) chunk.forEach { chat ->
                    result.putIfAbsent(chat.key, ReviewStatus(PullItem(PullState.Unknown)))
                }
            }
        }
        if (detail && result.size != chats.distinctBy { it.key }.size)
            throw ProjectFailure("Hermes didn’t return review status for this chat. Refresh to try again.")
        return result
    }

    override suspend fun mark(chat: ProjectChat, closed: Boolean) {
        checkChat(chat)
        val body = json("profile" to chat.profile, "id" to chat.id, "closed" to closed)
        val answer = api.request(REVIEW_ROOT + "pr-mark", "PUT", body, chat.profile)
        if (!answer.flag("ok") || answer.opt("closed") != closed) throw ProjectFailure(VERIFY_CHANGE)
    }

    private fun checkChat(chat: ProjectChat) {
        if (chat.profile !in profiles || !validIdentifier(chat.id) || chat.id == "." || chat.id == "..")
            throw ProjectFailure("Choose a saved chat with an available Bot.")
    }

    override suspend fun pin(chat: ProjectChat, pinned: Boolean) {
        checkChat(chat)
        val path = "/api/sessions/" + encoded(chat.id)
        val snapshot = api.request("$path/mutation-snapshot", profile = chat.profile)
        val revision = snapshot.whole("runtime_revision")
        if (!snapshot.flag("exists") || revision == null)
            throw ProjectFailure("Hermes couldn’t verify this chat. Refresh before changing its pin.")
        val body = json(
            "profile" to chat.profile, "pinned" to pinned, "expected_revision" to revision,
            "request_id" to UUID.randomUUID().toString(),
        )
        snapshot.whole("runtime_generation")?.let { body.put("expected_generation", it) }
        val answer = api.request(path, "PATCH", body, chat.profile)
        if (answer.opt("ok") == false || answer.has("error") && !answer.isNull("error") ||
            (answer.has("pinned") && answer.opt("pinned") != pinned)
        ) throw ProjectFailure(VERIFY_CHANGE)
        if (!answer.flag("ok") && answer.opt("pinned") != pinned) {
            val confirmed = optionalRead { api.request(path, profile = chat.profile) }
            if (confirmed == null || confirmed.word("id") != chat.id || confirmed.opt("pinned") != pinned ||
                (confirmed.word("profile") ?: confirmed.word("profile_name") ?: chat.profile) != chat.profile
            ) throw ProjectFailure(VERIFY_CHANGE)
        }
        ProjectDirectoryCache.invalidate(accountId)
    }

    override suspend fun move(chat: ProjectChat, target: Project) {
        checkChat(chat)
        requireOwner(target)
        if (chat.profile != target.profile || target.archived || !validFolder(target.root))
            throw ProjectFailure("Choose a current project for this Bot with a working folder.")
        val reply = api.rpc("session.workspace.move", json("session_key" to chat.id, "cwd" to target.root))
        if (normalized(reply.word("cwd").orEmpty()) != normalized(target.root)) throw ProjectFailure(VERIFY_CHANGE)
        ProjectDirectoryCache.invalidate(accountId)
    }
}
