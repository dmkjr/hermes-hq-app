package com.hqbot.android.work

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import java.time.Duration
import java.time.Instant
import org.json.JSONObject

internal val factoryStages = listOf("needs_you", "find", "build", "check", "ship")
private val week = Duration.ofDays(7)

/** Hermes itself gives up on a worker after an hour without a sign of life. Say so well before that. */
private val quietAfter = Duration.ofMinutes(15)
private val pullAddress = Regex("https://github\\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/([1-9][0-9]{0,9})")

/** Where a card stands. Dependency and retry blocks clear by themselves. Anything unknown goes to a person. */
internal fun factoryStage(card: JSONObject, unattended: Boolean): String = when (card.status) {
    "triage", "todo", "scheduled" -> "find"
    "ready" -> if (unattended && card.str("assignee").isBlank()) "needs_you" else "build"
    "running" -> "build"
    "review" -> "check"
    "done" -> "ship"
    "blocked" -> when (card.str("block_kind")) {
        "dependency" -> "find"
        "transient" -> "build"
        else -> "needs_you"
    }
    else -> "needs_you"
}

internal class FactoryBoard(cards: List<JSONObject>, unattended: Boolean, now: Instant = Instant.now()) {
    val groups: Map<String, List<JSONObject>>
    val working = cards.count { it.status == "running" }
    val finished: Int
    val before: Int
    /** Finished more than a week ago, or at an unknown time. They stay on the board and in the list. */
    val earlier: Int
    /** Median time from added to finished, over the last seven days. */
    val pace: Duration?

    init {
        val ages = cards.filter { it.status == "done" }.associateWith { card ->
            parseMoment(card.str("completed_at"))?.let { Duration.between(it, now) }
        }
        val recent = ages.filterValues { it != null && it < week }
        finished = recent.size
        before = ages.values.count { it != null && it >= week && it < week.multipliedBy(2) }
        earlier = ages.size - recent.size
        groups = cards.filter { it.status != "done" }.groupBy { factoryStage(it, unattended) }
            .mapValues { (_, rows) -> rows.sortedByDescending { it.status == "running" } } +
            ("ship" to recent.entries.sortedBy { it.value }.map { it.key })
        val spans = recent.keys.mapNotNull { card ->
            val start = parseMoment(card.str("created_at")) ?: return@mapNotNull null
            Duration.between(start, parseMoment(card.str("completed_at"))).takeIf { !it.isNegative }
        }.sorted()
        val middle = spans.size / 2
        pace = when {
            spans.isEmpty() -> null
            spans.size % 2 == 1 -> spans[middle]
            else -> spans[middle - 1].plus(spans[middle]).dividedBy(2)
        }
    }
}

internal fun span(time: Duration): String = when {
    time.toDays() > 0 -> "${time.toDays()} ${if (time.toDays() == 1L) "day" else "days"}"
    time.toHours() > 0 -> "${time.toHours()} hr"
    else -> "${time.toMinutes().coerceAtLeast(1)} min"
}

internal data class FactoryLine(val text: String, val alert: Boolean = false)

/** What the factory adds to a card. A block reason is already on it. */
internal fun factoryLines(card: JSONObject, unattended: Boolean, now: Instant = Instant.now()): List<FactoryLine> = buildList {
    fun since(key: String) = parseMoment(card.str(key))?.let { Duration.between(it, now) }?.takeIf { !it.isNegative }
    if (card.status == "ready" && unattended && card.str("assignee").isBlank())
        add(FactoryLine("No one assigned, won’t run", true))
    if (card.status == "running") {
        val started = since("current_run_started_at") ?: since("started_at")
        add(FactoryLine(if (started == null) "Running" else "Running ${span(started)}"))
        since("last_heartbeat_at")?.takeIf { it >= quietAfter }?.let { add(FactoryLine("No activity for ${span(it)}", true)) }
    }
    // Hermes retries such a card by itself, without counting a failure, and says why only here.
    if (card.status == "ready" && "exited rate-limited" in card.str("last_failure_error"))
        add(FactoryLine("Model credits or limit reached", true))
    val failures = card.optInt("consecutive_failures")
    if (failures > 0) add(FactoryLine(if (failures == 1) "Last run failed" else "Last $failures runs failed", true))
    // Hermes finishes such a card only once the required checks pass. It says nothing about merging.
    pullAddress.matchEntire(card.str("completion_contract"))?.let {
        add(FactoryLine("Pull request #${it.groupValues[1]}" + if (card.status == "done") " · Checks passed" else ""))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun FactoryPace(factory: FactoryBoard) {
    FlowRow(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp).testTag("kanban.factory.pace"),
        horizontalArrangement = Arrangement.spacedBy(20.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        listOf("Working now" to factory.working.toString(), "Finished in 7 days" to factory.finished.toString(),
            "The 7 days before" to factory.before.toString(),
            "Typical time to finish" to (factory.pace?.let(::span) ?: "–")).forEach { (label, value) ->
            Column(Modifier.semantics(mergeDescendants = true) {}) {
                Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(value, style = MaterialTheme.typography.titleMedium)
            }
        }
    }
    if (factory.earlier > 0) Box(Modifier.padding(horizontal = 12.dp)) { Hint("${factory.earlier} finished earlier") }
}
