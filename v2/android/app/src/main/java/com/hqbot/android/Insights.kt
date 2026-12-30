package com.hqbot.android

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.selected
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import org.json.JSONArray
import org.json.JSONObject
import java.text.NumberFormat
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Currency
import kotlin.math.cos
import kotlin.math.sin

internal data class UsageLine(val label: String, val tokens: Long, val cost: Double?, val sessions: Long?,
    val input: Long? = null, val output: Long? = null)
internal data class UsageReport(val bot: UsageLine, val daily: List<UsageLine>, val models: List<UsageLine>,
    val input: Long?, val output: Long?, val cached: Long?, val skills: List<Pair<String, Long>>,
    val cacheWrites: Long? = null)

private fun JSONObject.natural(key: String): Long? = (opt(key) as? Number)?.run {
    toLong().takeIf { it >= 0 && it.toDouble() == toDouble() && it < 9_007_199_254_740_992L }
}
private fun JSONObject.money(key: String) = (opt(key) as? Number)?.toDouble()?.takeIf { it.isFinite() && it >= 0 }
private fun List<Long?>.total() = filterNotNull().takeIf { it.isNotEmpty() }?.sum()
private fun List<Double?>.amount() = filterNotNull().takeIf { it.isNotEmpty() }?.sum()
private fun Long?.countText() = if (this == null) "—" else NumberFormat.getIntegerInstance().format(this)
private fun Double?.costText() = if (this == null) "—" else NumberFormat.getCurrencyInstance().apply {
    currency = Currency.getInstance("USD")
    maximumFractionDigits = 2
}.format(this)

internal fun parseUsage(owner: String, days: Int, json: JSONObject): UsageReport {
    val totals = json.child("totals")
    if ((json.has("period_days") && json.optInt("period_days") != days) ||
        listOf("profile", "profile_name").any { json.text(it).let { p -> p.isNotEmpty() && p != owner } } ||
        (json.optJSONArray("daily") == null && totals.length() == 0)) throw GatewayError("Usage for this Bot is unavailable.")
    fun line(row: JSONObject, name: String) = UsageLine(name, row.natural("total_tokens") ?:
        ((row.natural("input_tokens") ?: 0L) + (row.natural("output_tokens") ?: 0L)),
        row.money("estimated_cost"), row.natural("sessions"), row.natural("input_tokens"), row.natural("output_tokens"))
    val dailyRows = json.rows("daily").filter { runCatching { LocalDate.parse(it.text("day")) }.isSuccess }
        .distinctBy { it.text("day") }.sortedBy { it.text("day") }
    val daily = dailyRows.map { line(it, it.text("day")) }
    val input = totals.natural("total_input") ?: dailyRows.map { it.natural("input_tokens") }.total()
    val output = totals.natural("total_output") ?: dailyRows.map { it.natural("output_tokens") }.total()
    val bot = UsageLine(owner, totals.natural("total_tokens") ?: listOf(input, output).total() ?: daily.sumOf { it.tokens },
        totals.money("total_estimated_cost") ?: daily.map { it.cost }.amount(),
        totals.natural("total_sessions") ?: daily.map { it.sessions }.total())
    val models = json.rows("by_model").filter { it.text("model").isNotBlank() }
        .distinctBy { it.text("model") }.map { line(it, maskFields(it.text("model")).take(180)) }
    val skills = json.child("skills").rows("top_skills").filter { it.text("skill").isNotEmpty() }.distinctBy { it.text("skill") }.map { row ->
        maskFields(row.text("skill")) to (row.natural("total_count") ?:
            ((row.natural("view_count") ?: 0L) + (row.natural("manage_count") ?: 0L)))
    }
    return UsageReport(bot, daily, models, input, output, totals.natural("cache_read_tokens") ?: totals.natural("total_cache_read"), skills,
        totals.natural("cache_write_tokens") ?: totals.natural("total_cache_write"))
}

internal fun groupedUsage(rows: List<UsageLine>) = rows.groupBy { it.label }.map { (label, group) ->
    UsageLine(label, group.sumOf { it.tokens }, group.map { it.cost }.amount(), group.map { it.sessions }.total(),
        group.map { it.input }.total(), group.map { it.output }.total())
}

private fun sampleUsage(name: String, days: Int): UsageReport {
    val daily = (0 until days).map { i ->
        val n = (Math.floorMod(name.hashCode() + i * 4731, 11083) + 1600).toLong()
        UsageLine(LocalDate.now().minusDays(i.toLong()).toString(), n, n * .000004, 1L + i % 3, n * 3 / 4, n - n * 3 / 4)
    }
    val total = daily.sumOf { it.tokens }
    val summary = UsageLine(name, total, daily.sumOf { it.cost!! }, daily.sumOf { it.sessions!! })
    return UsageReport(summary, daily, listOf(summary.copy(label = when (name) {
        "default", "ivy" -> "Sonnet"
        "herald", "juno" -> "GPT"
        else -> "Gemini"
    })), daily.sumOf { it.input!! }, daily.sumOf { it.output!! }, total / 6, listOf("Calendar" to days.toLong()))
}

internal suspend fun usageFor(api: HqApi, owners: List<String>, days: Int): List<UsageReport> = coroutineScope {
    require(days in listOf(7, 30, 90, 365))
    val limit = Semaphore(3)
    val reports = owners.distinct().map { owner ->
        async {
            limit.withPermit {
                try {
                    if (api.demo) sampleUsage(owner, days)
                    else parseUsage(owner, days, api.request("/api/analytics/usage?days=$days", profile = owner))
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { null }
            }
        }
    }.awaitAll().filterNotNull()
    if (reports.isEmpty()) throw GatewayError("This gateway didn’t return a usage report for the selected period.")
    reports
}

private val usageMediumDateFormat = DateTimeFormatter.ofLocalizedDate(java.time.format.FormatStyle.MEDIUM)
private val usageShortDayFormat = DateTimeFormatter.ofPattern("M/d")

@Composable internal fun UsagePage(m: HqModel, api: HqApi) {
    var period by remember { mutableIntStateOf(1) }
    var all by remember { mutableStateOf(true) }
    val days = listOf(7, 30, 90, 365)[period]
    val profiles = if (all) (api.profiles + api.profile).distinct() else listOf(api.profile)
    Column {
        Segments(listOf("7 days", "30 days", "90 days", "Year"), period) { period = it }
        if (api.profiles.size > 1) Segments(listOf("All Bots", m.bot?.name ?: api.profile), if (all) 0 else 1) { all = it == 0 }
        Remote(api, days, profiles, read = { usageFor(api, profiles, days) }) { reports, reload ->
            val daily = remember(reports) { groupedUsage(reports.flatMap { it.daily }).sortedBy { it.label } }
            val models = remember(reports) { groupedUsage(reports.flatMap { it.models }).sortedByDescending { it.tokens } }
            val bots = remember(reports) { reports.map { it.bot }.sortedByDescending { it.tokens } }
            val skills = remember(reports) {
                reports.flatMap { it.skills }.groupBy { it.first }.map { entry ->
                    entry.key to entry.value.sumOf { it.second }
                }.sortedByDescending { it.second }
            }
            LazyColumn {
                item {
                    Section(if (api.demo) "Sample usage" else "Usage · " + reports.size + " of " + profiles.size + " Bots") {
                        ActionIcon("Refresh usage", Icons.Rounded.Refresh, reload)
                    }
                    if (reports.size != profiles.size) Text("Some Bots didn’t report usage. Totals include available reports.",
                        Modifier.padding(horizontal = 20.dp), color = muted)
                    Row(Modifier.padding(horizontal = 20.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Column(Modifier.weight(1f)) {
                            Text(bots.sumOf { it.tokens }.countText(), fontSize = 26.sp, fontWeight = FontWeight.SemiBold)
                            Text("Tokens", color = muted)
                        }
                        Column(Modifier.weight(1f)) {
                            Text(bots.map { it.cost }.amount().costText(), fontSize = 26.sp, fontWeight = FontWeight.SemiBold)
                            Text("Estimated cost", color = muted)
                        }
                    }
                    if (bots.any { it.cost == null } && bots.any { it.cost != null })
                        Text("Some Bots didn’t report a cost. The estimate is partial.", Modifier.padding(horizontal = 20.dp), color = muted)
                    if (daily.any { it.tokens > 0 || (it.sessions ?: 0L) > 0L }) {
                        UsageBars(daily, reports) { owner -> m.bots.find { it.key == owner }?.name ?: owner }
                    } else if (bots.all { it.tokens == 0L && (it.sessions ?: 0L) == 0L } && models.isEmpty()) {
                        Text("No usage yet", Modifier.padding(20.dp), fontWeight = FontWeight.Medium)
                    }
                    val metrics = listOf("Input" to reports.map { it.input }.total(), "Output" to reports.map { it.output }.total(),
                        "Cache reads" to reports.map { it.cached }.total(), "Cache writes" to reports.map { it.cacheWrites }.total(),
                        "Sessions" to bots.map { it.sessions }.total())
                    metrics.filter { it.second != null }.forEach { (label, count) ->
                        Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 5.dp)) {
                            Text(label, Modifier.weight(1f), color = muted)
                            Text(count.countText())
                        }
                    }
                }
                listOf("Bots" to bots, "Models" to models).forEach { (label, rows) ->
                    if (rows.isNotEmpty()) item(key = "section:$label") { Section(label) }
                    items(rows, key = { value -> "$label:${value.label}" }) { value ->
                        val name = if (label == "Bots") m.bots.find { it.key == value.label }?.name ?: value.label else value.label
                        LinkRow(name, detail = value.tokens.countText() + " tokens",
                            trailing = { Text(value.cost.costText(), color = muted) })
                    }
                }
                if (skills.isNotEmpty()) item(key = "section:Skills") { Section("Skills") }
                items(skills, key = { (name, _) -> "skill:$name" }) { (name, count) ->
                    LinkRow(name, trailing = { Text(count.countText() + " uses") })
                }
            }
        }
    }
}

internal fun busiestDay(days: List<UsageLine>, sessions: Boolean): Int =
    days.indices.maxByOrNull { if (sessions) days[it].sessions ?: -1L else days[it].tokens } ?: -1

@Composable private fun UsageBars(days: List<UsageLine>, reports: List<UsageReport>, name: (String) -> String) {
    var sessions by remember { mutableStateOf(false) }
    val peak = remember(days, sessions) { busiestDay(days, sessions) }
    var chosen by remember(days, sessions) { mutableIntStateOf(peak) }
    var breakdown by remember(days) { mutableStateOf(false) }
    fun UsageLine.metric() = if (sessions) this.sessions ?: 0L else tokens
    val max = days[peak].metric().coerceAtLeast(1)
    val scroll = rememberLazyListState(initialFirstVisibleItemIndex = (peak - 2).coerceAtLeast(0))
    LaunchedEffect(peak, sessions) { scroll.scrollToItem((peak - 2).coerceAtLeast(0)) }
    val item = days[chosen]
    val date = remember(item.label) { LocalDate.parse(item.label).format(usageMediumDateFormat) }
    val metricLabel = if (sessions) "sessions" else "tokens"
    if (days.any { it.sessions != null }) {
        Box(Modifier.testTag("usage.metric")) {
            Segments(listOf("Tokens", "Sessions"), if (sessions) 1 else 0) { sessions = it == 1 }
        }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(if (chosen == peak) "Busiest day" else "Selected day", color = muted,
                    style = MaterialTheme.typography.labelLarge)
                Text(date, style = MaterialTheme.typography.titleMedium)
                Text(item.metric().countText() + " " + metricLabel, color = muted)
            }
            TextButton({ breakdown = true }, Modifier.testTag("usage.day")) { Text("Day details") }
        }
        LazyRow(Modifier.fillMaxWidth().height(140.dp).testTag("usage.chart"), state = scroll,
            verticalAlignment = Alignment.Bottom) {
            itemsIndexed(days, key = { _, value -> value.label }) { i, day ->
                val value = day.metric()
                val height = (4 + value.toFloat() / max * 96).dp
                val fraction = if (day.tokens > 0) day.output?.toFloat()?.div(day.tokens)?.coerceIn(0f, 1f) else null
                val short = remember(day.label) { LocalDate.parse(day.label).format(usageShortDayFormat) }
                Column(Modifier.width(50.dp).fillMaxHeight().semantics {
                    contentDescription = day.label + ", " + value.countText() + " " + metricLabel
                    selected = i == chosen
                }.clickable { chosen = i }, horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Bottom) {
                    val opacity = if (i == chosen) 1f else .45f
                    Column(Modifier.width(24.dp).height(height).clip(RoundedCornerShape(6.dp)).background(accent.copy(alpha = opacity))) {
                        if (!sessions && fraction != null && fraction > 0f)
                            Spacer(Modifier.fillMaxWidth().fillMaxHeight(fraction).background(MaterialTheme.colorScheme.tertiary.copy(alpha = opacity)))
                    }
                    Text(short, color = if (i == chosen) ink else muted, fontSize = 12.sp, maxLines = 1)
                }
            }
        }
        if (!sessions && item.output != null && item.input != null) {
            Text("Input " + item.input.countText() + "  ·  Output " + item.output.countText(),
                Modifier.padding(top = 6.dp), color = muted, style = MaterialTheme.typography.bodyMedium)
        }
        if (chosen != peak) TextButton({ chosen = peak }) { Text("Show busiest day") }
    }
    LaunchedEffect(chosen) {
        if (scroll.layoutInfo.visibleItemsInfo.none { it.index == chosen }) scroll.scrollToItem((chosen - 2).coerceAtLeast(0))
    }
    if (breakdown) AlertDialog(onDismissRequest = { breakdown = false }, title = { Text(date) }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(listOfNotNull(item.tokens.countText() + " tokens", item.sessions?.let { it.countText() + " sessions" },
                item.cost?.costText()).joinToString(" · "), fontWeight = FontWeight.Medium)
            reports.mapNotNull { report -> report.daily.firstOrNull { it.label == item.label }?.let { report.bot.label to it } }
                .sortedByDescending { it.second.metric() }.forEach { (owner, row) ->
                    HorizontalDivider()
                    Text(name(owner), fontWeight = FontWeight.Medium)
                    Text(listOfNotNull(row.tokens.countText() + " tokens", row.sessions?.let { it.countText() + " sessions" },
                        row.cost?.costText()).joinToString(" · "), color = muted)
                }
        }
    }, confirmButton = { TextButton({ breakdown = false }) { Text("Done") } })
}

internal const val MAINTENANCE = "gatewayMaintenance"

internal fun HqModel.maintenanceBusy(): Boolean = refreshing || switching || changing || credentialsForm ||
    transfers.isNotEmpty() || sending.values.any { it } || answering.values.any { it } ||
    unconfirmed.isNotEmpty() || activeQuestion != null || sessionUndo != null ||
    chats.values.any { it.running || it.held || it.queue.isNotEmpty() || it.questions.isNotEmpty() } ||
    threads.any { it.working(chats[it.key]) || it.needsAnswer(chats[it.key]) }

@Composable internal fun StatusPage(m: HqModel, api: HqApi) {
    var maintenance by androidx.compose.runtime.saveable.rememberSaveable(api.accountId, api.profile) {
        mutableStateOf(false)
    }
    var logs by remember(api) { mutableStateOf(false) }
    val target = m.settingTarget
    LaunchedEffect(target) {
        if (target?.page == "command-center" && target.key == RECENT_LOGS && m.settingTarget == target) {
            m.settingTarget = null
            maintenance = false
            logs = true
        }
        if (target?.page == "command-center" && target.key == MAINTENANCE && m.settingTarget == target) {
            m.settingTarget = null
            logs = false
            maintenance = true
        }
    }
    if (logs) {
        GatewayLogs(m, api) { logs = false }
        return
    }
    if (maintenance) {
        com.hqbot.android.maintenance.MaintenancePage(api,
            current = { m.api === api && m.currentGateway(api) && m.nav.page == "command-center" && !m.switching },
            busy = { m.maintenanceBusy() },
            onReconnect = { if (m.api === api && !m.maintenanceBusy()) m.refresh() },
            onClose = { maintenance = false })
        return
    }
    Remote(api, read = {
        if (api.demo) obj("gateway_running" to true, "active_sessions" to m.threads.size, "version" to "Sample",
            "gateway_platforms" to obj("Calendar" to "connected", "Mail" to "ready", "Messages" to "disabled"))
        else api.request("/api/status")
    }) { data, refresh ->
        val connections = gatewayConnections(data)
        val knownStates = gatewayStates
        val state = when (data.opt("gateway_running")) {
            true -> data.text("gateway_state").takeIf { it in knownStates } ?: "Running"
            false -> "Stopped"
            else -> data.text("gateway_state").takeIf { it in knownStates } ?: "Status unavailable"
        }
        LazyColumn {
            item {
                Section("Gateway") { ActionIcon("Refresh status", Icons.Rounded.Refresh, refresh) }
                LinkRow(m.account!!.name, "gateway", state.replaceFirstChar { it.uppercase() })
                if (data.text("version").isNotBlank()) LinkRow("Version", detail = maskFields(data.text("version")).take(64))
                data.natural("active_sessions")?.let { LinkRow("Active sessions", detail = it.countText()) }
                if (data.optDouble("gateway_heartbeat_stale_s", 0.0) > 0) Text("Gateway heartbeat is overdue.",
                    Modifier.padding(20.dp), color = MaterialTheme.colorScheme.error)
                LinkRow("Current Bot", "bots", m.bot?.name ?: api.profile, { m.navigate("profiles") })
            }
            if (connections.channels.isNotEmpty()) item {
                Section("Connections")
                Text(connections.summary, Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
                    color = muted, style = MaterialTheme.typography.bodyMedium)
            }
            itemsIndexed(connections.channels, key = { i, channel -> "channel:${channel.name}:$i" }) { _, channel ->
                LinkRow(channel.name, detail = channel.status)
            }
            item {
                Section("Maintenance")
                LinkRow("Recent Logs", "status", "Review the latest 200 entries for this Bot.", { logs = true })
                LinkRow("Gateway maintenance", "status", "Check for updates, review a restart or follow progress.",
                    { maintenance = true })
                LinkRow("Reconnect", "gateway", "Refresh this account’s Bot list and sessions.", { m.refresh(); refresh() })
                LinkRow("Manage gateways", "profiles", onClick = { m.navigate("gateway") })
            }
        }
    }
}

@Composable internal fun SavedSpawnRuns(api: HqApi) {
    var selection by remember { mutableStateOf<JSONObject?>(null) }
    var filter by remember { mutableStateOf("") }
    val current = selection
    BackHandler(current != null) { selection = null }
    if (current != null) {
        val path = current.text("path")
        Remote(api, path, read = {
            if (api.demo) obj("subagents" to JSONArray().put(obj("name" to "Materials", "status" to "completed", "result" to "Oak samples are ready.")))
            else api.rpc("spawn_tree.load", obj("path" to path))
        }) { data, reload ->
            val subagents = remember(data) { data.rows("subagents") }
            LazyColumn {
                item {
                    TextButton({ selection = null }) { Text("All runs") }
                    Section(current.text("label").ifBlank { "Delegated run" }) { ActionIcon("Refresh run", Icons.Rounded.Refresh, reload) }
                }
                if (subagents.isEmpty()) item { EmptyState("No helpers", "This run has no recorded child sessions.") }
                itemsIndexed(subagents, key = { i, helper ->
                    helper.text("id", "session_id").ifEmpty { "helper:$i:${helper.text("name", "label")}" }
                }) { _, helper ->
                    var expanded by remember { mutableStateOf(false) }
                    val details = listOf(helper.text("task", "goal"), helper.text("result", "summary")).filter { it.isNotBlank() }
                    LinkRow(maskFields(helper.text("name", "label", "role", "id").ifBlank { "Helper" }), "spawn",
                        helper.text("status", "state"), if (details.isEmpty()) null else ({ expanded = !expanded }))
                    if (expanded) SelectionContainer { Text(maskFields(details.joinToString("\n\n")), Modifier.padding(20.dp)) }
                }
            }
        }
    } else Remote(api, read = {
        if (api.demo) listOf(obj("path" to "fixture", "label" to "Studio materials", "count" to 1))
        else api.rpc("spawn_tree.list", obj("cross_session" to true, "limit" to 100)).rows("entries")
            .filter { it.text("path").isNotBlank() }
    }) { entries, refresh ->
        Column {
            Section("Runs · " + api.profile) { ActionIcon("Refresh runs", Icons.Rounded.Refresh, refresh) }
            val rows = remember(entries, filter) { entries.filter { it.text("label", "session_id").contains(filter, true) } }
            LazyColumn(Modifier.weight(1f)) {
                if (rows.isEmpty()) item { EmptyState("No runs", "Delegated sessions matching this search will appear here.") }
                itemsIndexed(rows, key = { i, run -> run.text("path").ifEmpty { "run:$i" } }) { _, run ->
                    LinkRow(maskFields(run.text("label").ifBlank { "Delegated run" }), "spawn",
                        run.optInt("count").toString() + " helpers", { selection = run })
                }
            }
            SearchField(filter, "Search runs", { filter = it })
        }
    }
}
