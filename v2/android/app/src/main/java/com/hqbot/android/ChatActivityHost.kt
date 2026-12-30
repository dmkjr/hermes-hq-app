package com.hqbot.android

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.hqbot.android.teammates.*
import org.json.JSONObject

internal val LocalChatTeam = staticCompositionLocalOf<TeammateController?> { null }

private fun HqModel.teamAccess(): TeammateAccess? {
    val service = api as? HermesGateway ?: return null
    val current = chat ?: return null
    val ref = current.thread
    if (nav.page !in setOf("conversation", "inspector", "tool-calls") || ref.fresh || current.runtime.isBlank() ||
        current.generation < 0 || ref.profile != service.profile || selected?.key != ref.key ||
        service.accountId != account?.key || !currentGateway(service)) return null
    val scope = TeammateScope(service.accountId, ref.profile, ref.sid, current.runtime,
        current.generation, service.attachmentKey + "-" + (current.activity?.stream ?: return null), isMain(ref))
    if (!scope.valid()) return null
    val routes = bots.mapNotNull { member ->
        member.primaryChat.takeIf { it.isNotBlank() }?.let { sid -> TeammateTarget(service.accountId, member.key, sid) }
    }
    val stable = loading[ref.key] != true && !changing && sending[ref.key] != true
    return TeammateAccess(scope, service, authenticated = true, connected = online,
        foreground = inForeground, readOnly = readOnly || !stable || ref.protected || ref.archived ||
            current.questions.isNotEmpty() || unconfirmed.values.any { it.thread.key == ref.key },
        methods = service.teamGrants, targets = routes)
}

private fun ChatSnapshot.barriers(): Set<String> = rows.asSequence().filter { it.keepInChat() }
    .mapNotNull { it.activityKey() }.toSet()

private class ActivityCursor {
    var display: List<JSONObject>? = null
    var frame: Long = 0
}

@Composable internal fun WithChatTeam(m: HqModel, content: @Composable () -> Unit) {
    val state by remember(m) { derivedStateOf { m.teamAccess() to m.chat?.activity } }
    val (access, data) = state
    val controller = if (access != null && data != null) rememberChatTeam(m, access, data) else null
    // Keep the subtree stable while a snapshot attaches or the connection changes.
    CompositionLocalProvider(LocalChatTeam provides controller) { content() }
}

@Composable private fun rememberChatTeam(m: HqModel, access: TeammateAccess, source: ChatActivitySource): TeammateController {
    val owner = access.scope
    val key = threadKey(owner.profile, owner.sessionId)
    val controller = rememberTeammateController(access, current = { m.teamAccess() },
        restored = remember(owner) { m.prefs.child("dismissedActivity").child(key).localActivity(owner) },
        onLocalChange = { record ->
            if (record.owner == owner.localOwner() && m.teamAccess()?.scope == owner)
                m.setScoped("dismissedActivity", key, record.record())
        }, reload = { requested ->
            val current = m.chat
            if (requested != owner || m.teamAccess()?.scope != owner || current == null) null
            else current.activity?.window(owner, current.barriers(), latest = true)
        })
    val cursor = remember(controller) { ActivityCursor() }
    LaunchedEffect(controller, source, access.foreground) {
        if (!access.foreground || m.teamAccess()?.scope != owner || source.generation != owner.generation)
            return@LaunchedEffect
        if (source.display !== cursor.display) {
            val current = m.chat ?: return@LaunchedEffect
            controller.snapshot(source.window(owner, current.barriers(), extending = cursor.display != null))
            cursor.display = source.display
        }
        for (frame in source.frames) {
            if (frame.serial <= cursor.frame) continue
            controller.event(TeammateEvent(owner, frame.method, frame.data, frame.sequence, frame.run, frame.time))
            cursor.frame = frame.serial
        }
    }
    var step by remember(controller) { mutableStateOf<Bubble?>(null) }
    TeammateHost(controller, observe = true, onOpenChat = { target ->
        val live = m.teamAccess()
        val member = m.bots.singleOrNull { it.key == target.profile && it.primaryChat == target.sessionId }
        if (member != null && live?.scope == owner && live.foreground && live.target(target.profile) == target) m.openBot(member)
        else m.notice = "That Bot Chat is no longer available."
    }, onOpenStep = { target ->
        val row = m.chat?.rows?.singleOrNull {
            it.role == "tool" && it.activityKey() == target.rowKey && !it.partial &&
                (target.runId == null || it.admission.isEmpty() || it.admission == target.runId)
        }
        if (target.scope == owner && m.teamAccess()?.scope == owner && row != null) step = row
        else m.notice = "Refresh the original chat to inspect this step."
    })
    step?.let { ToolDetail(m, it) { step = null } }
    return controller
}

internal class ActivityRows(
    val original: List<Bubble>, val groups: Map<String, SavedGroup> = emptyMap(), val requestKeys: Set<String> = emptySet()
) {
    val rows = if (groups.isEmpty()) original else original.filter { item ->
        val key = item.activityKey()
        val group = groups[key]
        group == null || key == group.anchor || !group.canReplace
    }
    fun inline(row: Bubble): SavedGroup? = groups[row.activityKey()]?.takeIf { it.anchor == row.activityKey() }

    companion object {
        fun build(original: List<Bubble>, state: TeammateState, protected: Set<String>): ActivityRows {
            val positions = original.mapIndexedNotNull { index, row -> row.activityKey()?.let { it to index } }.toMap()
            val keys = original.mapNotNull { it.activityKey() }
            val available = keys.groupingBy { it }.eachCount()
            val unavailable = original.asSequence().filter { it.keepInChat() || it.key in protected }
                .mapNotNull { it.activityKey() }.toSet()
            val groups = mutableMapOf<String, SavedGroup>()
            for (group in state.updates) {
                if (available[group.anchor] != 1 || group.anchor in unavailable ||
                    group.members.any { available[it.key] != 1 || it.key in unavailable || it.key in groups }) continue
                val start = positions[group.members.firstOrNull()?.key] ?: continue
                if (group.members.withIndex().any { (i, item) -> positions[item.key] != start + i }) continue
                group.members.forEach { groups[it.key] = group }
            }
            val requests = state.helpers.mapNotNull { it.requestKey }.filterTo(mutableSetOf()) { available[it] == 1 }
            return ActivityRows(original, groups, requests)
        }
    }
}

@Composable internal fun activityRows(rows: List<Bubble>, protected: Set<String>, show: Boolean): ActivityRows {
    val team = LocalChatTeam.current
    if (!show || team == null) return ActivityRows(rows)
    val state by team.state.collectAsStateWithLifecycle()
    return remember(rows, state.updates, state.helpers, protected) { ActivityRows.build(rows, state, protected) }
}

@Composable internal fun ActivityLines(projection: ActivityRows, row: Bubble) {
    val team = LocalChatTeam.current ?: return
    val key = row.activityKey() ?: return
    if (key in projection.requestKeys)
        TeammateHelperLine(team, key, Modifier.padding(vertical = 6.dp).testTag("helpers." + key))
    projection.inline(row)?.let {
        TeammateUpdateLine(team, it, Modifier.padding(vertical = 6.dp).testTag("updates." + key))
    }
}
