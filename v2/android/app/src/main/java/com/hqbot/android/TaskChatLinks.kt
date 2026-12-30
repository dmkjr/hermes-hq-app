package com.hqbot.android

import androidx.compose.runtime.*
import com.hqbot.android.work.LOCAL_PLAN_CHATS
import com.hqbot.android.work.PlanConversation
import com.hqbot.android.work.PlanKind
import com.hqbot.android.work.PlanRepository
import com.hqbot.android.work.PlanSnapshot
import com.hqbot.android.work.WorkClient
import com.hqbot.android.work.parseMoment
import com.hqbot.android.work.verifyChat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.time.LocalDate

/** The task list is the authority for links. A session title or a source-chat reference
 * alone never authorizes entry into a task conversation. Keep just the directory in memory. */
internal data class TaskDirectory(
    val account: String,
    val generation: Long,
    val count: String,
    val enabled: Boolean,
    val linked: List<ThreadRef>,
) {
    val keys = linked.mapTo(hashSetOf(), ThreadRef::key)

    fun visible(roster: List<Bot>, hidden: Collection<String>, threads: List<ThreadRef>, deleting: Set<String>): List<ThreadRef> {
        if (!enabled) return emptyList()
        val owners = roster.filterNot { it.key in hidden }.associateBy(Bot::key)
        val sessions = threads.associateBy(ThreadRef::key)
        return linked.mapNotNull { row ->
            val owner = owners[row.profile] ?: return@mapNotNull null
            if (row.key in deleting || owner.primaryChat == row.sid) return@mapNotNull null
            val session = sessions[row.key] ?: return@mapNotNull row
            if (session.archived || session.protected || session.title.equals("Bot Chat", true) ||
                session.origin != null) return@mapNotNull null
            row.copy(unread = session.unread, updated = maxOf(session.updated, row.updated), activity = session.activity)
        }.sortedWith(compareByDescending<ThreadRef> { it.unread }.thenByDescending { it.updated })
    }
}

internal fun PlanSnapshot.taskDirectory(
    account: String, generation: Long, profiles: List<String>, local: JSONObject,
): TaskDirectory {
    val rows = tasks.mapNotNull { item ->
        if (item.isNull("chat") && !local.has("task." + item.text("id"))) return@mapNotNull null
        val link = try { PlanConversation.read(account, PlanKind.TASK, item, profiles, local) }
        catch (_: Exception) { return@mapNotNull null }
        if (link.sid.isEmpty()) return@mapNotNull null
        val stamp = parseMoment(item.text("updated_at")) ?: parseMoment(item.text("created_at"))
        link.thread().copy(title = "Task: " + link.title, updated = stamp?.toEpochMilli() ?: 0L)
    }.distinctBy(ThreadRef::key).sortedByDescending(ThreadRef::updated)
    return TaskDirectory(account, generation, moreCount(LocalDate.now()), enabled, rows)
}

internal class TaskChatLinks(private val model: HqModel, private val scope: () -> CoroutineScope) {
    private var snapshot by mutableStateOf<TaskDirectory?>(null)
    private var serial = 0L
    private var opening = 0L
    private val owner get() = snapshot?.takeIf { it.account == model.account?.key }
    private val ready get() = owner?.takeIf { it.generation == model.workEpoch && model.online &&
        model.prefs.tasksVisible() && !model.switching && !model.credentialsForm }

    val count get() = ready?.count.orEmpty()
    val excluded get() = owner?.keys.orEmpty()
    val rows get() = ready?.visible(model.bots, hiddenBots(model.bots, model.prefs), model.threads, model.deletingKeys).orEmpty()

    fun clear() {
        snapshot = null
        serial++
        opening++
    }

    private fun current(api: MobileGateway, generation: Long) =
        model.workEpoch == generation && model.inForeground && model.online &&
            model.account?.key == api.accountId && !model.switching && !model.credentialsForm &&
            model.engine != Engine.OPENCLAW && model.prefs.tasksVisible() && (api.demo || model.currentGateway(api))

    suspend fun refresh(api: MobileGateway, minRevision: Long = model.deadlineRevision) {
        val generation = model.workEpoch
        if (!current(api, generation)) return
        val request = ++serial
        val roster = model.bots.map(Bot::key)
        val local = model.prefs.child(LOCAL_PLAN_CHATS).copyObject()
        val result = try {
            val snap = model.planHub.read(api, minRevision = minRevision)
            withContext(Dispatchers.Default) {
                snap.taskDirectory(api.accountId, generation, roster, local)
            }
        } catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { null }
        if (request != serial || !current(api, generation) || roster != model.bots.map(Bot::key)) return
        // A failed refresh never reclassifies an existing task chat as an ordinary session.
        snapshot = result ?: owner?.copy(enabled = false, count = "")
    }

    fun open(row: ThreadRef) {
        val link = row.planChat ?: return
        val api = model.api ?: return
        val generation = model.workEpoch
        val destination = model.nav
        val ticket = ++opening
        fun valid() = ticket == opening && current(api, generation) && model.nav === destination &&
            link.account == api.accountId && link.profile == row.profile && link.sid == row.sid && !row.fresh &&
            rows.any { it.key == row.key && it.planChat == link }
        if (!valid()) return
        val roster = model.bots.map(Bot::key)
        val local = model.prefs.child(LOCAL_PLAN_CHATS).copyObject()
        scope().launch {
            try {
                withContext(Dispatchers.IO) {
                    PlanRepository(WorkClient(api)).verifyChat(link, roster, local, exact = false, write = false)
                }
                if (valid() && sameJson(local, model.prefs.child(LOCAL_PLAN_CHATS))) {
                    model.open(link.thread().copy(updated = row.updated))
                }
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) {
                if (valid()) {
                    model.notice = "Couldn’t verify this task chat. Open Tasks to check its assignment."
                    refresh(api)
                }
            }
        }
    }
}

// Only the full Sessions directory has a Snoozed section. Other lists keep their active rows.
internal val HqModel.ordinaryThreads: List<ThreadRef>
    get() {
        val rows = directoryThreads
        if (engine != Engine.OPENCLAW) return rows
        val now = timeNow()
        return rows.filterNot { it.snoozed(now) }
    }

internal val HqModel.directoryThreads: List<ThreadRef>
    get() {
        val excluded = taskLinks.excluded
        return threads.filterNot { it.key in excluded || it.planChat != null }
    }

@Composable
internal fun ObserveTaskChats(m: HqModel) {
    val accountId = m.account?.key ?: return
    val visible = m.engine != Engine.OPENCLAW && m.online && m.inForeground && !m.switching &&
        !m.credentialsForm && m.prefs.tasksVisible() &&
        m.nav.page in setOf("more", "bots", "sessions", "conversation")
    if (!visible) return
    val roster = m.bots.map(Bot::key)
    val local = m.prefs.optJSONObject(LOCAL_PLAN_CHATS)?.toString()
    LaunchedEffect(accountId, m.workEpoch, roster, local) {
        delay(200)
        while (true) {
            val transport = m.workspaceApi() ?: break
            val version = m.deadlineRevision
            m.taskLinks.refresh(transport, minRevision = version)
            val settled = maxOf(version, m.planHub.cachedRevision(transport.accountId))
            withTimeoutOrNull(60_000) {
                snapshotFlow { m.deadlineRevision }.first { it != settled }
            }
        }
    }
}
