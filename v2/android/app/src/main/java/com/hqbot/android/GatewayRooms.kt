package com.hqbot.android

import android.content.Context
import com.hqbot.android.groups.DemoAccounts
import com.hqbot.android.groups.GroupFiles
import com.hqbot.android.groups.GroupGateway
import com.hqbot.android.groups.digest
import com.hqbot.android.groups.GroupMirror
import com.hqbot.android.groups.GroupRoom
import com.hqbot.android.groups.GroupsPolicy
import com.hqbot.android.groups.HostedGroups
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.withTimeoutOrNull

internal fun invalidateGatewayRooms(accountId: String? = null) {
    GatewayRoomsCache.invalidate(accountId)
}

internal object GatewayRoomsCache {
    internal data class Key(val accountId: String, val profile: String, val demo: Boolean)
    internal data class Snapshot(
        val visible: List<GatewayRoom>,
        val watched: List<GroupRoom>,
        val savedAtMs: Long,
        val generation: Long,
    )
    internal data class BookMeta(val updated: Long, val writeVersion: Long, val hidden: Boolean, val pinned: Long)
    private class Flight(
        val generation: Long,
        val deferred: Deferred<Pair<List<GatewayRoom>, List<GroupRoom>>>,
        var readers: Int = 0,
    )

    private const val TTL_MS = 20_000L
    private const val MAX_ACCOUNTS = 8
    private const val MAX_META_PER_ACCOUNT = 256

    private val lock = Any()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val generations = HashMap<String, Long>()
    private var globalEpoch = 0L
    private val entries = LinkedHashMap<Key, Snapshot>(16, 0.75f, true)
    private val bookMeta = HashMap<String, LinkedHashMap<String, BookMeta>>()
    private val flights = HashMap<Key, Flight>()

    private fun currentGenLocked(accountId: String): Long = generations[accountId] ?: globalEpoch

    fun generation(accountId: String): Long = synchronized(lock) { currentGenLocked(accountId) }

    fun peek(key: Key, nowMs: Long = System.nanoTime() / 1_000_000L): Snapshot? = synchronized(lock) {
        val snap = entries[key] ?: return null
        val gen = currentGenLocked(key.accountId)
        val age = nowMs - snap.savedAtMs
        if (snap.generation != gen || age < 0L || age > TTL_MS) {
            entries.remove(key)
            return null
        }
        snap
    }

    fun put(
        key: Key,
        generation: Long,
        visible: List<GatewayRoom>,
        watched: List<GroupRoom>,
        nowMs: Long = System.nanoTime() / 1_000_000L,
    ) = synchronized(lock) {
        val currentGen = currentGenLocked(key.accountId)
        if (generation != currentGen) return
        entries[key] = Snapshot(visible, watched, nowMs, generation)
        while (entries.size > MAX_ACCOUNTS) entries.remove(entries.keys.first())
    }

    fun cachedBookMeta(accountId: String, bookId: String, updated: Long, writeVersion: Long): BookMeta? = synchronized(lock) {
        val meta = bookMeta[accountId]?.get(bookId) ?: return null
        if (meta.updated == updated && meta.writeVersion == writeVersion) meta else null
    }

    fun putBookMeta(accountId: String, bookId: String, meta: BookMeta) = synchronized(lock) {
        val table = bookMeta.getOrPut(accountId) { LinkedHashMap(32, 0.75f, true) }
        table[bookId] = meta
        while (table.size > MAX_META_PER_ACCOUNT) table.remove(table.keys.first())
    }

    fun invalidate(accountId: String? = null) = synchronized(lock) {
        if (accountId == null) {
            globalEpoch = maxOf(globalEpoch, generations.values.maxOrNull() ?: 0L) + 1L
            generations.clear()
            entries.clear()
            bookMeta.clear()
            val iter = flights.entries.iterator()
            while (iter.hasNext()) {
                val (_, flight) = iter.next()
                iter.remove()
                flight.deferred.cancel()
            }
        } else {
            generations[accountId] = currentGenLocked(accountId) + 1L
            entries.keys.removeAll { it.accountId == accountId }
            bookMeta.remove(accountId)
            val iter = flights.entries.iterator()
            while (iter.hasNext()) {
                val (key, flight) = iter.next()
                if (key.accountId == accountId) {
                    iter.remove()
                    flight.deferred.cancel()
                }
            }
        }
    }

    fun invalidateExcept(accountId: String) = synchronized(lock) {
        val keepGen = currentGenLocked(accountId)
        globalEpoch = maxOf(globalEpoch, generations.values.maxOrNull() ?: 0L) + 1L
        generations.clear()
        if (accountId.isNotBlank()) generations[accountId] = keepGen
        entries.keys.removeAll { it.accountId != accountId }
        bookMeta.keys.removeAll { it != accountId }
        val iter = flights.entries.iterator()
        while (iter.hasNext()) {
            val (key, flight) = iter.next()
            if (key.accountId != accountId) {
                iter.remove()
                flight.deferred.cancel()
            }
        }
    }

    suspend fun singleflight(
        key: Key,
        work: suspend (Long) -> Pair<List<GatewayRoom>, List<GroupRoom>>,
    ): Pair<List<GatewayRoom>, List<GroupRoom>> {
        val flight = synchronized(lock) {
            val gen = currentGenLocked(key.accountId)
            val existing = flights[key]
            val target = if (existing != null && existing.generation == gen && !existing.deferred.isCancelled) {
                existing
            } else {
                val deferred = scope.async(start = CoroutineStart.LAZY) { work(gen) }
                Flight(gen, deferred).also { flights[key] = it }
            }
            target.readers++
            target
        }
        return try {
            flight.deferred.await()
        } finally {
            synchronized(lock) {
                flight.readers--
                if (flight.readers <= 0 && flights[key] === flight) {
                    flights.remove(key)
                    if (!flight.deferred.isCompleted) flight.deferred.cancel()
                }
            }
        }
    }
}

/** Only the room directory belongs on a roster. History and controls need a fresh live GroupHub
 * after focus has moved and the destination has verified this exact account-scoped room key. */
internal suspend fun gatewayRooms(api: HqApi, app: Context? = null, current: () -> Boolean) =
    visibleGatewayRooms(api, app, current, null)

internal suspend fun visibleGatewayRooms(
    api: HqApi, app: Context?, current: () -> Boolean, inbox: HostedInbox?,
): List<GatewayRoom> {
    if (!current() || api.profile !in api.profiles) return emptyList()
    val sample = if (api.demo) DemoAccounts.get(api.accountId) else null
    val profile = sample?.let { api.profile.takeIf { key -> key in it.profiles } ?: "default" } ?: api.profile
    val cacheKey = GatewayRoomsCache.Key(api.accountId, profile, api.demo)
    GatewayRoomsCache.peek(cacheKey)?.let { cached ->
        if (current()) inbox?.observe(api.accountId, cached.watched)
        return if (current()) cached.visible else emptyList()
    }
    val (visibleList, watchedList) = GatewayRoomsCache.singleflight(cacheKey) { generation ->
        val store = sample?.storage ?: app?.let { GroupFiles(it.applicationContext, api.accountId) }
        val known = mutableListOf<GroupRoom>()
        var fetchedOk = false
        try {
            val policy = GroupsPolicy(readOnly = true)
            val access = if (sample != null) GroupGateway(sample.profiles, policy, sample)
                else GroupGateway.live(api, policy, { api }, { true })
            try {
                withTimeoutOrNull(8_000) {
                    val roster = access.registry()
                    if (!roster.valid) return@withTimeoutOrNull
                    fetchedOk = true
                    known += GroupMirror(roster).records.values.map { it.room }
                    val caps = access.capabilities(profile)
                    if ("groups.list" in caps.methods && caps.known && !caps.absent) {
                        known += HostedGroups(access).list(profile, roster, caps)
                    }
                }
            } finally { access.close() }
        } catch (e: CancellationException) {
            if (e !is TimeoutCancellationException) throw e
        } catch (_: Exception) {
            // A legacy gateway can still supply app-run rooms when it has no hosted groups service.
        }
        val roster = sample?.profiles ?: api.profiles
        val visible = mutableListOf<Pair<GatewayRoom, Long>>()
        val watched = mutableListOf<GroupRoom>()
        for (room in known.filter { it.owner in roster && it.name.isNotBlank() }
            .distinctBy { it.key }.sortedByDescending { it.updated }.take(200)) {
            val bookId = digest(room.ownerBinding, room.key)
            val writeVer = if (store is GroupFiles) GroupFiles.writeVersion(api.accountId, bookId) else -1L
            val cachedMeta = if (store is GroupFiles) {
                GatewayRoomsCache.cachedBookMeta(api.accountId, bookId, room.updated, writeVer)
            } else null
            val hidden: Boolean
            val pinned: Long
            if (cachedMeta != null) {
                hidden = cachedMeta.hidden
                pinned = cachedMeta.pinned
            } else {
                val book = try { store?.read(bookId) }
                catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) { continue }
                hidden = book?.hidden == true
                pinned = book?.pinned ?: 0L
                if (store is GroupFiles) {
                    GatewayRoomsCache.putBookMeta(
                        api.accountId, bookId, GatewayRoomsCache.BookMeta(room.updated, writeVer, hidden, pinned),
                    )
                }
            }
            if (!hidden) {
                visible += GatewayRoom(room.key, room.name) to pinned
                if (room.hosted) watched += room
            }
        }
        val sortedVisible = visible.sortedByDescending { it.second }.map { it.first }
        if (fetchedOk) {
            GatewayRoomsCache.put(cacheKey, generation, sortedVisible, watched)
        }
        sortedVisible to watched
    }
    if (current()) inbox?.observe(api.accountId, watchedList)
    return if (current()) visibleList else emptyList()
}
