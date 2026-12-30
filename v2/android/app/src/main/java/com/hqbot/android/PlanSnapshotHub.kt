package com.hqbot.android

import com.hqbot.android.work.PlanRepository
import com.hqbot.android.work.PlanSnapshot
import com.hqbot.android.work.WorkClient
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * Account-scoped, epoch-fenced singleflight reader for `PlanRepository.fetch()`.
 * Shared across `ObserveTaskChats`, `monitorDeadlines`, and `PublishWidgetSummaries`
 * so startup fires one request and `tasks.changed` bursts coalesce without cancel-restart livelock.
 */
internal class PlanSnapshotHub(
    private val scope: () -> CoroutineScope,
    private val clock: () -> Long = { timeNow() },
    private val followUpCoalesceMs: Long = 150L,
) {
    private data class Cached(
        val accountId: String,
        val epoch: Long,
        val revision: Long,
        val fetchedAt: Long,
        val snapshot: PlanSnapshot,
    )

    private class InFlight(
        val accountId: String,
        val epoch: Long,
        val revision: Long,
        val deferred: CompletableDeferred<PlanSnapshot> = CompletableDeferred(),
    )

    private val mutex = Mutex()
    private var epoch = 0L
    private var dirtyRevision = 0L
    private var cached: Cached? = null
    private var inFlight: InFlight? = null
    private var lastCompletedAt = 0L
    private var lastCompletedAccount = ""
    private var lastCompletedEpoch = -1L

    fun cachedRevision(accountId: String): Long = synchronized(this) {
        cached?.takeIf { it.accountId == accountId && it.epoch == epoch }?.revision ?: 0L
    }

    /** Immediately invalidate cached snapshot on `tasks.changed` without cancelling an in-flight read. */
    fun invalidate(revision: Long = -1L) {
        synchronized(this) {
            dirtyRevision = if (revision > dirtyRevision) revision else dirtyRevision + 1
            cached = null
        }
    }

    /** Epoch-fence reset on account switch or teardown so in-flight responses never poison the next account. */
    fun reset() {
        val pending = synchronized(this) {
            epoch++
            dirtyRevision = 0L
            cached = null
            lastCompletedAt = 0L
            lastCompletedAccount = ""
            lastCompletedEpoch = -1L
            inFlight.also { inFlight = null }
        }
        pending?.deferred?.cancel()
    }

    suspend fun read(
        api: HqApi,
        minRevision: Long = 0L,
        maxAgeMs: Long = 10_000L,
        force: Boolean = false,
    ): PlanSnapshot {
        val accountId = api.accountId
        var waitedCoalesce = false
        while (true) {
            var coalesceWaitMs = 0L
            val step = mutex.withLock {
                val now = clock()
                val reqRev: Long
                val ep: Long
                val hit: PlanSnapshot?
                val active: InFlight?
                synchronized(this@PlanSnapshotHub) {
                    ep = epoch
                    reqRev = maxOf(minRevision, dirtyRevision)
                    hit = if (!force) {
                        cached?.takeIf {
                            it.accountId == accountId && it.epoch == ep &&
                                it.revision >= reqRev && (now - it.fetchedAt) in 0L..maxAgeMs
                        }?.snapshot
                    } else null
                    active = inFlight?.takeIf { it.accountId == accountId && it.epoch == ep }
                    if (hit == null && active == null && !force && !waitedCoalesce &&
                        dirtyRevision > 0L && lastCompletedAccount == accountId && lastCompletedEpoch == ep
                    ) {
                        val remaining = (lastCompletedAt + followUpCoalesceMs) - now
                        if (remaining > 0L) coalesceWaitMs = remaining.coerceAtMost(followUpCoalesceMs)
                    }
                }
                if (hit != null) return hit
                if (coalesceWaitMs > 0L) {
                    null
                } else if (active != null) {
                    Quad(active, null, reqRev, ep)
                } else {
                    val fresh = InFlight(accountId, ep, reqRev)
                    synchronized(this@PlanSnapshotHub) {
                        if (epoch != ep) throw CancellationException("Account changed")
                        inFlight = fresh
                    }
                    Quad(null, fresh, reqRev, ep)
                }
            }
            if (step == null) {
                waitedCoalesce = true
                withContext(Dispatchers.Default) { delay(coalesceWaitMs) }
                continue
            }
            val (existing, started, requiredRev, currentEpoch) = step
            if (existing != null) {
                val result = existing.deferred.await()
                val latestDirty = synchronized(this) { if (epoch != currentEpoch) -1L else dirtyRevision }
                if (latestDirty < 0L) throw CancellationException("Account changed")
                if (existing.revision >= maxOf(requiredRev, latestDirty)) return result
                // A newer invalidation arrived while the prior singleflight was in flight; loop for one coalesced catch-up.
                waitedCoalesce = false
                continue
            }
            val flight = requireNotNull(started)
            // Launch on accountScope so cancelling one observer never aborts the shared singleflight read for peers.
            scope().launch(Dispatchers.IO) {
                try {
                    val snap = PlanRepository(WorkClient(api)).fetch()
                    val doneAt = clock()
                    synchronized(this@PlanSnapshotHub) {
                        if (inFlight === flight) inFlight = null
                        if (epoch == flight.epoch) {
                            lastCompletedAt = doneAt
                            lastCompletedAccount = accountId
                            lastCompletedEpoch = flight.epoch
                            if (dirtyRevision <= flight.revision) {
                                cached = Cached(accountId, flight.epoch, flight.revision, doneAt, snap)
                            }
                        }
                    }
                    flight.deferred.complete(snap)
                } catch (e: Throwable) {
                    synchronized(this@PlanSnapshotHub) {
                        if (inFlight === flight) inFlight = null
                    }
                    flight.deferred.completeExceptionally(e)
                }
            }
            val result = flight.deferred.await()
            val latestDirty = synchronized(this) { if (epoch != currentEpoch) -1L else dirtyRevision }
            if (latestDirty < 0L) throw CancellationException("Account changed")
            if (flight.revision >= latestDirty) return result
            waitedCoalesce = false
        }
    }

    private data class Quad(
        val existing: InFlight?,
        val started: InFlight?,
        val requiredRev: Long,
        val epoch: Long,
    )
}
