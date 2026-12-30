package com.hqbot.android.claw

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.Base64
import java.util.UUID

/** Bytes supplied by the caller from an explicit local picker grant. No paths or URLs are opened. */
class ClawUpload(val name: String, val mime: String, val bytes: ByteArray)

enum class ClawDelivery { STARTED, TERMINAL, UNKNOWN, STEERED, SCHEDULED }

/** A follow-up must name the live run observed at the user's tap. */
data class ClawFollowUp(val activeRun: String, val steer: Boolean)

data class ClawReceipt(
    val sessionKey: String,
    val idempotencyKey: String,
    val runId: String?,
    val status: ClawDelivery,
)

/**
 * The per-client chat facade. Load bots, then history (or create), and use the returned session
 * handle for writes. Refresh handles after reconnect, history refresh or a successful edit.
 * Keep the original idempotencyKey with a local draft until the gateway confirms its admission.
 */
class ClawChat internal constructor(private val client: ClawClient) {
    @Volatile var onUpdate: (ClawUpdate) -> Unit = {}
    private val lock get() = client.lock
    private val stream = ClawStream()
    private val roster = mutableMapOf<String, ClawBot>()
    private val listed = mutableMapOf<String, ClawSession>()
    private data class GlobalSessionsSnapshot(
        val epoch: Long,
        val rosterVersion: Long,
        val payload: JSONObject,
        val fetchedAtMs: Long,
        val consumedBy: MutableSet<String> = HashSet(),
    )
    private var globalSessions: GlobalSessionsSnapshot? = null
    private var rosterVersion = 0L
    private var ticket = 0L

    internal fun reset() {
        rosterVersion++
        globalSessions = null
        stream.clear()
        roster.clear()
        listed.clear()
    }

    internal fun receive(name: String, payload: JSONObject): ClawUpdate? = stream.receive(name, payload)

    private fun requireBot(bot: ClawBot) {
        if (roster[bot.id] !== bot) changed()
    }

    private fun requireRoom(session: ClawSession): ClawStream.Room {
        val room = stream.rooms[session.key] ?: changed()
        if (!room.opened || room.session !== session || roster[session.agentId]?.owns(session.key) != true) changed()
        return room
    }

    private fun pageParams(limit: Int) = JSONObject().put("rowMode", "compact")
        .put("limit", limit).put("includeDerivedTitles", true).put("includeLastMessage", true)

    private suspend fun optional(epoch: Long, method: String, params: JSONObject): JSONObject? {
        if (!client.can(method)) return null
        return try {
            client.request(epoch, method, params)
        } catch (e: ClawException) {
            if (e.isAccountError()) throw e
            null
        }
    }

    private fun mergePolicy(incoming: ClawSession, existing: ClawSession?): ClawSession {
        if (existing == null || existing.agentId != incoming.agentId || existing.key != incoming.key) return incoming
        if (incoming.sessionId != null && existing.sessionId != null && incoming.sessionId != existing.sessionId) return incoming
        val mergedFlag = incoming.readOnlyFlag ?: existing.readOnlyFlag
        val mergedPolicy = incoming.sendPolicy ?: existing.sendPolicy
        return incoming.copy(
            readOnly = deriveReadOnly(mergedFlag, mergedPolicy),
            readOnlyFlag = mergedFlag,
            sendPolicy = mergedPolicy,
        )
    }

    private fun mergeKnownPolicy(incoming: ClawSession): ClawSession {
        val roomSession = stream.rooms[incoming.key]?.session
        val known = listed[incoming.key]?.let { mergePolicy(it, roomSession) } ?: roomSession
        return mergePolicy(incoming, known)
    }

    private fun applyRoomPolicy(updated: ClawSession) {
        val room = stream.rooms[updated.key] ?: return
        val current = room.session
        if (current.agentId != updated.agentId || current.key != updated.key) return
        if (updated.sessionId != null && current.sessionId != null && updated.sessionId != current.sessionId) return
        val nextFlag = updated.readOnlyFlag ?: current.readOnlyFlag
        val nextPolicy = updated.sendPolicy ?: current.sendPolicy
        val nextReadOnly = deriveReadOnly(nextFlag, nextPolicy)
        if (nextFlag != current.readOnlyFlag || nextPolicy != current.sendPolicy || nextReadOnly != current.readOnly) {
            room.session = current.copy(
                readOnly = nextReadOnly,
                readOnlyFlag = nextFlag,
                sendPolicy = nextPolicy,
            )
        }
    }

    suspend fun bots(withPreviews: Boolean = true): List<ClawBot> {
        val epoch = client.epoch
        val version = synchronized(lock) { ++rosterVersion }
        val agents = client.request(epoch, "agents.list", JSONObject())
        val summaries = if (withPreviews) optional(epoch, "sessions.list", pageParams(300).put("includeGlobal", true)) else null
        val (bots, byKey) = withContext(Dispatchers.Default) {
            val parsed = ClawCodec.bots(agents, summaries)
            parsed to ClawCodec.summaryIndex(summaries, parsed.associate { it.mainKey to it.id })
        }
        synchronized(lock) {
            if (version != rosterVersion || client.epoch != epoch) changed()
            roster.clear()
            for (bot in bots) {
                roster[bot.id] = bot
                val summary = byKey[bot.mainKey]
                if (summary != null && summary.belongs(bot.id, bot.mainKey)) {
                    val parsed = ClawCodec.session(bot, bot.mainKey, summary)
                    val merged = mergeKnownPolicy(parsed)
                    listed[bot.mainKey] = merged
                    if (parsed.readOnlyFlag != null || parsed.sendPolicy != null) applyRoomPolicy(merged)
                }
            }
            listed.entries.removeAll { (_, session) -> roster[session.agentId]?.owns(session.key) != true }
            stream.rooms.entries.removeAll { (key, room) -> roster[room.session.agentId]?.owns(key) != true }
            val rows = summaries?.optJSONArray("sessions")
            val hasMore = summaries?.opt("hasMore")
            val reusable = summaries != null && rows != null && hasMore != true && rows.length() < 300 &&
                (rows.length() > 0 || hasMore == false)
            globalSessions = if (reusable) {
                GlobalSessionsSnapshot(epoch, version, summaries, System.nanoTime() / 1_000_000L)
            } else null
        }
        return bots
    }

    suspend fun sessions(
        bot: ClawBot,
        offset: Int = 0,
        query: String = "",
        filter: ClawFilter = ClawFilter.STORED,
    ): ClawSessions {
        checkOffset(offset)
        val search = query.trim().take(256)
        val (epoch, cachedPayload) = synchronized(lock) {
            requireBot(bot)
            val ep = client.epoch
            val snap = globalSessions
            val nowMs = System.nanoTime() / 1_000_000L
            val reused = if (
                offset == 0 && search.isEmpty() &&
                (filter == ClawFilter.DIRECTORY || filter == ClawFilter.STORED) &&
                snap != null && snap.epoch == ep && snap.rosterVersion == rosterVersion &&
                nowMs - snap.fetchedAtMs in 0L..5_000L && snap.consumedBy.add(bot.id)
            ) snap.payload else null
            ep to reused
        }
        val data = if (cachedPayload != null) {
            cachedPayload
        } else {
            val params = pageParams(if (filter == ClawFilter.LIVE) 200 else 75)
                .put("agentId", bot.id).put("offset", offset).withString("search", search)
            if (bot.primary) params.put("includeGlobal", true)
            when (filter) {
                ClawFilter.LIVE -> params.put("activeOnly", true)
                ClawFilter.PINNED -> params.put("pinned", true)
                ClawFilter.ARCHIVED -> params.put("archived", true)
                else -> Unit
            }
            client.request(epoch, "sessions.list", params)
        }
        val index = if (cachedPayload == null && search.isNotEmpty() && offset == 0 && filter == ClawFilter.STORED &&
            client.advertises("sessions.search")) {
            val searchScope = JSONObject().put("agentId", bot.id).apply {
                if (bot.primary) put("includeGlobal", true)
            }
            optional(epoch, "sessions.search", JSONObject().put("query", search).put("scope", searchScope).put("limit", 25))
        } else null
        val page = withContext(Dispatchers.Default) { ClawCodec.sessions(bot, data, offset, search, filter, index) }
        val merged = synchronized(lock) {
            requireBot(bot)
            // Search snippets are transient. Never let them overwrite the current conversation metadata.
            page.sessions.map { session ->
                mergeKnownPolicy(session).also {
                    if (search.isEmpty()) {
                        listed[session.key] = it
                        if (session.readOnlyFlag != null || session.sendPolicy != null) applyRoomPolicy(it)
                    }
                }
            }
        }
        return page.copy(sessions = merged)
    }

    suspend fun history(bot: ClawBot, key: String = bot.mainKey, offset: Int = 0): ClawHistory {
        checkOffset(offset)
        val room: ClawStream.Room
        val before: Long
        val epoch: Long
        val reading: Long
        val prior: ClawSession
        synchronized(lock) {
            requireBot(bot)
            if (!bot.owns(key)) changed()
            epoch = client.epoch
            val current = stream.rooms[key]
            if (offset != 0 && current?.opened != true) changed()
            if (current != null && (current.session.agentId != bot.id || current.sending != null || current.editing)) changed()
            val previous = if (offset == 0) {
                val listedSession = listed[key]
                val roomSession = current?.session
                when {
                    listedSession != null && roomSession != null -> mergePolicy(listedSession, roomSession)
                    listedSession != null -> listedSession
                    roomSession != null -> roomSession
                    else -> ClawCodec.session(bot, key, JSONObject())
                }
            } else current?.session ?: changed()
            // A loaded page is an immutable snapshot. Its "running" bit may predate a terminal event.
            prior = if (current != null && (current.session === previous ||
                (previous.sessionId == null || current.session.sessionId == null || previous.sessionId == current.session.sessionId)))
                previous.copy(running = current.turn != null || current.runningWithoutId) else previous
            room = current ?: ClawStream.Room(prior).also { stream.rooms[key] = it }
            before = room.revision
            reading = ++ticket
            room.reading = reading
        }
        try {
            val params = JSONObject().put("sessionKey", key).put("agentId", bot.id).put("limit", 90).put("offset", offset)
            val data = client.request(epoch, "chat.history", params)
            val page = withContext(Dispatchers.Default) { ClawCodec.history(bot, key, data, offset, prior) }
            return synchronized(lock) {
                requireBot(bot)
                if (stream.rooms[key] !== room || room.reading != reading) changed()
                if (offset != 0) page.copy(session = room.session, inFlight = room.turn?.snapshot())
                else {
                    val info = data.optJSONObject("sessionInfo")
                    val hasFlag = info?.flag("readOnly") != null
                    val hasPolicy = info?.str("sendPolicy")?.lowercase().let { it == "deny" || it == "allow" }
                    val rawSession = page.session.copy(
                        readOnlyFlag = if (hasFlag) page.session.readOnlyFlag else null,
                        sendPolicy = if (hasPolicy) page.session.sendPolicy else null,
                    )
                    val reconciled = page.copy(session = mergeKnownPolicy(rawSession))
                    stream.restore(room, reconciled, data, before).also { listed[key] = it.session }
                }
            }
        } finally {
            synchronized(lock) {
                if (room.reading == reading) {
                    room.reading = 0L
                    if (!room.opened && stream.rooms[key] === room) stream.rooms.remove(key)
                }
            }
        }
    }

    fun activeRun(session: ClawSession): ClawRun? = synchronized(lock) { requireRoom(session).turn?.snapshot() }

    internal fun currentSession(session: ClawSession): ClawSession? = synchronized(lock) {
        val room = stream.rooms[session.key] ?: return null
        if (!room.opened || room.session !== session || roster[session.agentId]?.owns(session.key) != true) null
        else room.session
    }

    fun canSend(session: ClawSession): Boolean = synchronized(lock) {
        val room = stream.rooms[session.key] ?: return false
        room.opened && room.session === session && !session.readOnly && !session.archived &&
            room.reading == 0L && !room.uncertain && !room.editing && room.turn == null && !room.runningWithoutId &&
            room.sending == null && client.can("chat.send")
    }

    suspend fun models(bot: ClawBot, session: ClawSession? = null): List<ClawModel> {
        val epoch = synchronized(lock) {
            requireBot(bot)
            if (session != null) {
                if (session.agentId != bot.id) changed()
                requireRoom(session)
            }
            client.epoch
        }
        val params = JSONObject().put("agentId", bot.id).put("includeDetails", true)
            .withString("sessionKey", session?.key)
        val result = client.request(epoch, "models.list", params)
        val models = withContext(Dispatchers.Default) { ClawCodec.models(result) }
        synchronized(lock) {
            requireBot(bot)
            if (session != null) requireRoom(session)
        }
        return models
    }

    private suspend fun selection(
        bot: ClawBot,
        session: ClawSession?,
        id: String,
        provider: String,
        effort: String?,
    ): JSONObject {
        val model = models(bot, session).firstOrNull { it.id == id && it.provider == provider && it.available }
            ?: throw ClawException("MODEL_UNAVAILABLE", "Choose an available OpenClaw model.")
        if (effort != null && effort !in model.efforts)
            throw ClawException("EFFORT_UNAVAILABLE", "Choose an available reasoning effort.")
        return JSONObject().put("model", model.reference).withString("thinkingLevel", if (effort == "none") "off" else effort)
    }

    private fun checkId(id: String) {
        if (!id.matches(Regex("[A-Za-z0-9_.:-]{1,128}"))) invalidRequest()
    }

    /** Use the same ID for creation and the first send. A lost create reply never triggers a send. */
    suspend fun create(
        bot: ClawBot,
        idempotencyKey: String = UUID.randomUUID().toString(),
        model: ClawModel? = null,
        effort: String? = null,
    ): ClawSession {
        checkId(idempotencyKey)
        val key = "agent:" + bot.id + ":hq-" + idempotencyKey.lowercase()
        val epoch = synchronized(lock) {
            requireBot(bot)
            if (key in stream.rooms || key == bot.mainKey) changed()
            client.epoch
        }
        if (model == null && effort != null) invalidRequest()
        val params = if (model == null) JSONObject() else selection(bot, null, model.id, model.provider, effort)
        params.put("agentId", bot.id).put("key", key).put("idempotencyKey", idempotencyKey)
        val result = client.request(epoch, "sessions.create", params, checkCurrent = {
            requireBot(bot)
            if (key in stream.rooms) changed()
        })
        if (result.key() != key || result.flag("ok") == false || !result.belongs(bot.id, key)) changed()
        val session = ClawCodec.session(bot, key, result).let {
            if (model == null) it else it.copy(model = model.id, provider = model.provider, thinkingLevel = effort)
        }
        synchronized(lock) {
            requireBot(bot)
            if (key in stream.rooms) changed()
            stream.rooms[key] = ClawStream.Room(session).apply { opened = true }
            listed[key] = session
            globalSessions = null
        }
        return session
    }

    private suspend fun attachments(files: List<ClawUpload>): JSONArray = withContext(Dispatchers.Default) {
        if (files.size > 32) tooLarge()
        val (fileLimit, imageLimit) = client.attachmentLimits()
        val result = JSONArray()
        var remaining = SOCKET_LIMIT.toLong()
        for (file in files) {
            if (file.name.isBlank() || file.name != ClawText.filename(file.name) || file.bytes.isEmpty() ||
                !file.mime.matches(Regex("[a-zA-Z0-9.+_-]{1,80}/[a-zA-Z0-9.+_-]{1,80}")) ||
                file.mime == "inode/directory") invalidRequest()
            val image = file.mime.startsWith("image/")
            remaining -= 4L * ((file.bytes.size.toLong() + 2L) / 3L)
            if (remaining < 0 || file.bytes.size > (if (image) imageLimit else fileLimit)) tooLarge()
            result.put(JSONObject().put("type", if (image) "image" else "file").put("origin", "file")
                .put("fileName", file.name).put("mimeType", file.mime).put("sizeBytes", file.bytes.size)
                .put("content", Base64.getEncoder().encodeToString(file.bytes)))
        }
        result
    }

    suspend fun send(
        session: ClawSession,
        message: String,
        idempotencyKey: String = UUID.randomUUID().toString(),
        files: List<ClawUpload> = emptyList(),
        followUp: ClawFollowUp? = null,
    ): ClawReceipt {
        checkId(idempotencyKey)
        if (message.isBlank() && files.isEmpty()) invalidRequest()
        if (followUp != null && (files.isNotEmpty() || message.trim().startsWith("/") ||
                !validRunId(followUp.activeRun) || followUp.activeRun == idempotencyKey)) invalidRequest()
        fun checkAvailability(entry: ClawStream.Room) {
            entry.writable()
            if (followUp == null) entry.idle()
            else if (entry.turn?.id != followUp.activeRun || entry.runningWithoutId || entry.sending != null ||
                entry.editing) changed()
        }
        val room: ClawStream.Room
        val epoch: Long
        val version: Long
        synchronized(lock) {
            room = requireRoom(session)
            checkAvailability(room)
            if (stream.completed(room, idempotencyKey)) changed()
            epoch = client.epoch
            version = room.revision
        }
        val params = JSONObject().put("agentId", session.agentId).put("sessionKey", session.key)
            .put("message", message).put("idempotencyKey", idempotencyKey).put("deliver", false)
            .withString("sessionId", session.sessionId)
        if (files.isNotEmpty()) params.put("attachments", attachments(files))
        if (followUp != null) params.put("queueMode", if (followUp.steer) "steer" else "followup")
        val unknown = ClawReceipt(session.key, idempotencyKey, null, ClawDelivery.UNKNOWN)
        var reserved = false
        var submitted = false
        fun uncertain(): ClawReceipt {
            synchronized(lock) { if (submitted) room.uncertain = true }
            return unknown
        }
        try {
            val result = client.request(
                epoch, "chat.send", params,
                checkCurrent = {
                    requireRoom(session)
                    checkAvailability(room)
                    if (room.revision != version || stream.completed(room, idempotencyKey)) changed()
                    room.sending = idempotencyKey
                    reserved = true
                },
                onSent = { submitted = true },
            )
            return synchronized(lock) {
                globalSessions = null
                if (stream.rooms[session.key] !== room || !result.belongs(session.agentId, session.key, session.sessionId))
                    return@synchronized uncertain()
                if (result.flag("ok") == false || result.str("status") == "error")
                    throw ClawException("SEND_REJECTED", "OpenClaw couldn’t accept this message.")
                val id = result.str("runId")
                if (!validRunId(id)) return@synchronized uncertain()
                // The follow-up id acknowledges admission. Never make it the current turn.
                if (followUp != null) {
                    val status = result.str("status")
                    val queued = result.flag("queued") == true || status == "queued"
                    val steered = result.flag("steered") == true || status == "steered"
                    val outcome = when {
                        queued && steered -> return@synchronized uncertain()
                        queued -> ClawDelivery.SCHEDULED
                        steered -> ClawDelivery.STEERED
                        status !in setOf("started", "accepted", "ok", "completed") -> return@synchronized uncertain()
                        followUp.steer -> ClawDelivery.STEERED
                        else -> ClawDelivery.SCHEDULED
                    }
                    return@synchronized ClawReceipt(session.key, idempotencyKey, id, outcome)
                }
                val terminal = stream.completed(room, id) || result.str("status") in setOf("ok", "completed", "aborted")
                if (!stream.completed(room, id) && stream.start(room, id) == null) return@synchronized uncertain()
                if (terminal && room.turn?.id == id) stream.finish(room)
                ClawReceipt(session.key, idempotencyKey, id, if (terminal) ClawDelivery.TERMINAL else ClawDelivery.STARTED)
            }
        } catch (e: ClawException) {
            if (submitted && (e.code == "CONNECTION_LOST" || e.code == "TIMEOUT")) return uncertain()
            throw e
        } catch (e: CancellationException) {
            uncertain()
            throw e
        } finally {
            synchronized(lock) { if (reserved && room.sending == idempotencyKey) room.sending = null }
        }
    }

    /** Positive admission evidence only. A false result is not permission to resend. */
    suspend fun admitted(session: ClawSession, idempotencyKey: String): Boolean {
        checkId(idempotencyKey)
        val epoch = synchronized(lock) {
            requireRoom(session)
            client.epoch
        }
        val result = client.request(epoch, "chat.history", JSONObject().put("sessionKey", session.key)
            .put("agentId", session.agentId).put("limit", 90).put("inputRunIds", JSONArray().put(idempotencyKey)))
        synchronized(lock) { requireRoom(session) }
        if (!result.belongs(session.agentId, session.key, session.sessionId) ||
            result.optJSONObject("sessionInfo")?.belongs(session.agentId, session.key, session.sessionId) == false) changed()
        return ClawCodec.admitted(result, idempotencyKey)
    }

    /** Stop only the specific run the person reviewed. Wait for its terminal event or refresh history. */
    suspend fun abort(session: ClawSession, runId: String): Boolean {
        val epoch = synchronized(lock) {
            requireRoom(session)
            client.epoch
        }
        val result = client.request(epoch, "chat.abort", JSONObject()
            .put("agentId", session.agentId).put("sessionKey", session.key).put("runId", runId), checkCurrent = {
            val room = requireRoom(session)
            room.writable()
            if (room.turn?.id != runId) changed()
        })
        if (!result.belongs(session.agentId, session.key, session.sessionId) ||
            (!result.isNull("runId") && result.str("runId") != runId)) changed()
        return result.flag("aborted") != false && result.flag("ok") != false &&
            (result.flag("aborted") == true || result.flag("ok") == true)
    }

    /** Null resets the model override. "none" explicitly disables reasoning where supported. */
    suspend fun selectModel(session: ClawSession, model: ClawModel?, effort: String? = null): ClawSession {
        if (model == null && effort != null) invalidRequest()
        return edit(session) { bot ->
            if (model == null) JSONObject().put("model", JSONObject.NULL)
            else selection(bot, session, model.id, model.provider, effort)
        }
    }

    /** Null inherits the default reasoning level, independently of the model override. */
    suspend fun setEffort(session: ClawSession, effort: String?): ClawSession = edit(session) { bot ->
        if (effort == null) JSONObject().put("thinkingLevel", JSONObject.NULL)
        else selection(bot, session, session.model, session.provider.ifEmpty { "openclaw" }, effort).apply { remove("model") }
    }

    suspend fun rename(session: ClawSession, title: String): ClawSession = edit(session, sideOnly = true) {
        if (title.isBlank() || title.length > 120 || title.trim().equals("Bot Chat", true) || title.any { it.isISOControl() })
            invalidRequest()
        JSONObject().put("label", title.trim())
    }

    suspend fun pin(session: ClawSession, pinned: Boolean): ClawSession =
        edit(session, sideOnly = true) { JSONObject().put("pinned", pinned) }

    suspend fun archive(session: ClawSession, archived: Boolean): ClawSession =
        edit(session, sideOnly = true, restore = !archived) { JSONObject().put("archived", archived) }

    suspend fun markUnread(session: ClawSession, unread: Boolean): ClawSession = edit(session, sideOnly = true) {
        JSONObject().put("unread", unread).apply {
            if (!unread) put("expectedMarkedUnreadAt", session.markedUnreadAt ?: JSONObject.NULL)
        }
    }

    private suspend fun edit(
        session: ClawSession,
        sideOnly: Boolean = false,
        restore: Boolean = false,
        changes: suspend (ClawBot) -> JSONObject,
    ): ClawSession {
        val epoch: Long
        val bot: ClawBot
        val room: ClawStream.Room
        val version: Long
        synchronized(lock) {
            room = requireRoom(session)
            bot = roster[session.agentId] ?: changed()
            if (sideOnly && session.key == bot.mainKey) changed()
            room.writable(restore)
            room.idle()
            if (!client.can("sessions.patch")) forbidden()
            epoch = client.epoch
            version = room.revision
        }
        val patch = changes(bot).put("agentId", session.agentId).put("key", session.key)
            .withString("expectedSessionId", session.sessionId)
            .withString("expectedLifecycleRevision", session.lifecycleRevision)
        var reserved = false
        var submitted = false
        try {
            val result = client.request(
                epoch, "sessions.patch", patch,
                checkCurrent = {
                    requireBot(bot)
                    requireRoom(session)
                    room.writable(restore)
                    room.idle()
                    if (room.revision != version) changed()
                    room.editing = true
                    reserved = true
                },
                onSent = { submitted = true },
            )
            val entry = result.optJSONObject("entry")
            if (result.flag("ok") == false || result.flag("applied") == false ||
                (result.flag("ok") != true && result.flag("applied") != true && result.key() != session.key &&
                    entry?.key() != session.key) ||
                !result.belongs(bot.id, session.key, session.sessionId) ||
                entry?.belongs(bot.id, session.key, session.sessionId) == false) changed()
            val row = JSONObject(patch.toString())
            if (entry != null) for (key in entry.keys()) row.put(key, entry.opt(key))
            val updated = ClawCodec.session(bot, session.key, row)
            val mergedReadOnlyFlag = entry?.flag("readOnly") ?: session.readOnlyFlag
            val mergedSendPolicy = entry?.str("sendPolicy")?.lowercase()
                ?.takeIf { it == "deny" || it == "allow" } ?: session.sendPolicy
            return synchronized(lock) {
                requireRoom(session)
                if (room.revision != version) changed()
                session.copy(
                    title = if (patch.has("label")) updated.title else session.title,
                    model = if (patch.has("model")) updated.model else session.model,
                    provider = if (patch.has("model")) updated.provider else session.provider,
                    thinkingLevel = if (patch.has("thinkingLevel")) updated.thinkingLevel else session.thinkingLevel,
                    lifecycleRevision = updated.lifecycleRevision ?: session.lifecycleRevision,
                    sessionId = updated.sessionId ?: session.sessionId,
                    pinned = row.flag("pinned") ?: session.pinned, archived = row.flag("archived") ?: session.archived,
                    unread = row.flag("unread") ?: session.unread,
                    markedUnreadAt = if (row.has("unread")) updated.markedUnreadAt else session.markedUnreadAt,
                    readOnly = deriveReadOnly(mergedReadOnlyFlag, mergedSendPolicy),
                    readOnlyFlag = mergedReadOnlyFlag,
                    sendPolicy = mergedSendPolicy,
                    running = false,
                ).also {
                    room.session = it
                    room.revision++
                    listed[it.key] = it
                    globalSessions = null
                }
            }
        } catch (e: Exception) {
            if (submitted && (e !is ClawException || e.code in setOf("TIMEOUT", "CONNECTION_LOST", "SESSION_CHANGED")))
                synchronized(lock) { room.uncertain = true }
            throw e
        } finally {
            if (reserved) synchronized(lock) { room.editing = false }
        }
    }
}
