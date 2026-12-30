package com.hqbot.android

import androidx.compose.runtime.*
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import org.json.JSONArray
import org.json.JSONObject

/** The roster's activity time is a heartbeat. The last answer can change without moving it. */
internal data class BotChatMark(
    val profile: String, val session: String, val updated: Long, val messages: Long, val live: Long,
    val line: String
) {
    val key get() = digest(listOf(updated, messages, live, line).joinToString("|"))

    companion object {
        fun parse(ref: ThreadRef, source: JSONObject): BotChatMark? {
            val count = source.optLong("message_count", -1)
            val live = source.optLong("live_message_count", -1)
            if (ref.fresh || ref.archived || restrictedChat(source) ||
                ref.updated <= 0L && ref.preview.isBlank() && count <= 0 && live <= 0) return null
            return BotChatMark(ref.profile, ref.sid, ref.updated, count, live, ref.preview.take(600))
        }
    }
}

private val automated = Regex(
    """(?i)^(?:\[?(?:message from (?:agent '|🤖)|cron delivery:|cronjob (?:response:|")|system(?: note|:|\])|runtime note:|async delegation|internal notification|hermes hq\b)|work kanban task t_|<[\w-]+>|cron job .{1,180}--- job output ---)"""
)
private val richLink = Regex("""!?\[([^\]\n]*)\]\([^)\n]{1,4096}\)""")
private val whitespace = Regex("""[\s\p{Z}]+""")

private fun String.botLine(): String {
    val text = trim()
    if (text.isEmpty() || automated.containsMatchIn(text) || "\n--- JOB OUTPUT ---" in text) return ""
    val plain = text.substringBefore("\n## Run Context").take(4096).replace(richLink, "$1")
        .replace("**", "").replace("__", "").replace("\u0060", "").replace(whitespace, " ").trim()
    return plain.take(plain.offsetByCodePoints(0, minOf(200, plain.codePointCount(0, plain.length))))
}

private val asks = Regex("[?？]")

/** A scheduled report or another Bot's message that asks nothing. It leaves the chat read. */
internal fun quietUpdate(text: String) = automated.containsMatchIn(text.trim()) && !asks.containsMatchIn(text)

/** `person` is when something last arrived for the person, and `from` how far back that is known. */
internal data class BotReplyPreview(val profile: String, val session: String, val mark: String,
                                    val line: String, val newest: Long, val person: Long = 0, val from: Long = Long.MAX_VALUE) {
    fun json() = obj("bot" to profile, "session" to session, "mark" to mark, "text" to line, "newest" to newest,
        "person" to person, "from" to from)
    /** Only reports and work between Bots arrived since the chat was read. Unknown history keeps the gateway's word. */
    fun quietSince(read: Long, updated: Long) = newest >= updated && from <= read && person <= read
    fun shows(bot: Bot) = profile == bot.key && session.isNotBlank() && session == bot.primaryChat
}

internal data class BotTailPage(val line: String, val newest: Long, val settled: Boolean,
                                val person: Long = 0, val from: Long = Long.MAX_VALUE)

internal fun botTailPage(owner: BotChatMark, response: JSONObject): BotTailPage {
    if (response.opt("ok") == false || !response.isNull("error") ||
        listOf("profile", "profile_name").any { !response.isNull(it) && response.opt(it) != owner.profile } ||
        listOf("session_id", "stored_session_id").any { !response.isNull(it) && response.opt(it) != owner.session } ||
        response.optJSONArray("messages") == null) throw statusError(409)
    val raw = response.rows("messages")
    val rows = if (raw.all { it.optLong("row_id", -1) >= 0 }) raw.sortedBy { it.optLong("row_id") } else raw
    var newest = 0L
    var body = ""
    var incoming = false
    var hasStart = false
    var settled = false
    var person = 0L
    var from = Long.MAX_VALUE
    var dated = true
    for (row in rows) {
        if (listOf("profile", "profile_name").any { !row.isNull(it) && row.opt(it) != owner.profile })
            throw statusError(409)
        val at = row.optDouble("timestamp", row.optDouble("created_at", 0.0))
        if (at.isFinite() && at > 0) newest = maxOf(newest, millis(at))
        val role = row.text("role", "type")
        if (at.isFinite() && at > 0) from = minOf(from, millis(at)) else dated = false
        if (role == "user") {
            hasStart = true
            val user = row.publicMessage().trim()
            incoming = automated.containsMatchIn(user) || row.text("source", "origin") in
                setOf("cron", "bot_delivery", "delegate", "subagent") || row.optBoolean("is_delivery")
            if (incoming && asks.containsMatchIn(user) && at.isFinite()) person = maxOf(person, millis(at))
            continue
        }
        if (role == "assistant" && row.reachesPerson(incoming) && at.isFinite()) person = maxOf(person, millis(at))
        if (role != "assistant" || incoming || !row.publicBlock() ||
            listOf("partial", "streaming", "pending", "redacted", "interrupted", "is_command").any { row.optBoolean(it) } ||
            listOf("phase", "display_kind", "channel").any { row.text(it) in setOf("commentary", "command", "delivery", "tool") } ||
            row.text("source", "origin") in setOf("cron", "bot_delivery", "delegate", "subagent") ||
            row.text("finish_reason") in setOf("tool_calls", "function_call") ||
            (row.optJSONArray("tool_calls")?.length() ?: 0) > 0) continue
        val candidate = replyText(row.publicMessage()).botLine()
        if (candidate.isNotBlank()) {
            body = candidate
            settled = hasStart
        }
    }
    // A short page holds the whole chat.
    val known = if (!dated) Long.MAX_VALUE else if (rows.size < 30) 0L else from
    return BotTailPage(body, newest, settled || rows.size < 30, person, known)
}

/** Err toward the person: only silence, commentary, tool steps and reports that ask nothing stay quiet. */
private fun JSONObject.reachesPerson(incoming: Boolean): Boolean {
    if (!publicBlock() || optBoolean("is_command") ||
        listOf("phase", "display_kind", "channel").any { text(it) in setOf("commentary", "command", "tool") } ||
        text("finish_reason") in setOf("tool_calls", "function_call") ||
        (optJSONArray("tool_calls")?.length() ?: 0) > 0) return false
    val words = publicMessage()
    if (words.isNotBlank() && replyText(words).isBlank()) return false
    val report = incoming || automated.containsMatchIn(words.trim()) ||
        text("source", "origin") in setOf("cron", "bot_delivery", "delegate", "subagent")
    return !report || asks.containsMatchIn(words)
}

/** Read history only. Never resume, mark as read, request images, or start a Bot session. */
internal suspend fun readBotReply(api: HqApi, owner: BotChatMark, current: () -> Boolean): BotReplyPreview {
    suspend fun read(limit: Int): BotTailPage {
        if (!current()) throw statusError(409)
        val path = "/api/sessions/" + encode(owner.session) + "/messages?limit=$limit&order=latest&inline_images=false"
        val response = api.request(path, profile = owner.profile)
        return withContext(Dispatchers.Default) { botTailPage(owner, response) }
    }
    val short = read(30)
    val page = if (short.settled) short else read(160)
    return BotReplyPreview(owner.profile, owner.session, owner.key, page.line, maxOf(owner.updated, page.newest), page.person, page.from)
}

internal class BotPreviews {
    private class ActiveRead(
        val api: HqApi,
        val session: String,
        val mark: String,
        val job: Deferred<Boolean>,
    )

    private val saved = mutableStateMapOf<String, BotReplyPreview>()
    private val permits = Semaphore(3)
    private val inFlight = mutableMapOf<String, ActiveRead>()

    fun clear() {
        inFlight.values.forEach { it.job.cancel() }
        inFlight.clear()
        saved.clear()
    }

    fun restore(rows: List<JSONObject>, bots: List<Bot>) {
        clear()
        val roster = bots.associateBy(Bot::key)
        for (row in rows) {
            val profile = row.text("bot")
            val bot = roster[profile] ?: continue
            val entry = BotReplyPreview(profile, row.text("session"), row.text("mark"),
                row.text("text").botLine(), row.optLong("newest", 0), row.optLong("person", 0), row.optLong("from", Long.MAX_VALUE))
            if (entry.shows(bot)) saved[profile] = entry
        }
    }

    fun retain(bots: List<Bot>) {
        val owners = bots.associateBy(Bot::key)
        saved.keys.toList().forEach { key ->
            val bot = owners[key]
            if (bot?.primaryMark == null || saved[key]?.shows(bot) != true) saved.remove(key)
        }
        inFlight.keys.toList().forEach { key ->
            val bot = owners[key]
            val active = inFlight[key] ?: return@forEach
            val mark = bot?.primaryMark
            if (mark == null || active.session != mark.session || active.mark != mark.key) {
                active.job.cancel()
                inFlight.remove(key)
            }
        }
    }

    fun snapshot(): List<BotReplyPreview> = saved.values.toList()
    fun json() = JSONArray(saved.values.map(BotReplyPreview::json))

    /** The gateway marks a chat unread for any new activity, including reports nobody has to answer. */
    fun settle(thread: ThreadRef, marker: Long?): ThreadRef {
        if (!thread.unread || marker == -1L) return thread
        val read = maxOf(thread.readThrough ?: return thread, marker ?: 0L)
        // Nothing newer arrived, so someone marked it unread on purpose.
        if (thread.updated <= read) return thread
        val tail = saved[thread.profile]?.takeIf { it.session == thread.sid } ?: return thread
        return if (tail.quietSince(read, thread.updated)) thread.copy(unread = false) else thread
    }

    fun show(bot: Bot, thread: ThreadRef?, live: ChatSnapshot?): ThreadRef? {
        if (thread == null || thread.sid != bot.primaryChat || thread.profile != bot.key) return thread
        val cached = saved[bot.key]?.takeIf { it.shows(bot) }
        if (live != null && live.thread.key == thread.key && live.runtime.isNotBlank()) {
            val answer = live.rows.asReversed().firstNotNullOfOrNull { bubble ->
                if (bubble.role != "assistant" || bubble.partial || bubble.failed || bubble.commentary || bubble.decisionOnly) null
                else bubble.text.botLine().ifBlank { null }?.let { bubble.time to it }
            }
            if (answer != null && (cached == null || answer.first >= cached.newest))
                return thread.copy(preview = answer.second, updated = maxOf(thread.updated, answer.first))
        }
        if (cached != null) return thread.copy(preview = cached.line, updated = maxOf(thread.updated, cached.newest))
        // A generic roster line can contain the user's own private message.
        return if (bot.primaryMark != null) thread.copy(preview = "") else thread
    }

    /** Per-bot singleflight keyed by `(botKey, api, session, mark)` so Bot B's mark update never cancels Bot A's read. */
    fun sync(
        scope: CoroutineScope,
        api: HqApi,
        owners: List<BotChatMark>,
        current: (BotChatMark) -> Boolean,
        onChanged: () -> Unit,
    ) {
        val byProfile = owners.associateBy(BotChatMark::profile)
        for (key in inFlight.keys.toList()) {
            val wanted = byProfile[key]
            val existing = inFlight[key] ?: continue
            if (wanted == null || existing.api !== api || existing.session != wanted.session || existing.mark != wanted.key) {
                existing.job.cancel()
                inFlight.remove(key)
            }
        }
        for (owner in owners) {
            if (saved[owner.profile]?.let { it.session == owner.session && it.mark == owner.key } == true) continue
            val existing = inFlight[owner.profile]
            if (existing != null && existing.api === api && existing.session == owner.session &&
                existing.mark == owner.key && existing.job.isActive) continue
            existing?.job?.cancel()
            lateinit var entry: ActiveRead
            val job = scope.async {
                try {
                    val updated = permits.withPermit {
                        if (!current(owner)) return@withPermit false
                        val result = try { readBotReply(api, owner) { current(owner) } }
                        catch (e: CancellationException) { throw e }
                        catch (_: Exception) { return@withPermit false }
                        if (!current(owner)) return@withPermit false
                        saved[owner.profile] = result
                        true
                    }
                    if (updated) onChanged()
                    updated
                } finally {
                    if (inFlight[owner.profile] === entry) inFlight.remove(owner.profile)
                }
            }
            entry = ActiveRead(api, owner.session, owner.key, job)
            inFlight[owner.profile] = entry
        }
    }

    suspend fun load(api: HqApi, owners: List<BotChatMark>, current: (BotChatMark) -> Boolean) = coroutineScope {
        owners.filter { owner ->
            saved[owner.profile]?.let { it.session == owner.session && it.mark == owner.key } != true
        }.map { owner -> async {
            permits.withPermit {
                if (!current(owner)) return@withPermit false
                val result = try { readBotReply(api, owner) { current(owner) } }
                catch (e: CancellationException) { throw e }
                catch (_: Exception) { return@withPermit false }
                if (!current(owner)) return@withPermit false
                saved[owner.profile] = result
                true
            }
        } }.awaitAll().any { it }
    }
}
