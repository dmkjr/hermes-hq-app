package com.hqbot.android

import com.hqbot.android.claw.ClawBot
import com.hqbot.android.claw.ClawClient
import com.hqbot.android.claw.ClawDelivery
import com.hqbot.android.claw.ClawException
import com.hqbot.android.claw.ClawFilter
import com.hqbot.android.claw.ClawHistory
import com.hqbot.android.claw.ClawSession
import com.hqbot.android.claw.ClawUpload
import com.hqbot.android.claw.ClawUsage
import com.hqbot.android.claw.isAccountError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import org.json.JSONObject
import java.io.Closeable
import java.util.concurrent.ConcurrentHashMap

private val approvalEventPattern = Regex("""^(exec|plugin|openclaw)\.approval\.(requested|resolved|removed)$""")

private fun JSONObject.expiryMs(): Long? {
    if (!has("expiresAtMs") || isNull("expiresAtMs")) return null
    return (opt("expiresAtMs") as? Number)?.toLong() ?: 0L
}

internal class ClawApprovalTracker {
    private val pending = LinkedHashMap<Pair<String, String>, Pair<String, String>>()

    @Synchronized
    fun handle(
        type: String,
        data: JSONObject,
        agents: List<ClawBot>,
        now: Long = timeNow(),
    ): Pair<String, GatewayEvent>? {
        val match = approvalEventPattern.matchEntire(type) ?: return null
        val family = match.groupValues[1]
        val action = match.groupValues[2]
        val request = data.optJSONObject("request")
        val requestId = data.text("id", "requestId", "approvalId")
            .ifEmpty { request?.text("id", "requestId", "approvalId").orEmpty() }
        if (requestId.isBlank()) return null
        val key = family to requestId
        val outerSid = data.text("sessionKey")
        val innerSid = request?.text("sessionKey").orEmpty()
        if (outerSid.isNotEmpty() && innerSid.isNotEmpty() && outerSid != innerSid) return null
        val explicitSid = innerSid.ifEmpty { outerSid }
        val outerAgent = data.text("agentId")
        val innerAgent = request?.text("agentId").orEmpty()
        if (outerAgent.isNotEmpty() && innerAgent.isNotEmpty() && outerAgent != innerAgent) return null
        val explicitAgent = innerAgent.ifEmpty { outerAgent }

        if (action != "requested") {
            val tracked = pending[key] ?: return null
            if (explicitSid.isNotEmpty() && tracked.second != explicitSid) return null
            if (explicitAgent.isNotEmpty() && tracked.first != explicitAgent) return null
            pending.remove(key)
            val name = if (action == "removed") "approval.cancelled" else "approval.resolved"
            return tracked.first to GatewayEvent(name, tracked.second, obj("request_id" to requestId, "family" to family))
        }

        if (explicitSid.isBlank()) return null
        val profile = if (explicitAgent.isNotEmpty()) {
            agents.firstOrNull { it.id == explicitAgent && it.owns(explicitSid) }
        } else {
            agents.firstOrNull { it.owns(explicitSid) }
        } ?: return null
        val expires = listOfNotNull(data.expiryMs(), request?.expiryMs()).minOrNull()
        if (expires != null && expires <= now) return null
        pending[key] = profile.id to explicitSid
        if (pending.size > 512) pending.remove(pending.keys.first())
        val command = request?.text("commandText", "commandPreview", "command").orEmpty()
            .ifEmpty { data.text("commandText", "commandPreview", "command") }
        val cwd = request?.text("cwd").orEmpty().ifEmpty { data.text("cwd") }
        val host = request?.text("host", "nodeId").orEmpty().ifEmpty { data.text("host", "nodeId") }
        val path = request?.text("path").orEmpty().ifEmpty { data.text("path") }
        val reason = request?.text("reason").orEmpty().ifEmpty { data.text("reason") }
        val description = request?.text("description", "name", "title").orEmpty()
            .ifEmpty { data.text("description", "name", "title") }
        val card = obj(
            "request_id" to requestId,
            "family" to family,
            "command" to command.ifEmpty { null },
            "cwd" to cwd.ifEmpty { null },
            "host" to host.ifEmpty { null },
            "path" to path.ifEmpty { null },
            "reason" to reason.ifEmpty { null },
            "description" to description.ifEmpty { null },
            "deadline_at" to expires,
        )
        return profile.id to GatewayEvent("approval.request", explicitSid, card)
    }

    @Synchronized
    fun clear() = pending.clear()
}

internal fun clawApprovalEvent(
    type: String,
    data: JSONObject,
    agents: List<ClawBot>,
    now: Long = timeNow(),
): Pair<String, GatewayEvent>? = ClawApprovalTracker().handle(type, data, agents, now)

internal fun ClawHistory.toBubbles(): List<Bubble> = messages.map { row ->
    val body = row.tool?.text ?: row.text
    val visible = (listOf(body) + row.files.map { it.name }).filter(String::isNotBlank).joinToString("\n")
    Bubble(row.id, if (row.tool == null) row.role else "tool", visible, row.timestampMs, row.tool?.name.orEmpty(),
        inputId = row.inputId, failed = row.tool?.failed == true)
}

// Activity is live evidence only. ThreadRef.json stores the directory details but never this running flag.
internal fun ClawSession.thread() = ThreadRef(agentId, key, title.ifBlank { "Bot Chat" }, preview,
    lastActiveMs, pinned = pinned, unread = unread, archived = archived, activity = if (running) "working" else "",
    savedInfo = SavedSessionInfo(model = model, source = source, messages = messageCount.takeIf { it > 0 }?.toLong(),
        clawZone = zone, repo = repo, branch = branch, wakeAt = wakeAt))

/** All agents on a single OpenClaw account share one device grant and one event stream. */
internal class ClawConnection(
    base: String,
    credentials: JSONObject,
    saveChecked: (JSONObject, () -> Boolean) -> Boolean,
    private val emit: (String, GatewayEvent) -> Unit,
    disconnected: (ClawException) -> Unit,
    factory: okhttp3.WebSocket.Factory? = null,
    readOnly: Boolean = false,
) : Closeable {
    @Volatile var agents = emptyList<ClawBot>()
    val progress = ProgressUpdates()
    val preferencesChanged = kotlinx.coroutines.flow.MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    val approvals = ClawApprovalTracker()
    val handles = ConcurrentHashMap<String, ClawSession>()
    val runs = ConcurrentHashMap<String, String>()
    fun clearState() {
        handles.clear()
        runs.clear()
        approvals.clear()
    }
    val client = ClawClient(
        base = base,
        credentials = credentials,
        save = { data -> saveChecked(data) { true } },
        onEvent = { type, data ->
            if (type == "progressCard.changed") progress.changed(data)
            if (type == "users.prefs.changed") preferencesChanged.tryEmit(Unit)
            approvals.handle(type, data, agents)?.let { (profile, event) -> emit(profile, event) }
        },
        onDisconnect = { reason -> disconnected(ClawException("CONNECTION_LOST", reason)) },
        factory = factory,
        timeoutMs = 30_000L,
        saveChecked = saveChecked,
        onDisconnectError = disconnected,
        readOnly = readOnly,
    )
    init {
        client.chat.onUpdate = { update ->
            val tool = update.tool
            if (update.terminal) runs.remove(update.sessionKey, update.runId) else runs[update.sessionKey] = update.runId
            val event = when {
                tool != null -> GatewayEvent(
                    when (tool.phase) {
                        "complete" -> "tool.complete"
                        "progress" -> "tool.progress"
                        else -> "tool.start"
                    },
                    update.sessionKey,
                    obj("tool_id" to tool.id, "name" to tool.name, "summary" to tool.text, "error" to tool.failed),
                )
                update.state == "error" -> GatewayEvent(
                    "turn.error", update.sessionKey,
                    obj("run_id" to update.runId, "error" to update.error, "text" to update.text),
                )
                update.state == "aborted" -> GatewayEvent(
                    "turn.interrupted", update.sessionKey,
                    obj("run_id" to update.runId, "text" to update.text),
                )
                update.state == "status" -> GatewayEvent(
                    "message.start", update.sessionKey,
                    obj("run_id" to update.runId),
                )
                else -> GatewayEvent(
                    if (update.terminal) "message.complete" else "message.replace",
                    update.sessionKey,
                    obj("text" to update.text, "run_id" to update.runId,
                        "usage" to update.usage?.sessionReading()),
                )
            }
            emit(update.agentId, event)
        }
    }
    override fun close() {
        clearState()
        client.close()
    }
}

internal class ClawGateway(override val accountId: String, override val profile: String, private val account: ClawConnection) : MobileGateway, com.hqbot.android.clawimport.ImportDelivery {
    override val demo = false
    override val profiles get() = account.agents.map { it.id }
    val progress get() = account.progress
    val sessionJobs = ClawSessionJobs()
    val preferencesChanged: kotlinx.coroutines.flow.SharedFlow<Unit> get() = account.preferencesChanged
    private val client get() = account.client
    override val readOnly get() = client.readOnly
    private val chat get() = client.chat
    private fun bot() = account.agents.firstOrNull { it.id == profile } ?: throw GatewayError("Choose an available OpenClaw agent.")
    fun can(method: String) = client.advertises(method) && client.can(method)
    override suspend fun connect() { if (!client.ready) client.connect() }
    override fun close() { /* The account owns the socket. */ }
    override suspend fun bots(): List<Bot> {
        account.agents = chat.bots()
        return account.agents.sortedByDescending { it.primary }.map {
            Bot(it.id, it.name, it.description, it.model, it.provider, primaryChat = it.mainKey)
        }
    }

    override suspend fun sessions(): List<ThreadRef> = coroutineScope {
        val gate = Semaphore(3)
        val perBot = account.agents.map { bot ->
            async {
                gate.withPermit {
                    val sessions = chat.sessions(bot).sessions
                    buildList {
                        addAll(sessions.map { it.thread() })
                        if (sessions.none { it.key == bot.mainKey }) {
                            add(ThreadRef(bot.id, bot.mainKey, "Bot Chat", bot.preview, bot.lastActiveMs))
                        }
                    }
                }
            }
        }.awaitAll()
        perBot.flatten().distinctBy { it.key }.sortedByDescending { it.updated }
    }
    suspend fun syncSessions(previous: List<ThreadRef>): Pair<List<ThreadRef>, List<String>> = coroutineScope {
        val gate = Semaphore(3)
        data class SyncOutcome(val bot: ClawBot, val threads: List<ThreadRef>, val error: Exception?)
        val outcomes = account.agents.map { bot ->
            async {
                gate.withPermit {
                    try {
                        val sessions = chat.sessions(bot, filter = ClawFilter.DIRECTORY).sessions
                        val rows = buildList {
                            addAll(sessions.map { it.thread() })
                            if (sessions.none { it.key == bot.mainKey }) {
                                add(ThreadRef(bot.id, bot.mainKey, "Bot Chat", bot.preview, bot.lastActiveMs))
                            }
                        }
                        SyncOutcome(bot, rows, null)
                    } catch (e: TimeoutCancellationException) {
                        val kept = previous.filter { it.profile == bot.id }.map { it.copy(activity = "") }
                        val fallback = kept.ifEmpty { listOf(ThreadRef(bot.id, bot.mainKey, "Bot Chat", bot.preview, bot.lastActiveMs)) }
                        SyncOutcome(bot, fallback, e)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: ClawException) {
                        if (e.isAccountError()) throw e
                        val kept = previous.filter { it.profile == bot.id }.map { it.copy(activity = "") }
                        val fallback = kept.ifEmpty { listOf(ThreadRef(bot.id, bot.mainKey, "Bot Chat", bot.preview, bot.lastActiveMs)) }
                        SyncOutcome(bot, fallback, e)
                    }
                }
            }
        }.awaitAll()
        val all = mutableListOf<ThreadRef>()
        val failed = mutableListOf<String>()
        var anySucceeded = false
        var firstError: Exception? = null
        for (outcome in outcomes) {
            if (outcome.error != null) {
                if (firstError == null) firstError = outcome.error
                failed += outcome.bot.name.ifBlank { outcome.bot.id }
            } else {
                anySucceeded = true
            }
            all += outcome.threads
        }
        if (!anySucceeded && firstError != null) throw firstError
        all.distinctBy { it.key }.sortedByDescending { it.updated } to failed
    }
    suspend fun archivedSessions(offsets: Map<String, Int> = emptyMap()): Pair<List<ThreadRef>, Map<String, Int>> = coroutineScope {
        val gate = Semaphore(3)
        val targets = account.agents.mapNotNull { bot ->
            val offset = offsets[bot.id] ?: if (offsets.isEmpty()) 0 else return@mapNotNull null
            bot to offset
        }
        val pages = targets.map { (bot, offset) ->
            async {
                gate.withPermit {
                    bot.id to chat.sessions(bot, offset = offset, filter = ClawFilter.ARCHIVED)
                }
            }
        }.awaitAll()
        val rows = mutableListOf<ThreadRef>()
        val nextOffsets = linkedMapOf<String, Int>()
        for ((botId, page) in pages) {
            rows += page.sessions.map { it.thread().copy(archived = true) }
            page.nextOffset?.let { nextOffsets[botId] = it }
        }
        rows.distinctBy { it.key }.sortedByDescending { it.updated } to nextOffsets
    }
    suspend fun search(query: String): List<ThreadRef> = coroutineScope {
        val gate = Semaphore(3)
        val perBot = account.agents.map { bot ->
            async {
                gate.withPermit {
                    try {
                        chat.sessions(bot, offset = 0, query = query, filter = ClawFilter.STORED).sessions.map { it.thread() }
                    } catch (e: ClawException) {
                        if (e.isAccountError() || e.code == "TIMEOUT") throw e
                        emptyList()
                    }
                }
            }
        }.awaitAll()
        perBot.flatten().distinctBy { it.key }
    }
    private fun ClawHistory.rows() = toBubbles()
    override suspend fun open(thread: ThreadRef, draft: Draft): ChatSnapshot {
        if (thread.profile != profile) throw GatewayError("The selected agent changed.")
        val bot = bot()
        val history = if (!thread.fresh) chat.history(bot, thread.sid) else null
        val session = history?.session ?: chat.create(bot, draft.input)
        account.handles[session.key] = session
        val rows = history?.rows().orEmpty().toMutableList()
        val inFlight = history?.inFlight
        if (inFlight != null) {
            account.runs[session.key] = inFlight.runId
            if (inFlight.text.isNotEmpty()) rows += Bubble(inFlight.runId, "assistant", inFlight.text, partial = true)
        } else {
            account.runs.remove(session.key)
        }
        return ChatSnapshot(session.thread(), session.key, rows, running = session.running || inFlight != null,
            model = ModelChoice(session.model, session.provider, session.thinkingLevel.orEmpty()), older = history?.nextOffset,
            liveInfo = LiveSessionInfo(usage = ChatUsage(max = history?.contextWindow?.takeIf { it > 0 })
                .merge(history?.usage?.sessionReading() ?: JSONObject())))
    }

    suspend fun checkDelivery(thread: ThreadRef, idempotencyKey: String): Boolean {
        if (thread.profile != profile || thread.fresh) return false
        val handle = account.handles[thread.sid] ?: chat.history(bot(), thread.sid).session.also {
            account.handles[it.key] = it
        }
        return chat.admitted(handle, idempotencyKey)
    }

    suspend fun earlier(thread: ThreadRef, offset: Int): Pair<List<Bubble>, Int?> {
        val page = chat.history(bot(), thread.sid, offset)
        return page.rows() to page.nextOffset
    }

    override suspend fun models() = models(null)
    suspend fun models(thread: ThreadRef?) =
        chat.models(bot(), thread?.takeIf { it.profile == profile }?.let { account.handles[it.sid] })
            .filter { it.available }.map { ModelChoice(it.id, it.provider) }

    fun currentModel(runtime: String): ModelChoice? =
        account.handles[runtime]?.let { ModelChoice(it.model, it.provider, it.thinkingLevel.orEmpty()) }

    fun currentRunId(runtime: String): String? =
        account.handles[runtime]?.let { handle ->
            try { chat.activeRun(handle)?.runId } catch (_: ClawException) { null }
        }

    suspend fun clearModel(thread: ThreadRef): ModelChoice? {
        if (thread.profile != profile || thread.fresh) return null
        val session = account.handles[thread.sid] ?: throw GatewayError("Reopen this conversation before continuing.", 409)
        val next = chat.selectModel(session, null)
        account.handles[next.key] = next
        return ModelChoice(next.model, next.provider, next.thinkingLevel.orEmpty())
    }

    internal suspend fun followUp(chat: ChatSnapshot, draft: Draft, runId: String, mode: ReplyMode): Receipt {
        if (chat.thread.profile != profile || !chat.canCorrect(draft) || currentRunId(chat.runtime) != runId)
            throw GatewayError("The reply changed. Review your draft before sending.", 409)
        val session = account.handles[chat.runtime] ?: throw statusError(409)
        val result = client.chat.send(session, draft.text.trim(), draft.input,
            followUp = com.hqbot.android.claw.ClawFollowUp(runId, mode != ReplyMode.QUEUE))
        return when (result.status) {
            ClawDelivery.STEERED -> Receipt("steered", runId = result.runId.orEmpty())
            ClawDelivery.SCHEDULED -> Receipt("scheduled", runId = result.runId.orEmpty())
            else -> Receipt("unknown")
        }
    }

    override suspend fun post(chat: ChatSnapshot, draft: Draft, files: List<FileContent>, model: ModelChoice): Receipt {
        if (chat.thread.profile != profile) throw GatewayError("The selected agent changed.", 409)
        var session = account.handles[chat.runtime] ?: throw GatewayError("Reopen this conversation before continuing.", 409)
        if (model.model.isNotBlank() && (model.model != session.model || model.provider != session.provider)) {
            if (!can("sessions.patch"))
                throw GatewayError("This device can’t change the model for this chat. Clear the local override or check permissions.", 403)
            val option = client.chat.models(bot(), session).firstOrNull { it.available && it.provider == model.provider && it.id == model.model }
                ?: throw GatewayError("Choose an available OpenClaw model.", 400)
            session = client.chat.selectModel(session, option)
            account.handles[session.key] = session
        }
        val text = (listOfNotNull(draft.quote.takeIf(String::isNotEmpty)?.let { "> " + it.replace("\n", "\n> ") }) + draft.text)
            .joinToString("\n\n").trim()
        val receipt = client.chat.send(session, draft.withReferences(text, claw = true), draft.input, files.map { ClawUpload(it.pick.name, it.pick.mime, it.data) })
        if (receipt.status == ClawDelivery.UNKNOWN) return Receipt("unknown")
        if (receipt.status == ClawDelivery.STARTED) receipt.runId?.let { account.runs[chat.runtime] = it }
        return Receipt(if (receipt.status == ClawDelivery.TERMINAL) "terminal" else "streaming", runId = receipt.runId.orEmpty())
    }

    override suspend fun stop(chat: ChatSnapshot) {
        val handle = account.handles[chat.runtime] ?: throw GatewayError()
        val run = currentRunId(chat.runtime) ?: throw GatewayError("Refresh this conversation to see its current run.")
        if (!client.chat.abort(handle, run)) throw GatewayError("OpenClaw couldn’t stop this run.")
    }

    suspend fun update(thread: ThreadRef, title: String?, archive: Boolean?): ThreadRef {
        val current = account.handles[thread.sid] ?: chat.history(bot(), thread.sid).session
        val next = if (title != null) chat.rename(current, title) else chat.archive(current, archive ?: throw GatewayError())
        account.handles[thread.sid] = next
        return next.thread()
    }

    suspend fun pin(thread: ThreadRef, pinned: Boolean): ThreadRef {
        val current = account.handles[thread.sid] ?: chat.history(bot(), thread.sid).session
        val next = chat.pin(current, pinned)
        account.handles[thread.sid] = next
        return next.thread()
    }

    suspend fun markUnread(thread: ThreadRef, unread: Boolean): ThreadRef {
        val current = account.handles[thread.sid] ?: chat.history(bot(), thread.sid).session
        val next = chat.markUnread(current, unread)
        account.handles[thread.sid] = next
        return next.thread()
    }

    override suspend fun answer(chat: ChatSnapshot, question: Question, value: String): Unit =
        throw GatewayError("Respond in OpenClaw.")
    internal suspend fun fixedChoices(params: JSONObject, current: () -> Boolean): JSONObject {
        if (!can("question.resolve") || !current()) throw statusError(403)
        return client.fixedChoices(params, current)
    }
    fun canSide(ref: ThreadRef, action: String): Boolean {
        if (ref.profile != profile || ref.fresh || action !in setOf("state", "ask", "reset")) return false
        val handle = account.handles[ref.sid] ?: return false
        val live = chat.currentSession(handle) ?: return false
        if (live.agentId != profile || live.key != ref.sid) return false
        if (action != "state" && (ref.archived || ref.protected || live.readOnly || live.archived)) return false
        return can("sessions.companion." + action)
    }
    suspend fun sideCall(ref: ThreadRef, action: String, params: JSONObject): JSONObject {
        if (!canSide(ref, action) || params.opt("sessionKey") != ref.sid || params.opt("agentId") != profile)
            throw statusError(403)
        val handle = account.handles[ref.sid] ?: throw statusError(409)
        val session = chat.currentSession(handle) ?: throw statusError(409)
        val response = client.sideRequest(action, params) {
            val current = chat.currentSession(handle)
                ?: throw ClawException("SESSION_CHANGED", "The conversation changed. Reopen it before continuing.")
            if (current.agentId != profile || current.key != ref.sid || current.sessionId != session.sessionId)
                throw ClawException("SESSION_CHANGED", "The conversation changed. Reopen it before continuing.")
            if (action != "state" && (ref.archived || ref.protected || current.readOnly || current.archived))
                throw ClawException("FORBIDDEN", "Check this device’s chat permissions in OpenClaw.")
        }
        val after = account.handles[ref.sid]?.let { chat.currentSession(it) }
        if (after == null || after.sessionId != session.sessionId || !progressMatches(response, ref)) throw statusError(409)
        return response
    }
    internal val thisDevice get() = client.thisDevice
    internal val connectionEpoch get() = if (client.ready) runCatching { client.epoch }.getOrNull() else null

    override suspend fun submitImport(change: com.hqbot.android.clawimport.ReviewedImport): JSONObject {
        if (readOnly || !can(change.method) || !change.current()) throw statusError(409)
        return client.submitImport(change)
    }
    internal fun liveView(current: () -> Boolean) = client.liveView(profile, current)

    suspend fun saveFile(change: com.hqbot.android.clawfiles.ReviewedFile): JSONObject {
        if (change.review.base.agent !in profiles || readOnly || !can(com.hqbot.android.clawfiles.SAVE_AGENT_FILE) ||
            !change.current()) throw statusError(409)
        return client.saveFile(change)
    }
    suspend fun caretaker(call: com.hqbot.android.clawpages.ReviewedCaretaker): JSONObject {
        if (!call.current() || readOnly || !can(com.hqbot.android.clawpages.CARETAKER)) throw statusError(409)
        return client.caretaker(call)
    }
    fun canReadChannel(method: String) = can(method) &&
        (com.hqbot.android.clawchannels.channelReadScopes[method] != "operator.admin" || client.administrator)
    fun canCheckChannel(method: String) = method == "channels.status" && client.channelChecks
    suspend fun checkChannel(change: com.hqbot.android.clawchannels.ReviewedChannelCheck, current: () -> Boolean): JSONObject {
        if (!canCheckChannel(change.method) || !current()) throw statusError(409)
        return client.checkChannel(change, current)
    }
    suspend fun submitTheme(change: com.hqbot.android.clawtheme.ReviewedTheme, current: () -> Boolean): JSONObject {
        if (readOnly || !can(change.method) || !current()) throw statusError(409)
        return client.submitTheme(change, current)
    }
    suspend fun submitVoice(change: com.hqbot.android.clawvoice.ReviewedVoice, current: () -> Boolean): JSONObject {
        if (readOnly || !can(change.method) || !current()) throw statusError(409)
        return client.submitVoice(change, current)
    }
    suspend fun submitBoard(change: com.hqbot.android.clawboard.ReviewedBoardAction, current: () -> Boolean): JSONObject {
        if (readOnly || !can(change.method) || !current()) throw statusError(409)
        return client.submitBoard(change, current)
    }
    suspend fun submitCron(change: com.hqbot.android.clawcron.ReviewedCron, current: () -> Boolean): JSONObject {
        if (readOnly || !can(change.method) || !current()) throw statusError(409)
        return client.submitCron(change, current)
    }
    suspend fun submitMcp(change: com.hqbot.android.clawmcp.ReviewedMcp, current: () -> Boolean): JSONObject {
        if (readOnly || !can(change.method) || !current()) throw statusError(409)
        return client.submitMcp(change, current)
    }
    suspend fun submitCatalog(change: com.hqbot.android.clawcatalog.ReviewedCatalogAction, current: () -> Boolean): JSONObject {
        if (readOnly || !can(change.method) || !current()) throw statusError(409)
        return client.submitCatalog(change, current)
    }
    suspend fun submitDevice(change: com.hqbot.android.clawdevices.ReviewedDevice, current: () -> Boolean): JSONObject {
        if (readOnly || !can(change.method) || !current()) throw statusError(409)
        return client.submitDevice(change, current)
    }
    suspend fun submitSearch(change: ReviewedSearch, current: () -> Boolean): JSONObject {
        if (change.profile != profile || readOnly || !can(change.method) || !current()) throw statusError(409)
        return client.submitSearch(change, current)
    }

    override suspend fun rpc(method: String, params: JSONObject) = client.rpc(method, params)
    override suspend fun request(path: String, method: String, body: JSONObject?, profile: String): JSONObject = throw statusError(404)
    override suspend fun upload(path: String, name: String, bytes: ByteArray, profile: String): JSONObject = throw statusError(404)
    override suspend fun download(path: String, profile: String): ByteArray = throw statusError(404)
}
