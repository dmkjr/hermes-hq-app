package com.hqbot.android.projects

import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

/** All rows come from the same signed-in gateway. Each tree, cursor and write
 * still belongs to one Bot. A project ID by itself is local to that Bot. */
internal data class ProjectRoster(
    val rows: List<ProjectChat>,
    val excluded: Set<String>,
    val profiles: Set<String>,
)

internal fun sharedProjectFolder(root: String): String? = normalized(root).takeIf { path ->
    validFolder(path, homeAllowed = false) && !isProfileHome(path) && "//" !in path && path == root.trimEnd('/')
}

private fun Project.sharedRoot() = if (home || archived) null else sharedProjectFolder(root)

internal data class ProjectCatalog(
    val directory: ProjectDirectory,
    val members: Map<String, List<Project>>,
    val treeOnly: Set<String>,
    val profiles: Set<String>,
)

/** Prefer the current Bot's project for editing. Two projects owned by one Bot
 * at the same path are ambiguous and must retain individual selections. */
internal fun projectCatalog(
    catalogs: Map<String, ProjectDirectory>,
    roster: ProjectRoster,
    incomplete: Boolean = false,
): ProjectCatalog {
    val primary = catalogs.values.first()
    val owners = roster.profiles
    val excluded = catalogs.values.flatMapTo(roster.excluded.toMutableSet()) { it.hiddenKeys }
    val sources = catalogs.flatMap { (owner, catalog) ->
        catalog.projects.filter { it.profile == owner && owner in owners }
    }
    sources.forEach { excluded.addAll(it.hiddenKeys) }
    val available = sources.flatMap { it.chats } + catalogs.values.flatMap { it.other }
    val known = available.mapTo(hashSetOf()) { it.key }
    // Keep the fresh per-Bot reads authoritative for chat flags, especially unpin and read.
    val rows = mergeChats(available, roster.rows.filter { it.key !in known })
        .filter { it.profile in owners && it.key !in excluded }
    val index = ProjectIndex(sources)
    val grouped = rows.groupBy { index.owner(it)?.selection }
    val byRoot = sources.groupBy { it.sharedRoot() }
    val ambiguous = byRoot.filterValues { group -> group.size != group.distinctBy { it.profile }.size }.keys
    val items = sources.map { it.copy(chats = grouped[it.selection].orEmpty()) }
    val membership = items.groupBy { item ->
        item.sharedRoot()?.takeUnless { it in ambiguous }?.let { "root:$it" } ?: "owner:" + item.selection
    }.values.associateBy { it.first().selection }
    val projects = membership.values.map { members ->
        val first = members.first()
        if (members.size == 1) return@map first
        val live = mergeChats(members.flatMap { it.chats })
        val unseen = members.sumOf { part ->
            ((part.count ?: 0) - part.chats.count { !it.archived }).coerceAtLeast(0).toLong()
        }
        first.copy(
            chats = live,
            count = (live.count { !it.archived } + unseen).coerceAtMost(Int.MAX_VALUE.toLong()).toInt(),
            updated = members.mapNotNull { it.updated }.maxOrNull(),
            hiddenKeys = members.flatMapTo(mutableSetOf()) { it.hiddenKeys },
            hasMore = members.any { it.hasMore },
        )
    }
    val warning = when {
        incomplete -> "Some Bots couldn’t refresh their projects. Check your connection and try again."
        else -> catalogs.values.firstNotNullOfOrNull { it.warning }
    }
    return ProjectCatalog(
        primary.copy(projects = projects, other = grouped[null].orEmpty(), warning = warning, hiddenKeys = excluded),
        membership,
        catalogs.filterValues { it.treeOnly }.keys,
        owners,
    )
}

internal class SessionProjects(
    private val primary: ProjectSource,
    private val roster: suspend () -> ProjectRoster,
    private val resolve: suspend (String) -> ProjectSource,
) : ProjectSource by primary {
    override var cacheScope: String = ""
        internal set
    private data class Snapshot(val sources: ConcurrentHashMap<String, ProjectSource>, val catalog: ProjectCatalog)
    @Volatile private var snapshot: Snapshot? = null

    /** Retain each original ID for notification preferences and direct search,
     * including aliases which share a single row in the project list. */
    fun summaries(prefs: ProjectPreferences): Map<String, List<ProjectSummary>> {
        val data = snapshot ?: return emptyMap()
        val rows = data.catalog.members.values.flatten().groupBy { it.profile }
        val owners = (data.sources.keys + rows.keys).distinct()
        return owners.associateWith { owner ->
            rows[owner].orEmpty().map { it.summary(prefs[it.key]) }
        }
    }

    internal fun currentCatalog(): ProjectCatalog? = snapshot?.catalog

    override fun restoreDirectory(directory: ProjectDirectory) {
        primary.restoreDirectory(directory)
    }

    private fun ownerDirectory(catalog: ProjectCatalog, owner: String): ProjectDirectory {
        val owned = catalog.members.values.flatten().filter { it.profile == owner }
        return catalog.directory.copy(projects = owned, hiddenKeys = catalog.directory.hiddenKeys)
    }

    /** Immediately restore cached catalog metadata without blocking paint on peer gateway handshakes. */
    internal fun restoreCachedCatalog(catalog: ProjectCatalog) {
        primary.restoreDirectory(ownerDirectory(catalog, profile))
        val sources = ConcurrentHashMap<String, ProjectSource>().apply { put(profile, primary) }
        snapshot = Snapshot(sources, catalog)
    }

    internal suspend fun warmPeerSources() = coroutineScope {
        val data = snapshot ?: return@coroutineScope
        val owners = data.catalog.members.values.flatten().map { it.profile }.distinct()
            .filter { it != profile && !data.sources.containsKey(it) }
        if (owners.isEmpty()) return@coroutineScope
        val gate = Semaphore(3)
        owners.map { owner ->
            async {
                gate.withPermit {
                    optionalRead { sourceFor(data, owner) }
                }
            }
        }.awaitAll()
    }

    private suspend fun sourceFor(data: Snapshot, owner: String): ProjectSource {
        data.sources[owner]?.let { return it }
        if (owner == profile) return primary.also { data.sources[owner] = it }
        val resolved = try {
            resolve(owner)
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            throw ProjectFailure("Reopen this project with its own Bot.")
        }
        if (resolved.profile != owner) throw ProjectFailure("The project Bot changed.")
        resolved.restoreDirectory(ownerDirectory(data.catalog, owner))
        return data.sources.putIfAbsent(owner, resolved) ?: resolved
    }

    override fun forProject(project: Project?): ProjectSource {
        if (project == null || project.profile == profile) return primary
        return snapshot?.sources?.get(project.profile) ?: throw ProjectFailure("Reopen this project with its own Bot.")
    }

    override suspend fun directory(includeRecents: Boolean): ProjectDirectory = coroutineScope {
        val current = primary.directory(includeRecents)
        val latest = roster()
        val rows = latest.rows.filter { it.profile in latest.profiles && it.key !in latest.excluded }
        val covered = current.projects.flatMapTo(hashSetOf()) { p -> p.chats.map { it.key } }
        // An aggregate gateway may have returned another Bot's chats already.
        // Don't connect to every saved Bot just to display a directory.
        val known = if (current.treeOnly) emptySet() else current.projects.mapNotNull { project ->
            project.sharedRoot()?.let { root -> project.id to root }
        }.toSet()
        val peers = rows.filter { row ->
            row.profile != profile && row.key !in covered &&
                (row.projectId != null || validFolder(row.cwd, homeAllowed = false)) &&
                (row.projectId == null || (row.projectId to normalized(row.cwd)) !in known)
        }
            .map { it.profile }.distinct()
        val catalogs = linkedMapOf(profile to current)
        val sources = linkedMapOf(profile to primary)
        for (batch in peers.chunked(3)) {
            val replies = batch.map { owner -> async {
                optionalRead {
                    val source = resolve(owner)
                    if (source.profile != owner) throw ProjectFailure("The project Bot changed.")
                    Triple(owner, source, source.directory(includeRecents))
                }
            } }.awaitAll()
            replies.filterNotNull().forEach { (owner, source, directory) ->
                catalogs[owner] = directory
                sources[owner] = source
            }
        }
        val catalog = projectCatalog(catalogs, latest, incomplete = sources.size != peers.size + 1)
        snapshot = Snapshot(ConcurrentHashMap(sources), catalog)
        catalog.directory
    }

    override suspend fun chats(project: Project, previous: ChatPage?): ChatPage = chats(project, previous, null)

    override suspend fun chats(
        project: Project, previous: ChatPage?, onActive: (suspend (ChatPage) -> Unit)?,
    ): ChatPage = coroutineScope {
        if (project.home) return@coroutineScope primary.chats(project, previous, onActive)
        val data = snapshot ?: run {
            directory(includeRecents = false)
            snapshot
        } ?: throw ProjectFailure("Refresh projects before opening this chat list.")
        val members = data.catalog.members[project.selection]
            ?: throw ProjectFailure("The project changed. Refresh projects.")

        fun combine(pages: Map<String, ChatPage>): ChatPage {
            val hidden = pages.values.flatMapTo(data.catalog.directory.hiddenKeys.toMutableSet()) { it.hiddenKeys }
            return ChatPage(
                chats = mergeChats(pages.values.flatMap { it.chats }).filter { it.profile in data.catalog.profiles && it.key !in hidden },
                repos = pages.values.fold(emptyList<ProjectRepo>()) { repos, page -> mergedRepos(repos, page.repos) },
                hasMore = pages.values.any { it.hasMore },
                warning = pages.values.firstNotNullOfOrNull { it.warning },
                hiddenKeys = hidden,
                parts = LinkedHashMap(pages),
            )
        }

        val interimLock = Any()
        val interimPages = linkedMapOf<String, ChatPage>()
        val gate = Semaphore(3)
        val ordered = members.map { member ->
            val prior = previous?.parts?.get(member.selection)
            if (prior != null && !prior.hasMore) {
                synchronized(interimLock) { interimPages[member.selection] = prior }
                async { member.selection to prior }
            } else {
                val count = member.count
                val complete = !member.hasMore && count != null && member.chats.count { !it.archived } >= count
                if (member.profile in data.catalog.treeOnly && complete) {
                    // No project detail RPC is needed on older dashboards when all
                    // advertised sessions were included in this exact snapshot.
                    val page = ChatPage(member.chats, member.repos)
                    synchronized(interimLock) { interimPages[member.selection] = page }
                    async { member.selection to page }
                } else {
                    async {
                        gate.withPermit {
                            val source = sourceFor(data, member.profile)
                            val page = if (onActive != null) {
                                source.chats(member, prior) { active ->
                                    val snapshotPage = synchronized(interimLock) {
                                        interimPages[member.selection] = active
                                        combine(interimPages)
                                    }
                                    onActive(snapshotPage)
                                }
                            } else {
                                source.chats(member, prior)
                            }
                            if (onActive != null) {
                                synchronized(interimLock) { interimPages[member.selection] = page }
                            }
                            member.selection to page
                        }
                    }
                }
            }
        }.awaitAll()
        val pages = linkedMapOf<String, ChatPage>()
        for ((selection, page) in ordered) pages[selection] = page
        combine(pages)
    }
}
