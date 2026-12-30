package com.hqbot.android.work

import androidx.compose.runtime.*
import com.hqbot.android.Engine
import com.hqbot.android.HqModel
import com.hqbot.android.MobileGateway
import com.hqbot.android.namesOf
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import org.json.JSONArray
import java.time.Instant

internal const val JOBS_WHEN_SEEN = "jobsClearWhenSeen"
private const val SEEN = "jobAlertsSeen"
private const val DISMISSED = "jobAlertsDismissed"
internal val LocalJobBadge = staticCompositionLocalOf<JobBadge?> { null }

/** A badge belongs to the active connection. Only bounded, account-local run signatures survive it. */
internal class JobBadge(private val model: HqModel, private val source: MobileGateway) {
    private var rows by mutableStateOf(emptyList<JobSignal>())
    var now by mutableStateOf(Instant.now())
        private set
    private val notices get() = model.prefs.namesOf(SEEN)
    val dismissed get() = model.prefs.namesOf(DISMISSED).toSet()
    val count get() = rows.attention(now, dismissed,
        if (model.prefs.optBoolean(JOBS_WHEN_SEEN)) notices.toSet() else emptySet()).size
    val running get() = rows.count { it.state == "running" }
    val active get() = model.currentGateway(source) && model.inForeground && !model.switching &&
        (model.workspaceApi() === source || model.api === source)

    fun replace(signals: List<JobSignal>) {
        if (!active) return
        rows = signals
    }

    fun shown(visible: List<JobSignal>) {
        if (!active || model.nav.page != "jobs") return
        val before = notices
        val after = before.addJobMarks(visible.attention(now, dismissed, emptySet()))
        if (after != before) model.set(SEEN, JSONArray(after))
    }

    fun dismiss(run: String, hide: Boolean) = dismiss(setOf(run), hide)

    fun dismiss(runs: Set<String>, hide: Boolean) {
        if (!active || model.nav.page != "jobs" || runs.isEmpty()) return
        val previous = model.prefs.namesOf(DISMISSED)
        model.set(DISMISSED, JSONArray(if (hide) previous.addJobMarks(runs) else previous - runs))
    }

    suspend fun clock() {
        while (active) {
            now = Instant.now()
            val next = rows.mapNotNull { it.changesAt() }.filter { it > now }.minOrNull()
            // Periodically recheck the system clock. No network read is necessary when a job turns late.
            delay(next?.let { (it.epochSecond - now.epochSecond).coerceIn(1, 60) * 1000L } ?: 60_000L)
        }
    }

    val readings get() = rows
    val scheduleRevision get() = model.scheduleRevision

    /** Coalesce bursts on the active connection. An edit or backgrounding delays
     * the read until the page can safely replace its list. */
    suspend fun changes(state: Schedules) {
        while (currentCoroutineContext().isActive) {
            snapshotFlow { active && !state.host.busy && !state.jobs.loading && state.observed != scheduleRevision }
                .first { it }
            if (!active) continue
            state.observed = scheduleRevision
            state.refresh()
            delay(2_000)
        }
    }
    suspend fun observe() {
        val client = WorkClient(source)
        val repo = JobRepository(client)
        delay(600)
        while (active && model.nav.page != "jobs") {
            val started = scheduleRevision
            val snapshot = try {
                withContext(Dispatchers.IO) { repo.list("all").jobs.map { it.jobSignal() } }
            } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() }
            if (!active || model.nav.page == "jobs") return
            replace(snapshot)
            delay(2_000)
            withTimeoutOrNull(58_000) { snapshotFlow { scheduleRevision }.first { it != started } }
        }
    }
}

@Composable
internal fun rememberJobBadge(m: HqModel): JobBadge? {
    val source = m.workspaceApi() ?: return null
    if (m.engine == Engine.OPENCLAW || !m.currentGateway(source) || m.switching) return null
    val viewing = m.nav.page == "jobs"
    if (!viewing && "jobs" !in m.pins) return null
    val badge = remember(source, m.workEpoch) { JobBadge(m, source) }
    if (m.inForeground) {
        LaunchedEffect(badge, badge.readings) { badge.clock() }
        // The open page supplies authoritative list reads, including after edits. Stop the dock poll first.
        if (!viewing) LaunchedEffect(badge) { badge.observe() }
    }
    return badge
}

@Composable
internal fun ObserveJobs(state: Schedules) {
    val badge = LocalJobBadge.current ?: return
    LaunchedEffect(badge, state) {
        if (state.observed == null) state.observed = badge.scheduleRevision
        badge.changes(state)
    }
    if (!badge.active || state.jobs.loading || state.jobs.error != null) return
    val list = state.jobs.data ?: return
    LaunchedEffect(badge, list, state.owner) {
        badge.replace(list.jobs.map { it.jobSignal() })
        // A write or a manual refresh disposes this timer.
        delay(60_000)
        if (badge.active && !state.host.busy && state.jobs.data === list) state.jobs.refresh()
    }
}

@Composable
internal fun MarkJobsSeen(state: Schedules, visible: List<org.json.JSONObject>) {
    val badge = LocalJobBadge.current ?: return
    if (!badge.active || state.jobs.loading || state.jobs.error != null) return
    LaunchedEffect(badge, visible, badge.now, badge.dismissed) {
        badge.shown(visible.map { it.jobSignal() })
    }
}
