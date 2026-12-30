package com.hqbot.android

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Job
import org.json.JSONObject

/** Transient wire buffer. Neither its unprojected contents nor an incomplete offset goes to disk. */
internal data class ReplyStream(
    val key: String, val run: String, val segment: Long?, val start: Long,
    val source: String, val incomplete: Boolean = false, val sealed: Boolean = false
) {
    override fun toString() = "ReplyStream"
    fun matches(id: String) = run.isBlank() || id.isBlank() || run == id
}

private const val MAX_LIVE_TEXT = 2_000_000
internal const val STREAM_COALESCE_MS = 40L

/** Narrow per-session Compose holder for active streaming text outside structural `chats[key]`. */
internal class LiveStreamText {
    var bubbleKey by mutableStateOf("")
    var text by mutableStateOf("")

    fun update(key: String, value: String) {
        if (bubbleKey != key) bubbleKey = key
        if (text != value) text = value
    }

    fun clear() {
        if (bubbleKey.isNotEmpty()) bubbleKey = ""
        if (text.isNotEmpty()) text = ""
    }
}

/** Mutable StringBuilder accumulator for an active streaming run, coalesced onto UI frames. */
internal class LiveReplyBuffer(
    val chatKey: String,
    val key: String,
    val run: String,
    val segment: Long?,
    val start: Long,
    initialSource: String,
    var incomplete: Boolean,
    var sequence: Long,
    var replayEpoch: String,
    var lastVisible: String,
) {
    val source = StringBuilder(initialSource.length + 256).apply { append(initialSource) }
    var dirty = false
    var flushJob: Job? = null
    var lastDeltaAt: Long = timeNow()

    fun canCoalesce(active: ChatSnapshot, event: GatewayEvent): Boolean {
        if (event.replayed || (event.name != "message.delta" && event.name != "message.replace")) return false
        if (event.session.isBlank() || event.session !in setOf(active.runtime, active.thread.sid)) return false
        val data = event.payload
        val nextGeneration = data.optLong("execution_generation", active.generation)
        if (nextGeneration != active.generation) return false
        if (data.text("subscription_id").let { it.isNotEmpty() && active.subscription.isNotEmpty() && it != active.subscription }) return false
        val stampEpoch = data.text("replay_epoch")
        if (stampEpoch.isNotEmpty() && active.replayEpoch.isNotEmpty() && stampEpoch != active.replayEpoch) return false
        if (event.sequence > 0 && event.sequence <= maxOf(active.sequence, sequence)) return false
        if (active.recovered?.covers(event) == true) return false
        val replace = event.name == "message.replace" || data.opt("replace") == true
        if (!data.publicBlock() && !replace) return false
        val stream = active.stream ?: return false
        if (!active.running || stream.sealed || stream.key != key || active.providerWait != null) return false
        val incomingRun = data.text("run_id")
        if (!stream.matches(incomingRun)) return false
        if (run.isBlank() && incomingRun.isNotBlank()) return false
        val incomingSegment = data.position("segment")
        if (incomingSegment != null && (segment == null || incomingSegment != segment)) return false
        if (event.name == "message.replace" && !data.isNull("usage")) return false
        val tail = active.rows.lastOrNull() ?: return false
        return tail.role == "assistant" && tail.partial && tail.key == key
    }

    /** Append or replace into the O(1) StringBuilder buffer. Returns false if the delta was a no-op. */
    fun append(event: GatewayEvent): Boolean {
        val data = event.payload
        val replace = event.name == "message.replace" || data.opt("replace") == true
        val delta = if (data.publicBlock()) data.words() else ""
        if (delta.isEmpty() && !replace) {
            if (event.sequence > sequence) sequence = event.sequence
            return false
        }
        val oldLen = source.length
        val at = if (replace) 0L else data.position("offset") ?: oldLen.toLong()
        val gap = !replace && (incomplete || at > oldLen ||
            !data.isNull("offset") && data.position("offset") == null)
        when {
            gap -> {
                incomplete = true
                source.setLength(0)
            }
            replace -> {
                incomplete = false
                source.setLength(0)
                if (delta.length > MAX_LIVE_TEXT) incomplete = true else source.append(delta)
            }
            else -> {
                val skip = (oldLen - at.toInt()).coerceAtLeast(0)
                val added = (delta.length - skip).coerceAtLeast(0)
                if (oldLen + added > MAX_LIVE_TEXT) {
                    incomplete = true
                    source.setLength(0)
                } else if (skip < delta.length) {
                    source.append(delta, skip, delta.length)
                }
            }
        }
        if (event.sequence > sequence) sequence = event.sequence
        val stampEpoch = data.text("replay_epoch")
        if (stampEpoch.isNotEmpty()) replayEpoch = stampEpoch
        lastDeltaAt = timeNow()
        dirty = true
        return true
    }

    fun projectVisible(): String {
        val projected = if (incomplete) "" else replyText(source.toString(), streaming = true)
        lastVisible = projected
        dirty = false
        return projected
    }

    fun commitInto(active: ChatSnapshot): ChatSnapshot {
        val raw = if (incomplete) "" else source.toString()
        val visible = if (incomplete) "" else replyText(raw, streaming = true)
        lastVisible = visible
        dirty = false
        val nextStream = ReplyStream(key, run, segment, start, raw, incomplete)
        val prior = active.rows.lastOrNull { it.role == "assistant" && it.key == key }
        val nextRows = when {
            visible.isBlank() -> if (prior == null) active.rows else active.rows.filterNot { it === prior }
            prior != null -> active.rows.map { if (it === prior) it.copy(text = visible) else it }
            else -> active.rows + Bubble(key, "assistant", visible, start, partial = true)
        }
        return active.copy(
            rows = nextRows,
            stream = nextStream,
            sequence = maxOf(active.sequence, sequence),
            replayEpoch = replayEpoch.ifEmpty { active.replayEpoch },
        )
    }
}

/** Tool ids can be reused in later turns. Never move a previously stored call into a new reply. */
internal fun List<Bubble>.currentToolIndex(key: String): Int {
    for (i in indices.reversed()) {
        val row = this[i]
        if (row.role == "user") break
        if (row.role == "tool" && (if (key.isEmpty()) row.partial else row.key == key)) return i
    }
    return -1
}

private fun JSONObject.position(key: String): Long? {
    val n = opt(key) as? Number ?: return null
    return n.toLong().takeIf { it in 0..9_007_199_254_740_991L && it.toDouble() == n.toDouble() }
}

private fun JSONObject.words() = if (has("display_content") || !isNull("text") || has("content"))
    publicMessage() else opt("delta") as? String ?: ""

private fun Bubble.asCommentary() = copy(key = id(), partial = false, commentary = true, protectedTurn = true)

internal fun ChatSnapshot.applyReplyFrame(event: GatewayEvent, stamp: Long): ChatSnapshot {
    val data = event.payload
    val interim = event.name == "message.interim"
    val replace = event.name == "message.replace" || data.opt("replace") == true
    if (!data.publicBlock() && !interim && !replace) return this
    val run = data.text("run_id")
    val segment = data.position("segment")
    val current = stream ?: rows.lastOrNull { it.role == "assistant" && it.partial }?.let {
        ReplyStream(it.key, "", null, it.time, it.text)
    }
    if (current?.sealed == true && current.matches(run) && !replace) return this
    val sameRun = current?.matches(run) == true
    if (sameRun && segment != null && current?.segment != null && segment < current.segment) return this
    val previous = current?.takeIf { sameRun && (segment == null || it.segment == null || it.segment == segment) }
    val prior = current?.let { active -> rows.lastOrNull { it.role == "assistant" && it.key == active.key } }
    val delta = if (data.publicBlock()) data.words() else ""
    if (delta.isEmpty() && !replace && !interim) return this
    val old = previous?.source.orEmpty()
    val at = if (replace || interim) 0 else data.position("offset") ?: old.length.toLong()
    val gap = !replace && !interim && (previous?.incomplete == true || at > old.length ||
        !data.isNull("offset") && data.position("offset") == null)
    val source = when {
        gap -> ""
        interim && data.publicBlock() && data.isNull("text") && !data.has("display_content") &&
            !data.has("content") && !data.has("delta") -> old
        replace || interim -> delta
        else -> old + delta.drop((old.length - at.toInt()).coerceAtLeast(0))
    }
    val broken = gap || source.length > MAX_LIVE_TEXT
    val raw = if (broken) "" else source
    val value = replyText(raw, streaming = true)
    val key = previous?.key ?: run.ifBlank { id() }
    val next = ReplyStream(key, run.ifBlank { previous?.run.orEmpty() }, segment ?: previous?.segment,
        previous?.start ?: stamp, raw, broken)
    val before = when {
        prior == null -> rows
        previous != null -> rows.filterNot { it === prior }
        else -> rows.map { if (it === prior && it.partial) it.asCommentary() else it }
    }
    val result = when {
        value.isBlank() -> before
        interim && data.optBoolean("already_streamed") && previous == null &&
            before.lastOrNull { it.role != "tool" && it.role != "reasoning" }
                ?.let { it.commentary && it.text == value } == true -> before
        else -> {
            val row = Bubble(key, "assistant", value, next.start, partial = true)
            val visible = if (interim) row.asCommentary().withMedia(data) else row
            if (interim && previous != null && prior != null) rows.map { if (it === prior) visible else it }
            else before + visible
        }
    }
    return copy(rows = result, running = true, stream = if (interim) null else next)
}

internal fun List<Bubble>.settleTools(): List<Bubble> {
    if (none { it.partial && it.role in listOf("tool", "reasoning") }) return this
    return map { row ->
        if (!row.partial) row
        else when (row.role) {
            "tool" -> row.copy(text = "Result unavailable", partial = false, missingResult = true, comparisons = emptyList())
            "reasoning" -> row.copy(partial = false)
            else -> row
        }
    }
}

/** A not-running heartbeat can beat the authoritative message.complete. Preserve a stable editing
 * target so a later correction replaces the sealed row instead of duplicating the answer. */
internal fun ChatSnapshot.quietStream(): ChatSnapshot {
    val next = rows.settleTools().map { if (it.partial && it.role == "assistant") it.copy(partial = false) else it }
    val sealed = stream?.let { draft ->
        draft.copy(sealed = true, source = next.lastOrNull {
            it.role == "assistant" && it.key == draft.key
        }?.text.orEmpty())
    }
    return copy(rows = next, running = false, stream = sealed, providerWait = null)
}

internal fun ChatSnapshot.beginGeneration(): ChatSnapshot =
    if (stream == null && providerWait == null && rows.none { it.partial }) this
    else quietStream().copy(stream = null)
